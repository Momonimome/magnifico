// Render the architect's drawings with the site's own shader (js/draw-gl.js) in headless Chrome, so the loader,
// the ending and the 2D fallback are drawn in the same hand as the live drawing. Node 22+, no dependencies.
//   node test/render-drawings.js                 regenerate frames-line/: 61 drawings of every second desktop frame,
//                                                960 x 486, and line_0001 (the loader's) at 1280 x 648
//   node test/render-drawings.js --sheet [--old <dir>]
//                                                contact sheet: today's raster (the drawings in frames-line/, or in
//                                                <dir>) against the live drawing, desktop and phone crops, 9 frames
//   node test/render-drawings.js --strip [mobile]
//                                                every frame through the phone's crop as a WebM, to judge boil
//                                                (the 121 desktop frames, or the phone's own 90 with "mobile")
//   --out <dir>   where --sheet and --strip write (default: drawings-review/)
//   --s1=0.6 --g0=0.02 ...   try XDoG parameters without editing js/draw-gl.js (any key of MagnificoDraw.P)
// Needs Chrome with WebGL2 (CHROME_PATH) and FFmpeg for frames-line/ and --strip (FFMPEG_PATH).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.js';
import { serve } from './server.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const has = (n) => args.includes(n);
const value = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
const params = args.filter((a) => /^--\w+=/.test(a)).map((a) => a.slice(2)).join('&');
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const out = path.resolve(value('--out', 'drawings-review'));
const pad = (n) => String(n).padStart(4, '0');
const save = (file, dataUrl) => fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'magnifico-drawings-'));

const { port, close: stop } = await serve(0);
const b = await launch({ width: 800, height: 600 });
try {
  await b.send('Page.navigate', { url: `http://127.0.0.1:${port}/test/render-drawings.html${params ? `?${params}` : ''}` });
  let ready;
  for (let i = 0; i < 150 && ready === undefined; i++) { await sleep(100); ready = await b.evaluate('window.ready').catch(() => undefined); }
  if (!ready) throw new Error(`no WebGL2 renderer in this Chrome${b.errors.length ? ': ' + b.errors.join('; ') : ''}`);

  if (has('--sheet')) {
    // even desktop frames, so each has a drawing in frames-line/
    const FRAMES = [0, 14, 30, 44, 60, 74, 90, 104, 120];
    const oldDir = path.resolve(value('--old', path.join(ROOT, 'frames-line')));
    const old = Object.fromEntries(FRAMES.map((f) => [f, `data:image/webp;base64,${fs.readFileSync(path.join(oldDir, `line_${pad(f + 1)}.webp`)).toString('base64')}`]));
    const r = await b.evaluate(`window.sheet(${JSON.stringify(FRAMES)}, ${JSON.stringify(old)})`);
    fs.mkdirSync(path.join(out, 'tiles'), { recursive: true });
    save(path.join(out, 'sheet.png'), r.sheet);
    for (const t of r.tiles) save(path.join(out, 'tiles', `${t.name}.png`), t.png);
    console.log(`sheet: ${path.join(out, 'sheet.png')} (${r.tiles.length} tiles in ${path.join(out, 'tiles')})`);
  } else if (has('--strip')) {
    const mobile = value('--strip', '') === 'mobile', n = mobile ? 90 : 121;
    for (let i = 0; i < n; i++) save(path.join(tmp, `s_${pad(i)}.png`), await b.evaluate(`window.stripFrame(${i}, '${mobile ? 'frames-mobile' : 'frames'}', ${n})`));
    fs.mkdirSync(out, { recursive: true });
    const file = path.join(out, `strip${mobile ? '-mobile' : ''}.webm`);
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-framerate', '24', '-i', path.join(tmp, 's_%04d.png'),
      '-c:v', 'libvpx-vp9', '-crf', '24', '-b:v', '0', '-pix_fmt', 'yuv420p', file], { stdio: 'inherit' });
    console.log(`strip: ${file} (${n} frames at 24 fps)`);
  } else {
    // drawing k is desktop frame 2k; the loader's drawing (line_0001) is rendered at the desktop frame's own size
    const dir = path.join(ROOT, 'frames-line');
    let bytes = 0;
    for (let k = 0; k < 61; k++) {
      const [w, h] = k === 0 ? [1280, 648] : [960, 486];
      const png = path.join(tmp, `line_${pad(2 * k + 1)}.png`), webp = path.join(dir, `line_${pad(2 * k + 1)}.webp`);
      save(png, await b.evaluate(`window.lineFrame(${2 * k}, ${w}, ${h})`));
      execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', png, '-c:v', 'libwebp', '-quality', '82', '-compression_level', '6', webp], { stdio: 'inherit' });
      bytes += fs.statSync(webp).size;
    }
    console.log(`frames-line: 61 drawings, ${(bytes / 1e6).toFixed(2)} MB`);
  }
  if (b.errors.length) throw new Error(b.errors.join('; '));
} finally {
  await b.close();
  stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
