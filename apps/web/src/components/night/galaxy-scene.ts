import art from "./squid/squid.webp";
import legRows from "./squid/rig.json";
import { mountSpace, NOISE, type Scene } from "./space";

/// Behind Swap and Bridge: two or three big squids floating in a galaxy.
///
/// squid/squid.webp (scripts/paint-squid.mjs) holds the NFT's own head and
/// body with its three legs made longer, and two straight arms. Here every leg
/// and arm is a ribbon bent along its length each frame, so the outline and
/// suckers bend with it. All sizes below are in the picture's pixels ("art").

const ART_W = 2010;
const ART_H = 3000;
const BODY = { w: 1330, h: 1120 }; // the legs hang from its lower edge
const ARM = { x: [1330, 1670], w: 340, len: 1960 };
const HEAD = { x: 640, y: 560, w: 1245 };

// ── movement ────────────────────────────────────────────────────────

type Leg = { x: number; y: number; l: number; r: number; dx: number; dy: number }[];
const LEGS: Leg[] = legRows.map((rows) =>
  rows.map(([y, xl, xr], i) => {
    const x = (xl + xr) / 2;
    const [ny, nl, nr] = rows[Math.min(i + 1, rows.length - 1)];
    return { x, y, l: xl - x, r: xr - x, dx: (nl + nr) / 2 - x, dy: ny - y };
  }),
);

/// An arm behind the body. Angles are from straight down, positive to the
/// right. `turn` is how far it has turned by its middle, `curl` its tip.
type Arm = { x: number; y: number; size: number; angle: number; turn: number; curl: number; art: 0 | 1; flip: 1 | -1; phase: number };
const ARMS: Arm[] = [
  { x: 560, y: 1150, size: 0.86, angle: -0.95, turn: -1.5, curl: -2.6, art: 0, flip: -1, phase: 0.4 },
  { x: 1000, y: 1150, size: 0.8, angle: 0.9, turn: 1.25, curl: 3.0, art: 1, flip: 1, phase: 2.1 },
  { x: 600, y: 1300, size: 0.7, angle: -0.62, turn: -0.75, curl: 2.5, art: 1, flip: 1, phase: 3.6 },
  { x: 960, y: 1320, size: 0.74, angle: 0.55, turn: 0.95, curl: -2.7, art: 0, flip: -1, phase: 5.2 },
];
const ARM_ROWS = 56;
const armHalf = (s: number) => 124 * Math.pow(1 - Math.pow(s, 1.15), 0.85) + 4;

/// Where a squid floats: its head's centre and width in CSS pixels.
type Place = { x: number; y: number; head: number; flip: boolean; phase: number; dim: number };

function places(w: number, h: number): Place[] {
  if (w < 760)
    return [
      // The upper one shows its face beside the coin; the big one behind the
      // box reaches out with its arms, above the menu.
      { x: w * 0.85, y: h * 0.135, head: Math.min(w * 0.36, 180), flip: true, phase: 4.1, dim: 0.78 },
      { x: w * 0.42, y: h * 0.61, head: Math.min(w * 0.62, 300), flip: false, phase: 0, dim: 0.95 },
    ];
  // The free space on each side of the 480 px column.
  const side = Math.max((w - 480) / 2, 150);
  const big = Math.min(side * 0.56, h * 0.35, 400);
  const list: Place[] = [
    { x: side * 0.47, y: h * 0.3, head: big, flip: false, phase: 0, dim: 1 },
    { x: w - side * 0.42, y: h * 0.39, head: big * 0.84, flip: true, phase: 2.4, dim: 0.95 },
  ];
  if (w >= 1200) list.unshift({ x: w - side * 0.86, y: h * 0.17, head: big * 0.36, flip: false, phase: 4.4, dim: 0.5 });
  return list;
}

const FLOATS = 5; // x, y, art x, art y, dim
const ROWS = LEGS.reduce((n, l) => n + l.length, 0) + ARMS.length * ARM_ROWS;
const GRID = 10;
const MAX_VERTS = 3 * ((ROWS + 14) * 2 + GRID * (GRID + 2) * 2);

/// Fills `out` with one triangle strip per squid and returns the vertex count.
function buildSquid(out: Float32Array, start: number, p: Place, t: number): number {
  let n = start;
  let first = true;
  let lx = 0, ly = 0, lu = 0, lv = 0;
  const k = p.head / HEAD.w;
  const ph = p.phase;
  // The whole squid drifts, tilts and breathes.
  const ox = p.x + Math.sin(t * 0.21 + ph) * 16 * (0.4 + k) + Math.sin(t * 0.13 + ph * 2) * 8;
  const oy = p.y + Math.sin(t * 0.34 + ph * 1.7) * 20 * (0.5 + k);
  const tilt = Math.sin(t * 0.23 + ph + 0.8) * 0.075;
  const c = Math.cos(tilt) * k;
  const s = Math.sin(tilt) * k;
  const fx = p.flip ? -1 : 1;
  const breath = Math.sin(t * 0.7 + ph) * 0.014;
  const raw = (x: number, y: number, u: number, v: number) => {
    const o = n++ * FLOATS;
    out[o] = x;
    out[o + 1] = y;
    out[o + 2] = u;
    out[o + 3] = v;
    out[o + 4] = p.dim;
  };
  // `join` starts a new ribbon: repeated points make triangles with no area.
  const put = (x: number, y: number, u: number, v: number, join = false) => {
    const b = y < BODY.h ? breath * (1 - Math.pow(Math.max(y, 0) / BODY.h, 3)) : 0;
    const ax = (x - HEAD.x) * (1 + b) * fx;
    const ay = (y - HEAD.y) * (1 - b);
    const px = ox + ax * c - ay * s;
    const py = oy + ax * s + ay * c;
    if (join && !first) {
      raw(lx, ly, lu, lv);
      raw(px, py, u, v);
    }
    first = false;
    raw(px, py, u, v);
    lx = px; ly = py; lu = u; lv = v;
  };

  for (const a of ARMS) {
    let x = a.x;
    let y = a.y;
    let angle = a.angle + Math.sin(t * 0.27 + a.phase + ph) * 0.1;
    const step = (ARM.len * a.size) / (ARM_ROWS - 1);
    const cx = ARM.x[a.art] + ARM.w / 2 + 8;
    for (let i = 0; i < ARM_ROWS; i++) {
      const q = i / (ARM_ROWS - 1);
      // Turns early, curls at the end, and a slow wave runs down to the tip.
      const bend = (a.turn * 1.5 * Math.max(0, 1 - q * 1.5) + a.curl * 3 * q * q * (1 + 0.2 * Math.sin(t * 0.31 + a.phase * 2 + ph))) / (ARM_ROWS - 1);
      const wave = (Math.sin(t * 0.62 - q * 5.2 + a.phase + ph) * (0.6 + 2.3 * q)) / (ARM_ROWS - 1);
      const half = armHalf(q);
      const l = -(half + 30 * (1 - q) + 4);
      const r = half + 5;
      const nx = Math.cos(angle) * a.size * a.flip;
      const ny = -Math.sin(angle) * a.size * a.flip;
      const v = Math.min(q * ARM.len, ARM.len + 3);
      put(x + nx * l, y + ny * l, cx + l, v, i === 0);
      put(x + nx * r, y + ny * r, cx + r, v);
      x += Math.sin(angle) * step;
      y += Math.cos(angle) * step;
      angle += bend + wave;
    }
  }

  LEGS.forEach((leg, j) => {
    let { x, y } = leg[0];
    const lp = ph + j * 1.9;
    leg.forEach((row, i) => {
      const q = i / (leg.length - 1);
      const angle =
        q * q * (0.5 * Math.sin(t * 0.5 - q * 2.6 + lp) + 0.28 * Math.sin(t * 0.29 + lp * 2)) +
        Math.pow(q, 4) * (0.9 * Math.sin(t * 0.41 - q * 3.4 + lp + 1) + (j - 1) * 0.8);
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      // Turned around the leg's own middle line; at the top, exactly the art.
      put(x + row.l * ca, y - row.l * sa, row.x + row.l, row.y, i === 0);
      put(x + row.r * ca, y - row.r * sa, row.x + row.r, row.y);
      x += row.dx * ca + row.dy * sa;
      y += row.dy * ca - row.dx * sa;
    });
  });

  for (let gy = 0; gy < GRID; gy++)
    for (let gx = 0; gx <= GRID; gx++) {
      const x = (gx / GRID) * BODY.w;
      const y0 = (gy / GRID) * BODY.h;
      const y1 = ((gy + 1) / GRID) * BODY.h;
      put(x, y0, x, y0, gx === 0);
      put(x, y1, x, y1);
    }
  return n;
}

// ── shaders ─────────────────────────────────────────────────────────

/// The galaxy, painted once per size: near-black with teal, blue and purple
/// clouds, like the NFT's own background.
const NEBULA = `#version 300 es
precision highp float;
in vec2 v; out vec4 o; uniform vec2 size;
${NOISE}void main() {
  vec2 p = v * size / 520.0 + 40.0;
  vec2 q = vec2(fbm(p * 0.8), fbm(p * 0.8 + 5.2));
  vec2 r = vec2(fbm(p + 1.7 * q + 1.7), fbm(p + 1.7 * q + 9.2));
  float cloud = smoothstep(0.36, 0.76, fbm(p * 0.62 + 1.3 * q) * 0.78 + fbm(p * 2.3 + 2.4 * r) * 0.22);
  float fine = 0.5 + 0.66 * fbm(p * 4.0 + 3.0 * r) + 0.4 * fbm(p * 11.0 + 4.0 * q);
  vec3 c = vec3(0.012, 0.014, 0.034);
  c = mix(c, vec3(0.05, 0.13, 0.22), cloud * smoothstep(0.3, 0.62, r.x));
  c = mix(c, vec3(0.24, 0.11, 0.32), cloud * smoothstep(0.42, 0.68, r.y) * 0.95);
  c = mix(c, vec3(0.10, 0.34, 0.42), cloud * smoothstep(0.52, 0.74, q.x) * 0.75);
  c = mix(c, vec3(0.33, 0.36, 0.68), smoothstep(0.55, 0.95, cloud) * smoothstep(0.44, 0.74, fbm(p * 1.5 + 2.6 * r)) * 0.58);
  c *= fine * 1.32;
  o = vec4(c + (h(ivec2(gl_FragCoord.xy)) - 0.5) * 0.012, 1);
}`;
const SKY = `#version 300 es
precision mediump float;
in vec2 v; out vec4 o; uniform sampler2D sky; uniform highp float t;
void main() {
  vec2 drift = vec2(sin(t * 0.021), cos(t * 0.017)) * 0.03;
  vec2 warp = vec2(sin(v.y * 5.0 + t * 0.05), cos(v.x * 4.0 - t * 0.043)) * 0.006;
  o = vec4(texture(sky, 0.05 + v * 0.9 + drift + warp).rgb, 1);
}`;

const SQUID_V = `#version 300 es
layout(location = 0) in vec2 p; layout(location = 1) in vec2 uv; layout(location = 2) in float dim;
uniform vec2 view; out vec2 art; out float d;
void main() { art = uv; d = dim; gl_Position = vec4(p / view * vec2(2, -2) + vec2(-1, 1), 0, 1); }`;
/// `blink` closes the lids: the purple of the upper half slides over the eye.
const SQUID_F = `#version 300 es
precision highp float;
in vec2 art; in float d; out vec4 o; uniform sampler2D tex; uniform float blink;
vec3 lid(vec3 c, vec2 mid, vec2 r, float open, float slope) {
  vec2 q = (art - mid) / r; float inside = 1.0 - smoothstep(0.985, 1.01, length(q));
  float top = open + slope * (art.x - mid.x); float edge = top + blink * (mid.y + r.y - top + 14.0);
  // The same light and shade as the drawn lid, and it covers the old edge.
  vec3 skin = mix(vec3(0.373, 0.216, 0.533), vec3(0.533, 0.357, 0.675), smoothstep(-0.66, -0.64, q.x - 0.12 * q.y * q.y));
  skin = mix(vec3(0.16, 0.08, 0.26), skin, smoothstep(5.0, 9.0, edge - art.y));
  return mix(c, skin, inside * smoothstep(top - 46.0, top - 26.0, art.y) * (1.0 - smoothstep(-1.0, 1.0, art.y - edge)));
}
void main() {
  vec4 c = texture(tex, art / vec2(${ART_W}.0, ${ART_H}.0));
  if (blink > 0.0 && c.a > 0.5 && art.x < ${BODY.w}.0) {
    c.rgb = lid(c.rgb, vec2(637, 446), vec2(152, 158), 454.0, -0.085);
    c.rgb = lid(c.rgb, vec2(1161, 470), vec2(84, 114), 458.0, 0.0);
  }
  // Further away: darker and bluer, like the space between.
  c.rgb = mix(vec3(0.05, 0.06, 0.15) * c.a, c.rgb, d); o = c * mix(0.75, 1.0, d);
}`;

// ── the scene ───────────────────────────────────────────────────────

const scene: Scene = {
  picture: art.src,
  nebula: NEBULA,
  sky: SKY,
  figures({ gl, program, tex }) {
    const squid = program(SQUID_V, SQUID_F);
    const view = squid.at("view");
    const blink = squid.at("blink");
    const verts = new Float32Array(MAX_VERTS * FLOATS);
    const vao = gl.createVertexArray();
    const buf = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, verts.byteLength, gl.DYNAMIC_DRAW);
    [2, 2, 1].forEach((size, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, FLOATS * 4, i * 8);
    });
    return {
      draw({ w, h }, t) {
        gl.useProgram(squid.p);
        gl.uniform2f(view, w, h);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        let n = 0;
        const parts = places(w, h).map((p) => {
          const from = n;
          n = buildSquid(verts, n, p, t);
          return [from, n - from, p.phase] as const;
        });
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, verts, 0, n * FLOATS);
        for (const [from, count, phase] of parts) {
          // A slow blink about every nine seconds, each squid at its own time.
          const b = (t + phase * 3) % 9.2;
          gl.uniform1f(blink, b < 0.55 ? Math.sin((Math.PI * b) / 0.55) : 0);
          gl.drawArrays(gl.TRIANGLE_STRIP, from, count);
        }
      },
    };
  },
};

export const mount = (canvas: HTMLCanvasElement, onReady: (ok: boolean) => void) => mountSpace(canvas, onReady, scene);
