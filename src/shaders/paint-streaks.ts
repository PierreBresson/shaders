import type { Gradient, GradientStop, ParamDef, RGB, ShaderDef } from '../types'
import { hex } from './light-bands'

// Paint Streaks — long, dragged strokes of paint, like a painting seen with the camera moving.
// Stretched noise in a rotated frame picks each stroke's shade from a palette; a slow
// domain warp bends the strokes into curves; fine "bristle" noise frays their edges like a
// dry brush; a linear bias shifts the palette across the frame. Optional relief lights the
// paint as if embossed (thick paint, or crinkled paper), and grain finishes it.
// Shared engine: each preset at the bottom is the same shader with its own defaults.

const wgsl = /* wgsl */ `diagnostic(off,derivative_uniformity);

struct U {
  res    : vec4f,  // width, height, grain, seed
  flow   : vec4f,  // angle (rad), density, stretch, contrast
  warp   : vec4f,  // curl, curl size, tone, stop count
  bias   : vec4f,  // direction (rad), amount, centre x, y (short-side units)
  fibre  : vec4f,  // amount, density, stretch, softness
  relief : vec4f,  // texture relief, texture size, light angle (rad), paint relief
  extra  : vec4f,  // detail, unused x3
  pos    : array<vec4f, 2>,
  col    : array<vec4f, 8>,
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

fn fbm(p0 : vec2f) -> f32 {
  var p = p0;
  var s = 0.0;
  var a = 0.5;
  for (var i = 0; i < 4; i = i + 1) {
    s = s + a * vnoise(p);
    p = p * 2.03 + vec2f(3.1, 7.7);
    a = a * 0.5;
  }
  return s / 0.9375;
}

// Like fbm, but the gain between octaves is set by "detail": low = broad smooth shapes.
fn fbmG(p0 : vec2f, gain : f32) -> f32 {
  var p = p0;
  var s = 0.0;
  var a = 1.0;
  var t = 0.0;
  for (var i = 0; i < 4; i = i + 1) {
    s = s + a * vnoise(p);
    t = t + a;
    p = p * 2.03 + vec2f(3.1, 7.7);
    a = a * gain;
  }
  return s / t;
}

fn stopPos(i : i32) -> f32 {
  let v = u.pos[i / 4];
  let k = i % 4;
  if (k == 0) { return v.x; }
  if (k == 1) { return v.y; }
  if (k == 2) { return v.z; }
  return v.w;
}

fn ramp(t : f32) -> vec3f {
  let n = i32(u.warp.w);
  var c = u.col[0].rgb;
  for (var i = 1; i < 8; i = i + 1) {
    if (i < n) {
      let p0 = stopPos(i - 1);
      let p1 = stopPos(i);
      c = mix(c, u.col[i].rgb, clamp((t - p0) / max(p1 - p0, 0.0001), 0.0, 1.0));
    }
  }
  return c;
}

// The paint: 0..1 shade before contrast, at point p (short-side units).
fn paint(p : vec2f) -> f32 {
  let seed = u.res.w;
  // Slow warp bends the strokes.
  let wq = p / max(u.warp.y, 0.01) + vec2f(seed * 1.7, seed * 2.9);
  let d = vec2f(fbm(wq), fbm(wq + vec2f(5.2, 1.3))) - 0.5;
  let q = p + d * u.warp.x;

  let ca = cos(u.flow.x);
  let sa = sin(u.flow.x);
  let along = ca * q.x + sa * q.y;
  let across = -sa * q.x + ca * q.y;

  let dens = u.flow.y;
  let gain = mix(0.15, 0.7, u.extra.x);
  var v = fbmG(vec2f(along * dens / max(u.flow.z, 0.1), across * dens) + vec2f(seed * 3.7, seed * 1.9), gain);
  // Low-gain fbm has less spread; stretch it back so contrast means the same.
  v = (v - 0.5) * mix(1.6, 0.9, u.extra.x) + 0.5;

  // Bristles: much finer, much longer noise frays the stroke edges.
  let fd = u.fibre.y;
  let fib = fbm(vec2f(along * fd / max(u.fibre.z, 0.1), across * fd) + vec2f(31.0 + seed, 17.0));
  // Softness 0: bristles bite in as hard hairlines; 1: they just add gentle texture.
  let fs = mix(fib - 0.5, smoothstep(0.35, 0.65, fib) - 0.5, 1.0 - u.fibre.w);
  return v + fs * u.fibre.x;
}

// Height of the fine texture relief (crinkled paper / dragged paint skin).
fn texture(p : vec2f) -> f32 {
  let q = p / max(u.relief.y, 0.0005) + u.res.w * 7.3;
  return vnoise(q) + 0.5 * vnoise(q * 2.13 + 3.7) + 0.25 * vnoise(q * 4.37 + 9.1);
}

fn shadeOf(v : f32, p : vec2f) -> f32 {
  let ca = cos(u.bias.x);
  let sa = sin(u.bias.x);
  let b = u.bias.y * (ca * (p.x - u.bias.z) + sa * (p.y - u.bias.w));
  return clamp((v - 0.5) * u.flow.w + 0.5 + u.warp.z + b, 0.0, 1.0);
}

@fragment
fn fs_main(in : VOut) -> @location(0) vec4f {
  let s = max(min(u.res.x, u.res.y), 1.0);
  let p = in.position.xy / s;   // short side = 1, origin top-left, y down
  let seed = u.res.w;

  let v = paint(p);
  var col = ramp(shadeOf(v, p));

  // Relief: light the paint and the texture as a height field.
  let tr = u.relief.x;
  let pr = u.relief.w;
  if (tr > 0.0 || pr > 0.0) {
    let e = 1.5 / s;
    let h0 = pr * shadeOf(v, p) * 0.02 + tr * texture(p) * u.relief.y;
    let hx = pr * shadeOf(paint(p + vec2f(e, 0.0)), p + vec2f(e, 0.0)) * 0.02 + tr * texture(p + vec2f(e, 0.0)) * u.relief.y;
    let hy = pr * shadeOf(paint(p + vec2f(0.0, e)), p + vec2f(0.0, e)) * 0.02 + tr * texture(p + vec2f(0.0, e)) * u.relief.y;
    let g = vec2f(hx - h0, hy - h0) / e;
    let l = vec2f(cos(u.relief.z), sin(u.relief.z));
    let lit = clamp(-dot(g, l) * 2.0, -0.6, 0.6);
    col = col * (1.0 + lit);
  }

  // Grain and dither.
  let gr = hash(floor(in.position.xy) + seed) - 0.5;
  col = clamp(col + gr * u.res.z + (hash(in.position.xy + 7.0) - 0.5) / 255.0, vec3f(0.0), vec3f(1.0));
  return vec4f(col, 1.0);
}
`

export type PaintStreaksSpec = {
  id: string
  name: string
  description: string
  version?: number
  /** Positions 0..1; the paint field picks from this. */
  palette: [number, string][]
  /** Degrees, 0 = left→right, positive tilts down to the right. */
  angle: number
  density: number
  stretch: number
  contrast: number
  tone: number
  /** How far the strokes bend, and the size of the bends (short-side units). */
  curl: number
  curlSize: number
  /** 0 = broad, smooth shapes; 1 = lots of finer streaks inside the strokes. */
  detail: number
  /** Shifts the palette across the frame: direction (degrees), amount, centre 0..1. */
  bias: { angle: number; amount: number; x: number; y: number }
  /** Dry-brush bristles fraying the stroke edges. */
  bristles: { amount: number; density: number; stretch: number; softness: number }
  /** Embossed lighting: fine texture relief, its size (short-side units), paint relief, light angle. */
  relief: { texture: number; size: number; paint: number; light: number }
  seed: number
  grain: number
}

export function paintStreaks(spec: PaintStreaksSpec): ShaderDef {
  const fallback: Gradient = {
    stops: spec.palette.map(([position, color]) => ({ position, color: hex(color) })),
  }
  const num = (group: string, label: string, defaultValue: number, min: number, max: number, step: number, unit?: string): ParamDef =>
    ({ type: 'number', group, label, defaultValue, min, max, step, unit })

  const params: Record<string, ParamDef> = {
    palette: { type: 'gradient', group: 'Colour', label: 'Paint colours', defaultValue: fallback, maxStops: 8 },
    contrast: num('Colour', 'Contrast', spec.contrast, 0, 6, 0.01),
    tone: num('Colour', 'Shift', spec.tone, -1, 1, 0.01),
    biasAngle: num('Colour', 'Shift direction', spec.bias.angle, -180, 180, 1, '°'),
    biasAmount: num('Colour', 'Shift across frame', spec.bias.amount, -2, 2, 0.01),
    biasX: num('Colour', 'Shift centre X', spec.bias.x, 0, 1, 0.01),
    biasY: num('Colour', 'Shift centre Y', spec.bias.y, 0, 1, 0.01),

    angle: num('Strokes', 'Angle', spec.angle, -180, 180, 1, '°'),
    density: num('Strokes', 'Density', spec.density, 0.3, 30, 0.1),
    stretch: num('Strokes', 'Stretch', spec.stretch, 1, 40, 0.1),
    curl: num('Strokes', 'Bend', spec.curl, 0, 2, 0.01),
    curlSize: num('Strokes', 'Bend size', spec.curlSize, 0.1, 3, 0.01),
    detail: num('Strokes', 'Detail', spec.detail, 0, 1, 0.01),

    bristles: num('Bristles', 'Amount', spec.bristles.amount, 0, 1.5, 0.01),
    bristleDensity: num('Bristles', 'Density', spec.bristles.density, 2, 200, 0.5),
    bristleStretch: num('Bristles', 'Stretch', spec.bristles.stretch, 1, 60, 0.5),
    bristleSoftness: num('Bristles', 'Softness', spec.bristles.softness, 0, 1, 0.01),

    relief: num('Relief', 'Texture relief', spec.relief.texture, 0, 1, 0.01),
    reliefSize: num('Relief', 'Texture size', spec.relief.size, 0.002, 0.1, 0.001),
    paintRelief: num('Relief', 'Paint relief', spec.relief.paint, 0, 1, 0.01),
    light: num('Relief', 'Light angle', spec.relief.light, -180, 180, 1, '°'),

    grain: num('Finish', 'Grain', spec.grain, 0, 0.25, 0.001),
    seed: num('Finish', 'Variation', spec.seed, 0, 20, 0.01),
  }

  return {
    id: spec.id,
    name: spec.name,
    category: 'generative',
    description: spec.description,
    version: spec.version,
    wgsl,
    // 7 vec4 + 2 vec4 positions + 8 vec4 colours = 17 * 16 bytes
    uniformBytes: 17 * 16,
    params,
    seedParam: 'seed',

    pack(p, width, height) {
      const n = (k: string) => Number(p[k])
      const rad = (k: string) => (n(k) * Math.PI) / 180
      const palette = p.palette as Gradient | undefined
      const given: GradientStop[] =
        palette && palette.stops && palette.stops.length >= 2 ? palette.stops : fallback.stops
      const stops = [...given].sort((a, b) => a.position - b.position).slice(0, 8)
      const s = Math.min(width, height)

      const data = new Float32Array(17 * 4)
      data.set([
        width, height, n('grain'), n('seed'),
        rad('angle'), n('density'), n('stretch'), n('contrast'),
        n('curl'), n('curlSize'), n('tone'), stops.length,
        rad('biasAngle'), n('biasAmount'), (n('biasX') * width) / s, (n('biasY') * height) / s,
        n('bristles'), n('bristleDensity'), n('bristleStretch'), n('bristleSoftness'),
        n('relief'), n('reliefSize'), rad('light'), n('paintRelief'),
        n('detail'), 0, 0, 0,
      ])
      for (let i = 0; i < 8; i++) {
        const st = stops[Math.min(i, stops.length - 1)]
        data[28 + i] = i < stops.length ? st.position : 1
        data.set([st.color.r, st.color.g, st.color.b, 1], 36 + i * 4)
      }
      return data
    },
  }
}

/** Cream and sage dry-brush strokes sweeping sideways into deep green. */
export const sageBrush = paintStreaks({
  id: 'sage-brush',
  name: 'Sage Brush',
  description: 'Horizontal dry-brush strokes of cream and sage feathering into deep green.',
  palette: [
    [0, '#408757'],
    [0.25, '#80a873'],
    [0.45, '#b0bf91'],
    [0.65, '#ccd1b3'],
    [0.85, '#e8e8db'],
    [1, '#f2f2eb'],
  ],
  angle: 0,
  density: 1.2,
  stretch: 3,
  contrast: 2.6,
  tone: 0.12,
  curl: 0.1,
  curlSize: 1.2,
  detail: 0.1,
  // lighter towards the top-left, deep green towards the bottom-right
  bias: { angle: -150, amount: 0.7, x: 0.5, y: 0.5 },
  bristles: { amount: 0.12, density: 45, stretch: 30, softness: 0 },
  relief: { texture: 0, size: 0.01, paint: 0, light: -135 },
  seed: 2,
  grain: 0.025,
})

/** A blurred swirl of red and orange through white into pale blue. */
export const emberSwirl = paintStreaks({
  id: 'ember-swirl',
  name: 'Ember Swirl',
  description: 'Motion-blurred swirl of red and orange drifting through white into pale sky blue.',
  palette: [
    [0, '#163a4a'],
    [0.14, '#a8321e'],
    [0.3, '#d8542a'],
    [0.46, '#ef8a4c'],
    [0.62, '#f4c3a6'],
    [0.8, '#ece4ee'],
    [1, '#8fc0d8'],
  ],
  angle: -18,
  density: 2,
  stretch: 4,
  contrast: 2.4,
  tone: -0.05,
  curl: 0.5,
  curlSize: 1.2,
  detail: 0.4,
  bias: { angle: 60, amount: 0.3, x: 0.5, y: 0.5 },
  bristles: { amount: 0.08, density: 30, stretch: 12, softness: 1 },
  relief: { texture: 0, size: 0.01, paint: 0, light: -135 },
  seed: 5,
  grain: 0.03,
})

/** Teal sky with ochre clouds dragged diagonally, embossed like thick paint. */
export const gildedTide = paintStreaks({
  id: 'gilded-tide',
  name: 'Gilded Tide',
  description: 'Diagonal strokes of deep teal and ochre gold with an embossed, crinkled paint surface.',
  palette: [
    [0, '#0d3a48'],
    [0.25, '#17657e'],
    [0.42, '#2b8399'],
    [0.55, '#4f9a96'],
    [0.7, '#9a8a3a'],
    [0.85, '#c98a24'],
    [1, '#e0a838'],
  ],
  angle: -25,
  density: 2,
  stretch: 3.5,
  contrast: 1.9,
  tone: 0.03,
  curl: 0.25,
  curlSize: 0.8,
  detail: 0.6,
  bias: { angle: 70, amount: 0.4, x: 0.5, y: 0.5 },
  bristles: { amount: 0.35, density: 40, stretch: 10, softness: 0.8 },
  relief: { texture: 0.15, size: 0.006, paint: 0.1, light: -120 },
  seed: 3,
  grain: 0.02,
})
