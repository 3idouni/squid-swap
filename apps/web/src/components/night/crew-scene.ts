import art from "./crew/crew.webp";
import { FULL, mountSpace, NOISE, type Scene } from "./space";

/// Behind Captains (owner, 2026-12-25): the four captains from the owner's
/// picture, each in his own pose in the free space beside the text, red with
/// the flag, in a galaxy that flows like a liquid.
///
/// crew/crew.webp (scripts/paint-crew.mjs) holds the four cut-outs. All figure
/// sizes below are in the original picture's pixels ("art"); a figure is a
/// fine grid whose tentacles and flag are bent in the vertex shader.

/// The page's column and the width from which captains stand beside it. The
/// same numbers are in night.css (.crew-sky). Narrower windows show the crew
/// as one picture above the cards instead (CrewTogether.tsx).
const COLUMN = 720;
const WIDE = 1180;
const HEADER = 74;
/// How far the liquid at the foot of the page reaches up at its outer side.
const TIDE = 74;

// ── the captains ────────────────────────────────────────────────────

/// Part of a figure that sways: from its root to its tip, `r` wide on each
/// side, by `by` radians.
type Bend = { from: [number, number]; to: [number, number]; r: number; by: number; speed: number; phase: number };
type Figure = {
  cell: [number, number, number, number]; // in crew.webp
  box: [number, number, number, number]; // the same part in the art
  mid: [number, number]; // turns and floats about this point
  bends: Bend[];
  flag?: boolean;
};
const PICTURE = [1451, 2060];
const FIGURES: Record<"red" | "purple" | "blue" | "green", Figure> = {
  red: {
    cell: [0, 0, 774, 1570],
    box: [224, 140, 430, 872],
    mid: [438, 576],
    flag: true,
    bends: [
      { from: [505, 506], to: [522, 438], r: 30, by: 0.13, speed: 0.9, phase: 0.3 },
      { from: [500, 528], to: [565, 503], r: 26, by: 0.1, speed: 0.8, phase: 2.2 },
      { from: [376, 636], to: [312, 800], r: 40, by: 0.05, speed: 0.7, phase: 1.1 },
    ],
  },
  purple: {
    cell: [778, 0, 634, 900],
    box: [484, 455, 352, 500],
    mid: [658, 703],
    bends: [
      { from: [682, 628], to: [765, 630], r: 44, by: 0.12, speed: 0.75, phase: 0.8 },
      { from: [722, 742], to: [768, 712], r: 42, by: 0.11, speed: 0.85, phase: 3.1 },
      { from: [594, 535], to: [549, 550], r: 26, by: 0.16, speed: 1.3, phase: 1.7 },
      { from: [686, 580], to: [806, 488], r: 34, by: 0.03, speed: 0.5, phase: 0 },
    ],
  },
  blue: {
    cell: [778, 904, 673, 738],
    box: [50, 580, 374, 410],
    mid: [235, 786],
    bends: [
      { from: [150, 700], to: [124, 606], r: 36, by: 0.09, speed: 0.8, phase: 0.6 },
      { from: [358, 668], to: [324, 602], r: 34, by: 0.09, speed: 0.7, phase: 2.5 },
      { from: [186, 772], to: [58, 806], r: 46, by: 0.1, speed: 0.6, phase: 4 },
      { from: [290, 772], to: [408, 806], r: 40, by: 0.1, speed: 0.65, phase: 1.3 },
    ],
  },
  green: {
    cell: [778, 1646, 612, 410],
    box: [40, 370, 340, 228],
    mid: [208, 484],
    bends: [
      { from: [172, 508], to: [164, 422], r: 38, by: 0.1, speed: 0.75, phase: 1.9 },
      { from: [164, 588], to: [88, 536], r: 44, by: 0.1, speed: 0.6, phase: 0.2 },
      { from: [243, 412], to: [245, 378], r: 16, by: 0.16, speed: 1.1, phase: 0 },
      { from: [188, 540], to: [52, 458], r: 32, by: 0.03, speed: 0.5, phase: 2.8 },
    ],
  },
};
const BENDS = 4;

/// Where a captain floats: `mid` in CSS pixels, size, and how he drifts.
type Place = { who: keyof typeof FIGURES; x: number; y: number; k: number; flip: boolean; drift: number; phase: number };

/// Red above green on the left, purple above blue on the right. Every pose
/// stays between the window's edge and the column, below the header.
export function places(w: number, h: number): Place[] {
  if (w < WIDE) return [];
  const side = (w - COLUMN) / 2;
  const room = h - HEADER;
  // On a wide, low window there is room to the side: the two of a pair move
  // closer together and stand a little apart, so both can be bigger.
  const wide = Math.min(1, Math.max(0, (side / room - 0.42) / 0.24));
  const fit = side - 26;
  const k = Math.min((room - TIDE + 6) / (1000 - 170 * wide), fit / 418, 1.3);
  const k2 = Math.min(k * 1.06, (room + 4) / (892 - 130 * wide), fit / 366);
  // What is left of the side once the figure stands in it, for stepping apart.
  const step = (size: number) => Math.max(0, (fit - size) / 2) * (0.35 + 0.5 * wide);
  const left = side / 2 - 3;
  const right = w - left;
  const spare = Math.max(0, room - (892 - 130 * wide) * k2);
  return [
    { who: "red", x: left - step(418 * k), y: HEADER + 8 + (576 - 150) * k, k, flip: false, drift: 5, phase: 0 },
    { who: "green", x: left + step(320 * k), y: h - TIDE + 20 - (590 - 484) * k, k, flip: true, drift: 3, phase: 2 },
    { who: "purple", x: right + step(345 * k2) * 0.8, y: HEADER + 8 + spare * 0.4 + (703 - 460) * k2, k: k2, flip: true, drift: 6, phase: 4.4 },
    { who: "blue", x: right - step(362 * k2), y: h - 8 - spare * 0.12 - (986 - 786) * k2, k: k2, flip: false, drift: 5, phase: 1.2 },
  ];
}

// ── shaders ─────────────────────────────────────────────────────────

/// The galaxy to pull along: near-black, indigo and violet with some teal and
/// a warm trace, as in the captains' own sky.
const NEBULA = `#version 300 es
precision highp float;
in vec2 v; out vec4 o; uniform vec2 size;
${NOISE}
void main() {
  vec2 p = v * size / 560.0 + 71.0;
  vec2 q = vec2(fbm(p * 0.7), fbm(p * 0.7 + 5.2));
  vec2 r = vec2(fbm(p + 2.1 * q + 1.7), fbm(p + 2.1 * q + 9.2));
  float cloud = smoothstep(0.24, 0.62, fbm(p * 0.6 + 1.6 * q));
  float vein = 1.0 - abs(fbm(p * 1.4 + 2.6 * r) * 2.0 - 1.0);
  vec3 c = vec3(0.022, 0.020, 0.062);
  c = mix(c, vec3(0.10, 0.12, 0.42), cloud * smoothstep(0.28, 0.56, r.x));
  c = mix(c, vec3(0.42, 0.14, 0.60), cloud * smoothstep(0.40, 0.62, r.y));
  c = mix(c, vec3(0.06, 0.44, 0.58), cloud * smoothstep(0.50, 0.70, q.x) * 0.85);
  c = mix(c, vec3(0.72, 0.30, 0.52), cloud * smoothstep(0.56, 0.74, fbm(p * 1.1 + 3.0 * r + 3.0)) * 0.7);
  c += vec3(0.42, 0.34, 0.80) * pow(vein, 8.0) * cloud * 0.6;
  c *= 0.62 + 0.8 * fbm(p * 5.0 + 3.0 * r);
  o = vec4(c + (h(ivec2(gl_FragCoord.xy)) - 0.5) * 0.012, 1);
}`;

/// Folds a point the way slow liquid does; `h` is the height of its surface.
const FLOW = `
vec2 flow(vec2 p, float t) {
  for (int i = 0; i < 5; i++) {
    float k = float(i);
    p += 0.44 * vec2(sin(p.y * 1.4 + t * 0.13 + k * 1.9), cos(p.x * 1.3 - t * 0.11 + k * 2.7));
  }
  return p;
}
float surface(vec2 q) { return sin(q.x * 1.5) * cos(q.y * 1.4) + 0.35 * sin(q.x * 2.9 + q.y * 1.7); }
/// Light on that surface: x is the shade of the slope, y the wet highlight.
vec2 light(vec2 p, vec2 q) {
  float s = surface(q);
  vec2 g = vec2(dFdx(s) / dFdx(p.x), dFdy(s) / dFdy(p.y));
  vec3 n = normalize(vec3(-g * 0.42, 1.0));
  return vec2(dot(n, normalize(vec3(-0.45, 0.6, 0.7))), pow(max(dot(n, normalize(vec3(-0.3, 0.42, 0.86))), 0.0), 34.0));
}`;

/// Moves the galaxy like a liquid, with a wet shine and each captain's own
/// light around him. In the middle column it stays dark for the text.
const SKY = `#version 300 es
precision highp float;
in vec2 v; out vec4 o; uniform sampler2D sky; uniform float t, column; uniform vec2 size;
uniform vec3 glow[4]; uniform vec3 hue[4];
${FLOW}
void main() {
  vec2 p = v * size / 400.0; vec2 q = flow(p, t); vec2 d = q - p; vec2 l = light(p, q);
  // The painted galaxy is pulled along, and ink runs through it in ribbons.
  vec3 c = texture(sky, 0.2 + v * 0.6 + d * 0.06).rgb * 1.55;
  float ink = 0.5 + 0.5 * sin(q.x * 1.25 + q.y * 0.8 + 0.6);
  float deep = 0.5 + 0.5 * sin(q.y * 1.1 - q.x * 0.55 + 2.0);
  c += mix(vec3(0.02, 0.035, 0.13), vec3(0.15, 0.04, 0.23), ink) * (0.3 + 1.0 * deep * deep);
  c += vec3(0.01, 0.15, 0.20) * pow(1.0 - ink, 4.0) * deep;
  c *= 0.16 + 0.35 * l.x + 0.9 * l.x * l.x;
  float cloud = dot(c, vec3(0.5, 0.6, 0.4));
  vec2 at = v * size + d * 46.0;
  for (int i = 0; i < 4; i++) {
    vec2 a = (at - glow[i].xy) / max(glow[i].z, 1.0); float g = exp(-dot(a, a) * 1.5);
    c += hue[i] * g * step(1.0, glow[i].z) * (0.1 + 0.25 * l.x + 1.2 * cloud);
  }
  c += vec3(0.52, 0.48, 0.90) * l.y * (0.16 + 1.1 * cloud);
  // The bright part ends in a liquid edge of its own, outside the column.
  float calm = smoothstep(column * 0.5, column * 0.5 + 150.0, abs(v.x - 0.5) * size.x + d.y * 16.0 - 16.0);
  // Behind text it is never brighter than this (contrast stays above 4.5).
  const vec3 most = vec3(0.090, 0.085, 0.150);
  vec3 quiet = most * (1.0 - exp(-c * (column > size.x ? 0.55 : 0.26) / most));
  c = mix(quiet, c, calm);
  o = vec4(c, 1);
}`;

const CAPTAIN_V = `#version 300 es
layout(location = 0) in vec2 a; // across the figure's box
uniform vec4 box, cell, at; // at: x, y, size (negative: mirrored), turn
uniform vec2 mid, view; uniform float t, flag;
uniform vec4 bend[${BENDS}], sway[${BENDS}]; // root and tip; r, by, speed, phase
out vec2 uv; out float shade;
void main() {
  vec2 p = box.xy + a * box.zw; uv = cell.xy + a * cell.zw; shade = 0.0;
  for (int i = 0; i < ${BENDS}; i++) {
    if (sway[i].x <= 0.0) continue;
    vec2 d = bend[i].zw - bend[i].xy; float len = length(d); d /= len;
    vec2 r = p - bend[i].xy; float s = dot(r, d) / len; float off = abs(dot(r, vec2(-d.y, d.x)));
    float w = smoothstep(0.0, 1.0, s) * (1.0 - smoothstep(sway[i].x * 0.6, sway[i].x, off)) * (1.0 - smoothstep(1.2, 1.6, s));
    float g = sway[i].y * sin(t * sway[i].z + sway[i].w - s * 1.6) * w;
    p = bend[i].xy + mat2(cos(g), sin(g), -sin(g), cos(g)) * r;
  }
  if (flag > 0.0) {
    // The cloth waves away from its pole; the knots hold it.
    float far = max(0.0, p.x - (267.0 + (p.y - 155.0) * 0.326)) / 330.0;
    float m = (1.0 - smoothstep(368.0, 398.0, p.y)) * smoothstep(0.0, 0.4, far);
    float turn = far * 7.0 - t * 2.3 + p.y * 0.006;
    p += vec2(cos(turn) * 4.0, sin(turn) * 11.0) * m * (0.35 + 0.65 * far);
    shade = cos(turn + 0.5) * 0.3 * m;
  }
  p = (p - mid) * vec2(at.z, abs(at.z));
  p = at.xy + mat2(cos(at.w), sin(at.w), -sin(at.w), cos(at.w)) * p;
  gl_Position = vec4(p / view * vec2(2, -2) + vec2(-1, 1), 0, 1);
}`;
const CAPTAIN_F = `#version 300 es
precision mediump float;
in vec2 uv; in float shade; out vec4 o; uniform sampler2D tex;
void main() { vec4 c = texture(tex, uv); o = vec4(c.rgb * (1.0 + shade), c.a); }`;

/// The liquid at the foot of the page, in front of the captains and beside
/// the column only: green rises out of it.
const TIDE_F = `#version 300 es
precision highp float;
in vec2 v; out vec4 o; uniform sampler2D sky; uniform float t, column; uniform vec2 size;
${FLOW}
void main() {
  float x = v.x * size.x; float up = v.y * size.y;
  float out_ = (abs(v.x - 0.5) * size.x - column * 0.5) / max((size.x - column) * 0.5, 1.0);
  float rise = smoothstep(0.0, 0.27, out_);
  float wave = sin(x * 0.011 + t * 0.55) * 7.0 + sin(x * 0.023 - t * 0.8 + 1.0) * 4.0 + sin(x * 0.05 + t * 1.1) * 1.6;
  float depth = rise * (${TIDE.toFixed(1)} + wave) - 8.0 * (1.0 - rise) - up;
  float body = smoothstep(-0.8, 0.8, depth);
  if (body <= 0.0) discard;
  vec2 p = v * size / 260.0 + vec2(t * 0.02, 0.0); vec2 q = flow(p, t * 1.4); vec2 l = light(p, q);
  vec3 c = texture(sky, 0.1 + v * 0.8 + (q - p) * 0.06).rgb * 1.25 + vec3(0.05, 0.04, 0.14);
  c *= 0.45 + 0.9 * l.x; c += vec3(0.55, 0.55, 0.95) * l.y * 0.4;
  // Inked like the captains: a dark line, then light along the crest.
  float crest = smoothstep(2.4, 4.0, depth) * (1.0 - smoothstep(5.0, 9.0, depth));
  c = mix(c, vec3(0.62, 0.58, 0.95), crest * 0.75);
  c = mix(vec3(0.03, 0.03, 0.06), c, smoothstep(1.6, 3.0, depth));
  float a = body * mix(0.97, 0.86, smoothstep(0.0, 50.0, depth)) * smoothstep(0.0, 0.05, out_);
  o = vec4(c * a, a);
}`;

// ── the scene ───────────────────────────────────────────────────────

const HUES = { red: [0.3, 0.04, 0.07], green: [0.04, 0.2, 0.1], purple: [0.17, 0.05, 0.27], blue: [0.02, 0.1, 0.2] };
const COLS = 30;
const ROWS = 58;

const scene: Scene = {
  picture: art.src,
  shows: (w) => w >= WIDE,
  column: (w) => (w >= WIDE ? COLUMN : w * 2),
  nebula: NEBULA,
  sky: SKY,
  figures({ gl, program, empty, skyTex, tex }) {
    const captain = program(CAPTAIN_V, CAPTAIN_F);
    const tide = program(FULL, TIDE_F);
    const c = {
      box: captain.at("box"), cell: captain.at("cell"), at: captain.at("at"), mid: captain.at("mid"), view: captain.at("view"),
      t: captain.at("t"), flag: captain.at("flag"), bend: captain.at("bend"), sway: captain.at("sway"),
    };
    const f = { t: tide.at("t"), size: tide.at("size"), column: tide.at("column") };

    // One fine grid for every figure.
    const points = new Float32Array((COLS + 1) * (ROWS + 1) * 2);
    const index = new Uint16Array(COLS * ROWS * 6);
    for (let y = 0, i = 0; y <= ROWS; y++) for (let x = 0; x <= COLS; x++, i += 2) points.set([x / COLS, y / ROWS], i);
    for (let y = 0, i = 0; y < ROWS; y++)
      for (let x = 0; x < COLS; x++, i += 6) {
        const a = y * (COLS + 1) + x;
        index.set([a, a + 1, a + COLS + 1, a + 1, a + COLS + 2, a + COLS + 1], i);
      }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    const roots = Object.fromEntries(
      Object.entries(FIGURES).map(([who, { bends }]) => {
        const bend = new Float32Array(BENDS * 4);
        const sway = new Float32Array(BENDS * 4);
        bends.forEach((b, i) => {
          bend.set([...b.from, ...b.to], i * 4);
          sway.set([b.r, b.by, b.speed, b.phase], i * 4);
        });
        return [who, { bend, sway }];
      }),
    );

    return {
      sky({ w, h }, sky) {
        const spots = places(w, h);
        const glow = new Float32Array(12);
        const hue = new Float32Array(12);
        spots.forEach((p, i) => {
          glow.set([p.x, h - p.y, 330 * p.k], i * 3);
          hue.set(HUES[p.who], i * 3);
        });
        gl.uniform3fv(sky.at("glow"), glow);
        gl.uniform3fv(sky.at("hue"), hue);
      },
      draw({ w, h }, t) {
        const spots = places(w, h);
        if (!spots.length) return;
        gl.useProgram(captain.p);
        gl.uniform2f(c.view, w, h);
        gl.uniform1f(c.t, t);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.bindVertexArray(vao);
        for (const p of spots) {
          const { cell, box, mid, flag } = FIGURES[p.who];
          gl.uniform4f(c.cell, cell[0] / PICTURE[0], cell[1] / PICTURE[1], cell[2] / PICTURE[0], cell[3] / PICTURE[1]);
          gl.uniform4f(c.box, ...box);
          gl.uniform2f(c.mid, ...mid);
          gl.uniform1f(c.flag, flag ? 1 : 0);
          gl.uniform4fv(c.bend, roots[p.who].bend);
          gl.uniform4fv(c.sway, roots[p.who].sway);
          gl.uniform4f(
            c.at,
            p.x + Math.sin(t * 0.31 + p.phase) * p.drift * 0.7,
            p.y + Math.sin(t * 0.52 + p.phase * 1.7) * p.drift,
            p.flip ? -p.k : p.k,
            Math.sin(t * 0.27 + p.phase) * 0.011,
          );
          gl.drawElements(gl.TRIANGLES, index.length, gl.UNSIGNED_SHORT, 0);
        }
        gl.useProgram(tide.p);
        gl.uniform1f(f.t, t);
        gl.uniform2f(f.size, w, h);
        gl.uniform1f(f.column, COLUMN);
        gl.bindTexture(gl.TEXTURE_2D, skyTex);
        gl.bindVertexArray(empty);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
    };
  },
};

export const mount = (canvas: HTMLCanvasElement, onReady: (ok: boolean) => void) => mountSpace(canvas, onReady, scene);
