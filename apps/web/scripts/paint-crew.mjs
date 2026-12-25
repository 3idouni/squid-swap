// Makes the captains' pictures for the Captains page from the owner's art:
//   node scripts/paint-crew.mjs <path to the picture, 864 x 1068>
// Each captain is cut out along his ink outline, standing on his own piece of
// the wreck. What another captain hides in the picture is rebuilt from the same
// art (blue's right hand, leg and tentacle, purple's sleeve and left boot).
// Writes src/components/night/crew/crew.webp (the four side by side, for
// crew-scene.ts) and together.webp (all four as one picture, for narrow
// windows). The source picture itself is not kept in this repository.
import fs from "node:fs";
import sharp from "sharp";
const source = process.argv[2];
if (!source)
  throw new Error("Give the path of the captains' picture.");
const OUT = new URL("../src/components/night/crew/", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");
const V = { g: [40, 370, 4], b: [40, 580, 4], r: [230, 140, 3.4], R: [280, 400, 3], p: [470, 450, 3.8], n: [0, 0, 1], w: [60, 850, 3.8], W: [400, 740, 3.4], t: [625, 720, 7], h: [75, 670, 9] };
let W, H, rgb, lum;
// takes a stray spark off: its bright pixels are filled in from around them
const heal = (cx, cy, r, m) => {
  const hot = new Set(); const x0 = Math.round(cx - r), y0 = Math.round(cy - r), n = 2 * r + 1; const isHot = (x, y) => { const i = (y * W + x) * 3; return Math.hypot(x - cx, y - cy) < r && rgb[i] - rgb[i + 2] > m && rgb[i] + rgb[i + 1] > (m < 0 ? 95 : 250); }; for (let y = y0; y < y0 + n; y++)
    for (let x = x0; x < x0 + n; x++)
      if (isHot(x, y))
        for (let v = -2; v < 3; v++)
          for (let u = -2; u < 3; u++)
            hot.add((y + v) * W + x + u); const f = new Map([...hot].map(i => [i, [40, 45, 55]])); for (let k = 0; k < 300; k++)
    for (const [i, c] of f)
      for (let q = 0; q < 3; q++)
        c[q] = [i - 1, i + 1, i - W, i + W].reduce((s, j) => s + (f.has(j) ? f.get(j)[q] : rgb[j * 3 + q]), 0) / 4; for (const [i, c] of f)
    for (let q = 0; q < 3; q++)
      rgb[i * 3 + q] = Math.round(c[q]);
};
const load = async () => {
  const { data, info } = await sharp(source).removeAlpha().raw().toBuffer({ resolveWithObject: true }); W = info.width; H = info.height; rgb = data; lum = new Float32Array(W * H); for (const [cx, cy, r, m] of [[333.6, 909.7, 12, 30], [579, 902, 11, 30]])
    heal(cx, cy, r, m); const coat = [0, 1, 2].map(q => rgb[(738 * W + 472) * 3 + q]); for (let y = 725; y < 772; y++)
    for (let x = 472; x < 516; x++) {
      const i = (y * W + x) * 3, l = (rgb[i] + rgb[i + 1] + rgb[i + 2]) / 3, g = Math.min(1, Math.max(0, (rgb[i] - rgb[i + 2] + 22) / 14)) * (l > 17 ? 1 : 0);
      for (let q = 0; q < 3; q++)
        rgb[i + q] = Math.round(rgb[i + q] * (1 - g) + coat[q] * g);
    } for (let i = 0; i < W * H; i++)
    lum[i] = .3 * data[i * 3] + .59 * data[i * 3 + 1] + .11 * data[i * 3 + 2];
};
// "g 45,345 !75,335 r 10,20": view letters switch coordinates, "!" = plain line to this point
const parse = s => {
  let v = V.n; const out = []; for (const t of s.trim().split(/\s+/)) {
    if (/^[a-zA-Z]$/.test(t)) {
      v = V[t];
      continue;
    }
    const f = t[0] === "!" ? 1 : t[0] === "~" ? 2 : 0;
    const [x, y] = (f ? t.slice(1) : t).split(",").map(Number);
    out.push([v[0] + x / v[2], v[1] + y / v[2], f]);
  } return out;
};
// how far a line avoids a pixel: ink is cheap, colour is not
const cost = i => .03 + Math.min(1.5, Math.pow(Math.max(0, lum[i] - 9) / 55, 1.15));
// the cheapest line between two points: it runs along the ink
function wire(a, b) {
  const x0 = Math.round(a[0]), y0 = Math.round(a[1]), x1 = Math.round(b[0]), y1 = Math.round(b[1]);
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len < 2)
    return [[x1, y1]];
  const pad = Math.ceil(4 + len * .3);
  const L = Math.max(0, Math.min(x0, x1) - pad), T = Math.max(0, Math.min(y0, y1) - pad), R = Math.min(W - 1, Math.max(x0, x1) + pad), B = Math.min(H - 1, Math.max(y0, y1) + pad), w = R - L + 1, h = B - T + 1;
  const D = new Float32Array(w * h).fill(1e9), P = new Int32Array(w * h).fill(-1), done = new Uint8Array(w * h);
  const s = (y0 - T) * w + x0 - L, e = (y1 - T) * w + x1 - L;
  D[s] = 0;
  const q = [[0, s]];
  const push = v => {
    let i = q.length; q.push(v); while (i && q[(i - 1) >> 1][0] > q[i][0]) {
      const j = (i - 1) >> 1;
      [q[i], q[j]] = [q[j], q[i]];
      i = j;
    }
  };
  const pop = () => {
    const r = q[0], l = q.pop(); if (q.length) {
      q[0] = l;
      let i = 0;
      for (; ;) {
        let j = 2 * i + 1;
        if (j >= q.length)
          break;
        if (j + 1 < q.length && q[j + 1][0] < q[j][0])
          j++;
        if (q[j][0] >= q[i][0])
          break;
        [q[i], q[j]] = [q[j], q[i]];
        i = j;
      }
    } return r;
  };
  while (q.length) {
    const [c, i] = pop();
    if (done[i])
      continue;
    done[i] = 1;
    if (i === e)
      break;
    const x = i % w, y = (i / w) | 0;
    for (let dy = -1; dy < 2; dy++)
      for (let dx = -1; dx < 2; dx++) {
        if (!dx && !dy)
          continue;
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h)
          continue;
        const j = Y * w + X;
        const px = X + L, py = Y + T;
        const off = Math.abs((px - x0) * (y1 - y0) - (py - y0) * (x1 - x0)) / len;
        const n = c + (cost(py * W + px) + .004 * off * off / Math.max(4, len * .2)) * (dx && dy ? 1.414 : 1);
        if (n < D[j]) {
          D[j] = n;
          P[j] = i;
          push([n, j]);
        }
      }
  }
  const path = [];
  for (let i = e; i !== s && i >= 0; i = P[i])
    path.push([i % w + L, ((i / w) | 0) + T]);
  return path.reverse();
}
const snap = (p, r = 3) => {
  let best = p, bc = 1e9; for (let y = Math.round(p[1]) - r; y <= p[1] + r; y++)
    for (let x = Math.round(p[0]) - r; x <= p[0] + r; x++) {
      if (x < 0 || y < 0 || x >= W || y >= H)
        continue;
      const c = cost(y * W + x) + .03 * Math.hypot(x - p[0], y - p[1]);
      if (c < bc) {
        bc = c;
        best = [x, y];
      }
    } return best;
};
// drops little spurs: where the line comes back to where it was a moment ago
const clean = o => {
  let again = true; while (again) {
    again = false;
    const at = new Map();
    for (let i = 0; i < o.length; i++) {
      const k = Math.round(o[i][0]) + "," + Math.round(o[i][1]);
      const j = at.get(k);
      if (j !== undefined && i - j < 60 && i - j > 1) {
        o = [...o.slice(0, j + 1), ...o.slice(i + 1)];
        again = true;
        break;
      }
      if (j === undefined || i - j >= 60)
        at.set(k, i);
    }
  } return o;
};
// closed contour -> smooth polygon in the art's pixels
function trace(s) {
  const a = parse(s);
  const pts = a.map((p, i) => p[2] || a[(i + 1) % a.length][2] ? [p[0], p[1]] : snap(p));
  let out = [];
  for (let i = 0; i < a.length; i++) {
    const p = pts[(i + a.length - 1) % a.length], q = pts[i];
    const from = out.length;
    if (a[i][2]) {
      const n = Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1])));
      for (let k = 1; k <= n; k++)
        out.push([p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n]);
    }
    else
      out.push(...wire(p, q));
    for (let k = from; k < out.length; k++)
      out[k] = [out[k][0], out[k][1], a[i][2] === 2];
  }
  out = clean(out);
  const N = out.length, G = [1, 4, 6, 4, 1];
  return out.map((_, i) => {
    let x = 0, y = 0; for (let k = -2; k <= 2; k++) {
      const p = out[(i + k + N) % N];
      x += p[0] * G[k + 2];
      y += p[1] * G[k + 2];
    } return [x / 16, y / 16, _[2]];
  });
}
// the inked parts of a contour as open lines
const inkD = pts => {
  let s = "", on = false; for (let i = 0; i <= pts.length; i++) {
    const p = pts[i % pts.length];
    if (p[2]) {
      on = false;
      continue;
    }
    s += (on ? "L" : "M") + (p[0] + .5).toFixed(2) + " " + (p[1] + .5).toFixed(2);
    on = true;
  } return s;
};
const pathD = pts => "M" + pts.map(p => (p[0] + .5).toFixed(2) + " " + (p[1] + .5).toFixed(2)).join("L") + "Z";
// Outlines, clockwise, in the coordinates of enlarged views (V). "!" is a plain
// line drawn as ink, "~" a plain line hidden under another part; anything else
// follows the ink in the picture.
const PATHS = {};
PATHS.red = {
  out: `r 95,52 110,70 145,95 155,185 180,200 240,160 330,110 440,80 490,82 548,115 560,78 640,80 720,100 800,130 880,130 985,108 960,145 985,148 1030,120 1040,95 1120,55 1190,38 1253,38 1200,75 1170,105 1175,140 1135,165 1150,185 1185,175 1175,210 1195,235 1175,270 1185,310 1220,325 1200,345 1270,355 1350,355 1405,398 1340,405 1300,425 1280,450 1290,480 1335,490 1360,545 1240,550 1280,575 1320,585 1325,600 1380,630 1418,683 1350,655 1220,672 1195,652 1130,655 1098,685 1140,705 1060,735 960,760 880,760 865,740 780,730 730,725 725,708 680,705 660,690 660,675 635,675 600,730 500,765 420,795 355,840 350,860 365,960
 R 208,82 228,92 238,125 222,138 222,175 210,190 258,322 290,318 285,300 280,285 310,270 340,275 350,300 370,295 400,292 400,265 350,250 315,190 318,130 350,80 410,48 480,45 550,65 590,110 610,140 612,190 600,215 605,245 590,260 605,305 640,308 665,340 690,310 660,250 640,195 650,150 690,122 733,118 728,130 700,150 685,190 710,230 745,275 740,290 790,278 835,285 855,315 848,325 830,310 790,310 755,340 725,385 700,395 740,410 750,430 762,490 725,500 725,530 740,570 750,590 785,580 808,585 810,560 805,535 830,518 860,515 895,540 905,570 890,610 850,645 860,660 835,680 800,708 745,695 690,690 685,695 720,740 770,775 830,790 890,830 920,880 922,960 910,985 912,1060 895,1075 880,1010 855,1085 860,1140 865,1180 900,1200 955,1205
 W 722,208 !735,220 680,300 655,390 580,440 545,560 380,612 !300,625 170,680 0,722 n !402,953 !398,977 !397,990 !396,1004 !382,1004 !385,990 !390,976 !393,956 296,982 292,950 285,904 284,894 295,890 305,894 R 118,1475 130,1440 165,1400 190,1350 215,1290 235,1240 190,1180 215,1120 245,1095 262,1055 235,1035 190,1050 130,1130 105,1200 75,1100 62,1030 80,990 130,920 200,850 270,800 330,740 320,720 285,600 !264,505 240,492 200,480 160,440 130,380 130,330 98,295 112,205 130,210 128,180 125,95
 r 330,980 320,930 305,880 295,910 255,950 280,885 240,882 215,858 285,850 290,800 265,700 240,580 200,450 165,330 140,260 125,310 85,368 85,300 30,308 75,255 110,220 115,190 100,130 80,95`,
  holes: [`r 185,222 250,290 310,400 340,500 350,600 350,700 340,800 322,812 300,740 270,620 230,470 190,330 170,240`,
    `r 1020,265 1030,215 1090,200 1055,235 1045,265`, `r 1140,530 1165,512 1215,515 1225,522 1180,545`,
    `R 305,482 335,490 360,530 362,590 375,630 360,678 332,590`,
    `R 268,1408 275,1350 310,1290 335,1255 370,1250 385,1165 400,1130 418,1085 434,1090 470,1268 440,1285 n 404,863 !404,852 392,858 380,866 374,876`,
    `R 488,1120 512,1060 540,985 532,1122 600,1110 650,1062 700,1038 742,1042 752,1090 750,1180 738,1250 725,1262 690,1215 640,1228 522,1258`]
};
PATHS.green = { out: `g 45,345 75,335 110,355 170,400 225,445 270,470 330,480 400,495 445,515 455,455 500,370 545,310 548,280 530,255 !540,246 !505,245 487,260 495,283 522,285 520,300 485,305 457,275 460,235 490,208 530,203 570,220 585,235 !580,248 600,270 605,310 590,360 560,420 540,480 552,555 570,560 620,545 !622,540 !620,520 598,498 590,520 578,522 575,500 600,478 630,478 655,500 660,538 690,535 712,545 725,500 735,480 700,478 660,440 643,390 648,330 665,300 650,295 640,262 655,225 668,215 660,200 645,185 660,168 685,180 690,195 700,200 695,175 710,168 735,172 738,190 735,205 755,185 780,175 757,155 790,150 800,140 780,120 790,85 808,105 815,90 808,60 820,40 838,60 838,100 828,130 865,110 850,140 862,145 855,165 880,150 920,135 960,138 1000,165 1010,190 1025,190 1025,220 1045,245 1073,240 1055,270 1040,295 1005,300 1030,320 1052,370 1050,430 1020,480 995,485 985,500 1000,545 1020,545 1055,545 1065,575 1100,590 1105,610 1130,625 1140,650 1170,700 1210,735 1260,750 1300,835 1285,855 1220,868 1160,850 1125,835 ~1090,842 ~1090,900 ~640,900 ~560,900 ~470,900 450,915 400,905 350,880 310,820 290,750 270,700 240,680 215,700 205,730 213,760 190,735 183,700 205,660 250,642 300,655 340,700 360,770 400,815 450,825 500,805 530,790 545,720 515,715 500,693 440,650 380,620 310,570 240,520 180,505 130,470 80,420 50,380`, holes: [] };
PATHS.purple = {
  out: `p 343,248 390,210 455,180 480,165 500,130 560,90 620,65 655,60 665,85 690,90 725,100 735,110 740,65 780,110 800,160 830,195 858,225 830,260 790,280 768,285 775,300 760,350 750,375 755,400 775,425 810,425 830,400 815,370 825,350 850,345 878,370 860,375 865,395 900,375 932,358 940,335 975,310 1010,298 1022,305 1060,270 1120,245 1165,210 1210,185 1250,155 1268,147 1285,150 1285,175 1265,215 1245,260 1215,270 1180,290 1150,315 1110,335 1070,370 1060,385 1068,420 1060,450 1020,480 985,500 960,485 930,510 880,545 830,580 808,600 805,625 850,665 910,665 960,630 1010,608 1060,608 1105,630 1125,680 1115,725 1080,745 1062,735 1085,715 1092,680 1070,650 1020,655 960,700 900,745 840,757 790,745 778,730 765,790 790,850 840,895 890,910 945,940 970,985 970,1040 1000,1090 1050,1090 1090,1060 1100,1010 1080,985 1050,985 1045,1010 1030,1005 1030,980 1060,962 1100,970 1135,1010 1140,1070 1110,1130 1060,1165 1000,1165 965,1145 962,1195 942,1212 930,1180 920,1220 905,1270 ~880,1310 ~796,1345 t ~345,650 345,600 365,500 383,400 383,325 337,278 325,320 300,360 240,415 190,465 175,510 178,570 205,620 ~220,665 ~100,665 p 632,1355 625,1300 650,1240 668,1192 604,1212 612,1092 545,1215 465,1205 ~455,1225 ~425,1232 ~408,1222 ~432,1160 ~436,1080 ~448,1010 ~450,905 ~425,870 ~402,846 ~425,805 410,802 335,792 295,770 292,740 ~304,716 ~322,696 ~349,671 ~372,655 ~391,633 ~427,588 ~435,560 ~437,520 ~428,494 440,485 428,450 430,425 455,425 465,365 430,395 380,425 318,430 335,395 370,365 340,360 295,345 380,318 440,318 465,320 430,305 370,270`, holes: [],
  chunk: `W 408,284 !440,280 !545,250 !722,206 740,222 855,240 865,250 962,235 975,190 1080,145 1220,100 1425,32 1450,65 1345,220 1330,250 1230,340 1130,410 1060,500 1035,570 900,592 !825,612 !720,650 590,690 575,660 500,625 380,612 !305,570 !300,480 330,390 400,290`
};
PATHS.blue = {
  out: `b 750,42 830,45 900,75 950,120 978,190 978,250 950,310 900,340 !862,340 !890,352 !935,370 985,385 1060,400 1130,395 1180,382 1200,350 1180,290 1130,230 1097,180 1100,120 1130,80 1180,68 1220,85 1228,115 1215,130 1195,105 1160,110 1150,140 1180,190 1230,215 1270,270 1300,330 1303,362 ~1236,400 ~1172,445 !1112,508 !1048,575 985,592 1025,640 1015,690 1000,780 1030,810 1045,870 1035,900 1060,920 1080,900 1130,905 1165,950 1213,1050 1190,1080 !1150,1050 !1100,1010 !1050,970 ~1000,935 ~940,945 ~792,935 ~792,1068 !740,1072 650,1110 575,1145 580,1180 560,1210 ~600,1230 ~590,1290 ~385,1330 385,1240 385,1170 380,1090 420,1040 500,980 590,930 645,895 640,850 630,792 604,826 580,864 545,900 500,932 455,953 380,968 310,950 240,910 180,850 130,850 90,890 95,930 130,960 115,970 75,950 57,890 80,830 130,790 190,782 260,810 330,850 400,860 470,820 520,760 540,700 540,650 420,690 380,690 340,705 285,700 270,680 230,675 185,640 170,580 190,510 230,460 290,440 285,405 298,380 320,320 370,270 400,200 395,160 360,145 330,165 320,195 305,185 300,150 330,110 380,95 430,110 460,160 460,220 420,310 390,380 400,420 445,480 455,470 500,450 540,435 500,425 470,405 468,375 485,370 500,400 540,410 578,375 565,345 555,320 570,290 560,265 548,235 570,200 590,140 640,90 690,55`, holes: [],
  leg: `b 640,900 590,930 500,980 420,1040 380,1090 385,1170 385,1240 ~385,1330 ~590,1290 ~600,1230 560,1210 580,1180 575,1145 650,1110 740,1072 !808,1068 ~808,900`,
  low: `b 545,700 520,760 470,820 400,860 330,850 260,810 190,782 130,790 80,830 57,890 75,950 115,970 130,960 95,930 90,890 130,850 180,850 240,910 310,950 380,968 455,953 500,932 545,900 580,864 604,826 630,792 ~640,740 ~590,690`,
  hand: `h 470,372 500,385 560,470 590,560 570,680 520,760 440,765 370,778 310,750 295,725 200,700 110,620 65,510 80,390 140,290 220,220 330,188 340,150 335,110 350,82 400,85 470,95 520,140 545,215 520,280 480,295 455,300 420,345 400,375`,
  chunk: `n 105,928 140,914 175,900 215,884 254,869 259,874 252,895 262,891 270,896 284,897 295,890 305,894 319,891 345,884 375,875 !368,898 !374,921 !357,938 !362,963 !326,973 296,982 !270,972 !246,958 240,957 195,972 !183,960 !181,944 !120,966 !84,962`
};
PATHS.boot = `R 742,995 ~780,992 ~860,990 910,985 912,1060 895,1075 880,1010 855,1085 860,1140 865,1180 900,1200 955,1205 ~955,1225 ~738,1262 740,1250 750,1180 752,1090 ~748,1060 738,1040`;
PATHS.greenlow = [`b ~900,-10 ~1080,-10 1088,100 1093,212 1062,208 !1060,228 1095,232 1112,290 1150,335 1186,385 ~1150,400 ~900,400`, `b ~575,20 548,110 545,175 505,240 490,165 437,110 470,50 ~490,15`, `b ~636,15 668,70 ~680,110 ~780,110 ~780,15`];
const K = 3;
const BOX = { red: [224, 140, 430, 872], green: [40, 370, 340, 228], greenlow: [40, 370, 340, 320], purple: [484, 455, 352, 500], blue: [50, 580, 374, 410] };
await load();
const [BW, BH] = [W * K, H * K];
const big = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).resize(BW, BH, { kernel: "lanczos3" }).sharpen({ sigma: 1.6, m1: .6, m2: 1.6 }).raw().toBuffer();
const T = s => trace(s);
const move = (pts, f) => pts.map(p => [...f(p[0], p[1]), p[2]]);
async function figure(n) {
  const [l, t, w, h] = BOX[n], CW = w * K, CH = h * K;
  const out = new Float32Array(CW * CH * 4);
  const ras = async (inner) => (await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${CW}" height="${CH}" viewBox="${l} ${t} ${w} ${h}">${inner}</svg>`)).ensureAlpha().extractChannel(3).raw().toBuffer());
  // pts: dest contour(s); inv: dest -> art; tone: colour change; flat: solid colour
  const layer = async (list, { inv, tone, flat, ink = 2.4, clip } = {}) => {
    const D = list.map(pathD).join(" "), I = list.map(inkD).join(" ");
    const [fill, stroke] = await Promise.all([ras(`<path fill-rule="evenodd" d="${D}" fill="#fff"/><path d="${I}" fill="none" stroke="#fff" stroke-width="${ink}" stroke-linejoin="round" stroke-linecap="round"/>`), ras(`<path d="${I}" fill="none" stroke="#fff" stroke-width="${ink * .8}" stroke-linejoin="round" stroke-linecap="round"/>`)]);
    for (let y = 0; y < CH; y++)
      for (let x = 0; x < CW; x++) {
        const i = y * CW + x;
        let a = fill[i] / 255;
        if (!a)
          continue;
        let X = l + (x + .5) / K, Y = t + (y + .5) / K;
        if (clip)
          a *= clip(X, Y);
        if (!a)
          continue;
        let c;
        if (flat)
          c = flat(X, Y);
        else {
          if (inv)
            [X, Y] = inv(X, Y);
          const fx = Math.min(BW - 1.01, Math.max(0, X * K - .5)), fy = Math.min(BH - 1.01, Math.max(0, Y * K - .5)), ix = fx | 0, iy = fy | 0, u = fx - ix, v = fy - iy;
          c = [0, 1, 2].map(k => { const q = (iy * BW + ix) * 3 + k; return (big[q] * (1 - u) + big[q + 3] * u) * (1 - v) + (big[q + BW * 3] * (1 - u) + big[q + BW * 3 + 3] * u) * v; });
        }
        if (tone)
          c = tone(c, X, Y);
        const s = stroke[i] / 255 * .86, o = i * 4, A = out[o + 3];
        const na = a + A * (1 - a);
        for (let k = 0; k < 3; k++) {
          const q = c[k] * (1 - s) + [11, 10, 16][k] * s;
          out[o + k] = (q * a + out[o + k] * A * (1 - a)) / na;
        }
        out[o + 3] = na;
      }
  };
  const p = PATHS[n];
  if (n === "greenlow")
    await layer(p.map(T));
  if (n === "red" || n === "green")
    await layer([p.out, ...p.holes].map(T));
  if (n === "purple") {
    const noise = (x, y) => Math.sin(x * .9 + y * .35) * Math.sin(y * .7 - x * .2) * 2.2;
    const coat = (x, y) => (y > 640 ? [52, 49, 60] : [60, 58, 69]).map((v, k) => v + noise(x, y) - (y > 640 ? 3 : 0)), pants = (x, y) => [62, 55, 70].map(v => v + noise(x, y) - Math.max(0, (596 - x) * .35));
    await layer([T("p ~470,900 ~600,1000 ~560,1080 ~470,1190 !436,1262 ~430,1330 ~335,1330 !343,1250 !362,1175 !392,1100 !420,1040 !440,990")], { flat: pants, ink: 3 });
    await layer([T("p ~470,790 ~470,990 !447,1003 !424,962 !404,905 !398,860 !408,820 !424,796")], { flat: coat, ink: 3 });
    await layer([T("p ~470,560 ~450,700 ~400,760 ~320,770 !291,738 !297,702 !318,655 !343,592 !366,536 !392,503 !428,488 ~470,500")], { flat: coat, ink: 3 });
    await layer([p.out].map(T));
    const dx = 88 / 3.8, dy = 66 / 3.8, b = T(PATHS.boot);
    await layer([move(b, (x, y) => [x + dx, y + dy])], { inv: (x, y) => [x - dx, y - dy], tone: c => { const m = .3 * c[0] + .59 * c[1] + .11 * c[2]; return [m * .62 + c[0] * .2 + 6, m * .6 + c[1] * .14 + 4, m * .66 + c[2] * .16 + 8]; } });
    await layer([T(p.chunk)]);
  }
  if (n === "blue") {
    const cx = 238.2;
    const low = T(p.low);
    await layer([move(low, (x, y) => [2 * cx - x - 12, y + 4])], { inv: (x, y) => [2 * cx - 12 - x, y - 4], tone: c => c.map(v => v * .94) });
    const leg = T(p.leg);
    await layer([move(leg, (x, y) => [2 * cx - x, y])], { inv: (x, y) => [2 * cx - x, y] });
    await layer([p.out].map(T));
    const a = -.5, ca = Math.cos(a), sa = Math.sin(a), c0 = [133, 734], c1 = [331, 697], k = 1;
    await layer([move(T(p.hand), (x, y) => { const u = -(x - c0[0]) * k, v = (y - c0[1]) * k; return [c1[0] + u * ca - v * sa, c1[1] + u * sa + v * ca]; })], { inv: (x, y) => { const u = x - c1[0], v = y - c1[1]; const U = (u * ca + v * sa) / k, V = (-u * sa + v * ca) / k; return [c0[0] - U, c0[1] + V]; } });
    await layer([T(p.chunk)]);
  }
  const buf = Buffer.alloc(CW * CH * 4);
  for (let i = 0; i < CW * CH; i++) {
    for (let k = 0; k < 3; k++)
      buf[i * 4 + k] = Math.max(0, Math.min(255, Math.round(out[i * 4 + k])));
    buf[i * 4 + 3] = Math.round(out[i * 4 + 3] * 255);
  }
  return sharp(buf, { raw: { width: CW, height: CH, channels: 4 } }).png({ compressionLevel: 3 }).toBuffer();
}
const FIG = {};
await Promise.all(Object.keys(BOX).map(async (n) => { FIG[n] = await figure(n); }));
fs.mkdirSync(OUT, { recursive: true });
const Q = 1.8;
const parts = [];
let y = 0;
const rw = Math.round(BOX.red[2] * Q);
for (const n of ["red", "purple", "blue", "green"]) {
  const [l, t, w, h] = BOX[n];
  const W = Math.round(w * Q), H = Math.round(h * Q);
  const left = n === "red" ? 0 : rw + 4, top = n === "red" ? 0 : y;
  if (n !== "red")
    y += H + 4;
  parts.push({ input: await sharp(FIG[n]).resize(W, H, { kernel: "lanczos3" }).png().toBuffer(), left, top });
}
const CW = rw + 4 + Math.round(374 * Q), CH = Math.max(y, Math.round(872 * Q));
await sharp({ create: { width: CW, height: CH, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(parts).webp({ quality: 84, alphaQuality: 90, effort: 6, smartSubsample: true }).toFile(OUT + "crew.webp");
const gx = 40, gy = 145, gw = 796, gh = 866;
const g = await Promise.all(["purple", "greenlow", "green", "blue", "red"].map(async (n) => { const [l, t, w, h] = BOX[n]; const cl = Math.max(0, gx - l), ct = Math.max(0, gy - t); return { input: await sharp(FIG[n]).extract({ left: cl * 3, top: ct * 3, width: (w - cl) * 3, height: (Math.min(h, gy + gh - t) - ct) * 3 }).png().toBuffer(), left: (l + cl - gx) * 3, top: (t + ct - gy) * 3 }; }));
const full = await sharp({ create: { width: gw * 3, height: gh * 3, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(g).png().toBuffer();
await sharp(full).resize(960).webp({ quality: 82, alphaQuality: 90, effort: 6 }).toFile(OUT + "together.webp");
