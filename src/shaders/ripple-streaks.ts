import type { Gradient, GradientStop, ParamDef, RGB, ShaderDef } from '../types'
import { hex } from './light-bands'

// Ripple Streaks — painterly streaks of colour running diagonally across the frame, their
// edges crinkled as if seen through rippled glass. Long stretched noise picks each streak's
// shade from a palette; a fine displacement field crinkles the edges; a broad glow lifts
// one region; a second noise field swaps some streaks to an accent colour.

const wgsl = /* wgsl */ `diagnostic(off,derivative_uniformity);

struct U {
  res   : vec4f,  // width, height, grain, seed
  flow  : vec4f,  // angle (rad), density, stretch, contrast
  rip   : vec4f,  // crinkle, crinkle size, tone, crispness
  glow  : vec4f,  // glow x, y (short-side units), length, width
  glow2 : vec4f,  // glow strength, stop count, unused x2
  tint  : vec4f,  // accent rgb, accent amount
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

fn stopPos(i : i32) -> f32 {
  let v = u.pos[i / 4];
  let k = i % 4;
  if (k == 0) { return v.x; }
  if (k == 1) { return v.y; }
  if (k == 2) { return v.z; }
  return v.w;
}

fn ramp(t : f32) -> vec3f {
  let n = i32(u.glow2.y);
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

@fragment
fn fs_main(in : VOut) -> @location(0) vec4f {
  let s = max(min(u.res.x, u.res.y), 1.0);
  let p = in.position.xy / s;   // short side = 1, origin top-left, y down
  let seed = u.res.w;

  // Rippled glass: a fine two-octave displacement crinkles every edge.
  let cs = 1.0 / max(u.rip.y, 0.0005);
  let rp = p * cs + seed * 13.1;
  let rip = vec2f(
    vnoise(rp) + 0.5 * vnoise(rp * 2.1 + 4.7),
    vnoise(rp + vec2f(19.3, 7.1)) + 0.5 * vnoise(rp * 2.1 + 11.9)) / 1.5 - 0.5;
  let pr = p + rip * u.rip.x * 0.05;

  // Streak frame: x along the streaks, y across them.
  let ca = cos(u.flow.x);
  let sa = sin(u.flow.x);
  let along = ca * pr.x + sa * pr.y;
  let across = -sa * pr.x + ca * pr.y;

  let dens = u.flow.y;
  let sp = vec2f(along * dens / max(u.flow.z, 0.1), across * dens) + vec2f(seed * 3.7, seed * 1.9);
  var v = fbm(sp);
  // Crispness pulls neighbouring shades apart into distinct streaks.
  let crisp = u.rip.w;
  let fine = fbm(sp * vec2f(1.0, 2.7) + 17.0);
  v = mix(v, v + (fine - 0.5) * 0.6, crisp);

  // Broad glow, elongated along the streaks.
  let gd = p - u.glow.xy;
  let ga = (ca * gd.x + sa * gd.y) / max(u.glow.z, 0.01);
  let gc = (-sa * gd.x + ca * gd.y) / max(u.glow.w, 0.01);
  let glow = u.glow2.x * exp(-(ga * ga + gc * gc));

  let t = clamp((v - 0.5) * u.flow.w + 0.5 + u.rip.z + glow, 0.0, 1.0);
  var col = ramp(t);

  // Accent streaks (e.g. sage among the greens), keeping the streak's lightness.
  let w = fbm(sp * vec2f(0.8, 1.3) + vec2f(41.0, 9.0));
  let accent = smoothstep(0.58, 0.72, w) * u.tint.w;
  let lum = dot(col, vec3f(0.299, 0.587, 0.114));
  let tl = dot(u.tint.rgb, vec3f(0.299, 0.587, 0.114));
  col = mix(col, u.tint.rgb * (lum / max(tl, 0.01)), accent);

  // Fine grain and dither.
  let g = hash(floor(in.position.xy) + seed) - 0.5;
  col = clamp(col + g * u.res.z + (hash(in.position.xy + 7.0) - 0.5) / 255.0, vec3f(0.0), vec3f(1.0));

  return vec4f(col, 1.0);
}
`

export type RippleStreaksSpec = {
  id: string
  name: string
  description: string
  version?: number
  /** Dark → light, positions 0..1. */
  palette: [number, string][]
  /** Degrees, 0 = left→right, positive tilts down to the right. */
  angle: number
  density: number
  stretch: number
  contrast: number
  crispness: number
  tone: number
  crinkle: number
  /** Size of the ripples, in units of the short side. */
  crinkleSize: number
  /** Position 0..1 across the frame; length and width in units of the short side. */
  glow: { x: number; y: number; length: number; width: number; strength: number }
  accent: { color: string; amount: number }
  seed: number
  grain: number
}

export function rippleStreaks(spec: RippleStreaksSpec): ShaderDef {
  const fallback: Gradient = {
    stops: spec.palette.map(([position, color]) => ({ position, color: hex(color) })),
  }
  const num = (group: string, label: string, defaultValue: number, min: number, max: number, step: number, unit?: string): ParamDef =>
    ({ type: 'number', group, label, defaultValue, min, max, step, unit })

  const params: Record<string, ParamDef> = {
    palette: { type: 'gradient', group: 'Colour', label: 'Dark → light', defaultValue: fallback, maxStops: 8 },
    contrast: num('Colour', 'Contrast', spec.contrast, 0, 4, 0.01),
    tone: num('Colour', 'Brightness', spec.tone, -0.5, 0.5, 0.01),
    accent: { type: 'color', group: 'Colour', label: 'Accent streaks', defaultValue: hex(spec.accent.color) },
    accentAmount: num('Colour', 'Accent amount', spec.accent.amount, 0, 1, 0.01),

    angle: num('Streaks', 'Angle', spec.angle, -180, 180, 1, '°'),
    density: num('Streaks', 'Density', spec.density, 1, 40, 0.1),
    stretch: num('Streaks', 'Stretch', spec.stretch, 1, 30, 0.1),
    crispness: num('Streaks', 'Crispness', spec.crispness, 0, 1, 0.01),
    crinkle: num('Streaks', 'Crinkle', spec.crinkle, 0, 1, 0.01),
    crinkleSize: num('Streaks', 'Crinkle size', spec.crinkleSize, 0.002, 0.08, 0.001),

    glowX: num('Glow', 'Position X', spec.glow.x, -0.5, 1.5, 0.005),
    glowY: num('Glow', 'Position Y', spec.glow.y, -0.5, 1.5, 0.005),
    glowLength: num('Glow', 'Length', spec.glow.length, 0.05, 3, 0.01),
    glowWidth: num('Glow', 'Width', spec.glow.width, 0.05, 2, 0.01),
    glowStrength: num('Glow', 'Strength', spec.glow.strength, -1, 1, 0.01),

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
    // 6 vec4 + 2 vec4 positions + 8 vec4 colours = 16 * 16 bytes
    uniformBytes: 16 * 16,
    params,
    seedParam: 'seed',

    pack(p, width, height) {
      const n = (k: string) => Number(p[k])
      const accent = p.accent as RGB
      const palette = p.palette as Gradient | undefined
      const given: GradientStop[] =
        palette && palette.stops && palette.stops.length >= 2 ? palette.stops : fallback.stops
      const stops = [...given].sort((a, b) => a.position - b.position).slice(0, 8)
      const s = Math.min(width, height)

      const data = new Float32Array(16 * 4)
      data.set([
        width, height, n('grain'), n('seed'),
        (n('angle') * Math.PI) / 180, n('density'), n('stretch'), n('contrast'),
        n('crinkle'), n('crinkleSize'), n('tone'), n('crispness'),
        (n('glowX') * width) / s, (n('glowY') * height) / s, n('glowLength'), n('glowWidth'),
        n('glowStrength'), stops.length, 0, 0,
        accent.r, accent.g, accent.b, n('accentAmount'),
      ])
      for (let i = 0; i < 8; i++) {
        const st = stops[Math.min(i, stops.length - 1)]
        data[24 + i] = i < stops.length ? st.position : 1
        data.set([st.color.r, st.color.g, st.color.b, 1], 32 + i * 4)
      }
      return data
    },
  }
}

/** Forest, moss and khaki streaks running diagonally, crinkled like rippled glass. */
export const fernRipple = rippleStreaks({
  id: 'fern-ripple',
  name: 'Fern Ripple',
  description: 'Diagonal streaks of forest, moss and khaki green with crinkled, rippled-glass edges.',
  palette: [
    [0, '#0d1d12'],
    [0.2, '#183015'],
    [0.38, '#2a481c'],
    [0.55, '#486524'],
    [0.7, '#727d36'],
    [0.85, '#969a5e'],
    [1, '#b8bd9f'],
  ],
  angle: 33,
  density: 13,
  stretch: 6,
  contrast: 1.9,
  crispness: 0.7,
  tone: -0.22,
  crinkle: 0.45,
  crinkleSize: 0.008,
  glow: { x: 0.3, y: 0.5, length: 0.8, width: 0.35, strength: 0.25 },
  accent: { color: '#7f9a8a', amount: 0.55 },
  seed: 4,
  grain: 0.02,
})
