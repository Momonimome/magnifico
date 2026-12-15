/* ==========================================================================
   MAGNIFICO — the drawing, drawn live

   An XDoG line drawing (extended difference of Gaussians) of the photo frame the film is
   already showing, computed with WebGL2 at the screen's own resolution. It renders into one
   detached canvas, and app.js copies the result into the 2D #film and #pip with drawImage,
   so the veils painted over the film cover it exactly as they cover a photograph.

   MagnificoDraw.create({ force, srcW, srcH }) returns a renderer, or null (no WebGL2). Its
   programs compile in the background and its speed is timed in idle moments: renderer.ready
   resolves with the renderer once it knows its tier, or with null (it cannot draw), and app.js
   draws frames-line/ as before. test/render-drawings.js renders frames-line/ with this same
   file, so the loader, the ending and the 2D fallback are drawn in the same hand.
   ========================================================================== */
(() => {
  // Sigmas are in source texels (the cropped photo frame). Tuned on the contact sheet (render-drawings.js --sheet).
  const P = {
    s1: 0.65, k: 1.6, tau: 0.992,    // D = G(s1) − tau·G(k·s1): flat areas are paper, an edge is where D crosses zero
    // the film: a line of one width, `weight` CSS px, centred on each zero crossing of D, at any magnification; it is
    // drawn where the crossing is steep for its edge (D's slope over the gate's, r0 to r1): a hard edge, not a soft ramp
    weight: 1.25, r0: 0.25, r1: 0.5,
    eps: 0, phi: 90,                 // the thumbnail, minified: ink = tanh(phi·(eps − D)) below eps, box-filtered over each pixel
    g0: 0.025, g1: 0.04, gr: 3,      // gate on the slope of G2 over ±gr texels (luminance per texel): rock, fynbos and sea stay quiet
    // the gate by camera progress (like app.js's FOCUS_X): outside, high enough to quiet the rock, fynbos and sea (highest
    // at the start, where the fynbos is close); inside, where nothing is textured and the sofa and the bed are pale on pale,
    // low enough to keep them. null: g0 and g1 throughout.
    keys: [[0, 0.05, 0.075], [0.3, 0.035, 0.05], [0.5, 0.025, 0.04], [0.72, 0.008, 0.02], [1, 0.008, 0.02]],
    pipScale: 2, pipSigma: 2.5,      // the thumbnail: half resolution, wider blurs, so the strokes read at 176 px
  };
  const PAPER = [247, 246, 242], INK = [27, 36, 41];
  const LRU = 4;                     // frames whose D is kept (two are needed at a time: the crossfade)
  const BUDGET = 8;                  // ms for the three passes at 1440 × 900, or the low tier

  const VS = `#version 300 es
void main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }`;

  // Pass 1, horizontal: luminance blurred at both sigmas. Without float targets each value is split over two bytes.
  // The blur shaders are compiled per kernel radius (R, and GR for the gate), so their loops have constant bounds and
  // unroll: with a uniform bound, texture reads issued one loop step at a time cost twice as much on an Intel iGPU.
  const FS_H = `
precision highp float; precision highp sampler2D;
uniform sampler2D src; uniform vec2 srcSize, stride; uniform float w1[9], w2[9];
out vec4 o;
vec2 split(float v) { float h = floor(v * 255.0) / 255.0; return vec2(h, (v - h) * 255.0); }
void main() {
  vec2 c = gl_FragCoord.xy * stride;   // at half resolution the sample sits between four texels: a 2 x 2 box
  float a = 0.0, b = 0.0;
  for (int i = -R; i <= R; i++) {
    float l = dot(texture(src, vec2(c.x + float(i) * stride.x, c.y) / srcSize).rgb, vec3(0.299, 0.587, 0.114));
    a += l * w1[abs(i)]; b += l * w2[abs(i)];
  }
  o = PACK ? vec4(split(a), split(b)) : vec4(a, b, 0.0, 1.0);
}`;

  // Pass 2, vertical: D = G1 − tau·G2, and the gate: the slope of G2 across ±gr texels. Over that span the
  // to-and-fro of foliage, rock and glitter cancels out, while an edge between two surfaces does not.
  // texelFetch, never filtered, so the two-byte packing survives.
  const FS_V = `
precision highp float; precision highp sampler2D;
uniform sampler2D h; uniform ivec2 size; uniform float w1[9], w2[9], tau;
out vec4 o;
vec2 at(ivec2 p) { vec4 t = texelFetch(h, clamp(p, ivec2(0), size - 1), 0); return PACK ? vec2(t.r + t.g / 255.0, t.b + t.a / 255.0) : t.rg; }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float g1 = 0.0, g2 = 0.0, up = 0.0, dn = 0.0, lf = 0.0, rt = 0.0;
  for (int j = -R - GR; j <= R + GR; j++) {   // one column of samples gives G2 on this row and GR rows either side
    vec2 v = at(p + ivec2(0, j));
    if (abs(j) <= R) { g1 += v.x * w1[abs(j)]; g2 += v.y * w2[abs(j)]; }
    if (abs(j - GR) <= R) dn += v.y * w2[abs(j - GR)];
    if (abs(j + GR) <= R) up += v.y * w2[abs(j + GR)];
  }
  // across: pass 1's G2 either side, over three rows (1 2 1) rather than the full vertical blur: a third of the reads
  for (int i = -1; i <= 1; i++) { float b = i == 0 ? 0.5 : 0.25; lf += at(p + ivec2(-GR, i)).y * b; rt += at(p + ivec2(GR, i)).y * b; }
  float D = g1 - tau * g2;
  float g = length(vec2(rt - lf, dn - up)) / (2.0 * float(GR));
  o = vec4(clamp(0.5 + 12.0 * D, 0.0, 1.0), clamp(8.0 * g, 0.0, 1.0), 0.0, 1.0);
}`;

  // Pass 3, at device resolution: D is sampled bilinearly and drawn after the upsampling (the principle of SDF text),
  // so strokes are crisp at any magnification. On the film each pixel's distance to D's zero crossing (|D| over its
  // slope) gives a line of one width, hw device px each side, like a pen's; the minified thumbnail takes
  // XDoG's soft threshold instead, averaged over the range of D each pixel covers. Re-threshold mode (the low tier)
  // thresholds the prerendered line frames, lightly blurred so their raster steps do not print.
  // The reveal spreads from the PiP with a crisp, ragged front about three pixels wide, the paper first and the strokes a
  // beat behind it: the paper is opaque wherever a stroke shows, and no part-revealed band leaves the photograph hazy.
  // One program per MODE (0 the film's line, 1 the thumbnail's XDoG, 2 the low tier's re-threshold): a shader carrying
  // all three branches pays for the largest in registers everywhere, half as much again on an Intel iGPU.
  const FS_OUT = `
precision highp float; precision highp sampler2D;
uniform sampler2D ta, tb, noise; uniform float t;
uniform vec4 rect; uniform float top; uniform vec2 halfTexel; uniform bool turn;
uniform float hw, texel, r0, r1, phi, eps, g0, g1;
uniform float v, alpha; uniform vec2 from, noiseScale; uniform float reach;
uniform vec3 paper, inkRGB;
out vec4 o;
float logcosh(float x) { x = abs(x); return x + log(1.0 + exp(-2.0 * x)) - 0.6931472; }
float F(float d) { return -logcosh(phi * max(eps - d, 0.0)) / phi; }   // the integral of the ink over D
float lum(vec4 c) { return dot(c.rgb, vec3(0.299, 0.587, 0.114)); }
// a line frame's ink over a box about a texel and a half across (four bilinear taps), as a share of the full depth from
// paper (246) to ink (27), lifted gently: a stroke's dark core is full ink, its anti-aliased edge stays an edge
float levels(sampler2D x, vec2 uv) {
  vec2 e = halfTexel * 0.7; float s = 0.0;
  for (int i = 0; i < 4; i++) s += lum(texture(x, uv + e * vec2(i < 2 ? -1.0 : 1.0, (i & 1) == 0 ? -1.0 : 1.0)));
  return smoothstep(0.1, 0.6, max(0.0, (246.0 / 255.0 - s * 0.25) * 255.0 / 219.0));
}
float dAt(vec2 q) { return (mix(texture(ta, q).r, texture(tb, q).r, t) - 0.5) / 12.0; }
// the front where fv = 1.08·u, aa wide (at most 0.08): exactly 0 at u 0 and 1 at u 1, since fv is in [0, 1]
float band(float u, float fv, float aa) { return clamp((u * 1.08 - fv) / aa, 0.0, 1.0); }
void main() {
  vec2 f = vec2(gl_FragCoord.x, top - gl_FragCoord.y);
  vec2 uv = clamp((f - rect.xy) / rect.zw, halfTexel, 1.0 - halfTexel);
  float ink;
#if MODE == 2
  // the drawings' lines are a pixel and a half wide, and along a diagonal their darkness steps with the pixel grid: a
  // hard cut (or a steep ramp) prints those steps as bold blocks and dashes, so they are averaged over a texel and a
  // half and lifted only gently, which keeps them close to the raster's own weight, drawn at device resolution. Each
  // frame is levelled on its own, and the crossfade is kept to the middle
  // third between them: a drawing every second frame dissolved across the whole step shows two half-strength copies
  // of every line, which the ramp breaks into beads.
  ink = mix(levels(ta, uv), levels(tb, uv), smoothstep(0.33, 0.67, t));
#else
  vec4 a = texture(ta, uv), b = texture(tb, uv);
  float d = (mix(a.r, b.r, t) - 0.5) / 12.0, g = mix(a.g, b.g, t) / 8.0;
#if MODE == 0
  // D's slope per texel, a central difference across one texel: smooth at any magnification, where screen-space
  // derivatives (one per 2 x 2 pixels) or a one-sided difference would break a shallow line into dashes. Only where
  // the gate is open: most of the picture is not, and skips the eight reads.
  ink = 0.0;
  if (g > g0) {
    vec2 e = halfTexel;
    float s = length(vec2(dAt(uv + vec2(e.x, 0.0)) - dAt(uv - vec2(e.x, 0.0)), dAt(uv + vec2(0.0, e.y)) - dAt(uv - vec2(0.0, e.y))));
    ink = (1.0 - smoothstep(hw - 0.5, hw + 0.5, abs(d) * texel / max(s, 1e-7))) * smoothstep(r0, r1, s / max(g, 0.5 * g0));
  }
#else
  // most pixels are paper: no ink anywhere in the range they cover, and no transcendental to pay for
  float w = fwidth(d) * 0.75;
  ink = d - w >= eps ? 0.0 : w * phi > 0.05 ? (F(d + w) - F(d - w)) / (2.0 * w) : max(0.0, tanh(phi * (eps - d)));
#endif
  ink *= smoothstep(g0, g1, g);
#endif
  // the front: distance from the PiP, made ragged by the wash's noise and a finer turn of it
  vec2 nf = (turn ? f.yx : f) * noiseScale;
  float fv = 0.75 * distance(f, from) / reach + 0.25 * (0.7 * texture(noise, nf).r + 0.3 * texture(noise, nf * 3.7 + 0.31).r);
  float aa = clamp(3.0 * fwidth(fv), 1e-4, 0.08);
  float k = band(v, fv, aa) * alpha, s = band(clamp((v - 0.1) / 0.9, 0.0, 1.0), fv, aa);
  o = vec4(mix(paper, inkRGB, ink * s) * k, k);
}`;

  // A synthetic frame with a photograph's statistics for the benchmark, drawn on the GPU: broad soft tones, some
  // hard-edged blocks, a little grain.
  const FS_SYN = `#version 300 es
precision highp float;
uniform vec2 size;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), c = p / 64, m = p % 64;
  float block = (c.x + c.y) % 3 == 0 && m.x > 8 && m.y > 8 ? 60.0 : 0.0;
  float grain = floor(fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) * 8.0);
  o = vec4(vec3((60.0 + 140.0 * gl_FragCoord.x / size.x + block + grain) / 255.0), 1.0);
}`;

  // the next idle moment at least `gap` ms away
  const idle = (fn, gap = 0) => setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 150 }) : fn()), gap);

  function create(opt = {}) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    let gl = null;
    try {
      gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false,
        preserveDrawingBuffer: true, powerPreference: "low-power", failIfMajorPerformanceCaveat: !opt.force });
    } catch (e) { /* no WebGL2 */ }
    if (!gl) return null;

    const srcW = opt.srcW || 1280, srcH = opt.srcH || 648;
    const r = { canvas, tier: null, lost: false, onlost: null, onrestored: null, renderer: "", bench: null, ms: {}, computes: 0 };
    let S = null, noiseData = null;
    // Extensions are enabled per context: init() asks again after a restore (an extension of the lost context would make
    // every status query invalid, and the restored renderer would wait for its programs forever).
    let timer = null, par = null, pending = {};

    function program(fs, defs = "") {
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, defs ? `#version 300 es\n${defs}\n${fs}` : fs]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s);
      }
      gl.linkProgram(p);
      return { p, u: null };
    }
    // the uniforms of a linked program, read once (this waits for the driver if it has not finished)
    function use(x) {
      if (!x.u) {
        if (!gl.getProgramParameter(x.p, gl.LINK_STATUS)) {
          const logs = gl.getAttachedShaders(x.p).map(s => gl.getShaderInfoLog(s)).join(" ");
          throw new Error("draw-gl: " + logs + gl.getProgramInfoLog(x.p));
        }
        x.u = {};
        for (let i = 0, n = gl.getProgramParameter(x.p, gl.ACTIVE_UNIFORMS); i < n; i++) {
          const name = gl.getActiveUniform(x.p, i).name;
          x.u[name] = gl.getUniformLocation(x.p, name);
        }
      }
      gl.useProgram(x.p);
      return x.u;
    }
    function texture(w, h, fmt, linear) {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h);
      const f = linear ? gl.LINEAR : gl.NEAREST;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return { t, w, h };
    }
    const drop = x => { if (x) gl.deleteTexture(x.t); return null; };

    // Starts every compile and resolves once all are linked, polling between tasks so the main thread never waits on
    // the driver (without KHR_parallel_shader_compile the first status query waits, in a task of its own).
    function init() {
      const s = { blur: new Map(), O: null, SYN: null, vao: gl.createVertexArray(), fb: gl.createFramebuffer(),
        slot: null, slots: new Map(), tmp: null, lru: new Map(), pipD: null, pipKey: null, noise: null, pack: true, lastPip: [1, 1] };
      // float targets keep pass 1 exact; without them its two values are packed into RGBA8. Asked before any compile
      // is queued: the answer is a round trip to the GPU process, which would otherwise wait for the compiles.
      if (gl.getExtension("EXT_color_buffer_float")) {
        const t = texture(4, 4, gl.RG16F, false);
        gl.bindFramebuffer(gl.FRAMEBUFFER, s.fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.t, 0);
        s.pack = gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        drop(t);
      }
      // shaders compile on the driver's threads, and are only asked for their status once they are done
      par = gl.getExtension("KHR_parallel_shader_compile");
      timer = opt.debug ? gl.getExtension("EXT_disjoint_timer_query_webgl2") : null;
      pending = {};
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
      S = s;
      s.O = [0, 1, 2].map(m => program(FS_OUT, `#define MODE ${m}`)); s.SYN = program(FS_SYN);
      // the film's kernel and the thumbnail's, compiled now rather than mid-hold
      const all = [...s.O, s.SYN, ...blurs(1, P.s1), ...blurs(P.pipScale, P.s1 * P.pipSigma)];
      if (noiseData) uploadNoise();
      return new Promise((resolve, reject) => {
        const poll = () => {
          if (S !== s) return reject(new Error("draw-gl: context lost"));
          if (par && !all.every(x => gl.getProgramParameter(x.p, par.COMPLETION_STATUS_KHR))) return void setTimeout(poll, 16);
          try { all.forEach(use); resolve(); } catch (e) { reject(e); }
        };
        setTimeout(poll, 0);
      });
    }
    function uploadNoise() {
      const { data, w, h } = noiseData;
      S.noise = drop(S.noise) || texture(w, h, gl.R8, true);
      const px = new Uint8Array(w * h);
      for (let i = 0; i < px.length; i++) px[i] = Math.round(255 * data[i]);
      gl.bindTexture(gl.TEXTURE_2D, S.noise.t);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.UNSIGNED_BYTE, px);
    }

    const dims = img => [img.naturalWidth || img.width, img.naturalHeight || img.height];
    // A photo goes into a reused upload slot, one per size (the film's frames and the thumbnail's half-size ones), so a
    // hold that redraws both does not reallocate one slot back and forth. S.slot is the one last filled.
    function slot(w, h) {
      const k = w + "x" + h;
      if (!S.slots.has(k)) S.slots.set(k, texture(w, h, gl.RGBA8, true));
      return (S.slot = S.slots.get(k));
    }
    function upload(src, w, h) {
      gl.bindTexture(gl.TEXTURE_2D, slot(w, h).t);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    }
    const target = t => { gl.bindFramebuffer(gl.FRAMEBUFFER, S.fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.t, 0); gl.viewport(0, 0, t.w, t.h); };
    // normalised Gaussian weights for offsets 0..R (the kernels are symmetric), computed here once, not per pixel
    function weights(s, R) {
      const w = new Float32Array(9);
      let sum = 0;
      for (let i = 0; i <= R; i++) { w[i] = Math.exp(-(i * i) / (2 * s * s)); sum += i ? 2 * w[i] : w[i]; }
      return w.map(x => x / sum);
    }
    // The blur to an output texel spanning `scale` texels of the full-resolution frame, with sigma s1 in full-resolution
    // texels: its weights and its two programs.
    function kernel(scale, s1) {
      const a = s1 / scale, b = a * P.k, R = Math.min(8, Math.ceil(2.5 * b));   // ±2.5 sigma: the tail beyond holds under 1.3% of the weight
      const gr = Math.max(1, Math.round(P.gr / scale)), key = R + "|" + gr;
      let p = S.blur.get(key);
      if (!p) {
        const defs = `#define R ${R}\n#define GR ${gr}\n#define PACK ${S.pack}`;
        p = { H: program(FS_H, defs), V: program(FS_V, defs) };
        S.blur.set(key, p);
      }
      return { ...p, wa: weights(a, R), wb: weights(b, R) };
    }
    const blurs = (scale, s1) => { const { H, V } = kernel(scale, s1); return [H, V]; };
    // Passes 1 and 2: the slot (sw × sh) → out, each output texel spanning `scale` full-resolution texels.
    function computeD(sw, sh, out, s1, scale) {
      const step = [sw / out.w, sh / out.h], { H, V, wa, wb } = kernel(scale, s1);
      if (!S.tmp || S.tmp.w < out.w || S.tmp.h < out.h) {
        drop(S.tmp);
        S.tmp = texture(Math.max(out.w, srcW), Math.max(out.h, srcH), S.pack ? gl.RGBA8 : gl.RG16F, false);
      }
      gl.bindVertexArray(S.vao);
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, S.fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, S.tmp.t, 0);
      gl.viewport(0, 0, out.w, out.h);
      let u = use(H);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, S.slot.t);
      gl.uniform1i(u.src, 0); gl.uniform2f(u.srcSize, sw, sh); gl.uniform2f(u.stride, step[0], step[1]);
      gl.uniform1fv(u["w1[0]"], wa); gl.uniform1fv(u["w2[0]"], wb);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      target(out);
      u = use(V);
      gl.bindTexture(gl.TEXTURE_2D, S.tmp.t);
      gl.uniform1i(u.h, 0); gl.uniform2i(u.size, out.w, out.h);
      gl.uniform1fv(u["w1[0]"], wa); gl.uniform1fv(u["w2[0]"], wb); gl.uniform1f(u.tau, P.tau);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      r.computes++;
    }

    // The texture pass 3 samples for one frame: its D (live tier), or the line frame itself (re-threshold tier).
    // Kept in a small LRU keyed by frame index, so a hold on one spot runs no blur at all.
    const keyOf = img => (img.__i !== undefined ? img.__i : img);
    function frameTex(img) {
      const key = keyOf(img), hit = S.lru.get(key);
      if (hit) { S.lru.delete(key); S.lru.set(key, hit); return hit; }
      const [w, h] = dims(img);
      let t;
      if (r.tier === "gl") { upload(img, w, h); t = texture(w, h, gl.RG8, true); computeD(w, h, t, P.s1, 1); }
      else { t = texture(w, h, gl.RGBA8, true); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, img); }
      S.lru.set(key, t);
      if (S.lru.size > LRU) { const [k0, t0] = S.lru.entries().next().value; drop(t0); S.lru.delete(k0); }
      return t;
    }

    // the gate at camera progress p (0-1)
    function gate(p) {
      const K = P.keys;
      if (!K || p === undefined) return [P.g0, P.g1];
      let i = 1;
      while (i < K.length - 1 && p > K[i][0]) i++;
      const [x0, a0, b0] = K[i - 1], [x1, a1, b1] = K[i], u = Math.min(1, Math.max(0, (p - x0) / (x1 - x0)));
      return [a0 + (a1 - a0) * u, b0 + (b1 - b0) * u];
    }
    // Pass 3 into the canvas's bottom-left w × h. rect and from are device px, y down; css is device px per CSS px.
    // mode: 0 the film's even line, 1 the thumbnail's XDoG (both drawn live), 2 the low tier's re-threshold.
    function output(ta, tb, t, w, h, rect, v, alpha, from, p, css, mode) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindVertexArray(S.vao);
      gl.viewport(0, 0, w, h);
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      const x0 = Math.max(0, Math.floor(rect[0])), x1 = Math.min(w, Math.ceil(rect[0] + rect[2]));
      const y0 = Math.max(0, Math.floor(rect[1])), y1 = Math.min(h, Math.ceil(rect[1] + rect[3]));
      if (x1 <= x0 || y1 <= y0) return;
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(x0, h - y1, x1 - x0, y1 - y0);
      const u = use(S.O[r.tier === "gl" ? mode : 2]);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, ta.t);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tb.t);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, S.noise ? S.noise.t : ta.t);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(u.ta, 0); gl.uniform1i(u.tb, 1); gl.uniform1i(u.noise, 2);
      gl.uniform1f(u.t, t);
      gl.uniform4f(u.rect, rect[0], rect[1], rect[2], rect[3]); gl.uniform1f(u.top, h);
      gl.uniform2f(u.halfTexel, 0.5 / ta.w, 0.5 / ta.h);
      const [g0, g1] = gate(p);
      // on a 1x screen a line under 1.5 px mostly falls between two pixels and reads grey (an offline raster, css < 1,
      // keeps its true width: it is scaled up when shown)
      const px = P.weight * (css || 1);
      gl.uniform1f(u.hw, (css >= 1 ? Math.max(px, 1.5) : px) / 2); gl.uniform1f(u.texel, rect[2] / ta.w);
      gl.uniform1f(u.r0, P.r0); gl.uniform1f(u.r1, P.r1); gl.uniform1f(u.phi, P.phi); gl.uniform1f(u.eps, P.eps);
      gl.uniform1f(u.g0, g0); gl.uniform1f(u.g1, g1);
      gl.uniform1f(u.v, v); gl.uniform1f(u.alpha, alpha);
      // the noise keeps its own aspect over the canvas, and a portrait screen takes it on its side: covering a phone
      // upright would stretch it fourfold, leaving the spread's ragged front two or three blobs across
      const turn = h > w, nw = noiseData ? noiseData.w : 1, nh = noiseData ? noiseData.h : 1;
      const s = Math.max((turn ? h : w) / nw, (turn ? w : h) / nh);
      gl.uniform2f(u.from, from[0], from[1]); gl.uniform2f(u.noiseScale, 1 / (nw * s), 1 / (nh * s)); gl.uniform1i(u.turn, turn ? 1 : 0);
      gl.uniform1f(u.reach, Math.max(1, ...[[0, 0], [w, 0], [0, h], [w, h]].map(([cx, cy]) => Math.hypot(cx - from[0], cy - from[1]))));
      gl.uniform3f(u.paper, PAPER[0] / 255, PAPER[1] / 255, PAPER[2] / 255);
      gl.uniform3f(u.inkRGB, INK[0] / 255, INK[1] / 255, INK[2] / 255);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // ?debug: GPU time per call where EXT_disjoint_timer_query_webgl2 exists, read back a few frames later
    function timed(label, fn) {
      const t0 = performance.now(), m = r.ms[label] || (r.ms[label] = { cpu: 0, gpu: null });
      let q = null;
      if (timer && !pending[label]) { q = gl.createQuery(); gl.beginQuery(timer.TIME_ELAPSED_EXT, q); }
      fn();
      if (q) { gl.endQuery(timer.TIME_ELAPSED_EXT); pending[label] = q; }
      m.cpu = performance.now() - t0;
      for (const k in pending) {
        const p = pending[k];
        if (p && p !== q && gl.getQueryParameter(p, gl.QUERY_RESULT_AVAILABLE)) {
          if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) r.ms[k].gpu = gl.getQueryParameter(p, gl.QUERY_RESULT) / 1e6;
          gl.deleteQuery(p); pending[k] = null;
        }
      }
    }
    const usable = () => S && !r.lost && r.tier;

    // The held film: { a, b, t, w, h, rect, v, alpha, from, p, css } (p: camera progress, for the gate; css: device px
    // per CSS px). The canvas becomes w × h, the film's own backing size.
    r.film = o => {
      if (!usable()) return;
      if (canvas.width !== o.w || canvas.height !== o.h) { canvas.width = o.w; canvas.height = o.h; }
      const run = () => {
        const ta = frameTex(o.a), tb = o.b && o.b !== o.a ? frameTex(o.b) : ta;
        output(ta, tb, tb === ta ? 0 : o.t, o.w, o.h, o.rect, o.v, o.alpha, o.from, o.p, o.css, 0);
      };
      timer ? timed("film", run) : run();
    };
    // The thumbnail: { a, w, h, rect, p, css, scale }, drawn into the canvas's bottom-left w × h from a half-resolution D
    // of frame a, with wider blurs (kept for that one frame: the PiP redraws once per whole frame). a may be decoded
    // smaller than the full frame: scale is how many full-resolution texels one of its texels spans (2 for app.js's
    // half-size thumbnails, which upload a quarter of the bytes).
    // The thumbnail's photo is scaled to the half size its pass works at by a 2D canvas, on the GPU (the film has drawn
    // that bitmap already, so the browser holds it as a texture), and WebGL takes the canvas a frame later, once the
    // browser has drawn it: a GPU copy then. Taken at once, the copy waited 9-15 ms for the GPU on the development laptop,
    // and uploading the full frame from the CPU cost 3.5-6.5 ms; staged, each step is 0.1-0.2 ms of main thread. One photo
    // is in flight at a time; the latest one asked for meanwhile follows it, so the thumbnail trails the camera by a
    // frame or two and lands on the exact frame when it stops. r.pip draws the newest D that has landed, and returns its
    // frame index; r.onpip is called when a new one lands.
    let half = null, inflight = null, want = null;
    function stage(a) {
      const [w, h] = dims(a), hw = Math.round(w / P.pipScale), hh = Math.round(h / P.pipScale);
      if (!half || half.canvas.width !== hw || half.canvas.height !== hh) {
        const c = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(hw, hh) : Object.assign(document.createElement("canvas"), { width: hw, height: hh });
        half = c.getContext("2d", { alpha: false });
      }
      half.imageSmoothingQuality = "low";   // bilinear at exactly half size is a 2 × 2 box, and needs no mipmaps
      half.drawImage(a, 0, 0, w, h, 0, 0, hw, hh);
      inflight = { key: keyOf(a), w: hw, h: hh };
      requestAnimationFrame(land);
    }
    function land() {
      const x = inflight, next = want;
      inflight = want = null;
      if (!x || !usable() || r.tier !== "gl") return;
      const run = () => {
        if (!S.pipD || S.pipD.w !== x.w || S.pipD.h !== x.h) { drop(S.pipD); S.pipD = texture(x.w, x.h, gl.RG8, true); }
        upload(half.canvas, x.w, x.h);
        computeD(x.w, x.h, S.pipD, P.s1 * P.pipSigma, P.pipScale);
      };
      timer ? timed("pipIn", run) : run();
      S.pipKey = x.key;
      if (next && next.width && keyOf(next) !== x.key) stage(next);   // a closed bitmap is 0 wide: the page asks again
      if (r.onpip) r.onpip();
    }
    r.pip = o => {
      if (!usable() || r.tier !== "gl") return undefined;
      const key = keyOf(o.a);
      if (S.pipKey !== key) { if (!inflight) stage(o.a); else want = inflight.key === key ? null : o.a; }
      if (!S.pipD || S.pipKey === null) return undefined;
      if (canvas.width < o.w || canvas.height < o.h) { canvas.width = Math.max(canvas.width, o.w); canvas.height = Math.max(canvas.height, o.h); }
      S.lastPip = [o.w, o.h];
      const run = () => output(S.pipD, S.pipD, 0, o.w, o.h, o.rect, 1, 1, [0, 0], o.p, o.css, 1);
      timer ? timed("pip", run) : run();
      return S.pipKey;
    };
    // Release GPU memory: everything (nothing shows a drawing), or all but what the thumbnail needs (no hold). The canvas
    // never shrinks below the thumbnail's size, nor below 360 × 180 (room for a 176 × 89 thumbnail at 2x, 0.25 MB):
    // resizing a WebGL canvas cost the main thread 30-110 ms on the development laptop, which the thumbnail would pay
    // each time it appeared.
    r.trim = keepPip => {
      if (!S) return;
      if (S.lru.size) { for (const t of S.lru.values()) drop(t); S.lru.clear(); }
      const pw = Math.max(360, S.lastPip[0]), ph = Math.max(180, S.lastPip[1]);
      if (canvas.width > pw || canvas.height > ph) { canvas.width = pw; canvas.height = ph; }
      if (!keepPip && (S.slots.size || S.tmp || S.pipD)) { S.slots.forEach(drop); S.slots.clear(); S.slot = null; S.tmp = drop(S.tmp); S.pipD = drop(S.pipD); S.pipKey = null; }
    };
    r.setNoise = (data, w, h) => { noiseData = { data, w, h }; if (S) uploadNoise(); };

    // A software renderer, or a GPU too slow for the three passes at 1440 × 900 within BUDGET ms (timed on a synthetic
    // frame to a one-pixel readback), gets the low tier: the prerendered drawings re-thresholded. Each round runs in an
    // idle moment of its own, so the page never waits on it and a busy main thread does not count against the GPU.
    function bench() {
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      r.renderer = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || "");
      const soft = /swiftshader|llvmpipe|software/i.test(r.renderer);
      if (opt.tier) return Promise.resolve(opt.tier);   // a tier given outright (app.js's ?debug&gl=lines, for the tests)
      if (soft && !opt.force) return Promise.resolve("lines");
      const d = texture(srcW, srcH, gl.RG8, true), one = new Uint8Array(4);
      const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
      target(slot(srcW, srcH));
      gl.bindVertexArray(S.vao); gl.disable(gl.SCISSOR_TEST);
      gl.uniform2f(use(S.SYN).size, srcW, srcH);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      r.tier = "gl";   // output() reads the tier
      let ms = Infinity, k = 0;
      return new Promise(resolve => {
        // two warm-ups, then the best of five spread over half a second or so, less the readback's own round trip;
        // over budget, five more (a page that is still loading keeps the GPU busy too, and a busy moment is not a slow GPU)
        canvas.width = 1440; canvas.height = 900;
        const round = () => {
          if (r.lost) return resolve(null);
          let t0 = performance.now();
          sync();
          const trip = performance.now() - t0;
          t0 = performance.now();
          computeD(srcW, srcH, d, P.s1, 1);
          output(d, d, 0, 1440, 900, [0, 0, 1440, 900], 1, 1, [1200, 700], 0, 1, 0);
          sync();
          if (k > 1) ms = Math.min(ms, Math.max(0, performance.now() - t0 - trip));
          if (k === 0) {   // the thumbnail's programs too, untimed: ANGLE on Direct3D finishes a program at its first draw
            const pd = texture(Math.round(srcW / P.pipScale), Math.round(srcH / P.pipScale), gl.RG8, true);
            computeD(srcW, srcH, pd, P.s1 * P.pipSigma, P.pipScale);
            output(pd, pd, 0, 176, 89, [0, 0, 176, 89], 1, 1, [0, 0], 0, 1, 1);
            sync();
            drop(pd);
          }
          if (++k < 7 || (ms > BUDGET && k < 12)) return void idle(round, 60);
          drop(d);
          r.trim(false);
          r.bench = Math.round(ms * 100) / 100;
          r.computes = 0;
          resolve(ms > BUDGET && !opt.force ? "lines" : "gl");
        };
        idle(round);
      });
    }

    r.ready = init().then(bench).then(tier => {
      if (!tier) return null;
      r.tier = tier;
      return r;
    }).catch(() => { r.tier = null; return null; });

    canvas.addEventListener("webglcontextlost", e => { e.preventDefault(); r.lost = true; S = null; r.onlost && r.onlost(); });
    // restored, the programs are rebuilt in the background and the renderer takes over once they are linked
    canvas.addEventListener("webglcontextrestored", () => {
      init().then(() => { r.lost = false; r.onrestored && r.onrestored(); }, () => { S = null; });   // otherwise it stays on the 2D drawings
    });
    return r;
  }

  window.MagnificoDraw = { create, P };
})();
