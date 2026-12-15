// End-to-end test of MAGNIFICO in headless Chrome. Node 22+, no dependencies.
//   node test/scroll.test.js                       all six profiles
//   node test/scroll.test.js desktop small-phone   only those (desktop, phone, small-phone, reduced, fallbacks, no-film)
//   TEST_CSS='.x { ... }' node test/scroll.test.js  append a stylesheet first, to try a CSS fix
//
// Every check prints one PASS/FAIL line; the exit code is 1 if any check fails.
// The page is loaded with ?debug (or the profile's query), which exposes window.__magnifico.
import { launch, sleep } from './cdp.js';
import { serve } from './server.js';

// query: the page URL's query string (default ?debug). noViewTransitions: document.startViewTransition is
// deleted before any page script runs, so the fallbacks a browser without it would take are covered.
const PROFILES = {
  desktop: { width: 1440, height: 900, dpr: 1 },
  phone: { width: 390, height: 844, dpr: 2, mobile: true },
  'small-phone': { width: 375, height: 667, dpr: 2, mobile: true },
  reduced: { width: 1440, height: 900, dpr: 1, reducedMotion: true },
  // the phone with every optional path switched off: no View Transitions (the nav jumps fade), and ?gl=0
  fallbacks: { width: 390, height: 844, dpr: 2, mobile: true, query: '?debug&gl=0', noViewTransitions: true },
  // the low tier a slow GPU or a software renderer gets (forced by ?debug&gl=lines): the drawings re-thresholded by the GPU
  lines: { width: 390, height: 844, dpr: 2, mobile: true, query: '?debug&gl=lines' },
};
// The stale-frame flick depends on decode speed, so it runs only where the flight is scrubbed, on the main profiles.
const FLICK = ['desktop', 'phone', 'small-phone'];

const H1_NAME = 'MAGNIFICO, a clifftop house above Bantry Bay, Cape Town';
const PAPER = [247, 246, 242];
// Caption beats (the ranges in index.html), each checked in the middle of its beat.
const BEATS = [
  { p: 0.22, text: 'The city ends in granite.' },
  { p: 0.38, text: 'The pool has no far edge.' },
  { p: 0.66, text: 'One curve of glass, end to end.' },
  { p: 0.82, text: 'One to one. You are inside it.' },
];
// Positions for the forward/reverse comparison. Wherever the ink page fully covers the film (0.50-0.56,
// and 0.47-0.59 with reduced motion) #film is not redrawn, so its invisible pixels depend on the
// direction; such positions are detected and left out of the comparison.
const HASH_AT = [0, 0.04, 0.1, 0.16, 0.25, 0.35, 0.45, 0.48, 0.58, 0.66, 0.78, 0.84, 0.9, 0.95, 1];
// Text whose contrast is measured against the pixels actually behind it. The ink page's figures only where they are plain
// paper: where they are windows onto the film (a canvas blended over them) the paper is not what shows, and
// windowsCheck() reads them instead.
const TEXT = [
  '.hero-caption .cl-i', '.hero-line', '.scroll-cue span',
  '.captions .beat .cl-i', '.scale-label', '.scale-value',
  '.nav-mark', '.nav-links a', '.pip-chip',
  '.ink-eyebrow', '.ink-para', '.ink-page:not(.has-windows) .ink-num', '.ink-label',
  '.private-label', '.private-title', '.sign-text', '.spec dt', '.spec dd', '.agent > *', '.fine',
].join(', ');

// A last, short run checks the fail-safe: with GSAP blocked the page must fall back to a plain, scrollable enquiry.
const NO_FILM = 'no-film';
const selected = process.argv.slice(2).filter((a) => a in PROFILES || a === NO_FILM);
const { port, close: stopServer } = await serve(0);
let failed = 0, passed = 0;
const summary = [];

// Installed before any page script runs: the watermark guard. A photo frame is recognised by its URL (an <img>, a Blob or
// an ImageBitmap the page tags with __src) and, so that an untagged copy cannot slip through, by its size: 1280 x 720 or
// 960 x 540 for any source, and 1280 x 648 or 960 x 486 for an ImageBitmap that is not a drawing (the cropped decode).
// Nothing else on the page has those sizes (the drawings are 960 x 486 and 1280 x 648 but tagged frames-line, the sky
// key is a canvas).
//   createImageBitmap: a photo Blob must be decoded with the five-argument form, from row 0, 648 or 486 rows tall.
//   drawImage (on a canvas or an OffscreenCanvas, where the live thumbnail scales its photo down): an ImageBitmap photo
//   must itself be 648 or 486 rows tall; an <img> photo is drawn from its top 90%.
//   WebGL2 texImage2D/texSubImage2D: a photo must be a tagged ImageBitmap 648 or 486 rows tall, and no untagged
//   1280 x 720 or 960 x 540 image may be uploaded at all.
// It also keeps, per canvas, the photo frame indices drawn into it (frames.film is the film's log; -1 for a frame
// recognised only by size), counts document.startViewTransition calls, decodes and GL uploads.
const INSTRUMENT = `(() => {
  const log = window.__draws = { photo: 0, untagged: 0, bad: [], canvases: {}, frames: {}, viewTransitions: 0, decodes: 0, glUploads: 0, glPhotos: 0 };
  const photoUrl = (u) => /frames(-mobile)?\\/frame_(\\d+)\\.webp/.exec(u || '');
  const bad = (s) => { if (log.bad.length < 20) log.bad.push(s); };
  const name = (u) => String(u).split('/').slice(-2).join('/');
  const isBitmap = (x) => typeof ImageBitmap !== 'undefined' && x instanceof ImageBitmap;
  const urlOf = (x) => (x instanceof HTMLImageElement ? x.src : (isBitmap(x) && x.__src) || '');
  const CROPPED = [648, 486];
  const cib = window.createImageBitmap;
  if (cib) window.createImageBitmap = function (src, ...a) {
    try {
      if (src instanceof Blob && photoUrl(src.__src)) {
        log.decodes++;
        if (!(a.length >= 4 && a[1] === 0 && CROPPED.includes(a[3]))) bad('decode: ' + name(src.__src) + (a.length >= 4 ? ' rows ' + a[1] + '-' + (a[1] + a[3]) : ' uncropped'));
      }
    } catch (e) { /* never break the page */ }
    return cib.call(this, src, ...a);
  };
  for (const C of [window.CanvasRenderingContext2D, window.OffscreenCanvasRenderingContext2D]) if (C) {
  const orig = C.prototype.drawImage;
  C.prototype.drawImage = function (src, ...a) {
    try {
      const url = urlOf(src), bitmap = isBitmap(src);
      const nw = src.naturalWidth || src.width, nh = src.naturalHeight || src.height, size = nw + 'x' + nh;
      const m = photoUrl(url);
      const bySize = !(src instanceof HTMLCanvasElement) && (['1280x720', '960x540'].includes(size)
        || (bitmap && !/frames-line/.test(url) && ['1280x648', '960x486'].includes(size)));
      if (m || bySize) {
        const id = (this.canvas && this.canvas.id) || 'offscreen';
        log.photo++; log.canvases[id] = (log.canvases[id] || 0) + 1;
        const fl = log.frames[id] || (log.frames[id] = []);
        if (fl.length < 20000) fl.push(m ? +m[2] - 1 : -1);
        if (!m) log.untagged++;
        if (bitmap) { if (!CROPPED.includes(nh)) bad(id + ': bitmap ' + name(url) + ' is ' + size); }
        else {
          const bottom = a.length === 8 ? a[1] + a[3] : nh;   // sy + sh; the 3- and 5-argument forms use the whole image
          if (bottom > 0.9 * nh + 0.5) bad(id + ': ' + name(url) + ' rows 0-' + Math.round(bottom) + ' of ' + nh + ' (' + (a.length + 1) + ' args)');
        }
      }
    } catch (e) { /* never break the page */ }
    return orig.call(this, src, ...a);
  };
  }
  const GL = window.WebGL2RenderingContext;
  if (GL) for (const fn of ['texImage2D', 'texSubImage2D']) {
    const o = GL.prototype[fn];
    GL.prototype[fn] = function (...a) {
      try {
        const src = a.find((x) => x && typeof x === 'object' && !ArrayBuffer.isView(x) && 'width' in x);
        if (src) {
          log.glUploads++;
          const url = urlOf(src), nh = src.naturalHeight || src.height, size = (src.naturalWidth || src.width) + 'x' + nh;
          if (photoUrl(url)) { log.glPhotos++; if (!isBitmap(src) || !CROPPED.includes(nh)) bad('GL ' + fn + ': ' + name(url) + ' ' + size); }
          else if (['1280x720', '960x540'].includes(size)) bad('GL ' + fn + ': an untagged ' + size + ' image');
        }
      } catch (e) { /* never break the page */ }
      return o.apply(this, a);
    };
  }
  const svt = Document.prototype.startViewTransition;
  if (svt) Document.prototype.startViewTransition = function (...a) { log.viewTransitions++; return svt.apply(this, a); };
})()`;
// The fallbacks profile: a browser without View Transitions. Installed before INSTRUMENT.
const NO_VIEW_TRANSITIONS = `delete Document.prototype.startViewTransition;`;

// Helpers that live in the page.
const PAGE_HELPERS = `(() => {
  const M = window.__magnifico;
  const film = document.getElementById('film'), fx = film.getContext('2d');
  window.__range = () => document.querySelector('.film').offsetHeight - innerHeight;
  window.__jump = (q) => { const y = q * window.__range(); M.lenis ? M.lenis.scrollTo(y, { immediate: true, force: true }) : window.scrollTo(0, y); };
  window.__frames = (n = 2) => new Promise((r) => { const t = () => (n-- <= 0 ? r() : requestAnimationFrame(t)); t(); });
  // h: every pixel; x: every pixel except the last device-pixel column (to tell an edge seam from a real difference)
  const raw = () => { const w = film.width, d = fx.getImageData(0, 0, w, film.height).data; let h = 2166136261 >>> 0, x = h;
    for (let i = 0; i < d.length; i++) { if ((i & 3) === 3) continue; h ^= d[i]; h = Math.imul(h, 16777619) >>> 0;
      if ((i >> 2) % w !== w - 1) { x ^= d[i]; x = Math.imul(x, 16777619) >>> 0; } }
    return { h: h.toString(16), x: x.toString(16) }; };
  // Chrome moves a canvas to a CPU backing store after repeated readbacks, and the GPU and CPU paths can differ by a
  // pixel value. Any resize gives the canvas a fresh (GPU) backing store, so warm up and redraw before every hash.
  window.__hash = () => { for (let i = 0; i < 6; i++) fx.getImageData(0, 0, film.width, film.height); M.redraw(); return raw(); };
  // What is on screen right now, before any forced redraw: mean colour of a 32 x 18 grid of cells. __hash() repaints
  // the canvas from the current state, so on its own it could not see a stale stand-in frame left on screen.
  window.__sig = () => { const w = film.width, h = film.height, d = fx.getImageData(0, 0, w, h).data, GX = 32, GY = 18;
    const s = new Float64Array(GX * GY * 3), n = new Float64Array(GX * GY);
    for (let y = 0; y < h; y += 2) { const gy = Math.min(GY - 1, (y * GY / h) | 0);
      for (let x = 0; x < w; x += 2) { const k = gy * GX + Math.min(GX - 1, (x * GX / w) | 0), i = (y * w + x) * 4;
        s[k * 3] += d[i]; s[k * 3 + 1] += d[i + 1]; s[k * 3 + 2] += d[i + 2]; n[k]++; } }
    return Array.from(s, (v, i) => v / n[(i / 3) | 0]); };
  // canvas size and hero placement, reported when two hashes that should match do not
  window.__geom = () => film.width + 'x' + film.height + ' air ' + Object.values(M.airRect()).map((v) => v.toFixed(1)).join(',') + ' word ' + document.querySelector('h1.word').style.fontSize;
  window.__covered = () => { const e = document.querySelector('.ink-page'), r = e.getBoundingClientRect(), cs = getComputedStyle(e);
    return cs.visibility === 'visible' && +cs.opacity > 0.99 && r.top <= 0.5 && r.bottom >= innerHeight - 0.5; };
  // share of pixels in a viewport-relative rect of #film that are close to paper
  window.__paperShare = (x0, y0, x1, y1) => { const k = film.width / innerWidth;
    const d = fx.getImageData(Math.round(x0 * k), Math.round(y0 * k), Math.round((x1 - x0) * k), Math.round((y1 - y0) * k)).data; let n = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 247) + Math.abs(d[i + 1] - 246) + Math.abs(d[i + 2] - 242) < 30) n++; return n / (d.length / 4); };
  // Stroke edges in a viewport-relative rect of #film, scanning rows: of the paper-to-ink transitions (luminance above
  // 225 to below 110, either way, within 6 device px), the share that completes within 2 px; and the ink coverage
  // (pixels below 128).
  window.__crisp = (x0, y0, x1, y1) => { const k = film.width / innerWidth, w = Math.round((x1 - x0) * k), h = Math.round((y1 - y0) * k);
    const d = fx.getImageData(Math.round(x0 * k), Math.round(y0 * k), w, h).data; let all = 0, sharp = 0, ink = 0;
    for (let y = 0; y < h; y++) { let paper = -99, dark = -99;
      for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        if (l < 128) ink++;
        if (l > 225) { if (x - dark <= 6) { all++; if (x - dark <= 2) sharp++; } paper = x; dark = -99; }
        else if (l < 110) { if (x - paper <= 6) { all++; if (x - paper <= 2) sharp++; } dark = x; paper = -99; } } }
    return { share: all ? sharp / all : 0, n: all, ink: ink / (w * h) }; };
  window.__meanRGB = (x0, y0, x1, y1) => { const k = film.width / innerWidth;
    const d = fx.getImageData(Math.round(x0 * k), Math.round(y0 * k), Math.round((x1 - x0) * k), Math.round((y1 - y0) * k)).data; const s = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) { s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2]; } const n = d.length / 4; return s.map((v) => v / n); };
  // the caption(s) currently on screen
  window.__captions = () => { const beats = document.querySelector('.beats'); if (+getComputedStyle(beats).opacity < 0.5) return [];
    return [...document.querySelectorAll('.captions .beat')].filter((c) => getComputedStyle(c).visibility === 'visible'
      && [...c.querySelectorAll('.cl-i')].every((l) => +getComputedStyle(l).opacity > 0.9)).map((c) => [...c.querySelectorAll('.cl-i')].map((l) => l.textContent.trim()).join(' ')); };
  window.__ink = () => { const e = document.querySelector('.ink-page'), r = e.getBoundingClientRect(), cs = getComputedStyle(e);
    return { top: r.top, bottom: r.bottom, vis: cs.visibility, opacity: +cs.opacity, inert: e.inert }; };
  window.__overflow = (vw) => { const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth, innerWidth) - vw;
    const out = [...document.querySelectorAll('.nav *, .hero-text *, .beats *, .pip, .ink-page *, #private-view *')].filter((e) => {
      if (e.closest('.visually-hidden')) return false; const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      for (let n = e; n; n = n.parentElement) if (getComputedStyle(n).opacity === '0') return false;
      const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > vw + 0.5 || r.left < -0.5); })
      .map((e) => (e.className && typeof e.className === 'string' ? '.' + e.className.split(' ')[0] : e.tagName.toLowerCase()) + ' ' + Math.round(e.getBoundingClientRect().right));
    return { sw, out: out.slice(0, 6) }; };
  window.__hash();
})()`;

// WCAG contrast of each visible text box against the 95th-percentile worst pixel behind it.
// The text is made transparent (not hidden), so a background that belongs to the text element itself still counts.
async function contrast(b, label) {
  const ev = b.evaluate;
  const boxes = await ev(`[...document.querySelectorAll(${JSON.stringify(TEXT)})].filter((e) => {
      if (!e.textContent.trim()) return false;
      for (let n = e; n && n !== document.documentElement; n = n.parentElement) { const s = getComputedStyle(n);
        if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity < 0.95) return false; }
      return true; })
    .map((e) => {
      // the box of the visible text only: screen-reader-only text (1px, clipped) is not drawn, so it is not measured
      const tw = document.createTreeWalker(e, NodeFilter.SHOW_TEXT), rs = []; let t;
      while ((t = tw.nextNode())) { if (!t.textContent.trim() || t.parentElement.closest('.visually-hidden')) continue;
        const r = document.createRange(); r.selectNodeContents(t); const bb = r.getBoundingClientRect(); if (bb.width > 0) rs.push(bb); }
      if (!rs.length) return null;
      const x0 = Math.min(...rs.map((r) => r.left)), y0 = Math.min(...rs.map((r) => r.top)), cs = getComputedStyle(e);
      return { name: e.innerText.replace(/\\s+/g, ' ').trim().slice(0, 30), x: x0, y: y0,
        w: Math.max(...rs.map((r) => r.right)) - x0, h: Math.max(...rs.map((r) => r.bottom)) - y0,
        c: cs.color.match(/[\\d.]+/g).slice(0, 3).map(Number) }; })
    .filter((b) => b && b.w > 2 && b.h > 2 && b.y < innerHeight && b.y + b.h > 0 && b.x < innerWidth && b.x + b.w > 0)`);
  if (!boxes.length) return [];
  await ev(`(() => { let s = document.getElementById('ct-style'); if (!s) { s = document.createElement('style'); s.id = 'ct-style';
    s.textContent = '.ct-hide :is(${TEXT.replace(/'/g, "\\'")}) { color: transparent !important; text-shadow: none !important; }'; document.head.appendChild(s); }
    document.documentElement.classList.add('ct-hide'); })()`);
  await ev('window.__frames(3)');
  const bg = await b.screenshot();
  await ev(`document.documentElement.classList.remove('ct-hide')`);
  return ev(`(async () => {
    const img = new Image(); img.src = 'data:image/png;base64,${bg}'; await img.decode();
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0); const k = c.width / innerWidth;
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const L = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    return ${JSON.stringify(boxes)}.map((b) => {
      const x0 = Math.max(0, Math.floor(b.x * k)), y0 = Math.max(0, Math.floor(b.y * k));
      const w = Math.max(1, Math.min(c.width - x0, Math.ceil(b.w * k))), h = Math.max(1, Math.min(c.height - y0, Math.ceil(b.h * k)));
      const d = x.getImageData(x0, y0, w, h).data; const ls = [];
      for (let i = 0; i < d.length; i += 4) ls.push(L(d[i], d[i + 1], d[i + 2])); ls.sort((p, q) => p - q);
      const lt = L(...b.c), median = ls[ls.length >> 1];
      // dark text: the 5% darkest background is the worst case; light text: the 5% brightest
      const worst = lt < median ? ls[Math.floor(ls.length * 0.05)] : ls[Math.floor(ls.length * 0.95)];
      return { name: b.name, ratio: (Math.max(lt, worst) + 0.05) / (Math.min(lt, worst) + 0.05) };
    });
  })()`).then((rs) => rs.map((r) => ({ ...r, at: label })));
}

// The ink page's figures as windows onto the film, from a real screenshot. For each figure: whether its window shows
// (and its font size: under 64 px it must not), and, where it does, its glyph pixels (more than ΔE 12 from the ink, and
// 2 device px inside the glyph, so the anti-aliased rim, a mix of ink and picture, is left out): the darkest 5% must be
// at least 3:1 on the ink (large text), and at least 30% must be more than ΔE 8 from paper (a picture, not blank paper).
async function windowsCheck(b) {
  const ev = b.evaluate;
  const figs = await ev(`[...document.querySelectorAll('.ink-page .ink-mask')].filter((m) => m.querySelector('.ink-num')).map((m) => {
    const c = m.querySelector('.ink-win'), r = m.getBoundingClientRect();
    return { name: m.querySelector('.ink-num').textContent.replace(/\\s+/g, ' '), fs: parseFloat(getComputedStyle(m.querySelector('.ink-num')).fontSize),
      on: !!c && getComputedStyle(c).display !== 'none' && c.width > 0, x: r.left, y: r.top, w: r.width, h: r.height }; })`);
  const shot = await b.screenshot();
  const res = await ev(`(async () => {
    const img = new Image(); img.src = 'data:image/png;base64,${shot}'; await img.decode();
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0); const k = c.width / innerWidth;
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const L = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    const lab = (r, g, b) => { const [R, G, B] = [lin(r), lin(g), lin(b)], f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
      const X = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), Y = f(0.2126 * R + 0.7152 * G + 0.0722 * B), Z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
      return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)]; };
    const dE = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    const INK = lab(27, 36, 41), PAPER = lab(247, 246, 242), LINK = L(27, 36, 41);
    return ${JSON.stringify(figs)}.map((f) => {
      if (!f.on) return { ...f };
      const x0 = Math.max(0, Math.floor(f.x * k)), y0 = Math.max(0, Math.floor(f.y * k));
      const w = Math.min(c.width - x0, Math.ceil(f.w * k)), h = Math.min(c.height - y0, Math.ceil(f.h * k));
      if (w < 5 || h < 5) return { ...f, glyph: 0 };
      const d = x.getImageData(x0, y0, w, h).data, g = new Uint8Array(w * h), cols = new Array(w * h);
      for (let i = 0; i < w * h; i++) { cols[i] = lab(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]); g[i] = dE(cols[i], INK) > 12 ? 1 : 0; }
      const ls = []; let pictured = 0;
      for (let yy = 2; yy < h - 2; yy++) for (let xx = 2; xx < w - 2; xx++) {
        let inside = true;
        for (let dy = -2; dy <= 2 && inside; dy++) for (let dx = -2; dx <= 2; dx++) if (!g[(yy + dy) * w + xx + dx]) { inside = false; break; }
        if (!inside) continue;
        const i = yy * w + xx; ls.push(L(d[i * 4], d[i * 4 + 1], d[i * 4 + 2])); if (dE(cols[i], PAPER) > 8) pictured++;
      }
      ls.sort((p, q) => p - q);
      const worst = ls.length ? ls[Math.floor(ls.length * 0.05)] : 0;
      return { ...f, glyph: ls.length, ratio: (worst + 0.05) / (LINK + 0.05), pictured: ls.length ? pictured / ls.length : 0 };
    });
  })()`);
  return res;
}

// CIE76 colour difference between two sRGB colours.
function deltaE(a, b) {
  const lab = ([r, g, bl]) => {
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const [R, G, B] = [lin(r), lin(g), lin(bl)];
    const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047, Y = 0.2126 * R + 0.7152 * G + 0.0722 * B, Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
  };
  const [p, q] = [lab(a), lab(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

for (const name of (selected.length ? selected : Object.keys(PROFILES)).filter((n) => n !== NO_FILM)) {
  const cfg = PROFILES[name];
  const results = [];
  const check = (label, ok, detail = '') => { results.push({ label, ok: !!ok, detail }); ok ? passed++ : failed++; };
  // MAGNIFICO_GL=swiftshader (a machine without a GPU): Chrome renders WebGL in software, and the page is told to draw live anyway
  const query = (cfg.query || '?debug') + (process.env.MAGNIFICO_GL === 'swiftshader' && !/gl=0/.test(cfg.query || '') ? '&gl=force' : '');
  console.log(`\n${name} (${cfg.width}x${cfg.height}${cfg.dpr > 1 ? ` @${cfg.dpr}x` : ''}${cfg.mobile ? ', mobile' : ''}${cfg.reducedMotion ? ', reduced motion' : ''}${cfg.noViewTransitions ? ', no View Transitions' : ''}${query !== '?debug' ? `, ${query}` : ''})`);
  const row = { name, cfg };
  summary.push(row);

  const b = await launch(cfg);
  const ev = b.evaluate;
  const goto = async (q, wait = 1000) => { await ev(`window.__jump(${q})`); await sleep(wait); await ev('window.__frames(2)'); };
  try {
    let navigations = 0;
    b.on((m) => { if (m.method === 'Page.frameNavigated' && !m.params.frame.parentId) navigations++; if (m.method === 'Inspector.targetCrashed') b.errors.push('renderer crashed'); });
    if (cfg.noViewTransitions) await b.send('Page.addScriptToEvaluateOnNewDocument', { source: NO_VIEW_TRANSITIONS });
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: INSTRUMENT });
    // TEST_CSS="..." appends a stylesheet, to try a CSS fix without editing css/style.css
    if (process.env.TEST_CSS) await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `document.addEventListener('DOMContentLoaded', () => {
      const s = document.createElement('style'); s.textContent = ${JSON.stringify(process.env.TEST_CSS)}; document.head.appendChild(s); })` });
    await b.send('Page.navigate', { url: `http://127.0.0.1:${port}/${query}` });

    // ---- boot: booted, loading class gone, every scheduled image loaded, intro finished
    const t0 = Date.now();
    // every image the page scheduled (M.scheduled): the photo frames, and the drawings it does not draw live
    let st, expected = Infinity;
    for (;;) {
      st = await ev(`(() => { const M = window.__magnifico; return M ? { booted: M.booted, loaded: M.loaded, ready: !document.body.classList.contains('is-loading'),
        n: M.FRAME_COUNT, scheduled: M.scheduled } : { booted: false }; })()`).catch(() => ({ booted: false }));
      if (st.scheduled) expected = st.scheduled;
      if ((st.booted && st.ready && st.loaded >= expected) || Date.now() - t0 > 90_000) break;
      await sleep(150);
    }
    row.frames = st.n; row.bootMs = Date.now() - t0;
    check('boots (booted, loader gone, every scheduled image decoded)', st.booted && st.ready && st.loaded === expected,
      `${st.loaded}/${expected} images in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    await sleep(2600);   // the word condenses, the hero text arrives
    check('boots with no console errors', b.errors.length === 0, b.errors.slice(0, 4).join('; '));
    await ev(PAGE_HELPERS);

    // ---- the drawing: drawn live where WebGL2 is (on this machine headless Chrome has it, through ANGLE), and
    // then only the loader's and the ending's drawings are downloaded; 2D with ?gl=0
    const wantPath = /[?&]gl=0/.test(query) ? '2d' : /[?&]gl=lines/.test(query) ? 'lines' : 'gl';
    const dr = await ev(`(() => { const D = window.__magnifico.draw; return { path: D.path, tier: D.tier, bench: D.bench, renderer: D.renderer,
      lines: [...new Set(performance.getEntriesByType('resource').map((e) => (/frames-line\\/(line_\\d+)/.exec(e.name) || [])[1]).filter(Boolean))].sort() }; })()`);
    row.path = dr.path;
    check(`the drawing is ${{ gl: 'drawn live (WebGL2)', lines: 'the low tier (the drawings re-thresholded by WebGL2)', '2d': 'the 2D fallback' }[wantPath]}`, dr.path === wantPath,
      `path ${dr.path}${dr.tier ? `, tier ${dr.tier}, three passes at 1440 x 900 in ${dr.bench} ms on ${dr.renderer}` : ''}`);
    check(wantPath === 'gl' ? 'drawn live, only the loader\'s and the ending\'s drawings are downloaded' : wantPath === 'lines' ? 'the low tier downloads its drawings' : 'the 2D drawing downloads its drawings',
      wantPath === 'gl' ? dr.lines.join() === 'line_0001,line_0121' : dr.lines.length === (cfg.reducedMotion ? 5 : 61),
      `${dr.lines.length} of frames-line/: ${dr.lines.length > 4 ? dr.lines.slice(0, 2).join(', ') + ' … ' + dr.lines.at(-1) : dr.lines.join(', ')}`);

    // ---- the name
    const axOf = async (selector) => {
      const { root } = await b.send('DOM.getDocument', { depth: 0 });
      const { nodeId } = await b.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      return nodeId ? (await b.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false })).nodes[0] : null;
    };
    const ax = await axOf('h1.word');
    check('MAGNIFICO h1 exists with the right accessible name', ax && ax.role?.value === 'heading' && ax.name?.value === H1_NAME,
      ax ? `${ax.role?.value} "${ax.name?.value}"` : 'no h1.word');
    const fit = await ev(`(() => { const r = document.querySelector('h1.word').getBoundingClientRect(); return { l: r.left, r: r.right, w: r.width, vw: ${cfg.width},
      text: document.querySelector('h1.word').textContent, op: +getComputedStyle(document.querySelector('h1.word .l')).opacity }; })()`);
    check('MAGNIFICO fits inside the viewport width', fit.text === 'MAGNIFICO' && fit.l >= 0 && fit.r <= fit.vw && fit.op > 0.99,
      `${Math.round(fit.l)}..${Math.round(fit.r)} of ${fit.vw}px (${Math.round((100 * fit.w) / fit.vw)}% wide)`);

    const status = await ev(`(() => { const s = document.getElementById('load-status'); return s ? s.getAttribute('role') + ' "' + s.textContent.trim() + '"' : 'none'; })()`);
    check('the status live region announces that the film is ready', /^status ".*ready/i.test(status), status);

    // ---- the camera never steps backwards while scrolling down (real wheel input)
    await ev(`window.__log = []; window.__logging = true; (function loop() { if (window.__logging) { window.__log.push(window.__magnifico.frame); requestAnimationFrame(loop); } })()`);
    const range = await ev('window.__range()');
    for (let k = 0; k < 600; k++) {
      await b.wheel(160);
      await sleep(40);
      if (k % 10 === 9 && (await ev(`scrollY >= ${range - 2}`))) break;
    }
    await sleep(1500);
    await ev('window.__logging = false');
    const flog = await ev('window.__log');
    const back = flog.filter((f, i) => i && f < flog[i - 1] - 1e-9).length;
    const steps = flog.slice(1).map((f, i) => f - flog[i]).filter((s) => s > 0).sort((a, c) => a - c);
    row.wheelFrames = flog.length;
    check('the camera never steps backwards while scrolling down', back === 0 && flog.at(-1) === st.n - 1,
      `${flog.length} display frames, ${back} backward steps, ends on frame ${(flog.at(-1) ?? 0).toFixed(2)}; median forward step ${(steps[steps.length >> 1] ?? 0).toFixed(3)}`);

    // ---- forward/reverse determinism
    const down = [];
    for (const q of HASH_AT) { await goto(q); down.push({ q, ...(await ev(`({ f: window.__magnifico.frame, sig: window.__sig(), h: window.__hash(), g: window.__geom(), c: window.__covered(), s: document.querySelector('[data-scale]').textContent })`)) }); }
    const up = [];
    for (const q of [...HASH_AT].reverse()) { await goto(q); up.unshift({ q, ...(await ev(`({ f: window.__magnifico.frame, sig: window.__sig(), h: window.__hash(), g: window.__geom() })`)) }); }
    // where the ink page covers the film, #film is deliberately not redrawn, so its hidden pixels depend on the direction
    const cmp = down.map((d, i) => ({ d, u: up[i] })).filter(({ d }) => !d.c);
    const mism = cmp.filter(({ d, u }) => d.h.h !== u.h.h || Math.abs(d.f - u.f) > 1e-9).map(({ d, u }) => `p ${d.q}${d.f !== u.f ? ` (frame ${d.f} vs ${u.f})` : ''}${d.g !== u.g ? ` (${d.g} → ${u.g})` : ''}${d.h.x === u.h.x ? ' (only the last pixel column)' : ''}`);
    row.hashPositions = cmp.length; row.hashMismatch = mism.length;
    check('forward and reverse render identical frames', cmp.length >= 12 && mism.length === 0,
      `${cmp.length} positions${down.length > cmp.length ? ` (+${down.length - cmp.length} under the ink page)` : ''}, ${mism.length} mismatches${mism.length ? ': ' + mism.join(', ') : ''}`);
    // the same comparison on the canvas exactly as the visitor sees it (no forced redraw), with a tolerance of two
    // levels per cell for the GPU/CPU rasterisation difference: a stale or stand-in frame differs by far more
    const sigDiff = cmp.map(({ d, u }) => ({ q: d.q, m: Math.max(...d.sig.map((v, i) => Math.abs(v - u.sig[i]))) }));
    const stale = sigDiff.filter((x) => x.m > 2);
    check('what is on screen matches on the way down and up (no stale stand-in frames)', cmp.length >= 12 && stale.length === 0,
      `${cmp.length} positions, largest cell difference ${Math.max(...sigDiff.map((x) => x.m)).toFixed(2)}${stale.length ? ': ' + stale.map((x) => `p ${x.q} (${x.m.toFixed(1)})`).join(', ') : ''}`);
    // ---- the ink page's windows, where the comparison above skips the covered film: at 0.50, 0.53 and 0.56 each window
    // drew the photo frame under the page (the still STILLS[2] with reduced motion: frame 59, or 45 on phones), and its
    // pixels are the same on the way down and up (the way up starts past the page, at 0.62)
    const winAt = async (q) => { await goto(q); return ev(`(() => { const M = window.__magnifico, log = window.__draws.frames;
      // as __hash(): read back until Chrome has moved the canvases to the CPU, then redraw, so both passes hash the same path
      const cs = [...document.querySelectorAll('.ink-win')]; for (let i = 0; i < 6; i++) cs.forEach((c) => c.width && c.getContext('2d').getImageData(0, 0, c.width, c.height));
      M.redraw();
      const hash = (c) => { if (!c.width || !c.height) return '-'; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 2166136261 >>> 0;
        for (let i = 0; i < d.length; i++) { h ^= d[i]; h = Math.imul(h, 16777619) >>> 0; } return h.toString(16); };
      return { q: ${q}, want: ${cfg.reducedMotion ? (cfg.mobile ? 44 : 58) : 'Math.round(M.frame)'},
        wins: [...document.querySelectorAll('.ink-win')].map((c) => ({ id: c.id, on: getComputedStyle(c).display !== 'none', drew: (log[c.id] || []).at(-1), h: hash(c) })) }; })()`); };
    const winDown = [];
    for (const q of [0.5, 0.53, 0.56]) winDown.push(await winAt(q));
    await goto(0.62);
    const winUp = [];
    for (const q of [0.56, 0.53, 0.5]) winUp.unshift(await winAt(q));
    const winFrameBad = [...winDown, ...winUp].flatMap((r) => r.wins.filter((w) => !w.on || w.drew !== r.want).map((w) => `p ${r.q} ${w.id}: ${w.on ? `drew ${w.drew === undefined ? 'nothing' : w.drew + 1}` : 'hidden'}, want ${r.want + 1}`));
    check('each figure\'s window shows the photo frame under the page (0.50, 0.53, 0.56, down and up)', winFrameBad.length === 0,
      winFrameBad.length ? winFrameBad.slice(0, 4).join('; ') : winDown.map((r) => `p ${r.q} frame ${r.want + 1}`).join(', '));
    const winMism = winDown.flatMap((d, i) => d.wins.filter((w, j) => w.h !== winUp[i].wins[j].h).map((w) => `p ${d.q} ${w.id}`));
    // reduced motion: one still, so the same pixels at every position
    if (cfg.reducedMotion) winDown.forEach((d) => d.wins.forEach((w, j) => { if (w.h !== winDown[0].wins[j].h) winMism.push(`p ${d.q} ${w.id} moved`); }));
    check('the windows are identical on the way down and up', winMism.length === 0 && winDown.every((r) => r.wins.every((w) => w.h !== '-')),
      winMism.length ? winMism.join(', ') : `3 windows at ${winDown.length} positions${cfg.reducedMotion ? ', one still' : ''}`);
    check('frame index never decreases as progress increases', down.every((d, i) => !i || d.f >= down[i - 1].f), down.map((d) => d.f.toFixed(1)).join(' '));

    // ---- a fast flick (3,600 px/s, 1.5 s down, then 1.5 s up) shows the frame it should, or one within 2
    // Every frame is downloaded by now, so a stand-in means the decode window fell behind the playhead.
    // Each film redraw is read from M.lastDraw (want: the frame the camera is on; got: the bitmap drawn).
    // The scroll is paced by the rAF clock, not by a fixed step per frame: headless Chrome does not run
    // rAF at 60 Hz (about 110 Hz on the development machine), and 60 px a frame there is twice the speed.
    // The hash passes above read #film back many times, and Chrome has since moved it to a CPU backing store
    // (desktop rAF fell to about 27 Hz there). A visitor's canvas is never read back, so the flick first gives it
    // a fresh, GPU-backed store, as any resize does.
    // It measures decode throughput, which a busy machine can starve for a moment (rAF dropping from about 110 Hz
    // to 70 Hz goes with it), so a failed flick is run again, up to three times, and every attempt is printed.
    if (FLICK.includes(name)) {
      const tries = [];
      let ok = false;
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {
        await ev(`(() => { const f = document.getElementById('film'), w = f.width; f.width = w + 1; f.width = w; window.__magnifico.redraw(); })()`);
        await goto(0.16, 1500);
        const flick = await ev(`(async () => {
          const M = window.__magnifico;
          const run = (v, ms) => new Promise((res) => {
            const o = { draws: 0, stand: 0, maxLag: 0, hz: 0 }; let t0 = null, moved = 0, n = 0, last = M.lastDraw;
            const step = (t) => {
              const d = M.lastDraw;
              if (d && d !== last) { last = d; o.draws++; const lag = d.got === undefined ? 99 : Math.abs(d.want - d.got); if (lag) o.stand++; o.maxLag = Math.max(o.maxLag, lag); }
              if (t0 === null) t0 = t;
              if (t - t0 < ms) { const to = Math.round(v * (t - t0)); window.scrollBy(0, to - moved); moved = to; n++; requestAnimationFrame(step); }
              else { o.hz = Math.round((1000 * n) / (t - t0)); res(o); }
            };
            requestAnimationFrame(step);
          });
          const down = await run(3.6, 1500);
          await new Promise((r) => setTimeout(r, 400));
          const up = await run(-3.6, 1500);
          return { down, up };
        })()`);
        const draws = flick.down.draws + flick.up.draws, stand = flick.down.stand + flick.up.stand, maxLag = Math.max(flick.down.maxLag, flick.up.maxLag);
        ok = draws >= 20 && stand <= 0.1 * draws && maxLag <= 2;
        tries.push({ draws, stand, maxLag, text: `rAF ${flick.down.hz} Hz; down ${flick.down.stand}/${flick.down.draws} stand-ins (max ${flick.down.maxLag} off), up ${flick.up.stand}/${flick.up.draws} (max ${flick.up.maxLag} off): ${((100 * stand) / Math.max(1, draws)).toFixed(1)}% of ${draws} redraws` });
      }
      const last = tries.at(-1);
      row.flick = `${last.stand}/${last.draws}, max ${last.maxLag}${tries.length > 1 ? ` (try ${tries.length})` : ''}`;
      check('a fast flick shows the right frame: at most 10% stand-in redraws, none more than 2 frames off', ok,
        tries.map((t, i) => (tries.length > 1 ? `try ${i + 1}: ` : '') + t.text).join('; '));

      // ---- the PiP keeps up with an ordinary scroll (1,500 px/s from p 0.2 to 0.8, through the ink page, where its
      // drawings are released): on every rAF tick at which the PiP is fully visible, the drawing it last drew
      // (M.lastPip.got) is within 2 of the camera's. Like the flick it measures decode speed, so it may run twice.
      const pipTries = [];
      let pipOk = false;
      for (let attempt = 0; attempt < 2 && !pipOk; attempt++) {
        await goto(0.2, 1500);
        const r = await ev(`(async () => {
          const M = window.__magnifico, pip = document.querySelector('.pip'), end = 0.8 * window.__range();
          const o = { vis: 0, off: 0, maxLag: 0 }; let t0 = null; const y0 = scrollY;
          await new Promise((res) => { const step = (t) => {
            if (t0 === null) t0 = t;
            const y = Math.min(end, y0 + 1.5 * (t - t0)); window.scrollTo(0, y);
            if (pip.classList.contains('is-on') && +getComputedStyle(pip).opacity > 0.9) {
              // the live thumbnail is drawn per photo frame, the 2D one per drawing
              const d = M.lastPip, want = d && d.unit === 'frame' ? Math.round(M.frame) : Math.round((M.frame / (M.FRAME_COUNT - 1)) * (M.LINE_COUNT - 1));
              const lag = !d || d.got === undefined ? 99 : Math.abs(want - d.got);
              o.vis++; if (lag > 2) o.off++; o.maxLag = Math.max(o.maxLag, lag);
            }
            if (y < end) requestAnimationFrame(step); else res();
          }; requestAnimationFrame(step); });
          return o;
        })()`);
        pipOk = r.vis >= 10 && r.off <= 0.1 * r.vis;
        pipTries.push(`${r.off}/${r.vis} visible ticks more than 2 drawings off (max ${r.maxLag === 99 ? 'boot drawing' : r.maxLag})`);
      }
      check('the PiP keeps up with a scroll: at most 10% of visible ticks more than 2 frames (or drawings) off', pipOk,
        pipTries.map((t, i) => (pipTries.length > 1 ? `try ${i + 1}: ` : '') + t).join('; '));
    }

    // ---- SCALE
    const scales = down.map((d) => [d.q, +d.s]);
    const at0 = scales.find(([q]) => q === 0)[1];
    const late = scales.filter(([q]) => q >= 0.84);
    check('SCALE reads 1:500 at p = 0', at0 === 500, `1:${at0}`);
    check('SCALE reads 1:1 for every p >= 0.84', late.every(([, s]) => s === 1), late.map(([q, s]) => `${q}→1:${s}`).join(', '));
    check('SCALE never rises as you fly in', scales.every(([, s], i) => !i || s <= scales[i - 1][1]), scales.map(([, s]) => s).join(' '));

    // ---- captions, the ink page, overflow, watermark region and contrast, stop by stop
    const ratios = [];
    const capFails = [], inkFails = [], overflow = [], wm = [];
    let winFigs = [];
    // between the beats no caption may show (0.47-0.59: the ink page; 0.92: the mist)
    const STOPS = [0.05, ...BEATS.map((x) => x.p), 0.12, 0.3, 0.47, 0.53, 0.59, 0.92];
    STOPS.sort((a, c) => a - c);
    await goto(0, 1200);
    ratios.push(...(await contrast(b, 'hero')));
    { const of = await ev(`window.__overflow(${cfg.width})`); if (of.sw > 0 || of.out.length) overflow.push(`p 0: page ${cfg.width + of.sw}px wide${of.out.length ? ', ' + of.out.join(', ') : ''}`); }
    for (const q of STOPS) {
      await goto(q, 1400);
      const beat = BEATS.find((x) => x.p === q);
      const caps = await ev('window.__captions()');
      if (beat ? !(caps.length === 1 && caps[0] === beat.text) : caps.length !== 0) capFails.push(`p ${q}: ${caps.length ? caps.map((c) => `"${c}"`).join(' + ') : 'none'}`);
      const ink = await ev('window.__ink()');
      if (q === 0.53) {
        if (!(ink.top <= 0.5 && ink.bottom >= cfg.height - 0.5 && ink.vis === 'visible' && ink.opacity > 0.99 && !ink.inert)) inkFails.push(`p 0.53: top ${ink.top.toFixed(1)}, bottom ${ink.bottom.toFixed(1)}, ${ink.vis}, opacity ${ink.opacity}, inert ${ink.inert}`);
      } else if (q < 0.46 || q > 0.60) {
        if (!(ink.vis === 'hidden' && ink.inert)) inkFails.push(`p ${q}: ${ink.vis}, inert ${ink.inert}`);
      }
      const of = await ev(`window.__overflow(${cfg.width})`);
      if (of.sw > 0 || of.out.length) overflow.push(`p ${q}: page ${cfg.width + of.sw}px wide${of.out.length ? ', ' + of.out.join(', ') : ''}`);
      if (beat) {
        // The watermark corner: the bottom-right of the frame must be solid paper mist.
        // (Phones: the flight fills the top 88% and the mist is solid from 0.86 of the height.)
        const box = cfg.mobile ? [cfg.width * 0.6, cfg.height * 0.87, cfg.width, cfg.height]
          : [cfg.width * 0.86, cfg.height * 0.9, cfg.width, cfg.height];
        const mean = await ev(`window.__meanRGB(${box.join(',')})`);
        const dE = deltaE(mean, PAPER);
        if (dE > 3) wm.push(`p ${q}: ΔE ${dE.toFixed(1)} (mean ${mean.map(Math.round).join(',')})`);
        ratios.push(...(await contrast(b, `p ${q}`)));
      } else if (q === 0.53) {
        ratios.push(...(await contrast(b, 'ink page')));
        winFigs = await windowsCheck(b);
      }
    }
    // the figures as windows: legible (3:1 on the ink, darkest 5% of their glyphs) and showing the picture
    {
      const bad = winFigs.filter((f) => (f.on ? !(f.fs >= 64 && f.glyph > 200 && f.ratio >= 3 && f.pictured >= 0.3) : f.fs >= 64));
      row.windows = winFigs.filter((f) => f.on).map((f) => `${f.ratio.toFixed(2)}:1`).join(' ');
      check('the ink page\'s figures are windows onto the film: 3:1 on the ink (darkest 5% of the glyphs), at least 30% picture, none under 64 px',
        winFigs.length === 3 && bad.length === 0,
        winFigs.map((f) => (f.on ? `"${f.name}" ${f.ratio.toFixed(2)}:1, ${Math.round(f.pictured * 100)}% picture of ${f.glyph} px` : `"${f.name}" plain at ${f.fs} px`)).join('; '));
    }
    check('the right caption shows at each beat, one at a time, none between', capFails.length === 0,
      capFails.length ? capFails.join('; ') : `${STOPS.length} stops`);
    check('the ink page covers the viewport at p 0.53 and is hidden + inert outside 0.46-0.60', inkFails.length === 0, inkFails.join('; '));
    check('the bottom-right watermark corner of the film is solid paper (ΔE ≤ 3)', wm.length === 0, wm.join('; ') || `${BEATS.length} beats`);

    // ---- the h1 stays in the accessibility tree once its letters have evaporated
    await goto(0.3, 1200);
    const axGone = await axOf('h1.word');
    const lettersGone = await ev(`[...document.querySelectorAll('h1.word .l')].every((l) => getComputedStyle(l).display === 'none' || +getComputedStyle(l).opacity < 0.01)`);
    check('after the word evaporates the h1 keeps its role and name', lettersGone && axGone && !axGone.ignored && axGone.role?.value === 'heading' && axGone.name?.value === H1_NAME,
      `letters gone ${lettersGone}; ${axGone ? `${axGone.ignored ? 'ignored ' : ''}${axGone.role?.value} "${axGone.name?.value ?? ''}"` : 'no h1.word'}`);

    // ---- the PiP (at 0.3: on a portrait phone it only appears once the picture reaches it, from 0.25)
    await goto(0.3, 1400);
    const coarse = await ev(`matchMedia('(pointer: coarse)').matches`);
    const pipBox = await ev(`(() => { const r = document.querySelector('.pip-frame').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2,
      vis: getComputedStyle(document.querySelector('.pip')).visibility }; })()`);
    // the share of paper-coloured pixels in the middle of the film: low for the photograph, high for the drawing
    const mid = cfg.mobile ? [0, cfg.height * 0.1, cfg.width, cfg.height * 0.5] : [cfg.width * 0.2, cfg.height * 0.2, cfg.width * 0.8, cfg.height * 0.7];
    const look = async () => ev(`({ h: window.__hash(), g: window.__geom(), paper: window.__paperShare(${mid.join(',')}), pressed: document.querySelector('.pip').getAttribute('aria-pressed') })`);
    const base = await look();
    // the thumbnail itself must read as a drawing: visible ink strokes on paper, not a blank white card
    const pipInk = await ev(`(() => { const c = document.getElementById('pip'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let ink = 0, sum = 0; for (let i = 0; i < d.length; i += 4) { const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; sum += l; if (l < 200) ink++; }
      return { ink: ink / (d.length / 4), mean: sum / (d.length / 4) }; })()`);
    check('the PiP shows a legible drawing (at least 1% of its pixels are ink darker than 200)', pipInk.ink >= 0.01,
      `${(pipInk.ink * 100).toFixed(2)}% ink pixels, mean luminance ${pipInk.mean.toFixed(1)} (paper is 246)`);
    const mouse = (type) => b.send('Input.dispatchMouseEvent', { type, x: pipBox.x, y: pipBox.y, button: 'left', clickCount: 1, buttons: type === 'mousePressed' ? 1 : 0 });
    const tap = async () => {
      await b.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pipBox.x, y: pipBox.y }] });
      await sleep(60);
      await b.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const space = (type) => b.send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32, ...(type === 'keyDown' ? { text: ' ' } : {}) });
    // a press or a tap is judged once the hold has finished spreading (or withdrawing), not after a fixed wait: under
    // load GSAP's lag smoothing can stretch the tween well past its 0.45 s
    const settle = async (v) => {
      for (const t = Date.now(); Date.now() - t < 4000 && (await ev('window.__magnifico.draw.hold')) !== v;) await sleep(50);
      await ev('window.__frames(2)');
    };
    const pipRes = [];
    const judge = (label, held, rel) => {
      const ok = held.h.x !== base.h.x && held.paper > base.paper + 0.2 && held.pressed === 'true' && rel.h.x === base.h.x && rel.pressed === 'false';
      pipRes.push({ label, ok, detail: `paper ${Math.round(base.paper * 100)}% → ${Math.round(held.paper * 100)}% held → ${Math.round(rel.paper * 100)}% released, aria-pressed ${held.pressed}/${rel.pressed}, restored ${rel.h.x === base.h.x}${rel.g !== base.g ? ` (${base.g} → ${rel.g})` : ''}` });
    };
    if (coarse) {
      await tap(); await settle(1); const held = await look();
      await tap(); await settle(0); judge('tap toggles the film to the drawing and back (coarse pointer)', held, await look());
    } else {
      await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pipBox.x, y: pipBox.y });
      await mouse('mousePressed'); await settle(1); const held = await look();
      await mouse('mouseReleased'); await settle(0); judge('holding the PiP (pointer) shows the drawing; releasing restores the film', held, await look());
      await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: cfg.height / 2 });
    }
    await ev(`document.querySelector('.pip').focus()`);
    if (coarse) {
      await space('keyDown'); await space('keyUp'); await settle(1); const held = await look();
      await space('keyDown'); await space('keyUp'); await settle(0); judge('Space toggles the drawing on and off (coarse pointer)', held, await look());
    } else {
      await space('keyDown'); await settle(1); const held = await look();
      await space('keyUp'); await settle(0); judge('holding Space on the PiP shows the drawing; releasing restores the film', held, await look());
    }
    await ev('document.activeElement.blur()');
    for (const r of pipRes) check(r.label, r.ok, `${pipBox.vis}; ${r.detail}`);

    // ---- the held drawing, set without a tween: the same on every redraw, crisp on phones, spreading from the PiP
    await ev('window.__magnifico.draw.setHoldV(1)');
    const hA = await ev('window.__hash()'), hB = await ev('window.__hash()');
    check('the held drawing is identical on every redraw', hA.h === hB.h && hA.h !== base.h.h, `${hA.h} / ${hB.h} (film ${base.h.h})`);
    if (cfg.mobile) {
      // a stroke upscaled as a raster spreads its edge over the magnification (about 2.3 device px per texel here);
      // thresholded at device resolution it completes within a pixel or two
      const c = await ev(`window.__crisp(${mid.join(',')})`);
      row.crisp = c.share;
      // ink is pixels below mid-grey: here a pen line 1.25 CSS px wide covers 1.5-2% of the view, the low tier about 2.3%,
      // the upscaled raster about 1.1% (its anti-aliased edges are lighter); a blank drawing 0, a filled one far more
      const gate = wantPath !== '2d';
      check(gate ? 'the held drawing is crisp: at least half its stroke edges complete within 2 device px, ink 0.8-25% of the view'
        : 'the held drawing has ink, 0.8-25% of the view (stroke crispness printed for comparison)',
      (gate ? c.share >= 0.5 : true) && c.ink >= 0.008 && c.ink <= 0.25,
      `${(c.share * 100).toFixed(1)}% of ${c.n} stroke edges within 2 px, ink ${(c.ink * 100).toFixed(1)}%`);
    }
    if (!cfg.reducedMotion && wantPath !== '2d') {
      // a third of the way in, the drawing has spread from the PiP but not reached the far corner (the 2D drawing fades in whole)
      const boxes = await ev(`(() => { const r = document.querySelector('.pip-frame').getBoundingClientRect(), bw = 0.2 * innerWidth, bh = 0.2 * innerHeight;
        return { near: [Math.max(0, r.right - bw), Math.max(0, r.top - bh), r.right, r.top], far: [0, 0.2 * innerHeight, bw, 0.2 * innerHeight + bh] }; })()`);
      const share = () => ev(`[window.__paperShare(${boxes.near.join(',')}), window.__paperShare(${boxes.far.join(',')})]`);
      await ev('window.__magnifico.draw.setHoldV(0)');
      const [n0, f0] = await share();
      await ev('window.__magnifico.draw.setHoldV(0.35)');
      const [n1, f1] = await share();
      await ev('window.__magnifico.draw.setHoldV(0)');
      const back = await ev('window.__hash()');
      // measured against the film itself, so the mist near the PiP counts for nothing
      check('the drawing spreads out of the PiP: at 0.35 the paper beside it rises by 0.2 more than in the far corner, and 0 restores the film',
        n1 - n0 >= f1 - f0 + 0.2 && back.h === base.h.h,
        `paper beside the PiP ${Math.round(n0 * 100)}% → ${Math.round(n1 * 100)}%, far corner ${Math.round(f0 * 100)}% → ${Math.round(f1 * 100)}%, film restored ${back.h === base.h.h}`);
    } else await ev('window.__magnifico.draw.setHoldV(0)');
    if (wantPath === 'gl' && cfg.mobile) {
      // a lost context (a phone reclaiming GPU memory) falls back to the 2D drawing, and a restored one takes over again
      // once its programs have compiled, drawing exactly what it drew before
      const lc = await ev(`(async () => { const M = window.__magnifico, x = M.draw.canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
        x.loseContext(); await new Promise((r) => setTimeout(r, 300)); const lost = M.draw.path;
        x.restoreContext(); const t0 = performance.now();
        while (M.draw.path !== 'gl' && performance.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
        return { lost, back: M.draw.path, ms: Math.round(performance.now() - t0) }; })()`);
      await ev('window.__magnifico.draw.setHoldV(1)');
      const hC = await ev('window.__hash()');
      await ev('window.__magnifico.draw.setHoldV(0)');
      check('a lost GL context falls back to the 2D drawing, and a restored one draws the same held drawing again',
        lc.lost === '2d' && lc.back === 'gl' && hC.h === hA.h,
        `lost: ${lc.lost}; restored: ${lc.back} after ${lc.ms} ms; held drawing ${hC.h === hA.h ? 'identical' : `${hC.h} vs ${hA.h}`}`);
    }

    // ---- a resize (desktop) or a rotation (phones) keeps the visitor at the same moment of the film
    await goto(0.66, 1400);
    const moment = async () => ev(`({ p: window.__magnifico.p, f: window.__magnifico.frame, cap: window.__captions().join(' | '), w: innerWidth, h: window.__hash() })`);
    const before = await moment();
    const metrics = (w, h) => b.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: cfg.dpr || 1, mobile: !!cfg.mobile });
    const alt = cfg.mobile ? [cfg.height, cfg.width] : [1280, 760];
    await metrics(...alt); await sleep(1600); await ev('window.__frames(2)');
    const during = await moment();
    // the figures are windows only from 64 px: a phone held sideways (3rem) keeps plain paper figures
    const winRule = await ev(`[...document.querySelectorAll('.ink-page .ink-num')].map((n) => { const c = n.parentElement.querySelector('.ink-win');
      return { fs: parseFloat(getComputedStyle(n).fontSize), on: !!c && getComputedStyle(c).display !== 'none' }; })`);
    await metrics(cfg.width, cfg.height); await sleep(1600); await ev('window.__frames(2)');
    const after = await moment();
    check(`${cfg.mobile ? 'rotating' : 'resizing'} the window keeps the same moment of the film, and coming back restores the frame`,
      Math.abs(during.p - before.p) < 0.005 && Math.abs(after.p - before.p) < 0.002 && during.cap === before.cap && after.h.x === before.h.x,
      `p ${before.p.toFixed(4)} → ${during.p.toFixed(4)} at ${alt.join('x')} → ${after.p.toFixed(4)}; caption "${before.cap}" / "${during.cap}"; frame restored ${after.h.x === before.h.x}`);

    check(`at ${alt.join('x')} the figures are windows only if they are 64 px or larger`, winRule.length === 3 && winRule.every((w) => w.on === w.fs >= 64),
      winRule.map((w) => `${w.fs} px ${w.on ? 'window' : 'plain'}`).join(', '));
    // ...and back at the first size the windows draw again: resizing a canvas clears it, even with the page off screen
    // (no forced redraw here: this is what the visitor sees)
    await goto(0.53, 1400);
    const winBack = await ev(`[...document.querySelectorAll('.ink-page .ink-num')].map((n) => { const c = n.parentElement.querySelector('.ink-win');
      const fs = parseFloat(getComputedStyle(n).fontSize); if (!c || !c.width || !c.height) return { id: c && c.id, fs, opaque: 0 };
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let o = 0; for (let i = 3; i < d.length; i += 4) o += d[i] === 255;
      return { id: c.id, fs, opaque: o / (d.length / 4) }; })`);
    check(`after ${cfg.mobile ? 'rotating' : 'resizing'} there and back, each figure's window draws again (p 0.53)`,
      winBack.length === 3 && winBack.every((w) => (w.fs >= 64 ? w.opaque > 0.99 : w.opaque === 0)),
      winBack.map((w) => `${w.id} ${w.fs} px, ${(w.opaque * 100).toFixed(0)}% drawn`).join(', '));

    // ---- the enquiry: reachable from the nav, the CTA has a name
    // A nav jump is a cut (a view transition, or a jump and a fade without one), never a scroll through the film.
    const press = async (selector) => {
      const at = await ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      if (coarse) {
        await b.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
        await sleep(50);
        await b.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
        await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1, buttons: 1 });
        await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
      }
    };
    // arrival: no transition running and focus where it belongs (up to 4 s)
    const arrive = async (focusSel) => {
      const t = Date.now();
      while (Date.now() - t < 4000 && !(await ev(`!document.documentElement.dataset.vt && document.activeElement === document.querySelector(${JSON.stringify(focusSel)})`))) await sleep(50);
      return Date.now() - t;
    };
    const vtWanted = !cfg.reducedMotion && !cfg.noViewTransitions;
    await ev('window.__draws.frames.film = []');
    await press('.nav-links a[data-goto="private-view"]');
    // with a transition, a wheel turned during the cut must not start a scroll of its own
    if (vtWanted) { await sleep(120); await b.wheel(-400); }
    const pvMs = await arrive('#private-view');
    await sleep(300);
    const pv = await ev(`(() => { const s = document.getElementById('private-view'); const r = s.getBoundingClientRect();
      return { top: r.top, focused: document.activeElement === s, frames: [...new Set(window.__draws.frames.film || [])] }; })()`);
    check('the "Private view" nav link scrolls to the enquiry and focuses it', Math.abs(pv.top) <= 2 && pv.focused,
      `section top ${pv.top.toFixed(1)}px, focused ${pv.focused}, after ${(pvMs / 1000).toFixed(2)} s${vtWanted ? ', a wheel turned during the cut' : ''}`);
    check('the jump to the enquiry draws at most 2 distinct photo frames into #film (no slideshow)', pv.frames.length <= 2,
      `${pv.frames.length} distinct frame${pv.frames.length === 1 ? '' : 's'}${pv.frames.length ? ': ' + pv.frames.slice(0, 12).map((f) => f + 1).join(' ') : ''}`);
    const { nodeId: ctaId } = await b.send('DOM.querySelector', { nodeId: (await b.send('DOM.getDocument', { depth: 0 })).root.nodeId, selector: '#private-view a.sign' });
    const ctaAx = ctaId ? (await b.send('Accessibility.getPartialAXTree', { nodeId: ctaId, fetchRelatives: false })).nodes[0] : null;
    const href = await ev(`document.querySelector('#private-view a.sign')?.getAttribute('href') || ''`);
    check('the CTA is a link with an accessible name', ctaAx && ctaAx.role?.value === 'link' && /private viewing/i.test(ctaAx.name?.value || '') && href.startsWith('mailto:'),
      ctaAx ? `${ctaAx.role?.value} "${ctaAx.name?.value}"` : 'no a.sign');
    await sleep(800);
    ratios.push(...(await contrast(b, 'private view')));
    await ev(`window.scrollTo(0, document.documentElement.scrollHeight)`);
    await sleep(1200);
    ratios.push(...(await contrast(b, 'page end')));
    const of = await ev(`window.__overflow(${cfg.width})`);
    if (of.sw > 0 || of.out.length) overflow.push(`private view: page ${cfg.width + of.sw}px wide${of.out.length ? ', ' + of.out.join(', ') : ''}`);
    check('no horizontal overflow', overflow.length === 0, overflow.join('; ') || `${STOPS.length + 2} positions, page ${cfg.width}px wide`);

    // ---- back to the top from the enquiry: the nav mark returns to p 0, the name whole and focused, the hero frame exact
    await ev('window.__draws.frames.film = []');
    await press('.nav-mark');
    const topMs = await arrive('h1.word');
    const t1 = Date.now();
    let word;
    for (;;) {
      // each letter's opacity times the word's own (reduced motion fades the h1 itself)
      word = await ev(`(() => { const w = document.querySelector('h1.word'), wo = +getComputedStyle(w).opacity;
        return { p: window.__magnifico.p, op: Math.min(...[...w.querySelectorAll('.l')].map((l) => getComputedStyle(l).display === 'none' ? 0 : wo * +getComputedStyle(l).opacity)),
          focused: document.activeElement === w, vt: document.documentElement.dataset.vt || '' }; })()`);
      if (word.op > 0.99 || Date.now() - t1 > 1500) break;
      await sleep(50);
    }
    const topHash = await ev('window.__hash()');
    const topFrames = await ev('[...new Set(window.__draws.frames.film || [])]');
    check('the nav mark returns from the enquiry to p 0: the name whole and focused, the hero frame identical',
      word.p === 0 && word.op > 0.99 && word.focused && topHash.h === down[0].h.h,
      `p ${word.p}, letters ${word.op.toFixed(3)} after ${((topMs + Date.now() - t1) / 1000).toFixed(2)} s, h1 focused ${word.focused}, frame ${topHash.h === down[0].h.h ? 'identical to' : 'differs from'} the forward pass at p 0, ${topFrames.length} photo frames drawn`);

    // ---- both jumps were view transitions where the browser has them, and none were started with reduced motion
    const vts = await ev('window.__draws.viewTransitions');
    const vtSupported = await ev(`typeof document.startViewTransition === 'function'`);
    check(vtWanted ? 'both nav jumps were view transitions' : `no view transition was started (${cfg.reducedMotion ? 'reduced motion' : 'not supported'})`,
      vtWanted ? vtSupported && vts === 2 : vts === 0 && (!cfg.noViewTransitions || !vtSupported),
      `${vts} startViewTransition call${vts === 1 ? '' : 's'}, API ${vtSupported ? 'present' : 'absent'}`);

    // ---- contrast
    const low = ratios.filter((r) => r.ratio < 4.5);
    const tight = ratios.reduce((m, r) => (r.ratio < m.ratio ? r : m), { ratio: 99 });
    row.tightest = tight;
    const seen = new Set(), lowU = low.filter((r) => { const k = r.name + r.at; if (seen.has(k)) return false; seen.add(k); return true; });
    check('all measured text is at least 4.5:1 against the pixels behind it', low.length === 0,
      low.length ? lowU.slice(0, 8).map((r) => `"${r.name}" @ ${r.at} ${r.ratio.toFixed(2)}:1`).join('; ')
        : `${ratios.length} text boxes, tightest ${tight.ratio.toFixed(2)}:1 ("${tight.name}" @ ${tight.at})`);

    // ---- watermark: no photo frame is ever drawn from below its top 90%
    const draws = await ev('window.__draws');
    check('photo frames are only ever decoded, drawn and uploaded from their top 90% (watermark cropped)', draws.photo > 0 && draws.decodes > 0 && draws.bad.length === 0,
      `${draws.decodes} cropped decodes, ${draws.photo} photo drawImage calls${draws.untagged ? ` (${draws.untagged} recognised by size)` : ''} (${Object.entries(draws.canvases).map(([k, v]) => `${k} ${v}`).join(', ')}), ${draws.glUploads} GL uploads (${draws.glPhotos} photo frames)${draws.bad.length ? '; ' + draws.bad.slice(0, 3).join('; ') : ''}`);

    check('no console errors during the run (and no reload or crash)', b.errors.length === 0 && navigations === 1, [...b.errors.slice(0, 4), navigations !== 1 ? `${navigations} navigations` : ''].filter(Boolean).join('; '));
  } catch (err) {
    check('run completed', false, err.stack || err.message);
  } finally {
    await b.close();
  }
  row.passed = results.filter((r) => r.ok).length; row.total = results.length;
  for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.label}${r.detail ? `  (${r.detail})` : ''}`);
}

if (!selected.length || selected.includes(NO_FILM)) {
  const cfg = { width: 1440, height: 900, dpr: 1 };
  const results = [];
  const check = (label, ok, detail = '') => { results.push({ label, ok: !!ok, detail }); ok ? passed++ : failed++; };
  console.log(`\n${NO_FILM} (1440x900, vendor/gsap.min.js blocked)`);
  const row = { name: NO_FILM, cfg };
  summary.push(row);
  const b = await launch(cfg);
  try {
    await b.send('Network.enable');
    await b.send('Network.setBlockedURLs', { urls: ['*vendor/gsap.min.js*'] });
    if (process.env.TEST_CSS) await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `document.addEventListener('DOMContentLoaded', () => {
      const s = document.createElement('style'); s.textContent = ${JSON.stringify(process.env.TEST_CSS)}; document.head.appendChild(s); })` });
    await b.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(2500);
    const s = await b.evaluate(`(() => { const pv = document.getElementById('private-view'), r = pv.getBoundingClientRect(), y0 = scrollY;
      window.scrollTo(0, 400); const moved = scrollY > y0; window.scrollTo(0, 0);
      const cta = document.querySelector('#private-view a.sign'), cr = cta.getBoundingClientRect();
      return { noFilm: document.documentElement.classList.contains('no-film'), loading: document.body.classList.contains('is-loading'),
        track: getComputedStyle(document.querySelector('.film')).display, film: getComputedStyle(document.getElementById('film')).display === 'none' || !document.getElementById('film').offsetParent,
        top: r.top, vh: innerHeight, moved, ctaVisible: cr.width > 0 && cr.top < innerHeight + 2000,
        endWord: +getComputedStyle(document.querySelector('.word-end .l')).opacity }; })()`);
    check('without GSAP the page falls back to the enquiry (no-film, not locked, no film, enquiry in the first screen)', s.noFilm && !s.loading && s.track === 'none' && s.film && s.top >= -2 && s.top < s.vh * 0.6,
      `no-film ${s.noFilm}, is-loading ${s.loading}, track ${s.track}, film canvas hidden ${s.film}, enquiry top ${s.top.toFixed(1)}px`);
    check('the fallback page scrolls and shows the CTA and the end word', s.moved && s.ctaVisible && s.endWord > 0.99,
      `scrolls ${s.moved}, CTA laid out ${s.ctaVisible}, end word opacity ${s.endWord}`);
    // the page keeps its name: an h1 in the accessibility tree
    const { nodes } = await b.send('Accessibility.getFullAXTree');
    const h1s = nodes.filter((n) => !n.ignored && n.role?.value === 'heading' && n.properties?.some((q) => q.name === 'level' && q.value.value === 1));
    check('the fallback page still has an h1 with the name', h1s.length === 1 && h1s[0].name?.value === H1_NAME,
      h1s.length ? h1s.map((n) => `"${n.name?.value}"`).join(', ') : 'no level-1 heading in the accessibility tree');
    // the only console error allowed is the blocked script itself
    const errs = b.errors.filter((e) => !/gsap\.min\.js|ERR_BLOCKED_BY_CLIENT/.test(e));
    check('the fallback throws no script errors', errs.length === 0, errs.slice(0, 3).join('; '));
  } catch (err) {
    check('run completed', false, err.stack || err.message);
  } finally {
    await b.close();
  }
  row.passed = results.filter((r) => r.ok).length; row.total = results.length;
  for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.label}${r.detail ? `  (${r.detail})` : ''}`);
}

stopServer();
console.log('\nprofile        checks  frames  fwd/rev mismatches  flick stand-ins  tightest contrast');
for (const r of summary) {
  console.log(`${r.name.padEnd(14)} ${`${r.passed}/${r.total}`.padEnd(7)} ${String(r.frames ?? '-').padEnd(7)} ${`${r.hashMismatch ?? '-'} of ${r.hashPositions ?? '-'}`.padEnd(19)} ${(r.flick ?? '-').padEnd(16)} ${r.tightest ? `${r.tightest.ratio.toFixed(2)}:1 (${r.tightest.name})` : '-'}`);
}
console.log(failed ? `\n${failed} of ${passed + failed} checks failed` : `\nall ${passed} checks passed`);
process.exit(failed ? 1 : 0);
