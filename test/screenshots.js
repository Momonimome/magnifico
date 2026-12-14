// Regenerate the images in docs/: two screenshots, a social preview card, and a scroll-through
// preview as animated WebP (for the README) and MP4 (for sharing).
//   node test/screenshots.js           everything
//   node test/screenshots.js stills    only the three PNGs
// The WebP and MP4 need FFmpeg; set FFMPEG_PATH if it is not on PATH. Without it they are skipped.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.js';
import { serve } from './server.js';

const DOCS = fileURLToPath(new URL('../docs/', import.meta.url));
const FFMPEG_CANDIDATES = [process.env.FFMPEG_PATH, 'ffmpeg', 'C:/ffmpeg/bin/ffmpeg.exe'].filter(Boolean);
const ffmpeg = FFMPEG_CANDIDATES.find((p) => { try { execFileSync(p, ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } });
const stillsOnly = process.argv.includes('stills');
const { port, close: stopServer } = await serve(0);
fs.mkdirSync(DOCS, { recursive: true });

// Load the page and wait until it has booted, every image has decoded and the intro has played.
// Headless Chrome hides scrollbars but still reserves their gutter (html has scrollbar-gutter: stable), which would
// leave a bare paper strip down the right edge. Drop the gutter, as on a platform with overlay scrollbars.
const NO_GUTTER = `document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style');
  s.textContent = 'html { scrollbar-gutter: auto; }'; document.head.appendChild(s); })`;

// extra CSS for one capture only (the site's own files are never touched)
const withCss = (css) => `document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style');
  s.textContent = ${JSON.stringify(css)}; document.head.appendChild(s); })`;

async function open(cfg, { waitAll = true, css = '' } = {}) {
  const b = await launch(cfg);
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: NO_GUTTER });
  if (css) await b.send('Page.addScriptToEvaluateOnNewDocument', { source: withCss(css) });
  await b.send('Page.navigate', { url: `http://127.0.0.1:${port}/?debug` });
  b.ready = async () => {
    let last = -1, since = Date.now();
    for (const t0 = Date.now(); Date.now() - t0 < 90_000; await sleep(150)) {
      const s = await b.evaluate(`(() => { const M = window.__magnifico; return M ? { ok: M.booted && !document.body.classList.contains('is-loading'), n: M.loaded } : { ok: false, n: 0 }; })()`).catch(() => ({ ok: false, n: 0 }));
      if (s.n !== last) { last = s.n; since = Date.now(); }
      if (s.ok && (!waitAll || Date.now() - since > 1500)) return;
    }
  };
  b.goto = async (p, settle = 1800) => {
    await b.evaluate(`(() => { const M = window.__magnifico, r = document.querySelector('.film').offsetHeight - innerHeight;
      M.lenis ? M.lenis.scrollTo(${p} * r, { immediate: true, force: true }) : window.scrollTo(0, ${p} * r); })()`);
    await sleep(settle);
  };
  await b.ready();
  await sleep(3200);   // the ink wash, then the word condenses
  return b;
}

// ---- stills: the name behind the mountain, which is the moment the site is built around
{
  const b = await open({ width: 1440, height: 900 });
  await b.screenshot(path.join(DOCS, 'screenshot.png'));
  await b.close();
}
{
  const b = await open({ width: 390, height: 844, dpr: 2, mobile: true });
  await b.screenshot(path.join(DOCS, 'screenshot-mobile.png'));
  await b.close();
}
// The link-preview card is the same moment without the page furniture: no nav, no scroll cue, no body copy,
// just the name, the mountain, the house and the address.
{
  const b = await open({ width: 1280, height: 640 }, { css: '.nav, .scroll-cue, .hero-line { visibility: hidden !important; }' });
  await b.screenshot(path.join(DOCS, 'social-preview.png'));
  await b.close();
}
console.log('docs: screenshot.png, screenshot-mobile.png, social-preview.png');

if (stillsOnly || !ffmpeg) {
  if (!stillsOnly) console.log('FFmpeg not found (set FFMPEG_PATH): skipped preview.mp4 and preview.webp');
  stopServer();
  process.exit(0);
}

// ---- scroll-through, recorded with the DevTools screencast: the drawing, the wash, then the flight
const cfg = { width: 1280, height: 800 };
const b = await launch(cfg);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'magnifico-cast-'));
const shots = [];
b.on((m) => {
  if (m.method !== 'Page.screencastFrame') return;
  const file = path.join(tmp, `f${String(shots.length).padStart(5, '0')}.jpg`);
  fs.writeFileSync(file, Buffer.from(m.params.data, 'base64'));
  shots.push({ file, t: m.params.metadata.timestamp });
  b.send('Page.screencastFrameAck', { sessionId: m.params.sessionId }).catch(() => {});
});
const cast = (on) => b.send(on ? 'Page.startScreencast' : 'Page.stopScreencast', on ? { format: 'jpeg', quality: 88, everyNthFrame: 1 } : {});
await b.send('Page.addScriptToEvaluateOnNewDocument', { source: NO_GUTTER });
await cast(true);
await b.send('Page.navigate', { url: `http://127.0.0.1:${port}/?debug` });
// the loader draws the house and the wash soaks it in colour; stop recording while the rest of the flight streams in
while (!(await b.evaluate(`!!(window.__magnifico && window.__magnifico.booted)`).catch(() => false))) await sleep(100);
await sleep(4600);
await cast(false);
let last = -1, since = Date.now();
for (const t0 = Date.now(); Date.now() - t0 < 90_000 && Date.now() - since < 1500; await sleep(150)) {
  const n = await b.evaluate('window.__magnifico.loaded');
  if (n !== last) { last = n; since = Date.now(); }
}
await cast(true);
await sleep(600);
const glide = (p, duration) => b.evaluate(`new Promise((done) => { const r = document.querySelector('.film').offsetHeight - innerHeight;
  window.__magnifico.lenis.scrollTo(${p} * r, { duration: ${duration}, easing: (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2), onComplete: () => done() }); })`);
const holdPip = async (ms) => {
  const r = await b.evaluate(`(() => { const r = document.querySelector('.pip-frame').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y });
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1, buttons: 1 });
  await sleep(ms);
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: cfg.height / 2 });
};
// [progress, glide seconds, hold seconds]
const tour = [[0.14, 3.0, 0.6], [0.3, 2.6, 0.6], 'pip', [0.45, 2.2, 0.8], [0.555, 1.8, 2.4], [0.72, 2.6, 1.0], [0.84, 2.2, 1.6], [1, 2.6, 1.2]];
for (const step of tour) {
  if (step === 'pip') { await holdPip(1600); await sleep(600); continue; }
  const [p, duration, hold] = step;
  await glide(p, duration);
  await sleep(hold * 1000);
}
await b.evaluate(`new Promise((done) => window.__magnifico.lenis.scrollTo(document.documentElement.scrollHeight, { duration: 3.2, onComplete: () => done() }))`);
await sleep(1800);
await cast(false);
await b.close();
stopServer();

// concat list with each frame's real on-screen duration (the pause while frames streamed in is cut)
const list = shots.map((s, i) => `file '${s.file.replace(/\\/g, '/')}'\nduration ${Math.min(0.25, (shots[i + 1]?.t ?? s.t + 0.04) - s.t).toFixed(4)}`);
list.push(`file '${shots.at(-1).file.replace(/\\/g, '/')}'`);
const listFile = path.join(tmp, 'list.txt');
fs.writeFileSync(listFile, list.join('\n'));
console.log(`recorded ${shots.length} frames`);

const run = (args) => execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, ...args], { stdio: 'inherit' });
// Kept small on purpose (about 1-2 MB each). Animated WebP is far smaller than a GIF and GitHub renders it in READMEs.
run(['-vf', 'fps=30,scale=960:-2:flags=lanczos,format=yuv420p', '-c:v', 'libx264', '-crf', '28', '-preset', 'slow', '-movflags', '+faststart', path.join(DOCS, 'preview.mp4')]);
run(['-vf', 'setpts=PTS/1.5,fps=12,scale=800:-1:flags=lanczos', '-c:v', 'libwebp_anim', '-quality', '65', '-compression_level', '6', '-loop', '0', path.join(DOCS, 'preview.webp')]);
fs.rmSync(tmp, { recursive: true, force: true });
for (const f of ['preview.mp4', 'preview.webp']) console.log(`docs/${f}: ${(fs.statSync(path.join(DOCS, f)).size / 1048576).toFixed(1)} MB`);
