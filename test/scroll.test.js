// End-to-end test of MAGNIFICO in headless Chrome. Node 22+, no dependencies.
//   node test/scroll.test.js                       all five profiles
//   node test/scroll.test.js desktop small-phone   only those (desktop, phone, small-phone, reduced, no-film)
//   TEST_CSS='.x { ... }' node test/scroll.test.js  append a stylesheet first, to try a CSS fix
//
// Every check prints one PASS/FAIL line; the exit code is 1 if any check fails.
// The page is loaded with ?debug, which exposes window.__magnifico.
import { launch, sleep } from './cdp.js';
import { serve } from './server.js';

const PROFILES = {
  desktop: { width: 1440, height: 900, dpr: 1 },
  phone: { width: 390, height: 844, dpr: 2, mobile: true },
  'small-phone': { width: 375, height: 667, dpr: 2, mobile: true },
  reduced: { width: 1440, height: 900, dpr: 1, reducedMotion: true },
};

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
// Text whose contrast is measured against the pixels actually behind it.
const TEXT = [
  '.hero-caption .cl-i', '.hero-line', '.scroll-cue span',
  '.captions .beat .cl-i', '.scale-label', '.scale-value',
  '.nav-mark', '.nav-links a', '.pip-chip',
  '.ink-eyebrow', '.ink-para', '.ink-num', '.ink-label',
  '.private-label', '.private-title', '.sign-text', '.spec dt', '.spec dd', '.agent > *', '.fine',
].join(', ');

// A fifth, short run checks the fail-safe: with GSAP blocked the page must fall back to a plain, scrollable enquiry.
const NO_FILM = 'no-film';
const selected = process.argv.slice(2).filter((a) => a in PROFILES || a === NO_FILM);
const { port, close: stopServer } = await serve(0);
let failed = 0, passed = 0;
const summary = [];

// Installed before any page script runs: records every drawImage of a photo frame.
// A photo frame is recognised by its URL (an <img>, or an ImageBitmap the page tags with __src) and, so that an
// untagged bitmap cannot slip through, by its size: 1280 x 720 or 960 x 540. Nothing else on the page has those
// sizes (the line frames are 960 x 486, the sky key 1280 x 648).
const INSTRUMENT = `(() => {
  const log = window.__draws = { photo: 0, untagged: 0, bad: [], canvases: {} };
  const orig = CanvasRenderingContext2D.prototype.drawImage;
  const PHOTO_SIZES = ['1280x720', '960x540'];
  CanvasRenderingContext2D.prototype.drawImage = function (src, ...a) {
    try {
      const url = src instanceof HTMLImageElement ? src.src : (typeof ImageBitmap !== 'undefined' && src instanceof ImageBitmap && src.__src) || '';
      const nw = src.naturalWidth || src.width, nh = src.naturalHeight || src.height;
      const byUrl = /frames(-mobile)?\\/frame_\\d+\\.webp/.test(url);
      const bySize = !(src instanceof HTMLCanvasElement) && PHOTO_SIZES.includes(nw + 'x' + nh);
      if (byUrl || bySize) {
        const id = (this.canvas && this.canvas.id) || 'offscreen';
        log.photo++; log.canvases[id] = (log.canvases[id] || 0) + 1;
        if (!byUrl) log.untagged++;
        const bottom = a.length === 8 ? a[1] + a[3] : nh;   // sy + sh; the 3- and 5-argument forms use the whole image
        if (bottom > 0.9 * nh + 0.5 && log.bad.length < 20) log.bad.push(id + ': ' + url.split('/').slice(-2).join('/') + ' rows 0-' + Math.round(bottom) + ' of ' + nh + ' (' + (a.length + 1) + ' args)');
      }
    } catch (e) { /* never break the page */ }
    return orig.call(this, src, ...a);
  };
})()`;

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
  console.log(`\n${name} (${cfg.width}x${cfg.height}${cfg.dpr > 1 ? ` @${cfg.dpr}x` : ''}${cfg.mobile ? ', mobile' : ''}${cfg.reducedMotion ? ', reduced motion' : ''})`);
  const row = { name, cfg };
  summary.push(row);

  const b = await launch(cfg);
  const ev = b.evaluate;
  const goto = async (q, wait = 1000) => { await ev(`window.__jump(${q})`); await sleep(wait); await ev('window.__frames(2)'); };
  try {
    let navigations = 0;
    b.on((m) => { if (m.method === 'Page.frameNavigated' && !m.params.frame.parentId) navigations++; if (m.method === 'Inspector.targetCrashed') b.errors.push('renderer crashed'); });
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: INSTRUMENT });
    // TEST_CSS="..." appends a stylesheet, to try a CSS fix without editing css/style.css
    if (process.env.TEST_CSS) await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `document.addEventListener('DOMContentLoaded', () => {
      const s = document.createElement('style'); s.textContent = ${JSON.stringify(process.env.TEST_CSS)}; document.head.appendChild(s); })` });
    await b.send('Page.navigate', { url: `http://127.0.0.1:${port}/?debug` });

    // ---- boot: booted, loading class gone, every scheduled image loaded, intro finished
    const t0 = Date.now();
    // every photo frame and line frame; with reduced motion only the five stills and their drawings
    let st, expected = Infinity;
    for (;;) {
      st = await ev(`(() => { const M = window.__magnifico; return M ? { booted: M.booted, loaded: M.loaded, ready: !document.body.classList.contains('is-loading'),
        n: M.FRAME_COUNT, lines: M.LINE_COUNT } : { booted: false }; })()`).catch(() => ({ booted: false }));
      if (st.n) expected = cfg.reducedMotion ? 10 : st.n + st.lines;
      if ((st.booted && st.ready && st.loaded >= expected) || Date.now() - t0 > 90_000) break;
      await sleep(150);
    }
    row.frames = st.n; row.bootMs = Date.now() - t0;
    check('boots (booted, loader gone, every scheduled image decoded)', st.booted && st.ready && st.loaded === expected,
      `${st.loaded}/${expected} images in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    await sleep(2600);   // the word condenses, the hero text arrives
    check('boots with no console errors', b.errors.length === 0, b.errors.slice(0, 4).join('; '));
    await ev(PAGE_HELPERS);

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
    check('frame index never decreases as progress increases', down.every((d, i) => !i || d.f >= down[i - 1].f), down.map((d) => d.f.toFixed(1)).join(' '));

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
      } else if (q === 0.53) ratios.push(...(await contrast(b, 'ink page')));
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
    const pipRes = [];
    const judge = (label, held, rel) => {
      const ok = held.h.x !== base.h.x && held.paper > base.paper + 0.2 && held.pressed === 'true' && rel.h.x === base.h.x && rel.pressed === 'false';
      pipRes.push({ label, ok, detail: `paper ${Math.round(base.paper * 100)}% → ${Math.round(held.paper * 100)}% held → ${Math.round(rel.paper * 100)}% released, aria-pressed ${held.pressed}/${rel.pressed}, restored ${rel.h.x === base.h.x}${rel.g !== base.g ? ` (${base.g} → ${rel.g})` : ''}` });
    };
    if (coarse) {
      await tap(); await sleep(700); const held = await look();
      await tap(); await sleep(700); judge('tap toggles the film to the drawing and back (coarse pointer)', held, await look());
    } else {
      await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pipBox.x, y: pipBox.y });
      await mouse('mousePressed'); await sleep(700); const held = await look();
      await mouse('mouseReleased'); await sleep(700); judge('holding the PiP (pointer) shows the drawing; releasing restores the film', held, await look());
      await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: cfg.height / 2 });
    }
    await ev(`document.querySelector('.pip').focus()`);
    if (coarse) {
      await space('keyDown'); await space('keyUp'); await sleep(700); const held = await look();
      await space('keyDown'); await space('keyUp'); await sleep(700); judge('Space toggles the drawing on and off (coarse pointer)', held, await look());
    } else {
      await space('keyDown'); await sleep(700); const held = await look();
      await space('keyUp'); await sleep(700); judge('holding Space on the PiP shows the drawing; releasing restores the film', held, await look());
    }
    await ev('document.activeElement.blur()');
    for (const r of pipRes) check(r.label, r.ok, `${pipBox.vis}; ${r.detail}`);

    // ---- a resize (desktop) or a rotation (phones) keeps the visitor at the same moment of the film
    await goto(0.66, 1400);
    const moment = async () => ev(`({ p: window.__magnifico.p, f: window.__magnifico.frame, cap: window.__captions().join(' | '), w: innerWidth, h: window.__hash() })`);
    const before = await moment();
    const metrics = (w, h) => b.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: cfg.dpr || 1, mobile: !!cfg.mobile });
    const alt = cfg.mobile ? [cfg.height, cfg.width] : [1280, 760];
    await metrics(...alt); await sleep(1600); await ev('window.__frames(2)');
    const during = await moment();
    await metrics(cfg.width, cfg.height); await sleep(1600); await ev('window.__frames(2)');
    const after = await moment();
    check(`${cfg.mobile ? 'rotating' : 'resizing'} the window keeps the same moment of the film, and coming back restores the frame`,
      Math.abs(during.p - before.p) < 0.005 && Math.abs(after.p - before.p) < 0.002 && during.cap === before.cap && after.h.x === before.h.x,
      `p ${before.p.toFixed(4)} → ${during.p.toFixed(4)} at ${alt.join('x')} → ${after.p.toFixed(4)}; caption "${before.cap}" / "${during.cap}"; frame restored ${after.h.x === before.h.x}`);

    // ---- the enquiry: reachable from the nav, the CTA has a name
    const link = await ev(`(() => { const a = document.querySelector('.nav-links a[data-goto="private-view"]'); const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (coarse) {
      await b.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: link.x, y: link.y }] });
      await sleep(50);
      await b.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: link.x, y: link.y });
      await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: link.x, y: link.y, button: 'left', clickCount: 1, buttons: 1 });
      await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: link.x, y: link.y, button: 'left', clickCount: 1 });
    }
    await sleep(3800);
    const pv = await ev(`(() => { const s = document.getElementById('private-view'); const r = s.getBoundingClientRect();
      return { top: r.top, focused: document.activeElement === s }; })()`);
    check('the "Private view" nav link scrolls to the enquiry and focuses it', Math.abs(pv.top) <= 2 && pv.focused, `section top ${pv.top.toFixed(1)}px, focused ${pv.focused}`);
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
    check('photo frames are only ever drawn from their top 90% (watermark cropped)', draws.photo > 0 && draws.bad.length === 0,
      `${draws.photo} photo drawImage calls${draws.untagged ? `, ${draws.untagged} recognised by size` : ''} (${Object.entries(draws.canvases).map(([k, v]) => `${k} ${v}`).join(', ')})${draws.bad.length ? '; ' + draws.bad.slice(0, 3).join('; ') : ''}`);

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
console.log('\nprofile        checks  frames  fwd/rev mismatches  tightest contrast');
for (const r of summary) {
  console.log(`${r.name.padEnd(14)} ${`${r.passed}/${r.total}`.padEnd(7)} ${String(r.frames ?? '-').padEnd(7)} ${`${r.hashMismatch ?? '-'} of ${r.hashPositions ?? '-'}`.padEnd(19)} ${r.tightest ? `${r.tightest.ratio.toFixed(2)}:1 (${r.tightest.name})` : '-'}`);
}
console.log(failed ? `\n${failed} of ${passed + failed} checks failed` : `\nall ${passed} checks passed`);
process.exit(failed ? 1 : 0);
