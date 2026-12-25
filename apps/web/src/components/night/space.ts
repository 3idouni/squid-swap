/// The moving galaxy behind a page, in plain WebGL: a painted nebula, stars and
/// a shooting star. A `Scene` brings its own nebula, its own way to move it,
/// and the figures that float in front (galaxy-scene.ts, crew-scene.ts).

export type Size = { w: number; h: number; dpr: number };
type Program = { p: WebGLProgram; at: (name: string) => WebGLUniformLocation | null };
export type Tools = {
  gl: WebGL2RenderingContext;
  program: (vs: string, fs: string) => Program;
  /// No attributes: for FULL and other shaders that only use gl_VertexID.
  empty: WebGLVertexArrayObject;
  /// The painted nebula, and the figures' picture.
  skyTex: WebGLTexture;
  tex: WebGLTexture;
};
export type Scene = {
  /// The figures' picture, and whether a window this wide shows them.
  picture: string;
  shows?: (w: number) => boolean;
  /// Fragment shaders on FULL: the nebula is painted once per size, the sky
  /// moves it every frame (uniforms sky, t, size, column).
  nebula: string;
  sky: string;
  /// Width in the middle that stays dark and calm for text; 0 or none: no such part.
  column?: (w: number) => number;
  figures: (tools: Tools) => { sky?: (size: Size, sky: Program) => void; draw: (size: Size, t: number) => void } | null;
};

export const FULL = `#version 300 es
out vec2 v;
void main() { v = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; gl_Position = vec4(v * 2.0 - 1.0, 0, 1); }`;

/// Smooth noise for nebula shaders: h, n and fbm.
export const NOISE = `float h(ivec2 p) { uint n = uint(p.x) * 374761393u + uint(p.y) * 668265263u; n = (n ^ (n >> 13)) * 1274126177u; return float((n ^ (n >> 16)) & 0xffffu) / 65535.0; }
float n(vec2 p) { ivec2 i = ivec2(floor(p)); vec2 f = fract(p); f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(h(i), h(i + ivec2(1, 0)), f.x), mix(h(i + ivec2(0, 1)), h(i + ivec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 6; i++) { s += a * n(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.3; a *= 0.5; } return s; }
`;

const STAR_V = `#version 300 es
layout(location = 0) in vec4 a; // x, y (0..1), size, phase
uniform float t, dpr, column; uniform vec2 size; out float k; out float big;
void main() {
  vec2 p = fract(a.xy + vec2(t * 0.00035, t * 0.00012) * (0.4 + a.z * 0.05));
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0, 1);
  gl_PointSize = a.z * dpr; big = smoothstep(9.0, 20.0, a.z);
  k = 0.62 + 0.38 * sin(t * (0.5 + fract(a.w) * 1.3) + a.w * 6.0);
  if (column > 0.0) k *= mix(mix(0.3, 0.07, big), 1.0, smoothstep(column * 0.5, column * 0.5 + 90.0, abs(p.x - 0.5) * size.x));
}`;
const STAR_F = `#version 300 es
precision mediump float;
in float k; in float big; out vec4 o;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0; float d = length(p * vec2(1.12, 1.0));
  float core = 1.0 - smoothstep(mix(0.45, 0.2, big), mix(0.95, 0.3, big), d);
  float glow = exp(-d * d * 7.0) * 0.55 * big * (1.0 - smoothstep(0.8, 1.0, d));
  float a = (core + glow) * k; o = vec4(vec3(0.95, 0.94, 1.0) * a, a);
}`;

/// A shooting star: one thin quad, bright at its head.
const TRAIL_V = `#version 300 es
uniform vec4 line; uniform vec2 view; out vec2 u;
void main() { u = vec2(gl_VertexID & 1, gl_VertexID >> 1); vec2 d = line.zw - line.xy; vec2 n = normalize(vec2(-d.y, d.x)) * 1.6;
  vec2 p = mix(line.xy, line.zw, u.x) + n * (u.y * 2.0 - 1.0); gl_Position = vec4(p / view * vec2(2, -2) + vec2(-1, 1), 0, 1); }`;
const TRAIL_F = `#version 300 es
precision mediump float;
in vec2 u; out vec4 o; uniform float power;
void main() { float a = pow(u.x, 2.2) * (1.0 - abs(u.y * 2.0 - 1.0)) * power; o = vec4(vec3(0.93, 0.95, 1.0) * a, a); }`;

/// Draws into `canvas` until the returned function is called. `onReady(true)`
/// once there is a picture, `onReady(false)` if the browser drops WebGL.
/// Under prefers-reduced-motion it draws one still picture.
export function mountSpace(canvas: HTMLCanvasElement, onReady: (ok: boolean) => void, scene: Scene): () => void {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "low-power" });
  if (!gl) return () => {};
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const all: WebGLProgram[] = [];
  const program = (vs: string, fs: string): Program => {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(p, s);
      gl.deleteShader(s);
    }
    gl.linkProgram(p);
    all.push(p);
    return { p, at: (name) => gl.getUniformLocation(p, name) };
  };
  const empty = gl.createVertexArray();
  const tex = gl.createTexture();
  const skyTex = gl.createTexture();
  const nebula = program(FULL, scene.nebula);
  const sky = program(FULL, scene.sky);
  const star = program(STAR_V, STAR_F);
  const trail = program(TRAIL_V, TRAIL_F);
  const figures = scene.figures({ gl, program, empty, skyTex, tex });
  if (!figures || all.some((p) => !gl.getProgramParameter(p, gl.LINK_STATUS))) return () => {};

  // Stars, the same on every visit.
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const STARS = 340;
  const starData = new Float32Array(STARS * 4);
  for (let i = 0; i < STARS; i++) {
    const kind = rand();
    starData.set([rand(), rand(), kind < 0.07 ? 20 + rand() * 14 : kind < 0.3 ? 3 + rand() * 1.6 : 1.4 + rand() * 1.2, rand() * 9], i * 4);
  }
  const starVao = gl.createVertexArray();
  gl.bindVertexArray(starVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, starData, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);

  // The figures' picture, fetched only where the window shows them.
  let asked = false;
  let loaded = false;
  const img = new Image();
  img.onload = () => {
    if (stopped) return;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    loaded = true;
    if (still || held) draw(STILL);
    onReady(true);
  };

  // The galaxy, painted into a texture whenever the size changes.
  const skyFbo = gl.createFramebuffer();
  const size: Size = { w: 0, h: 0, dpr: 1 };
  let column = 0;
  const resize = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === size.w && h === size.h) return;
    size.w = w;
    size.h = h;
    size.dpr = Math.min(window.devicePixelRatio || 1, w < 760 ? 2 : 1.5);
    canvas.width = Math.round(w * size.dpr);
    canvas.height = Math.round(h * size.dpr);
    column = scene.column?.(w) ?? 0;
    if (!asked && (scene.shows?.(w) ?? true)) {
      asked = true;
      img.src = scene.picture;
    }
    const [sw, sh] = [Math.max(1, Math.round(w * 0.75)), Math.max(1, Math.round(h * 0.75))];
    gl.bindTexture(gl.TEXTURE_2D, skyTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, sw, sh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, skyFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, skyTex, 0);
    gl.viewport(0, 0, sw, sh);
    gl.disable(gl.BLEND);
    gl.useProgram(nebula.p);
    gl.uniform2f(nebula.at("size"), w, h);
    gl.bindVertexArray(empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  const u = {
    skyT: sky.at("t"), skySize: sky.at("size"), skyColumn: sky.at("column"),
    starT: star.at("t"), starDpr: star.at("dpr"), starSize: star.at("size"), starColumn: star.at("column"),
    line: trail.at("line"), trailView: trail.at("view"), power: trail.at("power"),
  };

  function draw(t: number) {
    if (!gl || !figures) return;
    resize();
    const { w, h, dpr } = size;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.BLEND);
    gl.useProgram(sky.p);
    gl.uniform1f(u.skyT, t);
    gl.uniform2f(u.skySize, w, h);
    gl.uniform1f(u.skyColumn, column);
    figures.sky?.(size, sky);
    gl.bindTexture(gl.TEXTURE_2D, skyTex);
    gl.bindVertexArray(empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(star.p);
    gl.uniform1f(u.starT, t);
    gl.uniform1f(u.starDpr, dpr);
    gl.uniform2f(u.starSize, w, h);
    gl.uniform1f(u.starColumn, column);
    gl.bindVertexArray(starVao);
    gl.drawArrays(gl.POINTS, 0, STARS);

    // A shooting star every 14 seconds, from the upper right.
    const turn = Math.floor(t / 14);
    const age = t - turn * 14 - 5;
    if (age > 0 && age < 1.5) {
      const from = [(0.62 + 0.33 * ((turn * 0.618) % 1)) * w, (0.04 + 0.2 * ((turn * 0.382) % 1)) * h];
      const go = [-0.42 * Math.max(w, 700), 0.2 * Math.max(w, 700)];
      const head = age / 1.5;
      const tail = Math.max(0, head - 0.45);
      gl.useProgram(trail.p);
      gl.uniform2f(u.trailView, w, h);
      gl.uniform4f(u.line, from[0] + go[0] * tail, from[1] + go[1] * tail, from[0] + go[0] * head, from[1] + go[1] * head);
      gl.uniform1f(u.power, Math.sin(Math.PI * head) * 0.9);
      gl.bindVertexArray(empty);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (loaded) figures.draw(size, t);
    if (!asked) onReady(true); // no figures at this width: the sky is all there is
  }

  const STILL = 21;
  let stopped = false;
  let raf = 0;
  let last = 0;
  const start = performance.now();
  // A device that cannot keep up (below about 13 pictures a second for a few
  // seconds) gets a still picture, so the page stays quick.
  let seen = start;
  let pace = 16;
  let held = false;
  // About 30 pictures a second is smooth for something this slow.
  const frame = (now: number) => {
    if ((loaded || !asked) && now - seen < 1000) pace += (Math.min(now - seen, 250) - pace) * 0.04;
    seen = now;
    if (pace > 75) {
      held = true;
      return;
    }
    raf = requestAnimationFrame(frame);
    if (document.hidden || now - last < 30) return;
    last = now;
    draw((now - start) / 1000 + STILL);
  };
  const onResize = () => (still || held) && draw(STILL);
  const onLost = () => {
    cancelAnimationFrame(raf);
    onReady(false);
  };
  window.addEventListener("resize", onResize);
  canvas.addEventListener("webglcontextlost", onLost);
  if (still) draw(STILL);
  else raf = requestAnimationFrame(frame);

  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
    window.removeEventListener("resize", onResize);
    canvas.removeEventListener("webglcontextlost", onLost);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
}
