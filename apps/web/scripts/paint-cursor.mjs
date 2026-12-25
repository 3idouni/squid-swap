// Draws the site's mouse cursors, a small red tentacle:
//   node scripts/paint-cursor.mjs
// Writes src/app/cursor/{rest,click,grip}.png at 32 x 32 and @2x at 64 x 64
// for sharp screens. The tip is the click point, at 2,2 (see globals.css).
// Browsers refuse a cursor above 32 px near the window's edge: keep that size.
import fs from "node:fs";
import sharp from "sharp";

const OUT = new URL("../src/app/cursor/", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");
const SIZE = 32;
const STEPS = 90;
const TIP = [2.3, 2.1];

// The middle line of each pose, from the tip to the thick end.
const REACH = { mid: [TIP, [7.6, 6.2], [10.6, 11.6], [12.2, 17.6], [16.6, 22.6], [23.8, 24.6]], thin: 0.35, from: 0.2 };
const CURL = {
  mid: [[9.6, 9.8], [7.8, 10.6], [5.8, 8.8], [6.8, 5.4], [11, 4.2], [14.8, 7.6], [14.6, 13.4], [15, 19], [18.6, 22.6], [23.8, 24.6]],
  thin: 0.7,
  from: 0.42,
};
const THICK = 4.8;
const SUCKERS = 6;

const CURSORS = {
  rest: { ...REACH, glow: false },
  click: { ...REACH, glow: true },
  grip: { ...CURL, glow: false },
};

/// A smooth line through the points, as evenly spaced steps.
function smooth(points) {
  const all = [points[0], ...points, points[points.length - 1]];
  const spans = points.length - 1;
  const raw = [];
  for (let i = 0; i <= STEPS; i++) {
    const u = (i / STEPS) * spans;
    const k = Math.min(spans - 1, Math.floor(u));
    const t = u - k;
    const [a, b, c, d] = all.slice(k, k + 4);
    raw.push([0, 1].map((j) =>
      0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3)));
  }
  const run = [0];
  for (let i = 1; i < raw.length; i++) run.push(run[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]));
  let k = 0;
  return raw.map((_, i) => {
    const want = (run[STEPS] * i) / STEPS;
    while (k < STEPS - 1 && run[k + 1] < want) k++;
    const f = (want - run[k]) / (run[k + 1] - run[k] || 1);
    return [0, 1].map((j) => raw[k][j] + (raw[k + 1][j] - raw[k][j]) * f);
  });
}

function draw({ mid, thin, from, glow }) {
  const line = smooth(mid);
  const normal = line.map((_, i) => {
    const a = line[Math.max(0, i - 1)];
    const b = line[Math.min(STEPS, i + 1)];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [-(b[1] - a[1]) / d, (b[0] - a[0]) / d];
  });
  const half = (i) => thin + (THICK - thin) * (i / STEPS) ** 1.05;
  /// A point beside the middle line: 1 is the sucker edge, -1 the back.
  const beside = (i, side) => [0, 1].map((j) => line[i][j] + normal[i][j] * half(i) * side);
  const path = (points) => points.map((p) => p.map((v) => v.toFixed(2)).join(" ")).join("L");

  const front = line.map((_, i) => beside(i, 1));
  const back = line.map((_, i) => beside(i, -1));
  const r = (THICK * 1.02).toFixed(2);
  const body = `M${path(front)}A${r} ${r} 0 0 0 ${path([back[STEPS]])}L${path([...back].reverse())}Z`;
  const shade = line.map((_, i) => beside(i, 0.1 + 0.9 * Math.max(0, (i / STEPS - 0.72) / 0.28) ** 1.6));
  const under = `M${path(front)}L${path(shade.reverse())}Z`;
  const shine = `M${path(line.map((_, i) => beside(i, -0.5)).slice(Math.round(STEPS * 0.14), Math.round(STEPS * 0.86)))}`;

  let rings = "";
  let suckers = "";
  for (let k = 0; k < SUCKERS; k++) {
    const t = from + (0.93 - from) * (k / (SUCKERS - 1)) ** 0.9;
    const size = 0.5 + 1.45 * t;
    const [x, y] = beside(Math.round(t * STEPS), 0.86).map((v) => v.toFixed(2));
    rings += `<circle cx="${x}" cy="${y}" r="${size.toFixed(2)}"/>`;
    suckers += `<circle cx="${x}" cy="${y}" r="${size.toFixed(2)}" fill="#FFD9C9"/>`;
    if (size > 1.2) suckers += `<circle cx="${x}" cy="${y}" r="${(size * 0.42).toFixed(2)}" fill="#B5304B"/>`;
  }

  // From the outside in: glow, a white rim (seen on dark), ink (seen on light).
  const halo = glow
    ? `<path d="${body}" fill="#A98BFF" stroke="#A98BFF" stroke-width="7" opacity=".28"/><path d="${body}" fill="#B79CFF" stroke="#B79CFF" stroke-width="5" opacity=".45"/>`
    : "";
  const layer = (color, width) => `<g fill="${color}" stroke="${color}" stroke-width="${width}"><path d="${body}"/>${rings}</g>`;
  return `<g stroke-linejoin="round" stroke-linecap="round">${halo}${layer(glow ? "#E9DEFF" : "#fff", 3.2)}${layer("#171719", 1.5)}<path d="${body}" fill="${glow ? "#FF4B50" : "#EF383D"}"/><path d="${under}" fill="#B8242F"/>${suckers}<path d="${shine}" fill="none" stroke="#FFB3A8" opacity=".85"/></g>`;
}

fs.mkdirSync(OUT, { recursive: true });
for (const [name, pose] of Object.entries(CURSORS)) {
  for (const scale of [1, 2]) {
    const px = SIZE * scale;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${SIZE} ${SIZE}">${draw(pose)}</svg>`;
    const file = `${name}${scale > 1 ? `@${scale}x` : ""}.png`;
    const info = await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(OUT + file);
    console.log(file, `${info.width} x ${info.height}`, `${info.size} bytes`);
  }
}
