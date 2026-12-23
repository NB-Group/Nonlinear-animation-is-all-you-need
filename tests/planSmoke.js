// Smoke test: slice planEaseInner out of extension.js and execute it under
// stubs, so a free identifier or silent throw can never ship again (a brace
// balance test cannot catch `numericProps is not defined`).
import GLib from 'gi://GLib';

const here = import.meta.url.replace('file://', '');
const src = new TextDecoder().decode(
    GLib.file_get_contents(here.slice(0, here.lastIndexOf('/') + 1) +
        '../extension.js')[1]);

const start = src.indexOf('const planEaseInner =');
const end = src.indexOf('const skipActor =');
if (start < 0 || end < 0)
    throw new Error('could not slice planEaseInner');

const body = src.slice(start, end)
    .replace('const planEaseInner =', 'const planEaseInner =');

const settings = {
    get_boolean: () => true,
    get_int: () => 100,
    get_double: () => 1.8,
    get_string: () => 'preset:ease-in-out-expo',
};
const curve = {kind: 'mode', mode: 'ease-in-out-expo'};
const state = {
    Date, Math,
    settings, curve, bootTime: 0, lastGestureTime: 0,
    BOOT_GRACE_MS: 0,
    motionState: () => null,
    hookDispose: () => {},
    MIN_V0: 0.15, MAX_V0: 4,
    CONTROL_KEYS: new Set(['duration', 'delay', 'mode', 'progress_mode',
        'repeatCount', 'autoReverse', 'animationRequired', 'onComplete',
        'onStopped']),
    NUMERIC_TYPES: new Set(['gfloat', 'gdouble', 'gint', 'guint']),
    MODE_MAP: {'ease-in-out-expo': 19, 'ease-out-back': 20},
    Main: {overview: {_overview: {controls: {_stateAdjustment: {}}}}},
    Clutter: {AnimationMode: {EASE_OUT_CUBIC: 6, EASE_IN_OUT_CUBIC: 3,
        EASE_OUT_BACK: 20}, Actor: function Actor() {}},
    dbg: () => {},
    // GJS ParamSpecs do NOT expose minimum/maximum; the probe path in
    // pspecBounds goes through GObject.param_value_validate, which clamps.
    GObject: {
        Value: class {
            init() { this.v = 0; }
            set_double(x) { this.v = x; }
            get_double() { return this.v; }
            set_float(x) { this.v = x; }
            get_float() { return this.v; }
        },
        param_value_validate: (pspec, v) => {
            const [lo, hi] = pspec._range;
            if (v.v < lo)
                v.v = lo;
            else if (v.v > hi)
                v.v = hi;
        },
    },
    // Stub for the accessibility gate: animations enabled, and the
    // reduced-motion enum absent exactly like GNOME 49/50.
    St: {
        Settings: {get: () => ({enableAnimations: true})},
        ReducedMotion: undefined,
    },
};
const fn = new Function(...Object.keys(state),
    `${body}\nreturn planEaseInner;`)(...Object.values(state));

const fakeActor = {
    find_property: () => ({value_type: {name: 'gfloat'}}),
    get_property: undefined,
};
const props = {x: 400, duration: 400};
const plan = fn(fakeActor, props, null, null);
if (plan === null)
    throw new Error('planEaseInner returned null (engine dead)');
if (props.mode !== 19)
    throw new Error(`mode not swapped (got ${props.mode})`);
if (!Array.isArray(plan.drivers) || !Array.isArray(plan.numericProps))
    throw new Error('plan missing arrays');
console.log('planEaseInner smoke: ALIVE (mode=19, dur=' + props.duration + ')');

// Regression (EGO user report on the curve-library version): a FRESH
// animation (no prior motion state) with a custom SPLINE curve selected
// must still produce a driver. The spline has no native Clutter mode, so
// without a driver it never plays at all; before the fix only
// interruptions ever drove it, which reads as "custom curves do nothing".
const actorCtor = state.Clutter.Actor;
const splineActor = new actorCtor();
splineActor.find_property = () => ({value_type: {name: 'gfloat'}});
const splineState = {...state, curve: {kind: 'spline',
    points: [[0, 0], [0.4, 1.06], [1, 1]]}};
const splineFn = new Function(...Object.keys(splineState),
    `${body}\nreturn planEaseInner;`)(...Object.values(splineState));
const plan2 = splineFn(splineActor, {x: 400, duration: 400}, null, null);
if (plan2 === null)
    throw new Error('spline planEaseInner returned null');
if (plan2.drivers.length !== 1 || plan2.drivers[0].prop !== 'x')
    throw new Error(`fresh spline not driven (drivers=${plan2.drivers.length})`);
if (plan2.numericProps.length !== 0)
    throw new Error('fresh spline prop left in numericProps');
console.log('planEaseInner smoke: fresh spline driven');

// Regression (shell freeze, 2026-10-28): overshooting modes against a
// BOUNDED pspec flooded the journal with per-frame range warnings and
// starved the main loop (slide-x [-0.02, 1.37] against [0,1]). Overshoot
// must be clamped on adjustments and on bounded-pspec actors, kept on
// unbounded actors.
const backSettings = {...state, curve: {kind: 'mode', mode: 'ease-out-back'}};
const backFn = new Function(...Object.keys(backSettings),
    `${body}\nreturn planEaseInner;`)(...Object.values(backSettings));
const adjTarget = {find_property: () => ({value_type: {name: 'gdouble'}})};
const adjProps = {value: 1, duration: 400};
const adjPlan = backFn(adjTarget, adjProps, null, null);
if (adjProps.mode !== 3)
    throw new Error(`adjustment overshoot not clamped (mode=${adjProps.mode})`);
const boundedActor = new actorCtor();
boundedActor.find_property = () =>
    ({value_type: {name: 'gfloat'}, minimum: 0, maximum: 1});
const bProps = {slide_x: 1, duration: 400};
backFn(boundedActor, bProps, null, null);
if (bProps.mode !== 3)
    throw new Error(`bounded-pspec overshoot not clamped (mode=${bProps.mode})`);
const freeActor = new actorCtor();
freeActor.find_property = () => ({value_type: {name: 'gfloat'}});
const fProps = {x: 100, duration: 400};
backFn(freeActor, fProps, null, null);
if (fProps.mode !== 20)
    throw new Error(`unbounded actor must keep overshoot (mode=${fProps.mode})`);
console.log('planEaseInner smoke: overshoot clamped on bounded, kept on free');

// Regression (issue #9, 2026-12-23): on real GJS, pspec.minimum and
// pspec.maximum are undefined, so the earlier bounded-pspec test was
// passing against a stub shape the runtime never produces. Boundedness
// must come from a param_value_validate probe; overshoot on a scale or
// size shrinking to zero must also be clamped (it went negative and
// aborted ClutterBoxLayout), and driver writes must stay >= 0.
const probedActor = new actorCtor();
probedActor.find_property = () => ({
    value_type: {name: 'gdouble'}, _range: [0, 1]});
const pProps = {slide_x: 1, duration: 400};
backFn(probedActor, pProps, null, null);
if (pProps.mode !== 3)
    throw new Error(`probe-bounded overshoot not clamped (mode=${pProps.mode})`);
const unboundDouble = new actorCtor();
unboundDouble.find_property = () => ({
    value_type: {name: 'gdouble'}, _range: [-1e30, 1e30]});
const uProps = {x: 100, duration: 400};
backFn(unboundDouble, uProps, null, null);
if (uProps.mode !== 20)
    throw new Error(`unbounded gdouble must keep overshoot (mode=${uProps.mode})`);
const dashActor = new actorCtor();
dashActor.scale_x = 1;
dashActor.find_property = () => ({value_type: {name: 'gfloat'}});
const dProps = {scale_x: 0, duration: 400};
backFn(dashActor, dProps, null, null);
if (dProps.mode !== 3)
    throw new Error(`shrink-to-zero overshoot not clamped (mode=${dProps.mode})`);
const growActor = new actorCtor();
growActor.scale_x = 1;
growActor.find_property = () => ({value_type: {name: 'gfloat'}});
const gProps = {scale_x: 2, duration: 400};
backFn(growActor, gProps, null, null);
if (gProps.mode !== 20)
    throw new Error(`growing scale must keep overshoot (mode=${gProps.mode})`);
const sdash = new actorCtor();
sdash.scale_x = 1;
sdash.find_property = () => ({value_type: {name: 'gfloat'}});
const sdProps = {scale_x: 0, duration: 400};
const sdPlan = splineFn(sdash, sdProps, null, null);
if (sdPlan.drivers.length !== 1 || !sdPlan.drivers[0].bounds ||
        sdPlan.drivers[0].bounds[0] !== 0)
    throw new Error('shrink-to-zero spline driver not clamped to >= 0');
console.log('planEaseInner smoke: issue #9 clamp (probe/shrink/driver)');
