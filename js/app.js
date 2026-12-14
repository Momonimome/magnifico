/* ==========================================================================
   MAGNIFICO — out of white

   One fixed stage, one scroll progress value p (0..1) over the .film track.
   Layers, bottom to top:
     #film   the drone flight (photo frames, or the drawing while held)
     h1      the giant word
     #cut    frame 1 with its sky removed, so the mountains stand in front of the word
     #ghost  the architect's drawing as ink lines (loader, and the ending)
   ========================================================================== */
(() => {
  // If the animation libraries are missing, show a plain page rather than a locked one.
  if (!window.gsap || !window.ScrollTrigger) {
    document.body.classList.remove("is-loading");
    document.documentElement.classList.add("no-film");
    return;
  }
  gsap.registerPlugin(ScrollTrigger);

  const isMobileAssets = matchMedia("(max-width: 767px)").matches;   // asset set is fixed per load
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const coarse = matchMedia("(pointer: coarse)").matches;
  const lowPower = (navigator.hardwareConcurrency || 8) <= 4;
  const debug = new URLSearchParams(location.search).has("debug");

  const FRAME_COUNT = isMobileAssets ? 90 : 121;
  const FRAME_DIR = isMobileAssets ? "frames-mobile" : "frames";
  // One set of drawings for every device: 61 frames, 960 px wide. Thin strokes need the pixels,
  // even on a phone, and the set is the same as the photo flight's timeline (every second frame).
  const LINE_DIR = "frames-line";
  const LINE_COUNT = 61;
  const lineAt = f => (f / (FRAME_COUNT - 1)) * (LINE_COUNT - 1);       // photo index → line index (fractional)
  const frameOfLine = k => (k * (FRAME_COUNT - 1)) / (LINE_COUNT - 1);  // line index → photo index
  const SRC_CROP = 0.9;           // every photo is drawn from its top 90%: the bottom strip carries a watermark
  const ASPECT = 1280 / 648;      // the cropped aspect (identical for the 960×486 mobile crop)
  const DPR_CAP = isMobileAssets ? 1.5 : 2;
  const PAPER = "rgb(247,246,242)";
  const INK_RGB = [27, 36, 41];

  /* Scroll → camera. Monotone cubic, so the flight never reverses and the flat keys become holds. */
  const VIDEO_KEYS = [
    [0.00, 0.00], [0.14, 0.00],    // hero: frame 1 holds while the word evaporates
    [0.30, 0.27],                  // ledge
    [0.46, 0.49], [0.50, 0.51],    // pool, then the ink page rises
    [0.56, 0.55], [0.60, 0.60],    // under the ink page
    [0.72, 0.80],                  // the curved glass
    [0.84, 1.00], [1.00, 1.00],    // into the room; the last frame holds
  ];
  // Mobile portrait crop: where the camera's subject sits horizontally, keyed by camera progress.
  // (around v 0.6-0.72 it leans left onto the curved glass, so the "one curve of glass" beat shows the glass)
  const FOCUS_X = [[0, 0.58], [0.27, 0.55], [0.50, 0.48], [0.62, 0.34], [0.72, 0.36], [0.82, 0.55], [1, 0.64]];
  // Reduced motion: five stills instead of a scrub.
  const STILLS = isMobileAssets ? [0, 24, 44, 62, 89] : [0, 32, 58, 84, 120];
  const stillFor = p => (p < 0.14 ? 0 : p < 0.30 ? 1 : p < 0.53 ? 2 : p < 0.72 ? 3 : 4);

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const clamp01 = v => clamp(v, 0, 1);
  const ramp = (p, a, b) => clamp01((p - a) / (b - a));
  const lerp = (a, b, t) => a + (b - a) * t;
  const pad = n => String(n).padStart(4, "0");
  const E = {
    p2io: gsap.parseEase("power2.inOut"),
    p3io: gsap.parseEase("power3.inOut"),
    p1io: gsap.parseEase("power1.inOut"),
    sine: gsap.parseEase("sine.inOut"),
  };
  const keyed = keys => x => {
    if (x <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) if (x <= keys[i][0]) {
      const [x0, y0] = keys[i - 1], [x1, y1] = keys[i];
      return lerp(y0, y1, (x - x0) / (x1 - x0));
    }
    return keys[keys.length - 1][1];
  };
  const focusAt = keyed(FOCUS_X);

  /* ---------- elements ---------- */
  const stage = $(".stage");
  const track = $(".film");
  const film = $("#film"), fctx = film.getContext("2d", { alpha: false });
  const cut = $("#cut"), cctx = cut.getContext("2d");
  const ghost = $("#ghost"), gctx = ghost.getContext("2d");
  const pipCanvas = $("#pip"), pctx = pipCanvas.getContext("2d", { alpha: false, willReadFrequently: true });
  const word = $(".stage .word"), letters = $$(".l", word);
  const endWord = $(".word-end"), endLetters = $$(".l", endWord);
  const nav = $(".nav"), navMark = $(".nav-mark");
  const heroText = $(".hero-text"), heroCaption = $(".hero-caption"), heroLine = $(".hero-line"), scrollCue = $(".scroll-cue");
  const loaderA = $("[data-loader-a]"), loaderB = $("[data-loader-b]"), loadStatus = $("#load-status");
  const beats = $(".beats"), scaleEl = $("[data-scale]");
  const pip = $(".pip");
  const inkPage = $(".ink-page");
  const privateView = $("#private-view");

  /* ---------- monotone cubic (Fritsch–Carlson) ---------- */
  const videoCurve = (() => {
    const xs = VIDEO_KEYS.map(k => k[0]), ys = VIDEO_KEYS.map(k => k[1]), n = xs.length;
    const d = [], m = [];
    for (let i = 0; i < n - 1; i++) d[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]);
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] > 0 ? (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]) : 0;
    return p => {
      p = clamp01(p);
      let i = 0; while (i < n - 2 && p > xs[i + 1]) i++;
      const h = xs[i + 1] - xs[i], t = (p - xs[i]) / h, t2 = t * t, t3 = t2 * t;
      return clamp01((2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] +
                     (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1]);
    };
  })();

  /* ==========================================================================
     Loading
     ========================================================================== */
  // Frames are kept compressed (Blobs) and decoded off the main thread into ImageBitmaps, only for a
  // window around the playhead. Drawing an <img> would decode the WebP on the main thread at draw time.
  const canBitmap = typeof createImageBitmap === "function" && typeof fetch === "function";
  const photos = new Array(FRAME_COUNT);     // Blob, or an HTMLImageElement without createImageBitmap
  const lines = new Array(LINE_COUNT);       // the same (line 1 is always an <img>: it is preloaded as one)
  const photoSrc = i => `${FRAME_DIR}/frame_${pad(i + 1)}.webp`;
  const lineSrc = k => `${LINE_DIR}/line_${pad(k * 2 + 1)}.webp`;
  const TIMEOUT = 8000;                      // a stalled request is abandoned and tried again
  let loadedCount = 0;

  function loadImage(url) {
    return new Promise(resolve => {
      let tries = 0, to = 0;
      const img = new Image();
      img.decoding = "async";
      const give = v => { clearTimeout(to); img.onload = img.onerror = null; resolve(v); };
      const retry = () => { clearTimeout(to); img.onload = img.onerror = null; if (++tries < 3) setTimeout(attempt, 400); else give(null); };
      function attempt() {
        to = setTimeout(() => { img.onload = img.onerror = null; img.src = ""; retry(); }, TIMEOUT);
        img.onload = () => { loadedCount++; give(img); };
        img.onerror = retry;
        img.src = tries ? `${url}?retry=${tries}` : url;
      }
      attempt();
    });
  }
  async function loadBlob(url, priority = "auto") {
    for (let tries = 0; tries < 3; tries++) {
      const ac = typeof AbortController === "function" ? new AbortController() : null;
      const to = ac ? setTimeout(() => ac.abort(), TIMEOUT) : 0;    // also cancels a stalled body
      try {
        const r = await fetch(tries ? `${url}?retry=${tries}` : url, { priority, ...(ac ? { signal: ac.signal } : {}) });
        if (r.ok) { const b = await r.blob(); b.__src = url; loadedCount++; return b; }
      } catch (e) { /* failed or stalled: try again */ }
      finally { clearTimeout(to); }
      await new Promise(r => setTimeout(r, 400));
    }
    return null;
  }
  const loadPhoto = (i, priority) => (canBitmap ? loadBlob(photoSrc(i), priority) : loadImage(photoSrc(i)));
  const loadLine = k => (canBitmap ? loadBlob(lineSrc(k)) : loadImage(lineSrc(k)));
  const decode = blob => createImageBitmap(blob).then(b => { b.__src = blob.__src; return b; });

  // A decoded window over a store of frames. get(i) returns something drawable, or null.
  function decodedWindow(store) {
    const m = new Map();                     // index → ImageBitmap, or null while it decodes
    const get = i => { const b = m.get(i); if (b) return b; const x = store[i]; return x && !(x instanceof Blob) ? x : null; };
    function ensure(c, rad, want) {
      if (!canBitmap) return;
      c = Math.round(c);
      const inWin = i => (want ? want.has(i) : Math.abs(i - c) <= rad);
      // The old window is closed only once the new one has a frame to show,
      // so a long jump (a scrollbar drag, End) never shows bare paper.
      let ready = false;
      for (const [i, b] of m) if (b && inWin(i)) { ready = true; break; }
      if (ready) for (const [i, b] of m) if (!inWin(i)) { b && b.close(); m.delete(i); }
      const order = want ? [...want] : [];
      if (!want) for (let d = 0; d <= rad; d++) { order.push(c + d); if (d) order.push(c - d); }
      for (const i of order) {
        const x = store[i];
        if (i < 0 || i >= store.length || m.has(i) || !(x instanceof Blob)) continue;
        m.set(i, null);
        decode(x).then(b => {
          if (m.has(i) && m.get(i) === null) { m.set(i, b); stateKey = ""; pipKey = ""; }
          else b.close();
        }, () => { m.delete(i); if (store[i] === x) store[i] = null; });   // not an image: dropped, not retried
      }
    }
    function clear() { for (const b of m.values()) b && b.close(); m.clear(); }
    return { get, ensure, clear, n: store.length };
  }
  const PHOTOS = decodedWindow(photos), LINES = decodedWindow(lines);
  const WIN = isMobileAssets ? 8 : 10;       // photo frames each side of the playhead
  const LWIN = 3;                            // drawings each side, only while the PiP or the hold needs them
  const STILL_SET = new Set(STILLS);
  const STILL_LINES = new Set(STILLS.map(i => Math.round(lineAt(i))));

  // nearest drawable neighbour, so a fast scroll never shows a gap
  function nearest(get, n, i) {
    i = clamp(Math.round(i), 0, n - 1);
    if (get(i)) return get(i);
    for (let d = 1; d < n; d++) {
      if (i - d >= 0 && get(i - d)) return get(i - d);
      if (i + d < n && get(i + d)) return get(i + d);
    }
    return null;
  }

  // A loaded frame near the playhead replaces its stand-in at once.
  const playhead = () => (reduceMotion ? STILLS[still.to] : frameAt(p));
  const nearPlayhead = fi => booted && Math.abs(fi - playhead()) <= 3;
  const job = (kind, i) => ({
    fi: kind === "p" ? i : frameOfLine(i),
    run: () => (kind === "p" ? loadPhoto(i) : loadLine(i)).then(x => {
      (kind === "p" ? photos : lines)[i] = x;
      if (x && nearPlayhead(kind === "p" ? i : frameOfLine(i))) { stateKey = ""; pipKey = ""; }
    }),
  });

  function buildQueues() {
    const lineOf = i => Math.round(lineAt(i));
    if (reduceMotion) {
      const gate = [];
      STILLS.filter(i => i > 0).forEach(i => { gate.push(job("p", i)); gate.push(job("l", lineOf(i))); });
      return { gate, rest: [] };
    }
    // The gate covers the hero and the descent to the ledge. Everything else, the drawings included
    // (none is seen before the flight starts), streams in behind the wash, nearest the playhead first.
    const G = isMobileAssets ? 16 : 20;
    const gate = [], rest = [];
    for (let i = 1; i < G; i++) gate.push(job("p", i));
    for (let i = G; i < FRAME_COUNT; i++) rest.push(job("p", i));
    for (let k = 1; k < LINE_COUNT; k++) rest.push(job("l", k));
    return { gate, rest };
  }

  // Workers take the pending job nearest the playhead, so wherever the visitor is loads first.
  async function runPool(jobs, workers, onEach) {
    const pending = jobs.slice();
    const take = () => {
      if (!booted || pending.length < 2) return pending.shift();
      const c = playhead();
      let bi = 0, bd = Infinity;
      for (let i = 0; i < pending.length; i++) {
        const d = pending[i].fi >= c ? pending[i].fi - c : (c - pending[i].fi) * 1.5;   // ahead first
        if (d < bd) { bd = d; bi = i; }
      }
      return pending.splice(bi, 1)[0];
    };
    const worker = async () => { let j; while ((j = take())) { await j.run(); onEach && onEach(); } };
    await Promise.all(Array.from({ length: workers }, worker));
  }

  /* ---------- derived images ---------- */
  // Frame 1 with its sky removed. Each column is scanned from the top until it meets the mountain,
  // so bright rock and city lights below the ridge can never be punched out.
  const natW = img => img.naturalWidth || img.width;
  const natH = img => img.naturalHeight || img.height;
  function buildKey(img) {
    const sw = natW(img), sh = Math.round(natH(img) * SRC_CROP);
    const c = document.createElement("canvas");
    c.width = sw; c.height = sh;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(img, 0, 0, sw, sh, 0, 0, sw, sh);
    let data;
    try { data = x.getImageData(0, 0, sw, sh); } catch (e) { return null; }   // a tainted canvas (file://, no CORS)
    const px = data.data;
    const cap = Math.round(sh * 0.34), TH = 150;
    const lum = o => 0.299 * px[o] + 0.587 * px[o + 1] + 0.114 * px[o + 2];
    const raw = new Float32Array(sw);
    for (let col = 0; col < sw; col++) {
      let y = 0;
      for (; y < cap; y++) {
        const o = (y * sw + col) * 4;
        if (lum(o) <= TH && lum(o + sw * 4) <= TH) break;
      }
      raw[col] = y;
    }
    // median of 5 removes single-column spikes along the ridge
    const med = new Float32Array(sw);
    for (let col = 0; col < sw; col++) {
      const w = [];
      for (let k = -2; k <= 2; k++) w.push(raw[clamp(col + k, 0, sw - 1)]);
      w.sort((m, n) => m - n); med[col] = w[2];
    }
    // then a short box blur, so the edge is a smooth sub-pixel line instead of whole-pixel steps
    const b = new Float32Array(sw);
    for (let col = 0; col < sw; col++) {
      let a = 0, n = 0;
      for (let k = -2; k <= 2; k++) { const j = col + k; if (j >= 0 && j < sw) { a += med[j]; n++; } }
      b[col] = a / n;
    }
    // Near the horizon (open sea, or a mountain's foot in the haze) the edge is soft, like sea mist;
    // against the ridges it is crisp.
    const soft = Math.round(sh * 0.06), horizon = sh * 0.27;
    for (let col = 0; col < sw; col++) {
      // the ramp ends a pixel and a half into the rock, so no sky-coloured fringe outlines the ridge
      const by = b[col] + 1.5;
      const f = lerp(2.5, soft, clamp01((by - horizon) / (sh * 0.04))), top = by - f;
      for (let y = 0; y < Math.min(sh, Math.ceil(by) + 1); y++) {
        const a = y < top ? 0 : (y - top) / f;
        px[(y * sw + col) * 4 + 3] = Math.round(255 * clamp01(a));
      }
    }
    x.putImageData(data, 0, 0);
    return c;
  }

  // A line frame (ink on paper) as ink on transparent, so it can lie over the word and the photo.
  // k sets how dark a stroke must be to reach full ink: lower is bolder.
  function inkify(img, k = 200) {
    if (!img) return null;
    const w = natW(img), h = natH(img);
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(img, 0, 0);
    let d;
    try { d = x.getImageData(0, 0, w, h); } catch (e) { return null; }
    const px = d.data;
    for (let o = 0; o < px.length; o += 4) {
      const l = 0.299 * px[o] + 0.587 * px[o + 1] + 0.114 * px[o + 2];
      px[o] = INK_RGB[0]; px[o + 1] = INK_RGB[1]; px[o + 2] = INK_RGB[2];
      px[o + 3] = Math.round(255 * clamp01((246 - l) / k));
    }
    x.putImageData(d, 0, 0);
    return c;
  }

  /* ---------- the ink-wash field (loader → photograph) ---------- */
  const FW = 240, FH = 122;
  const field = (() => {
    let s = 7919;
    const rnd = () => { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const octave = cell => {
      const gw = Math.ceil(FW / cell) + 2, gh = Math.ceil(FH / cell) + 2;
      const g = Array.from({ length: gw * gh }, rnd);
      const sm = t => t * t * (3 - 2 * t);
      return (x, y) => {
        const gx = x / cell, gy = y / cell, x0 = gx | 0, y0 = gy | 0, tx = sm(gx - x0), ty = sm(gy - y0);
        const v = (i, j) => g[j * gw + i];
        return lerp(lerp(v(x0, y0), v(x0 + 1, y0), tx), lerp(v(x0, y0 + 1), v(x0 + 1, y0 + 1), tx), ty);
      };
    };
    const n1 = octave(24), n2 = octave(8);
    const HX = 0.6 * FW, HY = 0.5 * FH, maxD = Math.hypot(FW, FH) * 0.62;
    const out = new Float32Array(FW * FH);
    let lo = Infinity, hi = -Infinity;
    for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
      const v = 0.62 * Math.hypot(x - HX, (y - HY) * 1.4) / maxD + 0.38 * (0.7 * n1(x, y) + 0.3 * n2(x, y));
      out[y * FW + x] = v; lo = Math.min(lo, v); hi = Math.max(hi, v);
    }
    for (let i = 0; i < out.length; i++) out[i] = (out[i] - lo) / (hi - lo);
    return out;
  })();
  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = FW; maskCanvas.height = FH;
  const mctx = maskCanvas.getContext("2d");
  const maskData = mctx.createImageData(FW, FH);
  function buildMask(t) {
    const w = 0.07, px = maskData.data, tt = t * (1 + 2 * w) - w;
    for (let i = 0; i < field.length; i++) {
      const x = clamp01((tt - field[i] + w) / (2 * w));
      px[i * 4 + 3] = Math.round(255 * x * x * (3 - 2 * x));
    }
    mctx.putImageData(maskData, 0, 0);
  }

  /* ==========================================================================
     Layout: the word, the AIR (hero) and FILM placements, the mist
     ========================================================================== */
  let W = 0, H = 0, dpr = 1, mobile = false;
  let wordTop = 76, capH = 180, capRatio = 0.72, fontAsc = 0.95, fontDesc = 0.25;
  const off = document.createElement("canvas"), octx = off.getContext("2d");

  function measureFont() {
    const c = document.createElement("canvas").getContext("2d");
    c.font = '600 100px "Archivo"';
    const m = c.measureText("M");
    if (m.actualBoundingBoxAscent > 0) capRatio = m.actualBoundingBoxAscent / 100;
    if (m.fontBoundingBoxAscent > 0) { fontAsc = m.fontBoundingBoxAscent / 100; fontDesc = m.fontBoundingBoxDescent / 100; }
  }

  // Fit a word to a share of the viewport width, capped by its cap height. Returns the font-size.
  // Letters are measured without their evaporate offsets, and even when the word is hidden.
  function fitWord(el, share, capMax) {
    el.classList.add("is-measuring");
    el.style.fontSize = "100px";
    const w = el.getBoundingClientRect().width;
    el.classList.remove("is-measuring");
    let fs = w > 0 && W > 0 ? (100 * share * W) / w : capMax / capRatio;
    if (fs * capRatio > capMax) fs = capMax / capRatio;
    el.style.fontSize = fs.toFixed(2) + "px";
    return fs;
  }

  // Paint in CSS pixels at the canvas's exact backing scale, so a fractional W×dpr leaves no half-painted column.
  const fit = (ctx, c) => ctx.setTransform(c.width / W, 0, 0, c.height / H, 0, 0);
  const size = (c, on) => {
    const w = on ? Math.round(W * dpr) : 0, h = on ? Math.round(H * dpr) : 0;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  };

  function layout() {
    W = stage.clientWidth; H = stage.clientHeight;
    mobile = W < 768;
    dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    // the cut-out and the ghost only hold a backing store while they have something to show
    size(film, true); size(cut, !cutHidden); size(ghost, ghostMode !== "off");
    if (!booted) { fctx.fillStyle = PAPER; fctx.fillRect(0, 0, film.width, film.height); }
    const pr = pipCanvas.getBoundingClientRect();
    pipCanvas.width = Math.round((pr.width || 176) * dpr); pipCanvas.height = Math.round((pr.height || 89) * dpr);

    const landscape = H < 480;
    wordTop = mobile ? 64 : landscape ? 56 : 76;
    const capFrac = landscape ? 0.20 : mobile ? 0.12 : 0.295;
    // 0.9405 of the width (with the CSS bearing nudge) puts the ink of the M and the O (not their side bearings) on the 4vw gutter
    const share = mobile ? 0.94 : 0.9405;
    const fs = fitWord(word, share, capFrac * H);
    capH = fs * capRatio;
    // place the cap top (not the line box) at wordTop
    const LH = 0.78, half = (LH - (fontAsc + fontDesc)) / 2;
    word.style.setProperty("--top", (wordTop - (half + fontAsc - capRatio) * fs).toFixed(1) + "px");

    // The closing word takes the room the enquiry leaves it, up to the hero's own size,
    // so the ending reads as the name returning, not as a footer.
    let endCap = (landscape ? 0.18 : mobile ? 0.12 : 0.2) * H;
    if (!mobile && !landscape) {
      const ps = getComputedStyle(privateView);
      const free = H - $(".private-grid").offsetHeight - parseFloat(ps.paddingTop) - parseFloat(ps.paddingBottom) - parseFloat(getComputedStyle(endWord).paddingTop);
      endCap = clamp((free * capRatio) / LH, (H < 820 ? 0.13 : 0.2) * H, 0.28 * H);
    }
    fitWord(endWord, share, endCap);

    const air = airRect();
    const top0 = air.dy + air.dh + 18;
    const top1 = H - 24 - heroCaption.offsetHeight - 24 - heroLine.offsetHeight;   // just above the caption
    stage.style.setProperty("--hero-line-top", Math.round(Math.min(Math.max(top0, lerp(top0, top1, 0.33)), H - 150)) + "px");
    stateKey = ""; pipKey = "";
    drawCut();
  }

  // Hero placement: the house stands under the word, Table Mountain across the foot of its letters.
  function airRect() {
    let dh, dw, dx;
    if (mobile && W <= H) {                                                                // phone, portrait
      dh = Math.max(0.5 * H, (1.08 * W) / ASPECT); dw = dh * ASPECT;
      dx = clamp(W / 2 - 0.52 * dw, W - dw, 0);
    }
    else if (W / H > 2) { dh = H; dw = dh * ASPECT; dx = (W - dw) / 2; }                  // ultrawide: the house stays whole
    else { dh = Math.max(W / ASPECT, 0.78 * H); dw = dh * ASPECT; dx = (W - dw) / 2; }
    // Table Mountain's plateau crosses the foot of the letters (on a phone the crop shows its western slope,
    // which sits lower in the frame, so the picture rises further)
    const dy = wordTop + 0.75 * capH - (mobile && W <= H ? (H < 700 ? 0.115 : 0.14) : 0.046) * dh;
    return { dx, dy, dw, dh };
  }
  // Flight placement: full-bleed cover (desktop) or the top 88% with a moving focal point (phones).
  function filmRect(v) {
    const R = mobile ? 0.88 * H : H;
    let dw, dh;
    if (W / R > ASPECT) { dw = W; dh = W / ASPECT; } else { dh = R; dw = R * ASPECT; }
    let dx = (W - dw) / 2;
    if (mobile) dx = clamp(W / 2 - focusAt(v) * dw, W - dw, 0);
    return { dx, dy: 0, dw, dh };
  }
  const mixRect = (a, b, t) => ({ dx: lerp(a.dx, b.dx, t), dy: lerp(a.dy, b.dy, t), dw: lerp(a.dw, b.dw, t), dh: lerp(a.dh, b.dh, t) });

  function restMist(r) {
    const port = mobile && W <= H;
    const end = port ? 0.86 * H : 0.88 * H, len = port ? 0.18 * H : 0.28 * H;
    return { end: Math.min(end, r.dy + r.dh - 1), len };
  }

  /* ---------- painting helpers ---------- */
  function drawPair(ctx, set, fi, r, alpha, crop, blend = true) {
    const i = Math.floor(fi), t = fi - i;
    const a = nearest(set.get, set.n, i), b = blend ? nearest(set.get, set.n, Math.min(i + 1, set.n - 1)) : null;
    if (!a || alpha <= 0) return;
    const sh = img => (crop ? Math.round(natH(img) * SRC_CROP) : natH(img));
    ctx.globalAlpha = alpha;
    ctx.drawImage(a, 0, 0, natW(a), sh(a), r.dx, r.dy, r.dw, r.dh);
    if (t > 0.002 && b && b !== a) {
      ctx.globalAlpha = alpha * t;
      ctx.drawImage(b, 0, 0, natW(b), sh(b), r.dx, r.dy, r.dw, r.dh);
    }
    ctx.globalAlpha = 1;
  }

  // Paper veils. erase=true removes pixels instead (for the transparent layers above the word).
  function veil(ctx, erase, y0, y1, solidBelow) {
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    const c = a => (erase ? `rgba(0,0,0,${a})` : `rgba(247,246,242,${a})`);
    g.addColorStop(0, c(0)); g.addColorStop(0.45, c(0.35)); g.addColorStop(0.8, c(0.85)); g.addColorStop(1, c(1));
    ctx.save();
    if (erase) ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = g;
    ctx.fillRect(0, y0, W, y1 - y0);
    ctx.fillStyle = c(1);
    if (solidBelow) ctx.fillRect(0, y1 - 1, W, H - y1 + 3);   // 1px overlap: no seam
    ctx.restore();
  }
  function mist(ctx, erase, m) { veil(ctx, erase, m.end - m.len, m.end, true); }
  function imageTopFeather(ctx, erase, r, share = 0.04) {
    if (r.dy <= 1) return;
    const g = ctx.createLinearGradient(0, r.dy, 0, r.dy + share * r.dh);
    const c = a => (erase ? `rgba(0,0,0,${a})` : `rgba(247,246,242,${a})`);
    g.addColorStop(0, c(1)); g.addColorStop(1, c(0));
    ctx.save();
    if (erase) ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = g; ctx.fillRect(0, r.dy - 1, W, share * r.dh + 1);
    ctx.restore();
  }
  // When the picture is narrower than the screen (ultrawide), its sides melt into the paper too.
  // The ramp is eased (smoothstep), so its ends leave no visible vertical band.
  function sideFeather(ctx, erase, r) {
    const fw = 0.1 * r.dw;
    const c = a => (erase ? `rgba(0,0,0,${a})` : `rgba(247,246,242,${a})`);
    const stops = g => { for (let i = 0; i <= 8; i++) { const t = i / 8; g.addColorStop(t, c((1 - t * t * (3 - 2 * t)).toFixed(3))); } };
    ctx.save();
    if (erase) ctx.globalCompositeOperation = "destination-out";
    if (r.dx > 1) {
      const g = ctx.createLinearGradient(r.dx, 0, r.dx + fw, 0);
      stops(g);
      ctx.fillStyle = g; ctx.fillRect(r.dx - 1, 0, fw + 1, H);
    }
    const x1 = r.dx + r.dw;
    if (x1 < W - 1) {
      const g = ctx.createLinearGradient(x1, 0, x1 - fw, 0);
      stops(g);
      ctx.fillStyle = g; ctx.fillRect(x1 - fw, 0, fw + 1, H);
    }
    ctx.restore();
  }
  function topDissolve(ctx) {
    const solid = mobile ? 48 : 56, end = Math.max(solid + 1, 0.16 * H);
    ctx.fillStyle = PAPER; ctx.fillRect(0, 0, W, solid);
    const g = ctx.createLinearGradient(0, solid, 0, end);
    g.addColorStop(0, "rgba(247,246,242,1)"); g.addColorStop(1, "rgba(247,246,242,0)");
    ctx.fillStyle = g; ctx.fillRect(0, solid, W, end - solid);
  }

  /* ---------- #cut: the hero house with no sky ---------- */
  let key = null, washT = reduceMotion ? 1 : 0;
  function drawCut() {
    cctx.setTransform(1, 0, 0, 1, 0, 0);
    cctx.clearRect(0, 0, cut.width, cut.height);
    if (!key || cutHidden) return;
    const r = airRect();
    fit(cctx, cut);
    if (washT < 1) {
      // the wash is masked at the key's own resolution, then drawn once to the screen
      if (off.width !== key.width || off.height !== key.height) { off.width = key.width; off.height = key.height; }
      octx.globalCompositeOperation = "copy";
      octx.drawImage(key, 0, 0);
      buildMask(washT);
      octx.globalCompositeOperation = "destination-in";
      octx.imageSmoothingEnabled = true; octx.imageSmoothingQuality = "high";
      octx.drawImage(maskCanvas, 0, 0, key.width, key.height);
      octx.globalCompositeOperation = "source-over";
      cctx.drawImage(off, r.dx, r.dy, r.dw, r.dh);
    } else {
      cctx.drawImage(key, r.dx, r.dy, r.dw, r.dh);
    }
    imageTopFeather(cctx, true, r);
    sideFeather(cctx, true, r);
    mist(cctx, true, restMist(r));
  }

  /* ---------- #ghost: the drawing as ink lines ---------- */
  let ghostLoader = null, ghostEnd = null, ghostMode = "loader", loaderFrac = 0;
  function drawGhost() {
    gctx.setTransform(1, 0, 0, 1, 0, 0);
    gctx.clearRect(0, 0, ghost.width, ghost.height);
    fit(gctx, ghost);
    if (ghostMode === "loader" && ghostLoader) {
      const r = airRect();
      // The drawing spreads out from the house through the same ink field as the wash that follows,
      // so loading and lighting read as one gesture.
      if (off.width !== ghostLoader.width || off.height !== ghostLoader.height) { off.width = ghostLoader.width; off.height = ghostLoader.height; }
      octx.globalCompositeOperation = "copy";
      octx.drawImage(ghostLoader, 0, 0);
      buildMask(0.12 + 0.88 * loaderFrac);
      octx.globalCompositeOperation = "destination-in";
      octx.imageSmoothingEnabled = true; octx.imageSmoothingQuality = "high";
      octx.drawImage(maskCanvas, 0, 0, off.width, off.height);
      octx.globalCompositeOperation = "source-over";
      gctx.drawImage(off, r.dx, r.dy, r.dw, r.dh);
      imageTopFeather(gctx, true, r);
      sideFeather(gctx, true, r);
      mist(gctx, true, restMist(r));
    } else if (ghostMode === "end" && ghostEnd) {
      const r = filmRect(1);
      gctx.drawImage(ghostEnd, r.dx, r.dy, r.dw, r.dh);
      mist(gctx, true, restMist(r));
      topDissolveErase(gctx);
    }
  }
  function topDissolveErase(ctx) {
    const solid = mobile ? 48 : 56, end = Math.max(solid + 1, 0.16 * H);
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, solid);
    const g = ctx.createLinearGradient(0, solid, 0, end);
    g.addColorStop(0, "rgba(0,0,0,1)"); g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g; ctx.fillRect(0, solid, W, end - solid);
    ctx.restore();
  }

  /* ==========================================================================
     The scroll state
     ========================================================================== */
  let p = 0, booted = false;
  let hold = { v: 0 }, holding = false;
  let still = { from: 0, to: 0, t: 1 };      // reduced-motion crossfade between stills
  let cutHidden = false;
  let stateKey = "", pipKey = "";
  let inkY = 100;                            // ink page translateY, in %

  const frameAt = q => videoCurve(q) * (FRAME_COUNT - 1);

  function filmState() {
    let f, v;
    if (reduceMotion) {
      f = STILLS[still.to];
      v = f / (FRAME_COUNT - 1);
    } else {
      v = videoCurve(p); f = v * (FRAME_COUNT - 1);
    }
    const t = reduceMotion ? (p >= 0.14 ? 1 : 0) : E.p2io(ramp(p, 0.14, 0.30));
    const r = mixRect(airRect(), filmRect(v), t);
    const skyIn = reduceMotion ? (p >= 0.08 ? 1 : 0) : E.sine(ramp(p, 0.06, 0.14));
    let m = restMist(r), alpha = 1;
    if (reduceMotion) alpha = 1 - ramp(p, 0.86, 0.92);
    else m = { end: lerp(m.end, -0.05 * H - 2, E.p1io(ramp(p, 0.86, 0.94))), len: m.len };
    return { f, v, r, skyIn, m, alpha };
  }

  function drawFilm(force) {
    if (!booted && !force) return;
    if (inkY === 0) { LINES.clear(); pipCache.clear(); return; }   // fully covered by the ink page
    const s = filmState();
    PHOTOS.ensure(s.f, WIN, reduceMotion ? STILL_SET : null);
    // the drawings are decoded only while something shows them
    if (hold.v > 0 || pip.classList.contains("is-on")) LINES.ensure(lineAt(s.f), LWIN, reduceMotion ? STILL_LINES : null);
    else { LINES.clear(); pipCache.clear(); }
    const k = [s.f.toFixed(3), s.skyIn.toFixed(3), s.r.dx.toFixed(1), s.r.dy.toFixed(1), s.r.dw.toFixed(1),
               s.m.end.toFixed(1), s.alpha.toFixed(3), hold.v.toFixed(3), still.t.toFixed(3), still.from].join("|");
    if (!force && k === stateKey) return;
    stateKey = k;
    fctx.setTransform(1, 0, 0, 1, 0, 0);
    fctx.globalAlpha = 1;
    fctx.fillStyle = PAPER; fctx.fillRect(0, 0, film.width, film.height);
    fit(fctx, film);
    fctx.imageSmoothingEnabled = true;
    // bilinear is indistinguishable when upscaling a photo and much cheaper than "high";
    // the drawing's thin strokes always get "high"
    fctx.imageSmoothingQuality = hold.v > 0 || (s.r.dw * dpr) / (isMobileAssets ? 960 : 1280) < 0.98 ? "high" : "low";
    const a = s.skyIn * s.alpha;
    if (reduceMotion && still.t < 1) {
      drawPair(fctx, PHOTOS, STILLS[still.from], s.r, a, true);
      drawPair(fctx, PHOTOS, STILLS[still.to], s.r, a * still.t, true);
    } else {
      drawPair(fctx, PHOTOS, s.f, s.r, a, true);
    }
    if (hold.v > 0) drawPair(fctx, LINES, lineAt(s.f), s.r, hold.v * s.alpha, false);
    // once the sky is in, its top edge melts into the paper
    imageTopFeather(fctx, false, s.r, lerp(0.04, 0.2, s.skyIn));
    sideFeather(fctx, false, s.r);
    if (p > 0.1) topDissolve(fctx);
    mist(fctx, false, s.m);
    drawPip(s);
  }

  // The PiP shows the other view: the drawing over the photograph, the photograph over the drawing.
  // It redraws only when the nearest frame changes: a thumbnail needs no crossfade.
  const pipCache = new Map();               // line index|size → levelled thumbnail
  function drawPip(s) {
    if (!pip.classList.contains("is-on")) return;
    const showPhoto = hold.v > 0.5;
    const fi = Math.round(showPhoto ? s.f : lineAt(s.f));
    const k = (showPhoto ? "p" : "l") + fi + "|" + pipCanvas.width;
    if (k === pipKey) return;
    pipKey = k;
    const w = pipCanvas.width, h = pipCanvas.height;
    pctx.setTransform(1, 0, 0, 1, 0, 0);
    pctx.fillStyle = PAPER; pctx.fillRect(0, 0, w, h);
    let dw = w, dh = w / ASPECT;
    if (dh < h) { dh = h; dw = h * ASPECT; }
    const r = { dx: (w - dw) / 2, dy: (h - dh) / 2, dw, dh };
    pctx.imageSmoothingEnabled = true; pctx.imageSmoothingQuality = "high";
    if (showPhoto) drawPair(pctx, PHOTOS, fi, r, 1, true, false);
    else {
      const ck = fi + "|" + w + "x" + h, hit = pipCache.get(ck);
      if (hit) { pctx.putImageData(hit, 0, 0); return; }
      drawPair(pctx, LINES, fi, r, 1, false, false);
      // At thumbnail size the one-pixel strokes average out to pale grey. Levels put them back to ink,
      // anchored on the paper, so the thumbnail's paper is the frame's own.
      const d = pctx.getImageData(0, 0, w, h), px = d.data;
      for (let o = 0; o < px.length; o += 4) {
        const t = clamp01(((246 - (0.299 * px[o] + 0.587 * px[o + 1] + 0.114 * px[o + 2])) * 4) / 219);
        px[o] = 247 - 220 * t; px[o + 1] = 246 - 210 * t; px[o + 2] = 242 - 201 * t;
      }
      pctx.putImageData(d, 0, 0);
      // scrubbing back and forth reuses the levelled thumbnails (only the real frame is kept, never a stand-in)
      if (LINES.get(fi)) {
        pipCache.set(ck, d);
        if (pipCache.size > 2 * LWIN + 1) pipCache.delete(pipCache.keys().next().value);
      }
    }
  }

  /* ---------- captions ---------- */
  const caps = $$(".captions .beat").map(el => ({ el, lines: $$(".cl-i", el), from: +el.dataset.from, to: +el.dataset.to, shown: false, out: null }));
  caps.forEach(c => gsap.set(c.lines, { opacity: 0 }));
  function showCaption(c, on) {
    if (c.shown === on) return;
    c.shown = on;
    gsap.killTweensOf(c.lines);
    if (on) {
      const busy = caps.some(o => o !== c && o.out && o.out.isActive());
      c.el.style.visibility = "visible";
      if (reduceMotion) gsap.fromTo(c.lines, { opacity: 0 }, { opacity: 1, duration: 0.25, delay: busy ? 0.15 : 0 });
      else gsap.fromTo(c.lines, { opacity: 0, y: 10, filter: "blur(8px)" },
                       { opacity: 1, y: 0, filter: "blur(0px)", duration: 0.7, ease: "expo.out", stagger: 0.07, delay: busy ? 0.15 : 0 });
    } else {
      c.out = gsap.to(c.lines, {
        opacity: 0, filter: reduceMotion ? "none" : "blur(6px)", duration: reduceMotion ? 0.2 : 0.35, ease: "power2.in",
        onComplete: () => { if (!c.shown) c.el.style.visibility = "hidden"; },
      });
    }
  }

  /* ---------- the word: evaporates upward into the sky ---------- */
  let introTl = null;
  function evaporate(ls, k0, fs) {
    const maxBlur = lowPower ? 0 : mobile ? 10 : 16;
    ls.forEach((l, i) => {
      const k = k0(i);
      if (k <= 0) { l.style.transform = ""; l.style.filter = ""; l.style.opacity = ""; return; }
      l.style.transform = `translate3d(${((i - 4) * 0.05 * fs * k).toFixed(2)}px, ${(-0.07 * H * k).toFixed(2)}px, 0)`;
      l.style.filter = maxBlur ? `blur(${(maxBlur * k).toFixed(2)}px)` : "";
      l.style.opacity = (1 - k).toFixed(3);
    });
  }
  const wordFs = el => parseFloat(el.style.fontSize) || 100;
  // Once gone, the letters leave the render tree; the h1 itself stays, so its name is always there.
  let wordGone = false;
  function updateWord() {
    // The intro owns the letters until it ends. (isActive() is still false before its first frame,
    // so a relayout in that gap would otherwise flash them in at full strength.)
    if (introTl && introTl.progress() < 1 && p > 0.002) introTl.progress(1);
    if (introTl && introTl.progress() < 1) return;
    if (reduceMotion) {
      word.style.opacity = (1 - ramp(p, 0.02, 0.08)).toFixed(3);
      word.classList.toggle("is-gone", p >= 0.08);
      return;
    }
    const gone = p >= 0.10;
    if (gone && wordGone) return;
    wordGone = gone;
    word.classList.toggle("is-gone", gone);
    word.style.willChange = gone ? "" : "transform, filter";
    // the outer letters leave first, so the word thins from both ends
    evaporate(letters, i => ramp(p, 0.015 + (4 - Math.abs(i - 4)) * 0.006, 0.10), wordFs(word));
  }

  /* ---------- nav wordmark: the big name hands over to the small one ---------- */
  let markOn = false;
  function updateMark() {
    const on = p >= 0.10;   // the frame the big letters leave (updateWord): never two names at once
    if (on === markOn) return;
    markOn = on;
    gsap.killTweensOf(navMark);
    if (on) {
      navMark.classList.add("is-on");
      if (reduceMotion) gsap.fromTo(navMark, { opacity: 0 }, { opacity: 1, duration: 0.2 });
      else gsap.fromTo(navMark, { opacity: 0, letterSpacing: "0.3em", filter: "blur(8px)" },
                       { opacity: 1, letterSpacing: "0.04em", filter: "blur(0px)", duration: 0.8, ease: "expo.out", clearProps: "filter" });
    } else {
      gsap.to(navMark, { opacity: 0, duration: 0.25, onComplete: () => navMark.classList.remove("is-on") });
    }
  }

  /* ---------- the ink page ---------- */
  const inkTl = gsap.timeline({ paused: true });
  (() => {
    const para = $(".ink-para", inkPage), eyebrow = $(".ink-eyebrow", inkPage);
    const rules = $$(".ink-rule", inkPage), rows = $$(".ink-row", inkPage);
    if (reduceMotion) { inkTl.fromTo([eyebrow, para], { opacity: 0 }, { opacity: 1, duration: 0.3 }); return; }
    inkTl.fromTo([eyebrow, para], { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.7, ease: "power3.out", stagger: 0.06 }, 0);
    rows.forEach((row, i) => {
      inkTl.fromTo(rules[i], { scaleX: 0 }, { scaleX: 1, duration: 0.5, ease: "power2.out" }, 0.1 + i * 0.08)
           .fromTo($$(".ink-num, .ink-label", row), { yPercent: 105 }, { yPercent: 0, duration: 0.8, ease: "expo.out" }, 0.2 + i * 0.08);
    });
  })();
  let inkShown = false, inkVisible = false, inkT = "";
  function updateInk() {
    let y;
    if (reduceMotion) {
      const on = p >= 0.47 && p < 0.59;
      if (on !== inkVisible) {
        inkVisible = on;
        gsap.killTweensOf(inkPage);
        if (on) { inkPage.style.visibility = "visible"; inkPage.style.transform = "none"; gsap.fromTo(inkPage, { opacity: 0 }, { opacity: 1, duration: 0.3 }); }
        else gsap.to(inkPage, { opacity: 0, duration: 0.3, onComplete: () => { if (!inkVisible) inkPage.style.visibility = "hidden"; } });
        inkPage.inert = !on;
      }
      y = on ? 0 : 100;
    } else {
      y = 100 * (1 - E.p3io(ramp(p, 0.46, 0.50))) - 100 * E.p3io(ramp(p, 0.56, 0.60));
      const vis = y > -100 && y < 100;
      if (vis !== inkVisible) {
        inkVisible = vis; inkPage.style.visibility = vis ? "visible" : "hidden"; inkPage.inert = !vis;
        inkPage.style.willChange = vis ? "transform" : "";
      }
      const t = `translate3d(0, ${y.toFixed(3)}%, 0)`;
      if (t !== inkT) { inkT = t; inkPage.style.transform = t; }
    }
    const wasCovered = inkY === 0;
    inkY = Math.abs(y) < 0.001 ? 0 : y;
    if (wasCovered && inkY !== 0) stateKey = "";
    // the content starts landing while the page is still rising, so it never reads as an empty slab
    const reveal = p >= 0.475 && p < 0.60;
    if (reveal !== inkShown) { inkShown = reveal; reveal ? inkTl.timeScale(1).play() : inkTl.timeScale(2).reverse(); }
    // the nav sits on ink while the page covers the top of the screen
    const top = (y / 100) * H;
    nav.classList.toggle("on-ink", top <= 32 && top + H >= 32);
    // while the page lifts away, its figures and labels pass through the nav row: the nav steps aside
    // (and for the few frames in which the rising edge crosses its text row)
    nav.classList.toggle("is-ducked", !reduceMotion && ((p > 0.565 && p < 0.60) || (top > 8 && top < 48)));
  }

  /* ---------- the flight UI ---------- */
  let beatsOn = false;
  function updateBeats() {
    const on = (p >= 0.14 && p < 0.46) || (p >= 0.60 && p < 0.86);
    if (on !== beatsOn) {
      beatsOn = on;
      beats.classList.toggle("is-on", on);
      stateKey = "";
    }
    // On a portrait phone the PiP waits until the descending picture reaches it, so it never floats on bare paper.
    const pipOn = beatsOn && !(mobile && W <= H && p < 0.25);
    if (pipOn !== pip.classList.contains("is-on")) {
      pip.classList.toggle("is-on", pipOn);
      pipKey = "";
      if (!pipOn) releaseHold();
    }
    caps.forEach(c => showCaption(c, p >= c.from && p < c.to));
  }

  let lastDenom = -1;
  function updateScale() {
    const v = reduceMotion ? STILLS[stillFor(p)] / (FRAME_COUNT - 1) : videoCurve(p);
    const d = Math.max(1, Math.round(500 ** (1 - v)));
    if (d !== lastDenom) { lastDenom = d; scaleEl.textContent = d; }
  }

  /* ---------- hero text exit ---------- */
  let lastHeroK = -1;
  function updateHero() {
    if (!heroDone) return;
    const k = ramp(p, 0.01, 0.06);
    scrollCue.style.opacity = (1 - ramp(p, 0, 0.02)).toFixed(3);
    scrollCue.classList.toggle("is-off", p > 0.02);    // an invisible cue must not repaint every frame
    if (k === lastHeroK) return;
    lastHeroK = k;
    heroText.style.opacity = (1 - k).toFixed(3);
    heroText.style.filter = !reduceMotion && k > 0 && k < 1 ? `blur(${(6 * k).toFixed(2)}px)` : "";
    heroText.style.transform = reduceMotion ? "" : `translate3d(0, ${(-8 * k).toFixed(2)}px, 0)`;
  }

  /* ---------- reduced motion: crossfade between stills ---------- */
  function updateStill() {
    if (!reduceMotion) return;
    const s = stillFor(p);
    if (s === still.to) return;
    gsap.killTweensOf(still);
    still.from = still.t < 0.5 ? still.from : still.to;
    still.to = s; still.t = 0;
    gsap.to(still, { t: 1, duration: 0.4, ease: "none" });
  }

  /* ---------- the ending: mist rises, the room returns to a drawing ---------- */
  let privP = 0;
  function updateGhost() {
    // the loader drawing belongs to the hero: an early scroll must not carry it over the film
    if (ghostMode === "loader") { ghost.style.visibility = p > 0.04 ? "hidden" : ""; return; }
    ghost.style.visibility = "";
    const want = p >= 0.88 ? "end" : "off";
    if (want !== ghostMode) { ghostMode = want; size(ghost, want !== "off"); drawGhost(); }
    // the room returns to a drawing as the mist rises, then settles back under the enquiry,
    // light enough that its strokes never cross the small grey labels at full strength
    const o = ghostMode === "end" ? Math.min(0.3 * ramp(p, 0.88, 0.95), lerp(0.3, 0.12, clamp01(privP / 0.45))) : 0;
    ghost.style.opacity = (reduceMotion && ghostMode === "end" ? 0.14 : Math.max(0, o)).toFixed(3);
  }

  // The cut-out crossfades away as the sky arrives, so nothing pops when the film takes over.
  function updateCut() {
    const o = reduceMotion ? (p >= 0.14 ? 0 : 1) : 1 - ramp(p, 0.11, 0.15);
    const hide = o <= 0;
    if (hide !== cutHidden) { cutHidden = hide; cut.style.visibility = hide ? "hidden" : "visible"; size(cut, !hide); if (!hide) drawCut(); }
    if (washT >= 1) cut.style.opacity = o.toFixed(3);
  }

  /* ---------- master ---------- */
  function onProgress(q) {
    p = q;
    if (!booted) return;
    updateStill(); updateWord(); updateMark(); updateHero(); updateCut(); updateBeats(); updateScale(); updateInk(); updateGhost();
  }
  gsap.ticker.add(() => drawFilm(false));

  /* ---------- the PiP: hold (or tap) to see the drawing ---------- */
  function setHold(on) {
    if (on === holding) return;
    holding = on;
    pip.classList.toggle("is-holding", on);
    pip.setAttribute("aria-pressed", String(on));
    gsap.to(hold, { v: on ? 1 : 0, duration: reduceMotion ? 0 : 0.25, ease: "power2.out" });
  }
  function releaseHold() { if (holding) setHold(false); }
  if (coarse) {
    pip.addEventListener("click", () => setHold(!holding));
  } else {
    // Mouse and keys: hold to view. A click with no press before it (a screen reader, a switch) toggles instead.
    let pressed = false;
    pip.addEventListener("pointerdown", e => { if (e.button === 0) { pressed = true; pip.setPointerCapture && pip.setPointerCapture(e.pointerId); setHold(true); } });
    const endPress = () => { setHold(false); setTimeout(() => { pressed = false; }); };
    ["pointerup", "pointercancel", "lostpointercapture"].forEach(t => pip.addEventListener(t, endPress));
    pip.addEventListener("keydown", e => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); pressed = true; setHold(true); } });
    pip.addEventListener("keyup", e => {
      if (e.key !== " " && e.key !== "Enter") return;
      e.preventDefault(); setHold(false);
      setTimeout(() => { pressed = false; });   // after any click the browser fires for the key
    });
    pip.addEventListener("blur", () => { setHold(false); pressed = false; });
    pip.addEventListener("click", e => { e.preventDefault(); if (!pressed) setHold(!holding); pressed = false; });
  }
  pip.addEventListener("contextmenu", e => e.preventDefault());

  /* ---------- Lenis ---------- */
  let lenis = null;
  if (!reduceMotion && typeof Lenis === "function") {
    lenis = new Lenis({ duration: 1.2, easing: t => Math.min(1, 1.001 - 2 ** (-10 * t)), smoothWheel: true,
      virtualScroll: ({ event }) => !(event.touches && event.touches.length > 1) });   // pinch is zoom, never scroll
    lenis.on("scroll", ScrollTrigger.update);
    gsap.ticker.add(t => lenis.raf(t * 1000));
    gsap.ticker.lagSmoothing(0);
    lenis.stop();
  }
  history.scrollRestoration = "manual";
  window.scrollTo(0, 0);

  // Scroll is held at the top while the house is drawn. This is done in script, not with
  // overflow:hidden, so the scrollbar (and the stage's width) never changes when it lifts.
  let locked = true, skipped = false;
  // (pinch and ctrl+wheel are zoom, not scroll: they always pass)
  const block = e => { if (locked && !skipped && !e.ctrlKey && !(e.touches && e.touches.length > 1)) e.preventDefault(); };
  const pin = () => { if (locked && !skipped && window.scrollY > 0) window.scrollTo(0, 0); };
  addEventListener("wheel", block, { passive: false });
  addEventListener("touchmove", block, { passive: false });
  addEventListener("scroll", pin, { passive: true });
  function unlock() {
    if (!locked) return;
    locked = false;
    removeEventListener("wheel", block); removeEventListener("touchmove", block); removeEventListener("scroll", pin);
    document.body.classList.remove("is-loading");
    lenis && lenis.start();
  }

  /* ---------- nav ---------- */
  $$("[data-goto]").forEach(a => a.addEventListener("click", ev => {
    ev.preventDefault();
    if (!booted || locked) {
      // still loading: the enquiry is reached the way the skip link reaches it
      if (a.dataset.goto !== "top") $(".skip").click();
      return;
    }
    if (a.dataset.goto === "top") {
      // the mark hides itself at the top, so focus lands on the name it stands for
      word.focus({ preventScroll: true });      // the h1 is in the fixed stage: focusing it never scrolls
      if (lenis) lenis.scrollTo(0, { duration: 2.4 }); else window.scrollTo(0, 0);
      return;
    }
    const done = () => privateView.focus({ preventScroll: true });
    if (lenis) lenis.scrollTo(privateView, { duration: 2.4, onComplete: done });
    else { privateView.scrollIntoView({ behavior: "auto" }); done(); }
  }));
  $(".skip").addEventListener("click", ev => {
    ev.preventDefault();
    skipped = true;
    if (!booted) { ghost.style.visibility = "hidden"; heroText.style.visibility = "hidden"; }
    unlock();
    if (lenis) lenis.scrollTo(privateView, { immediate: true, force: true });
    else privateView.scrollIntoView();
    privateView.focus({ preventScroll: true });
  });
  // a shared link to the enquiry opens on the enquiry
  if (location.hash === "#private-view") $(".skip").click();

  /* ==========================================================================
     Boot: drawn, then lit
     ========================================================================== */
  let heroDone = false;

  function intro() {
    // the caption slot hands over from the loader to the address
    loaderA.textContent = "Bantry Bay,";
    loaderB.textContent = "Cape Town.";
    loaderB.removeAttribute("aria-hidden");
    loadStatus.textContent = "Ready. Scroll to fly in.";
    const capLines = $$(".cl-i", heroCaption);

    const tl = gsap.timeline({ onComplete: () => { heroDone = true; updateHero(); } });
    introTl = tl;
    if (reduceMotion) {
      tl.set(letters, { opacity: 1 })
        .fromTo(word, { opacity: 0 }, { opacity: 1, duration: 0.5 }, 0.1)
        .fromTo([...capLines, heroLine, scrollCue], { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0.3);
      return tl;
    }
    // Two beats, one after the other: the drawing is lit (the wash), then the name condenses.
    tl.fromTo(letters,
      { opacity: 0, filter: "blur(20px)", x: i => (i - 4) * 0.06 * wordFs(word) },
      { opacity: 1, filter: "blur(0px)", x: 0, duration: 1.6, ease: "expo.out", stagger: { each: 0.05, from: "center" },
        clearProps: "filter,transform" }, 1.1)
      .fromTo(capLines, { opacity: 0, y: 10, filter: "blur(8px)" }, { opacity: 1, y: 0, filter: "blur(0px)", duration: 0.8, ease: "expo.out", stagger: 0.07 }, 1.8)
      .fromTo([heroLine, scrollCue], { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: 0.8, ease: "expo.out", stagger: 0.08 }, 1.9);
    return tl;
  }

  // the wash is over: the scratch canvas goes, and anything that waited for it catches up
  function washDone() {
    off.width = off.height = 0;
    ghostLoader = null;
    ghostMode = "off"; size(ghost, false);
    onProgress(p);
  }
  function wash() {
    return new Promise(resolve => {
      if (reduceMotion) {
        washT = 1; drawCut();
        gsap.fromTo(cut, { opacity: 0 }, { opacity: 1, duration: 0.3, onComplete: resolve });
        gsap.to(ghost, { opacity: 0, duration: 0.3, onComplete: washDone });
        return;
      }
      const o = { t: 0 };
      gsap.to(o, {
        t: 1, duration: 1.4, ease: "power1.inOut",
        onUpdate: () => { washT = o.t; drawCut(); },
        onComplete: () => {
          washT = 1; drawCut(); onProgress(p);
          gsap.to(ghost, { opacity: 0, duration: 0.4, onComplete: washDone });
          resolve();
        },
      });
    });
  }

  let filmST = null;
  async function boot() {
    // frame 1 and its drawing start loading at once; a missing frame 1 falls back to frame 2
    // One deadline covers the whole loading phase: past it the film starts with whatever has arrived.
    const deadline = new Promise(r => setTimeout(r, 12000));
    const first = Promise.all([
      loadPhoto(0, "high").then(b => b || loadPhoto(1, "high")),
      loadImage(lineSrc(0)).then(i => i || loadImage(lineSrc(1))),
    ]);
    // the word is fitted with the real font, but a stalled font never holds the page
    const fontReady = document.fonts && document.fonts.load ? document.fonts.load('600 100px "Archivo"').catch(() => {}) : Promise.resolve();
    await Promise.race([fontReady, new Promise(r => setTimeout(r, 2500))]);
    measureFont();
    layout();
    lastW = W; lastH = H; lastDpr = dpr;
    if (document.fonts && !document.fonts.check('600 20px "Archivo"')) {
      document.fonts.ready.then(() => { measureFont(); lastW = -1; relayout(); });
    }
    loadStatus.textContent = "Loading the film.";

    const [p0, l0] = await Promise.race([first, deadline.then(() => [null, null])]);
    photos[0] = p0; lines[0] = l0;
    if (!p0 || !l0) first.then(([a, b]) => {     // late arrivals still join the film
      if (a && !photos[0]) { photos[0] = a; stateKey = ""; }
      if (b && !lines[0]) lines[0] = b;
    });
    ghostLoader = inkify(l0);
    ghost.style.opacity = "0.6";
    const { gate, rest } = buildQueues();
    const total = gate.length + 2;
    let done = 2;
    let loading = true;
    const shown = { f: 0 };
    const progress = () => {
      if (!loading) return;
      loaderB.textContent = Math.round((done / total) * 100) + "%";
      if (reduceMotion) { loaderFrac = 1; drawGhost(); return; }
      gsap.to(shown, { f: done / total, duration: 0.9, ease: "power2.out", overwrite: true,
        onUpdate: () => { loaderFrac = shown.f; drawGhost(); } });
    };
    progress();
    let raf = 0;
    const keyReady = (async () => {
      const src = p0 && canBitmap ? await decode(p0).catch(() => null) : p0;
      key = src ? buildKey(src) : null;
      src && src.close && src.close();
    })();
    // A stalled request never holds the page: after 12s the film starts with what it has
    // (nearest() stands in for anything missing) and the pool keeps filling in behind.
    await Promise.race([
      runPool(gate, 6, () => { done++; if (!raf) raf = requestAnimationFrame(() => { raf = 0; progress(); }); }),
      deadline,
    ]);
    await keyReady;
    // the wash starts from a complete drawing
    loading = false;
    gsap.killTweensOf(shown);
    loaderB.textContent = "100%";
    loaderFrac = 1; drawGhost();
    cancelAnimationFrame(raf);

    washT = reduceMotion ? 1 : 0;
    cut.style.opacity = "1";

    filmST = ScrollTrigger.create({
      trigger: track, start: "top top", end: "bottom bottom",
      onUpdate: self => onProgress(self.progress),
      onRefresh: self => onProgress(self.progress),
    });
    // the nav gets a paper backing once the enquiry scrolls under it
    ScrollTrigger.create({ trigger: privateView, start: "top top+=72", end: "bottom top", onToggle: self => nav.classList.toggle("is-solid", self.isActive) });
    ScrollTrigger.create({
      trigger: privateView, start: "top bottom", end: "top top",
      onUpdate: self => { privP = self.progress; updateGhost(); },
    });
    if (!reduceMotion) {
      ScrollTrigger.create({
        trigger: privateView, start: "top 55%", end: "bottom bottom", scrub: true,
        onUpdate: self => {
          const q = self.progress;
          evaporate(endLetters, i => clamp01(1 - ramp(q, (4 - Math.abs(i - 4)) * 0.05, 0.75 + (4 - Math.abs(i - 4)) * 0.05)), wordFs(endWord));
        },
      });
      evaporate(endLetters, () => 1, wordFs(endWord));
    }
    ScrollTrigger.refresh();
    measurePriv();

    // the end drawing is made off the critical path, in a bolder ink than the loader's
    ghostEnd = null;
    let endBusy = false;
    const endLine = async () => {
      const x = lines[LINE_COUNT - 1];
      if (!x || ghostEnd || endBusy) return;
      endBusy = true;
      const img = x instanceof Blob ? await decode(x).catch(() => null) : x;
      if (!img) {                                // not an image: use the drawing before it
        lines[LINE_COUNT - 1] = lines[LINE_COUNT - 2] || null;
        endBusy = false; return;
      }
      ghostEnd = inkify(img, 120);
      img && img.close && img.close();
      endBusy = false;
      if (ghostMode === "end") drawGhost();
    };

    document.body.classList.add("is-ready");
    gsap.set(letters, { opacity: 0 });
    gsap.set([heroLine, scrollCue], { opacity: 0 });
    booted = true;
    heroText.style.visibility = "";            // hidden if the visitor skipped ahead while it loaded
    onProgress(p);
    drawFilm(true);

    // the rest of the flight streams in while the house is lit
    const streaming = runPool(rest, 4, () => { if (lines[LINE_COUNT - 1]) endLine(); });
    const washed = wash();
    intro();
    gsap.delayedCall(reduceMotion ? 0.3 : 1.6, unlock);
    await washed;
    await streaming;
    if (!lines[LINE_COUNT - 1]) lines[LINE_COUNT - 1] = await loadLine(LINE_COUNT - 1);
    await endLine();
    stateKey = "";
  }

  boot().catch(err => {
    console.error(err);
    // never leave a visitor locked on the loader
    if (!booted) document.documentElement.classList.add("no-film");
    unlock();
  });

  /* ---------- resize: watch the stage itself (scrollbars, zoom), but ignore the iOS address bar ---------- */
  // A resize or a rotation keeps the visitor at the same moment: the same p in the film, or the same
  // distance into the enquiry. Both are frozen at the first resize event of a burst, before the
  // browser's clamp of a shorter document (and the scroll update it fires) can move them.
  let lastW = 0, lastH = 0, lastDpr = 0, resizeTimer, keep = null;
  let lastY = 0, privTop = 0;               // the last scroll position; the enquiry's top in the document
  addEventListener("scroll", () => { if (keep === null) lastY = window.scrollY; }, { passive: true });
  function measurePriv() { privTop = privateView.getBoundingClientRect().top + window.scrollY; }
  function relayout() {
    const k = keep || { p, y: lastY, priv: privTop };
    keep = null;
    const w = stage.clientWidth, h = stage.clientHeight, d = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    if (w === lastW && d === lastDpr && Math.abs(h - lastH) < (coarse ? 80 : 1)) return;
    lastW = w; lastH = h; lastDpr = d;
    layout();
    drawGhost();
    if (!booted) return;
    ScrollTrigger.refresh();
    lenis && lenis.resize();                 // Lenis re-measures its limit only later on its own
    measurePriv();
    let y = null;
    if (k.p >= 1 && filmST) y = Math.max(filmST.end, privTop + (k.y - k.priv));   // still in the enquiry
    else if (k.p > 0 && filmST) y = filmST.start + k.p * (filmST.end - filmST.start);
    if (y !== null) {
      lenis ? lenis.scrollTo(y, { immediate: true, force: true }) : window.scrollTo(0, y);
      lastY = window.scrollY;
    }
    // read the progress from the scroll position itself: the trigger's cached value may predate the jump
    onProgress(filmST ? clamp01((window.scrollY - filmST.start) / Math.max(1, filmST.end - filmST.start)) : k.p);
    drawFilm(true);
  }
  const onResize = () => {
    if (booted && keep === null) keep = { p, y: lastY, priv: privTop };
    clearTimeout(resizeTimer); resizeTimer = setTimeout(relayout, 120);
  };
  if ("ResizeObserver" in window) new ResizeObserver(onResize).observe(stage);
  addEventListener("resize", onResize);
  // moving the window to a screen with another pixel density changes nothing else
  let dprMQ = null;
  const watchDpr = () => {
    dprMQ && dprMQ.removeEventListener && dprMQ.removeEventListener("change", onDpr);
    dprMQ = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    dprMQ.addEventListener && dprMQ.addEventListener("change", onDpr);
  };
  function onDpr() { onResize(); watchDpr(); }
  watchDpr();

  if (debug) {
    window.__magnifico = {
      lenis, frameAt, videoCurve,
      get p() { return p; }, get frame() { return reduceMotion ? STILLS[still.to] : frameAt(p); },
      get booted() { return booted; }, get loaded() { return loadedCount; },
      FRAME_COUNT, LINE_COUNT, airRect, filmRect, setHold, redraw: () => { stateKey = ""; drawFilm(true); },
    };
  }
})();
