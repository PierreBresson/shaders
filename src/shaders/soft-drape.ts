import type { Gradient, GradientStop, ParamDef, RGB, ShaderDef } from '../types'
import { hex } from './light-bands'

// Soft Drape — big out-of-focus folds of cloth, like a macro shot of a draped sheet.
// Up to three overlapping domes (soft-edged ellipses) are stacked back to front over a
// background gradient. Each dome is coloured from its rim to its core by its own gradient,
// can carry faint fold ridges following its outline and casts a soft shadow just outside
// its edge. Low-frequency noise bends everything, and heavy grain finishes it.

export const LAYER_COUNT = 3
const STOPS = 4

const wgsl = /* wgsl */ `diagnostic(off,derivative_uniformity);

struct Layer {
  a : vec4f,               // centre x, y, radius x, y (short-side units)
  b : vec4f,               // rotation (rad), edge softness, ridges, ridge count
  c : vec4f,               // opacity, shadow, shadow width, stop count
  col : array<vec4f, 4>,   // rim → core colours rgb, position
};

struct U {
  res    : vec4f,  // width, height, grain, grain size (px)
  bgA    : vec4f,  // background top rgb, warp
  bgB    : vec4f,  // background bottom rgb, seed
  layers : array<Layer, 3>,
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

fn layerRamp(L : Layer, t : f32) -> vec3f {
  let n = i32(L.c.w);
  var c = L.col[0].rgb;
  for (var i = 1; i < 4; i = i + 1) {
    if (i < n) {
      let w = clamp((t - L.col[i - 1].w) / max(L.col[i].w - L.col[i - 1].w, 0.0001), 0.0, 1.0);
      c = mix(c, L.col[i].rgb, smoothstep(0.0, 1.0, w));
    }
  }
  return c;
}

@fragment
fn fs_main(in : VOut) -> @location(0) vec4f {
  let s = max(min(u.res.x, u.res.y), 1.0);
  let size = u.res.xy / s;
  let p0 = in.position.xy / s;   // short side = 1, origin top-left, y down

  // Gentle low-frequency bending so the folds don't look like perfect ellipses.
  let seed = u.bgB.w;
  let wp = p0 * 1.3 + vec2f(seed * 2.3, seed * 1.1);
  let p = p0 + (vec2f(vnoise(wp), vnoise(wp + vec2f(31.7, 12.9))) - 0.5) * u.bgA.w * 0.25;

  var col = mix(u.bgA.rgb, u.bgB.rgb, smoothstep(0.0, 1.0, p.y / size.y));

  for (var i = 0; i < 3; i = i + 1) {
    let L = u.layers[i];
    let opacity = L.c.x;
    if (opacity <= 0.0) { continue; }

    let d = p - L.a.xy;
    let cr = cos(L.b.x);
    let sr = sin(L.b.x);
    let q = vec2f(cr * d.x + sr * d.y, -sr * d.x + cr * d.y) / max(L.a.zw, vec2f(0.01));
    let e = length(q);                       // 0 at the centre, 1 on the edge
    let scale = min(L.a.z, L.a.w);
    let dist = (e - 1.0) * scale;            // ≈ distance outside the edge
    let soft = max(L.b.y, 0.001);

    // Soft shadow on whatever lies just outside the edge.
    let sh = L.c.y * exp(-max(dist, 0.0) / max(L.c.z, 0.001)) * smoothstep(-soft, soft, dist);
    col = col * (1.0 - clamp(sh, 0.0, 1.0) * opacity);

    // The dome itself: rim → core gradient with faint ridges following its outline.
    let depth = clamp(1.0 - e, 0.0, 1.0);
    var lc = layerRamp(L, depth);
    let ridge = sin(depth * L.b.w * 6.2831853 + seed);
    lc = lc * (1.0 + L.b.z * 0.25 * ridge);
    let a = (1.0 - smoothstep(-soft, soft, dist)) * opacity;
    col = mix(col, lc, a);
  }

  // Heavy film grain: per-pixel speckle plus small clumps.
  let gp = in.position.xy / max(u.res.w, 0.5);
  let g = (hash(floor(gp) + seed) - 0.5) * 0.8 + (vnoise(gp * 0.7 + 5.3) - 0.5) * 0.8;
  let dither = (hash(in.position.xy + 7.0) - 0.5) / 255.0;
  col = clamp(col + g * u.res.z + dither, vec3f(0.0), vec3f(1.0));

  return vec4f(col, 1.0);
}
`

export type DomeSpec = {
  /** Centre, 0..1 across the frame (0,0 = top-left); may sit outside the frame. */
  x: number
  y: number
  /** Radii in units of the frame's short side. */
  rx: number
  ry: number
  /** Degrees. */
  rotation?: number
  softness: number
  /** Rim (0) → core (1) colours, up to 4 stops. */
  colors: [number, string][]
  ridges?: number
  ridgeCount?: number
  shadow?: number
  shadowWidth?: number
  opacity?: number
}

export type SoftDrapeSpec = {
  id: string
  name: string
  description: string
  version?: number
  background: { top: string; bottom: string }
  layers: DomeSpec[] // back to front, up to LAYER_COUNT; missing layers start switched off
  warp: number
  seed: number
  grain: number
  grainSize: number
}

const OFF: DomeSpec = { x: 0.5, y: 0.5, rx: 0.3, ry: 0.3, softness: 0.05, opacity: 0, colors: [[0, '#808080'], [1, '#404040']] }

const gradient = (colors: [number, string][]): Gradient => ({
  stops: colors.map(([position, color]) => ({ position, color: hex(color) })),
})

export function softDrape(spec: SoftDrapeSpec): ShaderDef {
  const num = (group: string, label: string, defaultValue: number, min: number, max: number, step: number, unit?: string): ParamDef =>
    ({ type: 'number', group, label, defaultValue, min, max, step, unit })

  const params: Record<string, ParamDef> = {
    bgTop: { type: 'color', group: 'Background', label: 'Top', defaultValue: hex(spec.background.top) },
    bgBottom: { type: 'color', group: 'Background', label: 'Bottom', defaultValue: hex(spec.background.bottom) },
  }
  const fallbacks: Gradient[] = []
  for (let i = 0; i < LAYER_COUNT; i++) {
    const l = spec.layers[i] ?? OFF
    const group = `Fold ${i + 1}${i === 0 ? ' (back)' : ''}`
    const k = (name: string) => `fold${i + 1}${name}`
    fallbacks.push(gradient(l.colors))
    Object.assign(params, {
      [k('Colors')]: { type: 'gradient', group, label: 'Rim → core', defaultValue: gradient(l.colors), maxStops: STOPS },
      [k('Opacity')]: num(group, 'Opacity (0 = off)', l.opacity ?? 1, 0, 1, 0.01),
      [k('X')]: num(group, 'Centre X', l.x, -1, 2, 0.005),
      [k('Y')]: num(group, 'Centre Y', l.y, -1, 2, 0.005),
      [k('Rx')]: num(group, 'Width', l.rx, 0.05, 2, 0.005),
      [k('Ry')]: num(group, 'Height', l.ry, 0.05, 2, 0.005),
      [k('Rotation')]: num(group, 'Rotation', l.rotation ?? 0, -180, 180, 1, '°'),
      [k('Softness')]: num(group, 'Edge blur', l.softness, 0.001, 0.4, 0.001),
      [k('Ridges')]: num(group, 'Fold ridges', l.ridges ?? 0, 0, 1, 0.01),
      [k('RidgeCount')]: num(group, 'Ridge count', l.ridgeCount ?? 4, 0.5, 20, 0.1),
      [k('Shadow')]: num(group, 'Shadow', l.shadow ?? 0, 0, 1, 0.01),
      [k('ShadowWidth')]: num(group, 'Shadow width', l.shadowWidth ?? 0.08, 0.005, 0.5, 0.005),
    })
  }
  Object.assign(params, {
    warp: num('Finish', 'Waviness', spec.warp, 0, 1, 0.01),
    seed: num('Finish', 'Variation', spec.seed, 0, 20, 0.01),
    grain: num('Finish', 'Grain', spec.grain, 0, 0.25, 0.001),
    grainSize: num('Finish', 'Grain size', spec.grainSize, 0.5, 5, 0.1, 'px'),
  })

  const layerFloats = (3 + STOPS) * 4
  const floats = 3 * 4 + LAYER_COUNT * layerFloats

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
        ...c('bgTop'), n('warp'),
        ...c('bgBottom'), n('seed'),
      ])
      for (let i = 0; i < LAYER_COUNT; i++) {
        const k = (name: string) => `fold${i + 1}${name}`
        const g = p[k('Colors')] as Gradient | undefined
        const given: GradientStop[] = g && g.stops && g.stops.length >= 2 ? g.stops : fallbacks[i].stops
        const stops = [...given].sort((a, b) => a.position - b.position).slice(0, STOPS)
        const o = 12 + i * layerFloats
        data.set([
          n(k('X')) * fw, n(k('Y')) * fh, n(k('Rx')), n(k('Ry')),
          (n(k('Rotation')) * Math.PI) / 180, n(k('Softness')), n(k('Ridges')), n(k('RidgeCount')),
          n(k('Opacity')), n(k('Shadow')), n(k('ShadowWidth')), stops.length,
        ], o)
        for (let j = 0; j < STOPS; j++) {
          const st = stops[Math.min(j, stops.length - 1)]
          data.set([st.color.r, st.color.g, st.color.b, j < stops.length ? st.position : 1], o + 12 + j * 4)
        }
      }
      return data
    },
  }
}

/** Blurred olive-green cloth folding over itself, lit along its rim, on pale green. */
export const mossDrape = softDrape({
  id: 'moss-drape',
  name: 'Moss Drape',
  description: 'Out-of-focus olive cloth folding over a darker fold, lit along its edge, heavily grained.',
  background: { top: '#c6dc9b', bottom: '#b9d08e' },
  layers: [
    // dark green fold arching behind, its rim darkest
    { x: 0.46, y: 1.0, rx: 0.63, ry: 1.15, softness: 0.05, colors: [[0, '#1f3216'], [0.1, '#2c3d18'], [0.35, '#3c4919'], [1, '#3c4919']], shadow: 0.25, shadowWidth: 0.06 },
    // olive cloth in front: yellow-lit rim, darker body, lighter low down
    {
      x: 0.35, y: 1.3, rx: 0.75, ry: 1.1, softness: 0.025,
      colors: [[0, '#7a7322'], [0.08, '#4f581b'], [0.35, '#3c4818'], [0.8, '#62691f']],
      ridges: 0.3, ridgeCount: 3.5, shadow: 0.35, shadowWidth: 0.05,
    },
  ],
  warp: 0.35,
  seed: 2,
  grain: 0.07,
  grainSize: 1.3,
})
