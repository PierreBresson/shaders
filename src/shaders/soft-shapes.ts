import type { ParamDef, RGB, ShaderDef } from '../types'
import { hex } from './light-bands'

// Soft Shapes — out-of-focus strokes and blobs on a gradient, like coloured light or leaf
// shadows seen through frosted glass. Each shape is a curved stroke (a cubic Bézier) whose
// width, edge blur and colour change from start to end; taper points its ends like a leaf
// blade, and a stroke whose ends meet is a round blob. Low-frequency noise bends the edges,
// optional scan lines drag thin rows of the image sideways, and grain finishes it.
// Shared engine: each preset at the bottom is the same shader with its own defaults.

export const SHAPE_COUNT = 6

const wgsl = /* wgsl */ `diagnostic(off,derivative_uniformity);

struct Shape {
  a  : vec4f,  // start xy, control 1 xy (short-side units)
  b  : vec4f,  // control 2 xy, end xy
  w  : vec4f,  // half-width at start, at end, edge blur at start, at end
  s  : vec4f,  // taper, opacity, unused x2
  c0 : vec4f,  // colour at start
  c1 : vec4f,  // colour at end
};

struct U {
  res   : vec4f,  // width, height, grain, grain size (px)
  bgA   : vec4f,  // background start rgb, seed
  bgB   : vec4f,  // background end rgb, gradient direction (rad)
  fx    : vec4f,  // warp, warp size, scan lines amount, scan line density
  fx2   : vec4f,  // scan line length, scan line thickness (px), unused x2
  shape : array<Shape, ${SHAPE_COUNT}>,
};

@group(0) @binding(0) var<uniform> u : U;

struct VOut {
  @builtin(position) position : vec4f,
  @location(0) uv : vec2f,
};

@vertex
fn vs_main(@location(0) p : vec2f, @location(1) uv : vec2f) -> VOut {
  var o : VOut;
  o.position = vec4f(p, 0.0, 1.0);
  o.uv = uv;
  return o;
}

fn hash(p : vec2f) -> f32 {
  var q = fract(p * vec2f(123.34, 456.21));
  q = q + dot(q, q + 45.32);
  return fract(q.x * q.y);
}

fn vnoise(p : vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let s = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2f(1.0, 0.0)), s.x),
    mix(hash(i + vec2f(0.0, 1.0)), hash(i + vec2f(1.0, 1.0)), s.x),
    s.y);
}

fn bez(sh : Shape, t : f32) -> vec2f {
  let m = 1.0 - t;
  return m * m * m * sh.a.xy + 3.0 * m * m * t * sh.a.zw + 3.0 * m * t * t * sh.b.xy + t * t * t * sh.b.zw;
}

// Colour (rgb) and coverage (a) of one shape at p.
fn shapeAt(sh : Shape, p : vec2f) -> vec4f {
  // Nearest point on the curve, from a polyline of N segments.
  let N = 32;
  var best = 1e9;
  var bt = 0.0;
  var prev = sh.a.xy;
  for (var i = 1; i <= N; i = i + 1) {
    let t1 = f32(i) / f32(N);
    let cur = bez(sh, t1);
    let e = cur - prev;
    let h = clamp(dot(p - prev, e) / max(dot(e, e), 1e-8), 0.0, 1.0);
    let q = p - prev - e * h;
    let d2 = dot(q, q);
    if (d2 < best) {
      best = d2;
      bt = (f32(i - 1) + h) / f32(N);
    }
    prev = cur;
  }
  let d = sqrt(best);
  let taper = mix(1.0, sqrt(clamp(4.0 * bt * (1.0 - bt), 0.0, 1.0)), sh.s.x);
  let hw = mix(sh.w.x, sh.w.y, bt) * taper;
  let blur = max(mix(sh.w.z, sh.w.w, bt), 0.001);
  // Soft falloff: a smoothstep edge, its outer half eased so blurred shapes fade out gently.
  let k = clamp((d - hw + blur) / (2.0 * blur), 0.0, 1.0);
  let cov = 1.0 - k * k * (3.0 - 2.0 * k);
  return vec4f(mix(sh.c0.rgb, sh.c1.rgb, bt), cov * sh.s.y);
}

fn scene(p0 : vec2f, frame : vec2f) -> vec3f {
  let seed = u.bgA.w;

  // Background gradient across the frame.
  let dir = vec2f(cos(u.bgB.w), sin(u.bgB.w));
  let ext = 0.5 * (abs(dir.x) * frame.x + abs(dir.y) * frame.y);
  let tb = clamp(0.5 + dot(p0 - frame * 0.5, dir) / max(2.0 * ext, 0.0001), 0.0, 1.0);
  var col = mix(u.bgA.rgb, u.bgB.rgb, smoothstep(0.0, 1.0, tb));

  // Bend everything with slow noise.
  let ws = 1.0 / max(u.fx.y, 0.01);
  let wq = p0 * ws + vec2f(seed * 2.3, seed * 1.7);
  let p = p0 + (vec2f(vnoise(wq) + 0.5 * vnoise(wq * 2.1 + 5.0),
                       vnoise(wq + vec2f(9.1, 3.3)) + 0.5 * vnoise(wq * 2.1 + 13.0)) / 1.5 - 0.5) * u.fx.x;

  for (var i = 0; i < ${SHAPE_COUNT}; i = i + 1) {
    let sh = u.shape[i];
    if (sh.s.y > 0.0) {
      let c = shapeAt(sh, p);
      col = mix(col, c.rgb, c.a);
    }
  }
  return col;
}

@fragment
fn fs_main(in : VOut) -> @location(0) vec4f {
  let s = max(min(u.res.x, u.res.y), 1.0);
  let frame = u.res.xy / s;
  let p = in.position.xy / s;   // short side = 1, origin top-left, y down
  let seed = u.bgA.w;

  var col = scene(p, frame);

  // Scan lines: some thin rows show the image dragged sideways over part of their length.
  if (u.fx.z > 0.0) {
    let row = floor(in.position.y / max(u.fx2.y, 1.0)) * 0.6180339 + seed * 13.7;
    let h = hash(vec2f(row, 3.1));
    if (h < u.fx.w) {
      let shift = (hash(vec2f(row, 7.7)) - 0.5) * 2.0 * u.fx2.x;
      let x0 = hash(vec2f(row, 1.9)) * frame.x;
      let len = (0.2 + 0.8 * hash(vec2f(row, 5.3))) * frame.x * 0.6;
      let m = smoothstep(x0, x0 + 0.05, p.x) * (1.0 - smoothstep(x0 + len - 0.05, x0 + len, p.x));
      let dragged = scene(p + vec2f(shift, 0.0), frame);
      col = mix(col, dragged, m * u.fx.z * (0.5 + 0.5 * hash(vec2f(row, 9.4))));
    }
  }

  // Grain (in blocks of grain-size pixels) and dither.
  let cell = floor(in.position.xy / max(u.res.w, 0.5));
  let gr = hash(cell + seed) + hash(cell * 1.37 + 19.0 + seed) - 1.0;
  col = clamp(col + gr * u.res.z + (hash(in.position.xy + 7.0) - 0.5) / 255.0, vec3f(0.0), vec3f(1.0));
  return vec4f(col, 1.0);
}
`

type XY = [number, number]

export type ShapeSpec = {
  /** Start and end points, 0..1 across the frame. */
  from: XY
  to: XY
  /** Bézier control points; default to a straight line. */
  c1?: XY
  c2?: XY
  /** Half-width at start and end, in units of the short side. */
  width: [number, number]
  /** Edge blur at start and end, in units of the short side. */
  blur: [number, number]
  /** Colour at start and end. */
  colors: [string, string]
  /** 0 = round ends, 1 = pointed at both ends like a leaf blade. */
  taper?: number
  opacity?: number
}

export type SoftShapesSpec = {
  id: string
  name: string
  description: string
  version?: number
  /** Background gradient, from → to along `angle` (degrees, 90 = top to bottom). */
  background: { from: string; to: string; angle: number }
  shapes: ShapeSpec[] // back to front, up to SHAPE_COUNT; missing shapes start switched off
  warp: number
  warpSize: number
  scanLines?: { amount: number; density: number; length: number; thickness: number }
  seed: number
  grain: number
  grainSize: number
}

const OFF: ShapeSpec = { from: [0.3, 0.5], to: [0.7, 0.5], width: [0.1, 0.1], blur: [0.1, 0.1], colors: ['#808080', '#808080'], opacity: 0 }

const lerp = (a: XY, b: XY, t: number): XY => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]

export function softShapes(spec: SoftShapesSpec): ShaderDef {
  const num = (group: string, label: string, defaultValue: number, min: number, max: number, step: number, unit?: string): ParamDef =>
    ({ type: 'number', group, label, defaultValue, min, max, step, unit })
  const scan = spec.scanLines ?? { amount: 0, density: 0.05, length: 0.1, thickness: 2 }

  const params: Record<string, ParamDef> = {
    bgFrom: { type: 'color', group: 'Background', label: 'Start', defaultValue: hex(spec.background.from) },
    bgTo: { type: 'color', group: 'Background', label: 'End', defaultValue: hex(spec.background.to) },
    bgAngle: num('Background', 'Direction', spec.background.angle, -180, 180, 1, '°'),
  }
  for (let i = 0; i < SHAPE_COUNT; i++) {
    const sh = spec.shapes[i] ?? OFF
    const group = `Shape ${i + 1}${i === 0 ? ' (back)' : ''}`
    const k = (name: string) => `shape${i + 1}${name}`
    const c1 = sh.c1 ?? lerp(sh.from, sh.to, 1 / 3)
    const c2 = sh.c2 ?? lerp(sh.from, sh.to, 2 / 3)
    Object.assign(params, {
      [k('Opacity')]: num(group, 'Opacity (0 = off)', sh.opacity ?? 1, 0, 1, 0.01),
      [k('ColorA')]: { type: 'color', group, label: 'Start colour', defaultValue: hex(sh.colors[0]) },
      [k('ColorB')]: { type: 'color', group, label: 'End colour', defaultValue: hex(sh.colors[1]) },
      [k('X0')]: num(group, 'Start X', sh.from[0], -1, 2, 0.005),
      [k('Y0')]: num(group, 'Start Y', sh.from[1], -1, 2, 0.005),
      [k('X1')]: num(group, 'Bend 1 X', c1[0], -1, 2, 0.005),
      [k('Y1')]: num(group, 'Bend 1 Y', c1[1], -1, 2, 0.005),
      [k('X2')]: num(group, 'Bend 2 X', c2[0], -1, 2, 0.005),
      [k('Y2')]: num(group, 'Bend 2 Y', c2[1], -1, 2, 0.005),
      [k('X3')]: num(group, 'End X', sh.to[0], -1, 2, 0.005),
      [k('Y3')]: num(group, 'End Y', sh.to[1], -1, 2, 0.005),
      [k('W0')]: num(group, 'Width at start', sh.width[0], 0, 1, 0.005),
      [k('W1')]: num(group, 'Width at end', sh.width[1], 0, 1, 0.005),
      [k('B0')]: num(group, 'Blur at start', sh.blur[0], 0.001, 1, 0.001),
      [k('B1')]: num(group, 'Blur at end', sh.blur[1], 0.001, 1, 0.001),
      [k('Taper')]: num(group, 'Pointed ends', sh.taper ?? 0, 0, 1, 0.01),
    })
  }
  Object.assign(params, {
    warp: num('Finish', 'Waviness', spec.warp, 0, 1, 0.01),
    warpSize: num('Finish', 'Wave size', spec.warpSize, 0.05, 2, 0.01),
    scanLines: num('Finish', 'Scan lines', scan.amount, 0, 1, 0.01),
    scanDensity: num('Finish', 'Scan line density', scan.density, 0, 0.5, 0.005),
    scanLength: num('Finish', 'Scan line drag', scan.length, 0, 0.5, 0.005),
    scanThickness: num('Finish', 'Scan line thickness', scan.thickness, 1, 8, 0.5, 'px'),
    grain: num('Finish', 'Grain', spec.grain, 0, 0.3, 0.001),
    grainSize: num('Finish', 'Grain size', spec.grainSize, 0.5, 5, 0.1, 'px'),
    seed: num('Finish', 'Variation', spec.seed, 0, 20, 0.01),
  })

  const shapeFloats = 6 * 4
  const floats = 5 * 4 + SHAPE_COUNT * shapeFloats

  return {
    id: spec.id,
    name: spec.name,
    category: 'generative',
    description: spec.description,
    version: spec.version,
    wgsl,
    uniformBytes: floats * 4,
    params,
    seedParam: 'seed',

    pack(p, width, height) {
      const n = (k: string) => Number(p[k])
      const c = (k: string) => {
        const v = p[k] as RGB
        return [v.r, v.g, v.b]
      }
      const s = Math.min(width, height)
      const fw = width / s
      const fh = height / s

      const data = new Float32Array(floats)
      data.set([
        width, height, n('grain'), n('grainSize'),
        ...c('bgFrom'), n('seed'),
        ...c('bgTo'), (n('bgAngle') * Math.PI) / 180,
        n('warp'), n('warpSize'), n('scanLines'), n('scanDensity'),
        n('scanLength'), n('scanThickness'), 0, 0,
      ])
      for (let i = 0; i < SHAPE_COUNT; i++) {
        const k = (name: string) => `shape${i + 1}${name}`
        data.set([
          n(k('X0')) * fw, n(k('Y0')) * fh, n(k('X1')) * fw, n(k('Y1')) * fh,
          n(k('X2')) * fw, n(k('Y2')) * fh, n(k('X3')) * fw, n(k('Y3')) * fh,
          n(k('W0')), n(k('W1')), n(k('B0')), n(k('B1')),
          n(k('Taper')), n(k('Opacity')), 0, 0,
          ...c(k('ColorA')), 1,
          ...c(k('ColorB')), 1,
        ], 20 + i * shapeFloats)
      }
      return data
    },
  }
}

/** A blurred orange ribbon curling down a pale grey frame, crossed by faint scan lines. */
export const tangerineDrift = softShapes({
  id: 'tangerine-drift',
  name: 'Tangerine Drift',
  description: 'A soft, out-of-focus orange ribbon winding down pale grey, with a few faint scan lines.',
  background: { from: '#e4e4e6', to: '#dcdcde', angle: 90 },
  shapes: [
    // top-left: a broad sweep running in from the corner
    { from: [-0.08, 0.0], c1: [0.1, 0.1], c2: [0.25, 0.18], to: [0.44, 0.26], width: [0.24, 0.07], blur: [0.2, 0.18], colors: ['#ee7a2c', '#f0883a'] },
    // the main ribbon: out to the right, then curling down and back to the bottom
    { from: [0.44, 0.27], c1: [1.4, 0.36], c2: [0.2, 0.62], to: [0.46, 1.06], width: [0.13, 0.11], blur: [0.2, 0.17], colors: ['#f08a3c', '#ef7e2e'] },
  ],
  warp: 0.12,
  warpSize: 0.6,
  scanLines: { amount: 0.8, density: 0.05, length: 0.1, thickness: 1.5 },
  seed: 1,
  grain: 0.012,
  grainSize: 1,
})

/** Faint pastel lavender, blue and peach haze gathering in one corner of cream paper. */
export const pearlMist = softShapes({
  id: 'pearl-mist',
  name: 'Pearl Mist',
  description: 'Cream paper with a faint haze of lavender, powder blue and peach drifting in from one corner.',
  background: { from: '#fdfbf5', to: '#f9f6ee', angle: 60 },
  shapes: [
    { from: [0.3, 0.9], to: [0.3, 0.9], width: [0.05, 0.05], blur: [0.3, 0.3], colors: ['#e6e8f0', '#e6e8f0'], opacity: 0.8 },
    { from: [0.58, 0.45], to: [0.72, 0.56], width: [0.06, 0.06], blur: [0.28, 0.28], colors: ['#dce1f5', '#d6dcf4'], opacity: 0.9 },
    { from: [0.62, 0.9], to: [0.62, 0.9], width: [0.05, 0.05], blur: [0.24, 0.24], colors: ['#f6ddbc', '#f6ddbc'], opacity: 1 },
    { from: [0.83, 0.82], to: [0.83, 0.82], width: [0.04, 0.04], blur: [0.2, 0.2], colors: ['#efcfe2', '#efcfe2'], opacity: 0.9 },
    { from: [0.95, 0.6], to: [0.93, 0.72], width: [0.1, 0.1], blur: [0.26, 0.26], colors: ['#c8b0ec', '#d0b8ec'], opacity: 1 },
  ],
  warp: 0.15,
  warpSize: 0.7,
  seed: 3,
  grain: 0.008,
  grainSize: 1,
})

/** The blurred shadow of a palm frond on frosted glass, heavily grained. */
export const frondShadow = softShapes({
  id: 'frond-shadow',
  name: 'Frond Shadow',
  description: 'The soft green shadow of a palm frond falling across frosted glass, under heavy grain.',
  background: { from: '#c9d4c2', to: '#e3e8de', angle: 55 },
  shapes: [
    // faint leaflet far left, almost dissolved
    { from: [0.3, 0.22], c1: [0.18, 0.28], c2: [0.06, 0.36], to: [-0.02, 0.5], width: [0.1, 0.1], blur: [0.12, 0.16], colors: ['#a8c290', '#b6d098'], taper: 0.6, opacity: 0.6 },
    // the stem, arching off the top-right edge
    { from: [0.42, 0.2], c1: [0.6, 0.1], c2: [0.85, 0.12], to: [1.1, 0.14], width: [0.03, 0.05], blur: [0.07, 0.09], colors: ['#6e9064', '#6a8a62'], opacity: 0.55 },
    // the long bright leaflet sweeping down to the bottom-left
    { from: [0.5, 0.15], c1: [0.28, 0.24], c2: [0.12, 0.48], to: [0.1, 0.82], width: [0.12, 0.1], blur: [0.07, 0.15], colors: ['#62904f', '#a6d474'], taper: 0.8, opacity: 0.9 },
    // darker blades hanging from the stem
    { from: [0.72, 0.1], c1: [0.6, 0.2], c2: [0.5, 0.33], to: [0.43, 0.48], width: [0.085, 0.07], blur: [0.05, 0.06], colors: ['#4c7442', '#58824c'], taper: 1, opacity: 0.9 },
    { from: [0.84, 0.14], c1: [0.78, 0.24], c2: [0.72, 0.34], to: [0.68, 0.45], width: [0.07, 0.055], blur: [0.05, 0.06], colors: ['#4c7442', '#5a844e'], taper: 1, opacity: 0.85 },
    { from: [0.98, 0.16], c1: [0.95, 0.24], c2: [0.91, 0.31], to: [0.88, 0.38], width: [0.055, 0.045], blur: [0.045, 0.055], colors: ['#4c7442', '#5a844e'], taper: 1, opacity: 0.85 },
  ],
  warp: 0.03,
  warpSize: 0.5,
  seed: 2,
  grain: 0.07,
  grainSize: 1.2,
})
