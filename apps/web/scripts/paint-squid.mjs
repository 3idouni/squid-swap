// Makes the picture behind Swap and Bridge from the owner's NFT:
//   node scripts/paint-squid.mjs <path to the NFT, 1888 x 2000>
// It cuts the squid out, paints its three legs longer and two straight arms
// with suckers in the same style, and writes src/components/night/squid/
// squid.webp with rig.json (each leg's edges, row by row, for
// galaxy-scene.ts). The NFT itself is not kept in this repository.
import fs from "node:fs";
import sharp from "sharp";
const source = process.argv[2];
if (!source)
  throw new Error("Give the path of the NFT picture.");
const OUT = new URL("../src/components/night/squid/", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), mix = (a, b, t) => a + (b - a) * t, ss = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const hash = (x, y, s) => { let h = (x * 374761393 + y * 668265263 + s * 982451653) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const vn = (x, y, s) => { const X = Math.floor(x), Y = Math.floor(y); let fx = x - X, fy = y - Y; fx = fx * fx * fx * (fx * (fx * 6 - 15) + 10); fy = fy * fy * fy * (fy * (fy * 6 - 15) + 10); return mix(mix(hash(X, Y, s), hash(X + 1, Y, s), fx), mix(hash(X, Y + 1, s), hash(X + 1, Y + 1, s), fx), fy); };
const fbm = (x, y, s, o = 5) => {
  let a = .5, v = 0, n = 0; for (let i = 0; i < o; i++) {
    v += a * vn(x, y, s + i * 17);
    n += a;
    a *= .52;
    x = x * 2.03 + 11.3;
    y = y * 2.03 + 7.7;
  } return v / n;
};
// the art's own galaxy colours
function nebula(x, y, s, bias) {
  const q = fbm(x / 260, y / 260, s, 3), r = fbm(x / 260 + 5, y / 260 + 9, s + 3, 3);
  const a = fbm(x / 300 + q * 1.6, y / 300 + r * 1.6, s + 7), b = fbm(x / 220 + r * 1.4, y / 220 + q * 1.4, s + 21), c = fbm(x / 420 + q, y / 420 + r, s + 40, 4);
  let col = [34, 28, 58];
  col = mix3(col, [98, 54, 122], ss(.38, .68, a + bias * .12));
  col = mix3(col, [58, 66, 146], ss(.42, .7, b - bias * .08));
  col = mix3(col, [74, 134, 158], ss(.5, .74, c - bias * .14) * .85);
  col = mix3(col, [158, 146, 208], ss(.62, .82, a * .5 + b * .5) * .6);
  const g = (fbm(x / 14, y / 14, s + 60, 3) - .5) * 22 + (hash(x | 0, y | 0, s) - .5) * 9;
  const k = .82 + .4 * fbm(x / 90, y / 90, s + 80, 4);
  return col.map(v => clamp(v * k + g, 0, 255));
}
function stars(list, x, y, col) {
  for (const t of list) {
    const dx = x - t.x, dy = y - t.y, r2 = dx * dx + dy * dy;
    if (r2 > t.g * t.g * 9)
      continue;
    const core = 1 - ss(t.r - 1, t.r + 1, Math.sqrt(r2) * (1 + .25 * Math.sin(Math.atan2(dy, dx) * 2 + t.x)));
    const gl = Math.exp(-r2 / (t.g * t.g)) * .55;
    col = mix3(col, t.c, clamp(core + gl));
  } return col;
}
function makeStars(n, box, s) { return Array.from({ length: n }, (_, i) => { const big = hash(i, 3, s) < .22; return { x: mix(box[0], box[2], hash(i, 1, s)), y: mix(box[1], box[3], hash(i, 2, s)), r: big ? 8 : 3.2, g: big ? 17 : 7, c: hash(i, 4, s) < .35 ? [190, 170, 255] : [255, 255, 255] }; }); }
const { data, info } = await sharp(source).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const W = info.width, H = info.height;
const wall = new Uint8Array(W * H);
for (let i = 0; i < W * H; i++) {
  const r = data[i * 3], g = data[i * 3 + 1], b = data[i * 3 + 2];
  wall[i] = Math.min(r, g, b) > 120 ? 1 : 0;
}
// The background is what can be reached from the top without crossing the
// white outline; the squid is what is left around the head.
const back = new Uint8Array(W * H);
const q = new Int32Array(W * H);
let h = 0, t = 0;
for (let x = 0; x < W; x++)
  if (!wall[x]) {
    back[x] = 1;
    q[t++] = x;
  }
while (h < t) {
  const i = q[h++], x = i % W, y = (i / W) | 0;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const X = x + dx, Y = y + dy;
    if (X < 0 || Y < 0 || X >= W || Y >= H)
      continue;
    const j = Y * W + X;
    if (!back[j] && !wall[j]) {
      back[j] = 1;
      q[t++] = j;
    }
  }
}
// component containing the head
const mask = new Uint8Array(W * H);
h = t = 0;
const s = 900 * W + 1200;
mask[s] = 1;
q[t++] = s;
while (h < t) {
  const i = q[h++], x = i % W, y = (i / W) | 0;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const X = x + dx, Y = y + dy;
    if (X < 0 || Y < 0 || X >= W || Y >= H)
      continue;
    const j = Y * W + X;
    if (!mask[j] && !back[j]) {
      mask[j] = 1;
      q[t++] = j;
    }
  }
}
const at = (x, y) => {
  x = clamp(x, 0, W - 1.01); y = clamp(y, 0, H - 1.01); const X = x | 0, Y = y | 0, fx = x - X, fy = y - Y, o = [0, 0, 0]; for (let k = 0; k < 3; k++) {
    const p = (i, j) => data[((Y + j) * W + X + i) * 3 + k];
    o[k] = mix(mix(p(0, 0), p(1, 0), fx), mix(p(0, 1), p(1, 1), fx), fy);
  } return o;
};
// take the shooting star off the head
const line = [[480, 625], [520, 586], [560, 553], [600, 525], [620, 514], [640, 502], [680, 485], [720, 476]];
for (let x = 380; x < 720; x++) {
  let y0 = x < 480 ? 0 : 0;
  if (x >= 480) {
    const i = line.findIndex(p => p[0] > x) - 1;
    const [a, b] = [line[i], line[i + 1]];
    y0 = mix(a[1], b[1], (x - a[0]) / (b[0] - a[0]));
  }
  else
    y0 = 590;
  for (let y = 0; y < y0; y++)
    mask[y * W + x] = 0;
}
// leg edges in the art, row by row
const SEAM = 1986, TOP = 1560;
const E = { o: [], a: [], b: [], r: [] };
let wa = 982, wb = 1329;
const run = (y, near) => {
  let best = [0, near]; const wht = x => Math.min(at(x, y)[0], at(x, y)[1], at(x, y)[2]) > 225; let l = near; for (let k = 0; k < 26; k++) {
    if (wht(near - k)) {
      l = near - k;
      break;
    }
    if (wht(near + k)) {
      l = near + k;
      break;
    }
  } let a = l, b = l; while (wht(a - 1) && l - a < 60)
    a--; while (wht(b + 1) && b - l < 60)
    b++; return [a, b];
};
for (let y = SEAM; y >= TOP; y--) {
  let x = 560;
  while (!mask[y * W + x])
    x++;
  let r = 1700;
  while (!mask[y * W + r])
    r--;
  const [a0, a1] = run(y, Math.round(wa)), [b0, b1] = run(y, Math.round(wb));
  wa = (a0 + a1) / 2;
  wb = (b0 + b1) / 2;
  E.o[y] = x;
  E.r[y] = r;
  E.a[y] = wa;
  E.b[y] = wb;
}
for (const k of "oabr") {
  const c = E[k].slice();
  for (let y = TOP; y <= SEAM; y++) {
    let s = 0, n = 0;
    const m = Math.min(12, SEAM - y, y - TOP);
    for (let j = -m; j <= m; j++) {
      const v = c[y + j];
      if (v !== undefined) {
        s += v;
        n++;
      }
    }
    E[k][y] = s / n;
  }
}
const sl = k => (E[k][SEAM - 4] - E[k][SEAM - 54]) / 50;
const LEGS = [{ l: "o", r: "a", end: 3180, x: 560, green: 1, bias: -.6 }, { l: "a", r: "b", end: 3400, x: 1040, green: 0, bias: .1 }, { l: "b", r: "r", end: 3080, x: 1560, green: 0, bias: .9 }];
for (const g of LEGS) {
  const xl = E[g.l][SEAM], xr = E[g.r][SEAM], n = g.end - SEAM;
  g.c0 = (xl + xr) / 2;
  g.w0 = (xr - xl) / 2;
  g.dc = (sl(g.l) + sl(g.r)) / 2;
  g.dw = (sl(g.r) - sl(g.l)) / 2;
  g.n = n;
  g.edges = y => {
    if (y <= SEAM)
      return [E[g.l][Math.max(TOP, y | 0)], E[g.r][Math.max(TOP, y | 0)]]; const t = clamp((y - SEAM) / n); const h = (p0, m0, p1, m1) => { const t2 = t * t, t3 = t2 * t; return (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * m0 * n + (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * m1 * n; }; const c = h(g.c0, g.dc, g.x, 0); const w = Math.max(0, (g.w0 + g.dw * n * t * Math.pow(1 - t, 3)) * Math.pow(1 - Math.pow(t, 1.25), .92)); return [c - w, c + w];
  };
}
// canvas: squid left, two arms right
const OX = 270, OY = 440, SW = 1330, CH = 3000, AW = 340, AL = 1960, CW = SW + AW * 2;
const out = Buffer.alloc(CW * CH * 4);
const put = (x, y, c, a) => {
  const i = (y * CW + x) * 4; const A = out[i + 3] / 255, na = a + A * (1 - a); if (na <= 0)
    return; for (let k = 0; k < 3; k++)
    out[i + k] = clamp((c[k] * a + out[i + k] * A * (1 - a)) / na, 0, 255); out[i + 3] = na * 255;
};
const st = makeStars(70, [500, 2000, 1650, 3350], 5);
for (const g of LEGS)
  for (let y = SEAM - 1; y < g.end + 8; y++) {
    const [xl, xr] = g.edges(y);
    const [xl2, xr2] = g.edges(y + 4);
    const w = xr - xl;
    for (let x = Math.floor(xl - 6); x <= xr + 6; x++) {
      const kl = 1 / Math.hypot(1, (xl2 - xl) / 4), kr = 1 / Math.hypot(1, (xr2 - xr) / 4);
      const dl = (x - xl) * kl, dr = (xr - x) * kr;
      const al = clamp(Math.min(dl, dr) + .5);
      if (al <= 0)
        continue;
      let col = nebula(x, y, 31, g.bias);
      const u = (x - xl) / Math.max(w, 1);
      const bw = mix(.27, .34, vn(y / 170, 3, 9)), band = 1 - ss(bw - .006, bw + .006, u);
      col = mix3(col, [col[0] * .62 + 16, col[1] * .5 + 8, col[2] * .78 + 22], band * .8);
      const hi = ss(.55, .56, u) * (1 - ss(.86, .87, u));
      col = col.map(v => v * (1 + hi * .1));
      col = col.map(v => v * (1 - .28 * ss(.88, 1, u)));
      col = stars(st, x, y, col);
      // the art itself, mirrored just below the seam, fading into the paint
      const my = 2 * SEAM - y;
      const f = 1 - ss(20, 300, y - SEAM);
      if (f > 0 && my > TOP) {
        const [ml, mr] = g.edges(my);
        col = mix3(col, at(ml + u * (mr - ml), my), f);
      }
      const seamOut = ss(0, 90, y - SEAM);
      const ow = Math.min(g.green ? 9 : 11, w * .12 + 3);
      if (g.green) {
        const gw = Math.min(27, w * .16) * (.75 + .5 * vn(y / 140, 1, 4));
        col = mix3(col, mix3([76, 190, 146], [30, 70, 80], ss(gw * .6, gw, dl - ow) * .35), (1 - ss(ow + gw - 1, ow + gw + 1, dl)) * seamOut);
      }
      const gr = ss(0, 160, y - SEAM);
      const wl = mix(g.l === "o" ? 6.2 : g.l === "a" ? 16 : 7.5, ow * .85, gr), wr = mix(g.r === "r" ? 6.2 : g.r === "a" ? 19 : 8.5, ow * .85, gr);
      col = mix3(col, [255, 255, 255], Math.max(1 - ss(wl - 1, wl + 1, dl), 1 - ss(wr - 1, wr + 1, dr)) * ss(-2, 3, y - SEAM));
      put(x - OX, y - OY, col, al);
    }
  }
// the art on top
for (let y = OY; y <= SEAM; y++)
  for (let x = OX; x < OX + SW; x++) {
    let n = 0;
    for (let j = -1; j <= 1; j++)
      for (let i = -1; i <= 1; i++)
        n += mask[clamp(y + j, 0, SEAM) * W + x + i] ? 1 : 0;
    if (!mask[y * W + x])
      continue;
    let c = at(x, y);
    const a = clamp((n - 3) / 6 * 1.3);
    if (n < 9)
      c = c.map(v => Math.max(v, 215));
    put(x - OX, y - OY, c, a);
  }
// arms: straight here, bent when drawn
const ARMS = [{ s: 71, back: [-1], dark: 0 }, { s: 133, dark: 1 }];
ARMS.forEach((A, ai) => {
  const X0 = SW + ai * AW, cx = X0 + AW / 2 + 8;
  const w = s => 124 * Math.pow(1 - Math.pow(clamp(s / AL), 1.15), .85) + (s < AL ? 4 : 0);
  const ast = makeStars(34, [cx - 120, 0, cx + 120, AL], A.s);
  const S = [];
  let s = 60, k = 0;
  while (s < AL - 150) {
    const W2 = w(s);
    const edge = k % 2 === 0;
    const sz = (W2 * .27 + 4) * (.85 + .35 * hash(k, 9, A.s));
    S.push({ x: cx + (edge ? -W2 * .97 : -W2 * .36), y: s, a: sz * (edge ? .62 : .72), b: sz * 1.15, r: (hash(k, 5, A.s) - .5) * .5 + (edge ? 0 : .25), edge });
    s += W2 * (.78 + .3 * hash(k, 6, A.s)) + 14;
    k++;
  }
  for (let y = 0; y < AL + 6; y++) {
    const W2 = w(y);
    const near = S.filter(q => Math.abs(q.y - y) < 60);
    for (let x = X0; x < X0 + AW; x++) {
      const dx = x - cx;
      const dl = dx + W2, dr = W2 - dx;
      const tip = AL - y;
      const al = clamp(Math.min(dl, dr, tip) + .5);
      const u = dx / Math.max(W2, 1);
      if (al > 0) {
        let col = nebula(x + A.s * 40, y + A.s * 90, A.s, A.dark ? 1 : -.7);
        const div = -.02 + .07 * Math.sin(y / 210 + A.s) + .03 * Math.sin(y / 77);
        if (u < div)
          col = mix3(col, A.dark ? [92, 44, 128] : [74, 48, 140], .62);
        else {
          const b2 = div + .3;
          col = mix3(col, [col[0] * .55 + 10, col[1] * .5 + 8, col[2] * .7 + 20], (1 - ss(b2 - .01, b2 + .01, u)) * .85);
          if (!A.dark)
            col = col.map(v => v * 1.12);
        }
        col = stars(ast, x, y, col);
        const ow = Math.min(8, W2 * .13 + 2.4);
        const lw = Math.min(2.2, W2 * .05 + .8);
        col = mix3(col, [245, 240, 255], (1 - ss(lw - .8, lw + .8, Math.abs(u - div) * W2)) * ss(14, 40, W2));
        const gw = Math.min(13, W2 * .15) * (.6 + .8 * vn(y / 110, 2, A.s));
        col = mix3(col, [72, 186, 142], 1 - ss(ow + gw - 1, ow + gw + 1, dl));
        col = mix3(col, [255, 255, 255], Math.max(1 - ss(ow - 1, ow + 1, dl), 1 - ss(ow - 1, ow + 1, dr), 1 - ss(3, 5, tip)));
        put(x, y, col, al);
      }
      for (const q of near) {
        const c = Math.cos(q.r), sn = Math.sin(q.r);
        const px = (x - q.x) * c + (y - q.y) * sn, py = -(x - q.x) * sn + (y - q.y) * c;
        const n = Math.pow(Math.pow(Math.abs(px) / q.a, 2.6) + Math.pow(Math.abs(py) / q.b, 2.6), 1 / 2.6);
        const dist = (n - 1) * Math.min(q.a, q.b);
        if (dist > 1)
          continue;
        const lw = Math.min(4.5, q.a * .22 + 1);
        let col = mix3([126, 72, 158], [92, 48, 128], ss(-q.a, q.a, px));
        col = mix3(col, [70, 150, 130], ss(.25, .9, -px / q.a + py / q.b * .6) * .55);
        const slit = Math.hypot(px * 2.4, py * .75);
        col = mix3(col, [250, 245, 255], (1 - ss(q.a * .42, q.a * .42 + 2, slit)) * ss(q.a * .2, q.a * .3, slit) * (px > -q.a * .05 ? .95 : .2));
        col = mix3(col, [255, 255, 255], ss(-lw - 1, -lw + .6, dist));
        put(x, y, col, clamp(.5 - dist));
      }
    }
  }
});
const K = .54;
const img = sharp(out, { raw: { width: CW, height: CH, channels: 4 } });
const w2 = Math.round(CW * K), h2 = Math.round(CH * K);
await img.clone().resize(w2, h2, { kernel: "lanczos3" }).webp({ quality: 84, alphaQuality: 92, effort: 6 }).toFile(OUT + "squid.webp");
const rows = LEGS.map(g => {
  const r = []; for (let i = 0; i <= 44; i++) {
    const y = TOP + (g.end + 6 - TOP) * i / 44;
    const [a, b] = g.edges(y);
    r.push([Math.round((y - OY) * 10) / 10, Math.round(a - OX - (g.l === "o" ? 5 : 0)), Math.round(b - OX + (g.r === "r" ? 5 : 0))]);
  } return r;
});
fs.writeFileSync(OUT + "rig.json", JSON.stringify(rows) + "\n");
