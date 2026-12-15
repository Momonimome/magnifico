// The ink page's figures are windows onto the photo frames under it (WINDOWS in js/app.js). This checks, offline,
// how much photograph each window may show (WIN_ALPHA) and still read as large text on the ink.
//   node test/windows.js                    print the largest alpha per figure, for every frame under the page
//   node test/windows.js --write            ... and write it into WIN_ALPHA in js/app.js
//   node test/windows.js --sheet out.png    ... and a contact sheet of the crops, for art direction
// Set FFMPEG_PATH if ffmpeg is not on PATH. No dependencies.
//
// A window is (1 - a)·paper + a·photo, blended with darken over the paper figure. Its darkest 5% must be at least 3:1
// against the ink (large-text AA: relative luminance 0.1495, about sRGB 108; the target here keeps a margin, TARGET);
// a is at most 0.8, so the lift never falls below the ink and the ink around the glyphs stays exact.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const APP = path.join(ROOT, 'js/app.js');
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const args = process.argv.slice(2);
const write = args.includes('--write');
const sheetAt = args.includes('--sheet') ? args[args.indexOf('--sheet') + 1] : null;

// the WINDOWS table, read from the page itself so there is one source of truth
const app = fs.readFileSync(APP, 'utf8');
const table = /const WINDOWS = (\[[\s\S]*?\n {2}\]);/.exec(app);
if (!table) throw new Error('WINDOWS not found in js/app.js');
const WINDOWS = new Function(`return ${table[1]}`)();
const NAMES = ['6', '18 m', '40 m'];

const PAPER = [247, 246, 242], INK = [27, 36, 41], MAX_ALPHA = 0.8;
const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const lum = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
// 3:1 is the floor, measured on screen by test/scroll.test.js. The crop is resampled to the screen and the glyphs cover
// only part of it (their darkest 5% can be darker than the whole crop's), so the target here keeps a margin.
const TARGET = 3.2, NEED = TARGET * (lum(...INK) + 0.05) - 0.05;

// Each figure's box (width / height), measured in the page at 1440 x 900 and 390 x 844: the canvas spans the figure's
// text and the mask's height, so the crop's height follows from its width. They scale with the type, not the screen.
const SETS = [
  { name: 'desktop', dir: 'frames', w: 1280, h: 720, ch: 648, n: 121, aspect: [0.536, 1.297, 1.297] },
  { name: 'mobile', dir: 'frames-mobile', w: 960, h: 540, ch: 486, n: 90, aspect: [0.483, 1.247, 1.247] },
];
// the camera under the page: the page rises from p 0.46 (v 0.49) and is gone at 0.60 (v 0.60)
const V0 = 0.49, V1 = 0.60;

const keyed = (keys, v, j) => {
  if (v <= keys[0][0]) return keys[0][j];
  for (let i = 1; i < keys.length; i++) if (v <= keys[i][0]) {
    const a = keys[i - 1], b = keys[i];
    return a[j] + ((b[j] - a[j]) * (v - a[0])) / (b[0] - a[0]);
  }
  return keys[keys.length - 1][j];
};
// the source rect exactly as drawWindows() computes it, inside the cropped frame
function rectOf(set, k, v) {
  const iw = set.w, ih = set.ch, [cx, cy, s] = [1, 2, 3].map((j) => keyed(WINDOWS[k], v, j));
  let sw = s * iw, sh = sw / set.aspect[k];
  if (sh > ih) { sw *= ih / sh; sh = ih; }
  if (sw > iw) { sh *= iw / sw; sw = iw; }
  const sx = Math.min(Math.max(cx * iw - sw / 2, 0), iw - sw), sy = Math.min(Math.max(cy * ih - sh / 2, 0), ih - sh);
  return { sx, sy, sw, sh };
}
const decode = (file, w, h) => {
  const buf = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBuffer: 64 << 20 });
  if (buf.length !== w * h * 3) throw new Error(`${file} is not ${w} x ${h}`);
  return buf;
};
// the 5th-percentile relative luminance of a rect lifted by alpha a
const LIN = Float64Array.from({ length: 2561 }, (_, i) => lin(i / 10));   // lin() at a tenth of a level
const p5 = (px, w, r, a) => {
  const x0 = Math.round(r.sx), y0 = Math.round(r.sy), x1 = Math.round(r.sx + r.sw), y1 = Math.round(r.sy + r.sh);
  const ls = new Float64Array((x1 - x0) * (y1 - y0));
  const up = (v, i) => LIN[Math.round(((1 - a) * PAPER[i] + a * v) * 10)];
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const o = (y * w + x) * 3;
    ls[n++] = 0.2126 * up(px[o], 0) + 0.7152 * up(px[o + 1], 1) + 0.0722 * up(px[o + 2], 2);
  }
  ls.sort();
  return ls[Math.floor(n * 0.05)];
};

const frames = [];
for (const set of SETS) {
  const i0 = Math.floor(V0 * (set.n - 1)), i1 = Math.ceil(V1 * (set.n - 1));
  for (let i = i0; i <= i1; i++) {
    const file = path.join(ROOT, set.dir, `frame_${String(i + 1).padStart(4, '0')}.webp`);
    frames.push({ set, i, v: i / (set.n - 1), px: decode(file, set.w, set.h) });
  }
}

// the largest alpha (in steps of 0.01) at which every frame's darkest 5% still reaches the target
const alpha = NAMES.map((name, k) => {
  let a = MAX_ALPHA;
  const worst = () => frames.reduce((m, f) => { const l = p5(f.px, f.set.w, rectOf(f.set, k, f.v), a); return l < m.l ? { l, f } : m; }, { l: Infinity });
  let w = worst();
  const at08 = w;
  while (w.l < NEED && a > 0.05) { a = +(a - 0.01).toFixed(2); w = worst(); }
  console.log(`${name.padEnd(5)} alpha ${a.toFixed(2)}  darkest 5% ${w.l.toFixed(4)} (${((w.l + 0.05) / (lum(...INK) + 0.05)).toFixed(2)}:1) at ${w.f.set.name} frame ${w.f.i + 1};`
    + ` at ${MAX_ALPHA} it is ${at08.l.toFixed(4)} (${((at08.l + 0.05) / (lum(...INK) + 0.05)).toFixed(2)}:1, ${at08.f.set.name} frame ${at08.f.i + 1})`);
  return a;
});
console.log(`${frames.length} frames (${SETS.map((s) => `${s.name} ${frames.filter((f) => f.set === s).map((f) => f.i + 1).filter((x, j, a) => !j || j === a.length - 1).join('-')}`).join(', ')}); ${TARGET}:1 needs ${NEED.toFixed(4)}`);
console.log(`const WIN_ALPHA = [${alpha.map((a) => a.toFixed(2)).join(', ')}];`);

if (write) {
  const out = app.replace(/const WIN_ALPHA = \[[^\]]*\];/, `const WIN_ALPHA = [${alpha.map((a) => a.toFixed(2)).join(', ')}];`);
  fs.writeFileSync(APP, out);
  console.log(out === app ? 'js/app.js: WIN_ALPHA unchanged' : 'js/app.js: WIN_ALPHA written');
}

// Contact sheet: one row per frame (every second one): the frame with the three rects outlined, then each lifted crop.
if (sheetAt) {
  const TW = 384, CH = 194, GAP = 6;
  const rows = frames.filter((f, j) => j % 2 === 0);
  const cellW = rows.map((f) => [0, 1, 2].map((k) => Math.round(CH * f.set.aspect[k])));
  const W = TW + GAP + Math.max(...cellW.map((c) => c.reduce((a, b) => a + b + GAP, 0)));
  const H = rows.length * (CH + GAP);
  const out = Buffer.alloc(W * H * 3, 27);
  const put = (x, y, c) => { if (x >= 0 && y >= 0 && x < W && y < H) { const o = (y * W + x) * 3; out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; } };
  // bilinear sample of a source pixel
  const sample = (f, x, y) => {
    const w = f.set.w, x0 = Math.min(Math.floor(x), w - 2), y0 = Math.min(Math.floor(y), f.set.h - 2), tx = x - x0, ty = y - y0;
    return [0, 1, 2].map((i) => {
      const g = (xx, yy) => f.px[(yy * w + xx) * 3 + i];
      return (g(x0, y0) * (1 - tx) + g(x0 + 1, y0) * tx) * (1 - ty) + (g(x0, y0 + 1) * (1 - tx) + g(x0 + 1, y0 + 1) * tx) * ty;
    });
  };
  const COL = [[255, 170, 60], [60, 200, 255], [255, 255, 255]];
  rows.forEach((f, r) => {
    const top = r * (CH + GAP), k0 = f.set.w / TW, th = Math.round(f.set.ch / k0);
    for (let y = 0; y < Math.min(th, CH); y++) for (let x = 0; x < TW; x++) put(x, top + y, sample(f, x * k0, y * k0));
    let x = TW + GAP;
    for (let k = 0; k < 3; k++) {
      const rc = rectOf(f.set, k, f.v), cw = cellW[r][k];
      for (let t = 0; t <= 1; t += 1 / 400) for (const [px, py] of [[rc.sx + t * rc.sw, rc.sy], [rc.sx + t * rc.sw, rc.sy + rc.sh], [rc.sx, rc.sy + t * rc.sh], [rc.sx + rc.sw, rc.sy + t * rc.sh]]) put(Math.round(px / k0), top + Math.round(py / k0), COL[k]);
      for (let y = 0; y < CH; y++) for (let xx = 0; xx < cw; xx++) {
        const c = sample(f, rc.sx + ((xx + 0.5) / cw) * rc.sw - 0.5, rc.sy + ((y + 0.5) / CH) * rc.sh - 0.5);
        put(x + xx, top + y, c.map((v, i) => (1 - alpha[k]) * PAPER[i] + alpha[k] * v));
      }
      x += cw + GAP;
    }
  });
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-i', 'pipe:0', sheetAt], { input: out });
  console.log(`contact sheet: ${sheetAt} (${rows.length} frames)`);
}
