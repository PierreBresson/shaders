import type { Gradient, GradientStop, ParamDef, RGB, ShaderDef } from '../types'
import { hex } from './light-bands'

// Grain Glow — a soft gradient glow on paper, finished with heavy grain. The palette runs
// out from a focal point, radially (an off-frame sun of colour) or linearly (a prism-like
// sweep), with low-frequency noise keeping it organic. The glow can be confined to a
// soft-edged blob on a plain background, whose colour can be smeared sideways in ragged
// bands like a dragged print or a scanner glitch.
// Shared engine: each preset at the bottom is the same shader with its own defaults.

const wgsl = /* wgsl */ `diagnostic(off,derivative_uniformity);

struct U {
  res   : vec4f,  // width, height, grain, grain size (px)
  bg    : vec4f,  // background rgb, seed
  blob  : vec4f,  // centre x, y, radius x, y (short-side units)
  blob2 : vec4f,  // edge softness, blob amount, rotation (rad), warp
  ramp  : vec4f,  // focal x, y, scale x, y (short-side units)
  ramp2 : vec4f,  // linear direction (rad), linear mix, stop count, warp size
  smear : vec4f,  // amount, length, direction (rad), band density
  pos   : array<vec4f, 2>,
  col   : array<vec4f, 8>,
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

fn vnoise1(x : f32) -> f32 {
  let i = floor(x);
  let f = fract(x);
  return mix(hash(vec2f(i, 3.7)), hash(vec2f(i + 1.0, 3.7)), f * f * (3.0 - 2.0 * f));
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
  let n = i32(u.ramp2.z);
  var c = u.col[0].rgb;
  for (var i = 1; i < 8; i = i + 1) {
    if (i < n) {
      let p0 = stopPos(i - 1);
      let p1 = stopPos(i);
      let w = clamp((t - p0) / max(p1 - p0, 0.0001), 0.0, 1.0);
      c = mix(c, u.col[i].rgb, smoothstep(0.0, 1.0, w));
    }
  }
  return c;
}

// Glow colour (rgb) and blob coverage (a) at p.
fn glow(p0 : vec2f) -> vec4f {
  let seed = u.bg.w;
  let ws = 1.0 / max(u.ramp2.w, 0.01);
  let wq = p0 * ws + vec2f(seed * 2.3, seed * 1.7);
  let p = p0 + (vec2f(vnoise(wq) + 0.5 * vnoise(wq * 2.1 + 5.0),
                       vnoise(wq + vec2f(9.1, 3.3)) + 0.5 * vnoise(wq * 2.1 + 13.0)) / 1.5 - 0.5) * u.blob2.w;

  // Palette coordinate: radial distance from the focal point, or a linear sweep through it.
  let d = (p - u.ramp.xy) / max(u.ramp.zw, vec2f(0.01));
  let radial = length(d);
  let dir = vec2f(cos(u.ramp2.x), sin(u.ramp2.x));
  let linear = dot(p - u.ramp.xy, dir) / max(u.ramp.z, 0.01);
  let t = mix(radial, linear, u.ramp2.y);

  // Blob: a soft ellipse.
  let c = cos(u.blob2.z);
  let s = sin(u.blob2.z);
  let q = p - u.blob.xy;
  let r = vec2f(c * q.x + s * q.y, -s * q.x + c * q.y) / max(u.blob.zw, vec2f(0.01));
  let e = length(r);
  let soft = max(u.blob2.x, 0.001);
  let m = 1.0 - smoothstep(1.0 - soft, 1.0 + soft, e);

  return vec4f(ramp(t), mix(1.0, m, u.blob2.y));
}

@fragment
fn fs_main(in : VOut) -> @location(0) vec4f {
  let s = max(min(u.res.x, u.res.y), 1.0);
  let p = in.position.xy / s;   // short side = 1, origin top-left, y down
  let seed = u.bg.w;

  var g = glow(p);
  var col = mix(u.bg.rgb, g.rgb, g.a);

  // Smear: in ragged bands across the drag direction, colour is dragged in from upstream.
  if (u.smear.x > 0.0) {
    let sd = vec2f(cos(u.smear.z), sin(u.smear.z));
    let across = -sd.y * p.x + sd.x * p.y;
    let b = across * u.smear.w + seed * 5.1;
    let band = vnoise1(b) * 0.6 + vnoise1(b * 3.7 + 11.0) * 0.4;
    let len = u.smear.y * pow(band, 3.0) * 2.5;
    var acc = vec3f(0.0);
    var wsum = 0.0;
    var cover = 0.0;
    for (var k = 1; k <= 12; k = k + 1) {
      let f = f32(k) / 12.0;
      let gk = glow(p - sd * len * f);
      let wk = gk.a * (1.0 - f * 0.7);
      acc = acc + gk.rgb * wk;
      wsum = wsum + wk;
      cover = max(cover, gk.a * (1.0 - f));
    }
    let dragged = acc / max(wsum, 0.0001);
    let extra = clamp(cover - g.a, 0.0, 1.0) * u.smear.x;
    col = mix(col, dragged, extra);
  }

  // Grain (in blocks of grain-size pixels) and dither.
  let cell = floor(in.position.xy / max(u.res.w, 1.0));
  let gr = hash(cell + seed) + hash(cell * 1.37 + 19.0 + seed) - 1.0;
  col = clamp(col + gr * u.res.z + (hash(in.position.xy + 7.0) - 0.5) / 255.0, vec3f(0.0), vec3f(1.0));
  return vec4f(col, 1.0);
}
`

export type GrainGlowSpec = {
  id: string
  name: string
  description: string
  version?: number
  /** Positions 0..1 from the focal point outwards (or along the sweep). */
  palette: [number, string][]
  background: string
  /** Focal point 0..1 across the frame; scale in units of the short side. */
  focal: { x: number; y: number; scaleX: number; scaleY: number }
  /** 0 = radial, 1 = linear sweep in this direction (degrees). */
  linear: { mix: number; angle: number }
  /** Blob: amount 0 = glow fills the frame. Centre 0..1, radii in short-side units. */
  blob: { amount: number; x: number; y: number; rx: number; ry: number; softness: number; rotation: number }
  warp: number
  warpSize: number
  smear: { amount: number; length: number; angle: number; bands: number }
  seed: number
  grain: number
  grainSize: number
}

export function grainGlow(spec: GrainGlowSpec): ShaderDef {
  const fallback: Gradient = {
    stops: spec.palette.map(([position, color]) => ({ position, color: hex(color) })),
  }
  const num = (group: string, label: string, defaultValue: number, min: number, max: number, step: number, unit?: string): ParamDef =>
    ({ type: 'number', group, label, defaultValue, min, max, step, unit })

  const params: Record<string, ParamDef> = {
    palette: { type: 'gradient', group: 'Colour', label: 'Glow colours', defaultValue: fallback, maxStops: 8 },
    background: { type: 'color', group: 'Colour', label: 'Background', defaultValue: hex(spec.background) },

    focalX: num('Glow', 'Centre X', spec.focal.x, -0.5, 1.5, 0.005),
    focalY: num('Glow', 'Centre Y', spec.focal.y, -0.5, 1.5, 0.005),
    scaleX: num('Glow', 'Spread X', spec.focal.scaleX, 0.05, 4, 0.01),
    scaleY: num('Glow', 'Spread Y', spec.focal.scaleY, 0.05, 4, 0.01),
    linearMix: num('Glow', 'Radial → linear', spec.linear.mix, 0, 1, 0.01),
    linearAngle: num('Glow', 'Linear direction', spec.linear.angle, -180, 180, 1, '°'),
    warp: num('Glow', 'Waviness', spec.warp, 0, 1, 0.01),
    warpSize: num('Glow', 'Wave size', spec.warpSize, 0.05, 2, 0.01),

    blob: num('Blob', 'Amount', spec.blob.amount, 0, 1, 0.01),
    blobX: num('Blob', 'Centre X', spec.blob.x, -0.5, 1.5, 0.005),
    blobY: num('Blob', 'Centre Y', spec.blob.y, -0.5, 1.5, 0.005),
    blobRx: num('Blob', 'Width', spec.blob.rx, 0.05, 2, 0.005),
    blobRy: num('Blob', 'Height', spec.blob.ry, 0.05, 2, 0.005),
    blobSoftness: num('Blob', 'Edge blur', spec.blob.softness, 0.001, 1, 0.001),
    blobRotation: num('Blob', 'Rotation', spec.blob.rotation, -180, 180, 1, '°'),

    smear: num('Smear', 'Amount', spec.smear.amount, 0, 1, 0.01),
    smearLength: num('Smear', 'Length', spec.smear.length, 0, 1, 0.005),
    smearAngle: num('Smear', 'Direction', spec.smear.angle, -180, 180, 1, '°'),
    smearBands: num('Smear', 'Bands', spec.smear.bands, 2, 120, 0.5),

    grain: num('Finish', 'Grain', spec.grain, 0, 0.3, 0.001),
    grainSize: num('Finish', 'Grain size', spec.grainSize, 1, 6, 0.1, 'px'),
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
      const bg = p.background as RGB
      const palette = p.palette as Gradient | undefined
      const given: GradientStop[] =
        palette && palette.stops && palette.stops.length >= 2 ? palette.stops : fallback.stops
      const stops = [...given].sort((a, b) => a.position - b.position).slice(0, 8)
      const s = Math.min(width, height)
      const fw = width / s
      const fh = height / s

      const data = new Float32Array(17 * 4)
      data.set([
        width, height, n('grain'), n('grainSize'),
        bg.r, bg.g, bg.b, n('seed'),
        n('blobX') * fw, n('blobY') * fh, n('blobRx'), n('blobRy'),
        n('blobSoftness'), n('blob'), rad('blobRotation'), n('warp'),
        n('focalX') * fw, n('focalY') * fh, n('scaleX'), n('scaleY'),
        rad('linearAngle'), n('linearMix'), stops.length, n('warpSize'),
        n('smear'), n('smearLength'), rad('smearAngle'), n('smearBands'),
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

/** A prism-coloured orb on grainy paper, its left edge smeared sideways. */
export const prismOrb = grainGlow({
  id: 'prism-orb',
  name: 'Prism Orb',
  description: 'A soft orb sweeping yellow, red and magenta through deep indigo into cyan, smeared sideways on grainy paper.',
  background: '#eeeeec',
  // cyan at the right rim, through blue and a deep indigo crescent, to magenta, red and yellow at the left
  palette: [
    [0, '#9af2ee'],
    [0.14, '#3ee0e8'],
    [0.3, '#3a7af0'],
    [0.5, '#3a28e8'],
    [0.68, '#2a1478'],
    [0.8, '#e02aa0'],
    [0.9, '#f2342a'],
    [1, '#f2d43a'],
  ],
  // half radial from a point off the right edge, so the colour bands curve with the orb's rim
  focal: { x: 1.08, y: 0.48, scaleX: 1.1, scaleY: 1.1 },
  linear: { mix: 0.5, angle: 180 },
  blob: { amount: 1, x: 0.46, y: 0.47, rx: 0.56, ry: 0.48, softness: 0.15, rotation: 0 },
  warp: 0.12,
  warpSize: 0.5,
  smear: { amount: 1, length: 0.35, angle: 180, bands: 26 },
  seed: 1,
  grain: 0.06,
  grainSize: 2,
})

/** Pale yellow haze warming to orange and red at the right edge. */
export const solarHaze = grainGlow({
  id: 'solar-haze',
  name: 'Solar Haze',
  description: 'A soft haze of pale lemon warming into orange and a deep red glow at one edge.',
  background: '#ecebe2',
  palette: [
    [0, '#b01c1e'],
    [0.14, '#e2581e'],
    [0.3, '#eba020'],
    [0.5, '#e8d660'],
    [0.75, '#e6e89a'],
    [1, '#ecebe2'],
  ],
  focal: { x: 1.04, y: 0.53, scaleX: 1.0, scaleY: 1.5 },
  linear: { mix: 0, angle: 0 },
  blob: { amount: 0, x: 0.5, y: 0.5, rx: 0.6, ry: 0.6, softness: 0.2, rotation: 0 },
  warp: 0.12,
  warpSize: 0.6,
  smear: { amount: 0, length: 0.2, angle: 180, bands: 30 },
  seed: 2,
  grain: 0.012,
  grainSize: 1,
})

/** Deep indigo night lifting to lavender in one corner, under heavy grain. */
export const violetDusk = grainGlow({
  id: 'violet-dusk',
  name: 'Violet Dusk',
  description: 'Deep indigo fading up into soft lavender light from one corner, under heavy grain.',
  background: '#1c1636',
  palette: [
    [0, '#a28cf4'],
    [0.25, '#7a62d8'],
    [0.5, '#4a3aa0'],
    [0.75, '#2c2466'],
    [1, '#1c1636'],
  ],
  focal: { x: 1.05, y: 1.05, scaleX: 1.3, scaleY: 1.3 },
  linear: { mix: 0, angle: 0 },
  blob: { amount: 0, x: 0.5, y: 0.5, rx: 0.6, ry: 0.6, softness: 0.2, rotation: 0 },
  warp: 0.05,
  warpSize: 0.8,
  smear: { amount: 0, length: 0.2, angle: 180, bands: 30 },
  seed: 4,
  grain: 0.11,
  grainSize: 1,
})

/** Golden light at the top sinking through a dark umber band into pale sand. */
export const amberDusk = grainGlow({
  id: 'amber-dusk',
  name: 'Amber Dusk',
  description: 'Golden amber light from one corner sinking through a deep umber band into pale sand.',
  background: '#dcc89c',
  // rings around a glow far off the top-right corner, so the bands only gently curve
  palette: [
    [0.34, '#efc460'],
    [0.48, '#e0a246'],
    [0.6, '#8e4c24'],
    [0.7, '#36281e'],
    [0.77, '#4a4232'],
    [0.85, '#857a58'],
    [0.93, '#bfad82'],
    [1, '#dcc89e'],
  ],
  focal: { x: 1.2, y: -0.6, scaleX: 3.67, scaleY: 3.67 },
  linear: { mix: 0, angle: 90 },
  blob: { amount: 0, x: 0.5, y: 0.5, rx: 0.6, ry: 0.6, softness: 0.2, rotation: 0 },
  warp: 0.08,
  warpSize: 0.9,
  smear: { amount: 0, length: 0.2, angle: 180, bands: 30 },
  seed: 3,
  grain: 0.01,
  grainSize: 1,
})
