# Architecture

MAGNIFICO is three files and three folders of images. There is no build step and no
framework: `index.html` holds the structure and copy, `css/style.css` the five colour
tokens and the one typeface, and `js/app.js` everything that moves. GSAP, ScrollTrigger
and Lenis are vendored in `vendor/` and Archivo is self-hosted in `fonts/`, so the page
depends on no third-party host. This document explains the decisions in `app.js`.

## One stage, one number

Everything you see during the flight sits on one fixed `.stage`. A single ScrollTrigger
reads the progress `p` (0 to 1) of an empty `.film` track that exists only to be
scrolled: 800svh on desktop, 680svh below 768px and 500svh with reduced motion. Every
layer is a function of `p`. After the track, `#private-view` scrolls up over the stage in
normal flow. It starts 40svh early (30svh on phones), so it rises over the last of the
mist instead of after it. The stage, the track and the enquiry are all inside `<main>`.

Inside the stage, bottom to top:

| z | Layer                  | Role                                                                     |
| - | ---------------------- | ------------------------------------------------------------------------ |
| 0 | `#film`                | The flight: paper, the photo frame, the drawing while held, feathers and mist |
| 1 | `h1.word`              | MAGNIFICO, fitted to the viewport width                                   |
| 2 | `#cut`                 | Frame 1 with its sky removed, so the mountains stand in front of the word |
| 3 | `#ghost`               | The architect's drawing as ink lines: the loader, and the room at the end |
| 4 | `.hero-text`, `.beats` | Hero caption and line; the flight captions and the SCALE readout          |
| 5 | `.pip`                 | The drawing picture-in-picture                                            |
| 6 | `.ink-page`            | The one dark page, with the three numbers                                 |

The nav (`z 40`) and `#private-view` (`z 20`) sit above the stage. Because `#film` is
below the word and `#cut` above it, Lion's Head and Table Mountain physically stand in
front of the giant name while the white page reads as sky.

`#film`, `#cut` and `#ghost` are sized to the stage times the device pixel ratio (capped
at 2, or 1.5 on phones) and painted with `setTransform(canvas.width / W, 0, 0,
canvas.height / H, 0, 0)`. That is the exact backing scale, so a fractional `W × dpr`
never leaves a half-painted column at the right edge. `#cut` and `#ghost` hold a backing
store only while they show something: hidden, they are 0 × 0. The PiP canvas is sized to
its own box times the same ratio.

## Scroll position to camera

The camera does not move at a constant speed. It follows hand-placed keys
(`VIDEO_KEYS`), so each beat lands on what it describes and the flat keys become holds:

```
p      0.00  0.14  0.30  0.46  0.50  0.56  0.60  0.72  0.84  1.00
video  0.00  0.00  0.27  0.49  0.51  0.55  0.60  0.80  1.00  1.00
       hero  ----  ledge pool  -- ink page --  glass room  holds
```

The keys are joined by a monotone cubic (Fritsch–Carlson tangents). Monotone matters: an
ordinary spline overshoots between keys and would briefly run the camera backwards while
you scroll forwards. Because the frame is a pure function of `p`, scrolling up replays
exactly the same images in reverse; the test checks this pixel for pixel.

121 frames over about 6,300px of scroll is one frame every 50px, so `drawPair` draws frame
`⌊f⌋` and then `⌊f⌋ + 1` on top at opacity `f − ⌊f⌋`. Neighbouring desktop frames are
1/24 s apart, so the crossfade reads as motion rather than a dissolve. `#film` is
repainted on the GSAP ticker only when its state key (frame, sky, placement, mist, alpha,
hold, still) changes, and not at all while the ink page fully covers it (its figures still show
the frame under it: see [The figures are windows](#the-figures-are-windows)).

Two placements are lerped with `power2.inOut` over `p` 0.14 to 0.30:

- **AIR (hero):** the house stands under the word, its top placed so the Table Mountain
  plateau crosses the lowest quarter of the letters (`dy = wordTop + 0.75·cap − 0.046·dh`).
  Desktop is `max(W / A, 0.78H)` tall, where A = 1280 / 648 is the cropped aspect. On an
  ultrawide (W / H > 2) it is the full height, and its sides feather into the paper. A
  portrait phone gets a band at least half the screen tall that always covers the width.
  Its crop shows the mountain's western slope, which sits lower in the frame, so the
  picture rises further: `0.14·dh` instead of `0.046·dh` (`0.115·dh` under 700px tall),
  and Table Mountain still crosses the letters.
- **FILM:** full-bleed cover on desktop. On phones the image fills the top 88% and the
  horizontal focal point follows the subject (`FOCUS_X`, keyed by camera progress).

## Loading: windows of decoded frames

Photo and line frames are fetched as Blobs (still compressed) and decoded off the main
thread with `createImageBitmap`, only for a window around the playhead. Drawing an
`<img>` would re-decode the WebP on every draw, and decoding all 121 frames up front would
hold about 450 MB. One function, `decodedWindow(store)`, serves both sets:

- **Photos:** 21 frames (17 on phones), 10 (8) either side of the playhead while it is still.
  The window follows the playhead under the ink page too, whose figures show the frame.
- **Drawings** (only where they are not drawn live, see below): 7 frames (`LWIN` 3 either
  side), and only while the flight UI (and so the PiP) is on or a hold is in progress.
  Otherwise, and under the ink page, the drawings' window and the PiP's thumbnails are
  released.

A photo is decoded from its top 90% only: `createImageBitmap(blob, 0, 0, 1280, 648)` (960 ×
486 on phones), so the watermark rows never exist in memory, on the GPU or in a texture
(see [The watermark](#the-watermark)). The bitmap is tagged `__cropped`, and `cropH()` then
draws all of it instead of cropping a second time.

While the playhead moves, each window leans ahead of it: a quarter of its radius behind
(3 frames, 2 on phones, 1 drawing) and the rest ahead, mirrored when scrolling up. A
centred window wastes half its frames on what has just been shown, and a fast flick
outruns its front half within a few frames, so the film falls back on stand-ins that lag
the camera. The window holds the same number of bitmaps, so memory is unchanged, and it
is shifted off the ends of the flight so it is always full (arriving at the last frame
going forward, it already holds the frames behind it). Decodes are started nearest first:
the frame itself, the next two in the direction of travel, the one behind, then the rest
ahead, then the rest behind. The loading pool uses the same direction to choose its next
download. In headless Chrome on the development laptop, a flick down and back up the
phone profile at about 6,600 px/s went from a stand-in in 42–72% of redraws to 1–25%, and
at 3,600 px/s from 5–23% to 0–7%. The stand-ins that remain come from decode throughput,
not from the window's shape; on desktop the 1280 × 720 decodes are the larger share of it.

When the mist has risen past the top of the screen (`p` 0.94 and later) the film draws no
photograph at all: nothing under solid paper is visible, and the jump to the enquiry then
needs no decoded frame.

### The drawing, drawn live

Where WebGL2 is available the drawing is not downloaded: `js/draw-gl.js` draws it from the
photo frame the film already holds, at the screen's own resolution. It is an XDoG
(extended difference of Gaussians) in three passes on one detached, offscreen WebGL2
canvas, and `drawImage` copies the result into the 2D `#film` and `#pip`. Those stay
Canvas 2D, so the veils painted after it cover it exactly as they cover a photograph, and
nothing that reads `#film` back changes.

1. **Horizontal blur, at source resolution:** the luminance, blurred at two sigmas, s1 =
   0.65 texel and s2 = 1.6 · s1, into RG16F (or, without `EXT_color_buffer_float`, each
   value split over two bytes of RGBA8; pass 2 reads it with `texelFetch`, so the packing
   survives).
2. **Vertical blur:** D = G1 − 0.992 · G2 into an RG8 texture (R = 0.5 + 12 · D), and in G the
   slope of G2 across ±3 texels. Over that span the to-and-fro of rock, fynbos and sea
   glitter cancels out, while an edge between two surfaces does not.
3. **Output, at device resolution, per repaint:** D is sampled bilinearly and drawn after
   the upsampling (the principle of SDF text), so a stroke is as sharp at 2.3 device pixels
   per texel as at one. The film draws a line of one width on each zero crossing of D, like
   a pen's: a pixel's distance to the crossing is |D| over D's slope (a central difference
   across one texel, so a shallow line does not break into dashes), and the line is
   `P.weight` (1.25) CSS px wide at any magnification (at least 1.5 device px, so it does not
   fall between two pixels on a 1x screen). A filled XDoG band instead widened every stroke
   with the magnification and drew strong edges as 4–6 device px of near-black on phones.
   The line is drawn only where the crossing is steep for its edge (D's slope over the
   gate's, smoothstep 0.25–0.5): a hard edge, not the soft ramp of a curtain fold or the
   second, gentler crossing on the far side of each lobe. It is multiplied by a gate,
   smoothstep(g0, g1, slope of G2). The gate is keyed by camera progress (`P.keys`, like
   `FOCUS_X`): 0.05–0.075 at the clifftop, where the fynbos is close, easing to 0.025–0.04
   by `p` 0.5, where it quiets the rock, the fynbos and the sea, then from 0.5 to 0.72 to
   0.008–0.02 inside, where nothing is textured and the sofa and the bed are pale on pale.
   The minified thumbnail keeps XDoG's soft threshold, ink = tanh(90 · (0 − D)) below 0,
   box-filtered over the range of D each pixel covers. Each mode is its own program: one
   shader carrying all three branches cost half as much again per pixel on the Intel iGPU.

Because a difference of Gaussians is linear, the DoG of a crossfade is the crossfade of the
DoGs, so passes 1 and 2 run once per photo frame and pass 3 mixes two D textures by the
film's own `f − ⌊f⌋`: the drawing follows every frame of the flight. The D textures are kept
in an LRU of four, so a hold on one spot runs no blur at all, and `trim()` releases them (and
shrinks the canvas to 1 × 1) whenever nothing shows a drawing. Pass 3 is scissored to the
picture's rect. There is no grain, paper tooth or pressure noise: the strokes are the same on
every repaint.

`boot()` makes the renderer in the first idle moment after frame 1 and its drawing are
requested, so the WebGL context (a few hundred ms on a cold GPU process in headless
Chrome) never delays them. `MagnificoDraw.create()` returns at once: its programs compile
on the driver's threads (`KHR_parallel_shader_compile`, polled between tasks), and then
`ready` times the three passes on a synthetic frame drawn on the GPU, at 1440 × 900, synced
by a one-pixel `readPixels`, one round per idle callback: two warm-ups (the first also
draws the thumbnail's programs once, since ANGLE finishes a program at its first draw), then
the best of five spread over about half a second, and five more if that is over budget.
`boot()` awaits `ready` only where the tier decides what to download, after frame 1 has
arrived; one that has not settled in 4 s is not used. A GPU slower than 8 ms,
or a software renderer (SwiftShader, llvmpipe) unless `?gl=force`, gets the low tier
(`tier: "lines"`; `?debug&gl=lines` forces it, and the `lines` test profile covers it):
`frames-line/` is downloaded as before and pass 3 draws each line frame at device resolution,
averaged over a box about a texel and a half across and lifted only gently, as a share of
the depth from paper to ink (a hard cut or a steep ramp printed the raster's pixel steps as
bold blocks and dashes), crossfading only in the middle third between two drawings (a whole-step dissolve
showed two half-strength copies of every line). Without WebGL2, with `?gl=0`, or if
`draw-gl.js` is missing, `window.MagnificoDraw` is absent and the 2D drawing runs unchanged.
A lost context (a phone reclaiming GPU memory) switches the film to the 2D drawing too: the
drawings never fetched are fetched then, and until they arrive a hold shows the photograph.
A restored context rebuilds the programs and takes over again. Under `?debug`,
`__magnifico.draw` reports the path, the benchmark and, where
`EXT_disjoint_timer_query_webgl2` exists, the GPU time of the film and the PiP.

Measured in headless Chrome (ANGLE on Direct3D 11, an Intel UHD 620 laptop): the benchmark
takes 4–8 ms while the page loads (desktop's 1280 × 648 frames sit near the 8 ms line on
this iGPU), and `create()` costs the main thread about 10 ms beyond the context itself
(it was 0.4–1.2 s when it compiled and benchmarked synchronously). On the phone profile
(585 × 1266 device pixels) a held repaint costs about 0.2 ms of main thread and 0.5–0.9 ms
of GPU, and a new photo frame about 1.5–2 ms of main thread (mostly the upload) and 2.5 ms
of GPU. A held repaint at 1440 × 900 is about 3.6 ms to a readback, at 2880 × 1800 about
8.5 ms. A PiP update (staging a photo, or taking it in and redrawing) costs a median 0.3 ms of
main thread on desktop and the phone profile, p90 0.5–0.7 ms, at most about 2 ms, over a
0.15–0.8 scrub; the thumbnail's GPU work is the half-size passes 1 and 2 and a 176 × 89 pass 3. Real phones have not been measured, and the owner has not yet
signed off the contact sheet (`npm run drawings -- --sheet`): both are acceptance criteria
for making the live drawing the default.

Without the live drawing every device uses the same 61 drawings (`frames-line/`, 960 ×
486, one for every second desktop frame; the first is 1280 × 648, so the loader is not
upscaled), because thin strokes need the pixels even on a phone. `lineAt()` maps a photo
index to a fractional line index, and `frameOfLine()` maps back. `test/render-drawings.js`
renders them with the same `draw-gl.js` in headless Chrome, so the loader, the ending and
the 2D fallback are drawn in the same hand as the live drawing, with lines a pixel and a half
wide (one-pixel lines fell between pixels at half ink and scaled up into pale grey).

The old window is closed only once the new one has a decoded frame to show, so a long
jump (a scrollbar drag, End) never shows bare paper. A Blob that will not decode is
dropped, not retried. Drawing 1 is the exception to all this: `index.html` preloads it
as an image, so it stays an `<img>`. Without `createImageBitmap` every frame is an
`<img>`.

Loading runs as a pool of workers that always take the pending job nearest the playhead,
preferring frames ahead of it. A frame that is not there yet is replaced by its nearest
decoded neighbour, never a blank, and the stand-in is repainted as soon as the real frame
arrives. Frame 1 (fetched with `priority: "high"`) and its drawing come first. The gate
(what must load before the reveal) is then photo frames only: the first 20 (16 on phones),
with six workers. No drawing is seen before the flight starts, so the drawings stream in
with the rest of the photo frames, with four workers, while the house is being lit. Drawn
live, the only drawing fetched besides the loader's is the last one, for the ending: 59
requests and about 1.7 MB fewer. `__magnifico.scheduled` is the number of images the loader
will count.

Every request has an 8 s timeout and three tries. One 12 s deadline covers frame 1, its
drawing and the gate: past it the film starts with whatever has arrived, and the pool
keeps filling in behind. A frame 1 or drawing 1 that arrives after the deadline still
joins the film.

While the gate loads, scrolling is held at the top in script (wheel and touchmove are
cancelled, any scroll is pinned back to 0, and Lenis is stopped) rather than with
`overflow: hidden`, so the scrollbar and the stage width never change when it lifts.
Ctrl+wheel and two-finger touches always pass: they are zoom, not scroll. For the same
reason Lenis ignores multi-touch input (`virtualScroll`). The skip link, the "Private
view" nav link and a deep link to `#private-view` all work while loading: they lift the
lock, hide the loader drawing and the hero text, and jump to the enquiry.

## The sky key, by column scan

`#cut` needs frame 1 with a transparent sky. A global luminance threshold punches holes
in bright rock and city lights, so `buildKey` scans each column of the cropped frame from
the top until it meets two consecutive pixels darker than luminance 150, never further
than 34% of the height. A median of five columns removes single-column spikes along the
ridge, and a five-column box blur turns the edge into a smooth sub-pixel line. Above that
edge the alpha ramps in: crisp (2.5px) against the ridges, and softening to 6% of the
height near the horizon, where open sea or a mountain's foot in the haze should melt like
sea mist. The key is built once, in the browser, from the frame that is already loaded.

## The loader and the ink wash

There is no loader screen. The first two images are frame 1 and its line drawing. The
drawing is converted to ink on transparent (`inkify`) and drawn on `#ghost` at 0.6
opacity, masked by the same ink field as the wash that follows (`buildMask`), so the
house is drawn outward from its middle while the gate loads. The mask follows the loaded
fraction through a 0.9 s tween, so it never jumps. The hero caption slot reads "Drawing
the house / n%", and a visually hidden `role="status"` paragraph announces "Loading the
film." and then "Ready. Scroll to fly in."

Then the photograph soaks into the drawing. A 240 × 122 field is computed once: 62%
distance from a point on the house plus 38% two-octave value noise from a seeded PRNG,
normalised to 0..1. For 1.4 s (`power1.inOut`), each tick rebuilds a 240 × 122 mask whose
alpha is a smoothstep band moving through the field. The key is copied to a scratch
canvas at its own resolution, the mask is stretched over it with `destination-in` and
high-quality smoothing (the upscale gives the soft watercolour edge), and the result is
drawn to `#cut` once. The colour arrives from the house outward; the sky stays white
because the key has none. Afterwards the drawing fades out in 0.4 s, and the scratch
canvas and the backing store of `#ghost` are released.

The intro is sequenced so nothing competes: the wash from 0 s, the letters condense from
the centre at 1.1 s (blur 20px to 0, 1.6 s, `expo.out`), the address at 1.8 s, the hero
line and scroll cue at 1.9 s. Scrolling unlocks at 1.6 s, and a scroll before the intro
has finished jumps it to its end. On portrait phones the hero line sits a third of the
way into the free band between the picture and the address.

## Mist and veils

The page has no scrims. Text sits on paper that the canvas itself paints:

- **Mist:** below `mistEnd` the canvas is solid paper, and above it a gradient of fixed
  length rises with stops (0, 0), (0.45, 0.35), (0.8, 0.85), (1, 1). At rest it ends at
  0.88H with a 0.28H ramp on desktop, and at 0.86H with a 0.18H ramp on portrait phones,
  where the flight fills the top 88%; it never ends below the picture's own bottom edge.
  Between `p` 0.86 and 0.94 `mistEnd` climbs to
  above the top of the screen (`power1.inOut`), so a bank of haze rolls up over the room
  instead of a fade.
- **Top dissolve:** once the word has gone (`p` > 0.1), the top 56px (48px on phones) is
  solid paper fading out by 0.16H, so the nav always sits on paper.
- **Feathers:** the top edge of the picture melts into the paper (4% of its height,
  widening to 20% as the sky comes in), and so do its sides when it is narrower than the
  screen.

`veil()` paints these shapes in paper on `#film`. On the transparent layers above the
word (`#cut`, `#ghost`) the identical shapes are applied with `destination-out`, so every
layer dissolves into the same paper along the same curve and nothing shows a seam.

## The word

MAGNIFICO is fitted after the font has loaded (the wait is capped at 2.5 s, with a refit
if the font arrives later) and on resize: rendered at 100px, measured, and scaled to
94.05% of the viewport width (94% on phones). A CSS nudge of −0.0102em evens out the M's
and the O's side bearings, so on desktop the ink of both letters, not their bearings,
sits on the 4vw gutters. The size is capped by cap height: 0.295H on desktop, 0.12H on
phones, 0.20H when the screen is under 480px tall. The cap height comes from canvas
`measureText('M')`, and the cap top is placed at 76px (64px on phones, 56px on other
screens under 480px tall). Measuring works even while the letters are hidden
(`is-measuring`).

Between `p` 0.015 and 0.10 each letter drifts up by 7% of the screen, spreads, blurs (up
to 16px, 10px on phones, none on four-core devices) and fades; the outer letters go
first, so the word thins from both ends into the sky. Then the letters leave the render
tree, while the `h1` and its `aria-label` stay in the accessibility tree. The nav
wordmark condenses in at 0.10, the frame the big letters leave, so the two names never
show at once. Meanwhile the real dusk sky comes in behind the mountains (0.06 to 0.14)
and `#cut` crossfades away (0.11 to 0.15), with identical pixels, so nothing pops. The
repeat at the end of the page runs the same function in reverse as the enquiry reaches
the bottom.

## The ink page

Between 0.46 and 0.50 one solid ink page rises over the film (`power3.inOut`), holds,
and lifts off the top between 0.56 and 0.60 while the camera keeps flying underneath: it
covers the pool and uncovers the curved glass, a visible cut in an unbroken flight. Its
text is real DOM, revealed from 0.475 by a reversible timeline (paragraph, hairlines,
then the figures rising in their masks). When it is fully off screen it is
`visibility: hidden` and `inert`.

The page is a 12-column grid. Each row puts its figure in columns 1–6 and its label from
column 7, under the paragraph. The figures are `clamp(4rem, min(13vw, 19.5vh), 14rem)`,
sized from the width or the height, whichever is tighter. Phones stack each row and size the figures from the
width (`clamp(3.5rem, 30vw, 8rem)`, smaller under 700px tall); phones held sideways go
two-up.

### The figures are windows

The three figures are windows onto what they count, in the frame the camera is passing under
the page: 6 shows the lit bedroom glazing, 18 m the pool, 40 m the Atlantic breaking on the
granite below the cliff. The picture inside them moves only because the camera does.

The glyph shapes come from the real text, through a blend mode, so the figures stay
paper-coloured HTML text (selectable, in the accessibility tree, at their exact metrics).
Each first `.ink-mask` holds a `canvas.ink-win` (`aria-hidden`) over its figure, with
`mix-blend-mode: darken`. The canvas holds a crop of the photo lifted towards paper, (1 − a)
· paper + a · photo. Inside the glyphs darken gives min(paper, lifted) = the lifted photo;
around them it gives min(ink, lifted) = the ink exactly, because with a at most 0.8 the lift
never falls below the ink in any channel (0.2 · 242 = 48 > 41). So no box ever shows around
a figure, and the glyphs' anti-aliased edges blend into the picture. The backdrop is the
page's own ink background: `.ink-page` is the stacking context, and nothing between it and
the canvases may isolate (no opacity, isolation or will-change on `.ink-row` or `.ink-mask`).

- **The crops** (`WINDOWS`): per figure, keys by camera progress of the crop's centre in the
  cropped frame and its width as a share of the frame's; its height follows the canvas.
  One table serves both frame sets, because the flight is the same. Each canvas spans its
  figure's text (plus 0.05em) rather than the whole mask, so on desktop, where the mask is
  six columns wide, the crop fills the glyphs instead of a sliver of it. The rect is
  clamped inside the cropped bitmap, so a window can never reach the watermark rows.
- **How much picture** (`WIN_ALPHA`): `node test/windows.js` (`npm run windows`) decodes
  every frame under the page (desktop 59–73, mobile 44–55) with FFmpeg, crops the keyed
  rects, and finds the largest a ≤ 0.8 at which the darkest 5% of every crop still reaches
  3.2:1 against the ink (large text needs 3:1; the margin covers the resampling and the
  glyphs' own share of the crop). `--write` puts the result into `js/app.js`, and `--sheet
  out.png` draws a contact sheet of the rects and the lifted crops for art direction. Today
  a = 0.56 (6), 0.60 (18 m) and 0.68 (40 m): the lamps and the dark room behind the
  bedroom glass need the most lift.
- **Drawing:** `drawWindows()` runs from `drawFilm` while the page is visible, before the
  early return under a covering page (`#film` itself is still not repainted there). It
  redraws a canvas only when its key changes: the whole frame, its backing size, and the
  bitmap drawn, so a stand-in is replaced as soon as the real frame has decoded. The
  decode window keeps following the playhead under the page for the same reason. A
  redraw is a fill and one sub-rect `drawImage` per window, about every 50px of scroll.
- **The reveal:** the canvases rise in their masks with their figures (`inkTl`).
- **Where they are off:** figures under 64px (phones held sideways, 3rem; very short
  screens) keep plain paper text: `layout()` sets `.has-windows` on the page only from
  64px, and the canvases are 0 × 0 otherwise. Forced colours hide the canvases (the text
  is repainted in the system colour). Reduced motion shows the still `STILLS[2]` (frame 59,
  45 on phones), drawn once. Without scripts the ink page is not shown at all.

While the page covers the top of the screen the nav turns paper-coloured. While the page
lifts away (0.565 to 0.60), and for the few frames in which its rising edge crosses the
nav row, the nav steps aside (`is-ducked`). A focused link or mark stays visible, so
keyboard focus is never hidden.

## SCALE, captions and the PiP

The flight UI is on for `p` 0.14–0.46 and 0.60–0.86. Each caption has its own range in
`index.html` (`data-from`, `data-to`), and enters and exits on time, not scrub, with the
next one waiting if the previous one is still leaving.

The SCALE readout is `max(1, round(500^(1 − v)))`, where `v` is the camera progress: 1:500
on the clifftop, about 1:50 over the pool, 1:1 exactly as the camera stops inside the
room at `p` 0.84. It is written only when the integer changes, and it is `aria-hidden`;
one visually hidden sentence describes it.

The PiP shows the other view of the same frame: the drawing while the film is the
photograph, the photograph while the film is the drawing. Drawn live, the thumbnail is the
drawing of the photo frame itself (every frame, not every second one), from a D computed at
half resolution with blurs 2.5 times wider, so the strokes read at 176 px; it is drawn into
a corner of the offscreen canvas and copied, and nothing is read back. Its photo is scaled to
half size by a 2D `OffscreenCanvas` on the GPU (the film has drawn that bitmap already), and
WebGL takes that canvas a frame later, once the browser has drawn it, as a GPU copy: each step
is 0.1–0.2 ms of main thread, where uploading the full frame cost 3.5–6.5 ms and taking the
canvas in the same frame waited 9–15 ms for the GPU. One photo is in flight at a time and the
latest one asked for follows it, so the thumbnail trails the camera by a frame or two and lands
on the exact frame when it stops; there is no throttle. The renderer's canvas never shrinks
below 360 × 180, since resizing a WebGL canvas cost 30–110 ms. Otherwise the 2D
drawing's one-pixel strokes average out to pale grey at thumbnail size, so the line frame
gets a levels remap on the small canvas, anchored on the paper: paper stays the frame's own
paper, and anything about 55 levels darker is full ink. Those levelled thumbnails are cached
per line index, so scrubbing back and forth does not redo them. The PiP redraws only when
the nearest whole frame changes. On portrait phones it appears only from `p` 0.25, once the descending
picture reaches it, so it never floats on bare paper. On phones held sideways it is
88 × 45, beside SCALE, and its chip is visually hidden.

Its accessible name is the visible chip text ("Hold — drawing", or "Tap — drawing" on
coarse pointers) plus a visually hidden "(shows this view as the architect’s drawing)".
Holding it (pointer down with pointer capture, or Space or Enter) tweens `hold` to 1, and
`#film` draws the drawing over the photo. Drawn live, the drawing spreads out of the PiP
in 0.45 s (`power2.inOut`) behind a crisp, ragged front about three pixels wide: 75%
distance from the PiP's centre (over the distance to the farthest corner) plus 25% of the
wash's own noise and a finer turn of it, so it is exactly nothing at 0 and everything at 1.
The paper arrives first and the strokes a beat behind it, so the paper is opaque wherever a
stroke shows: a soft band left the photograph half covered, a milky haze with brown holes.
On release it withdraws into the thumbnail. On a portrait screen the noise is laid on its
side, so its ragged front has the same grain as on a landscape one. The 2D drawing fades in over 0.25 s as before. Pointer up or cancel,
lost capture, key up or blur release it. A click with no press before it (a screen reader, a
switch) toggles instead, and on coarse pointers a tap toggles. `aria-pressed` follows.
The hold is released whenever the PiP hides (the ink page, the mist).

## The ending

From `p` 0.88 `#ghost` draws the last line frame, in a bolder ink, at the FILM
placement and rises to 0.3 opacity by 0.95 as the mist covers the room: the room
survives as a drawing on white. As `#private-view` scrolls over it the opacity eases
from 0.3 to 0.12, so the enquiry text always sits on near-white paper.

The closing MAGNIFICO under the enquiry is sized from the room the enquiry leaves it, up
to 0.28H on desktop (0.12H on phones, 0.18H under 480px tall), so it reads as the name
returning, not as a footer. On screens 768px or wider and up to 820px tall a media query
tightens the enquiry's spacing so the text, the signature and the name share one screen. `.private`
has `overflow: clip`, so the end word's spread letters never extend the page.

## Navigation: a cut, not a rewind

"Private view" in the nav and the MAGNIFICO mark (back to the top) jump across the whole
film. A smooth scroll there would run the flight through about 6,000px in two seconds:
the decoder cannot keep up, and most redraws showed a stand-in up to 60 frames behind, a
stuttering slideshow of the flight. So the nav cuts instead.

With View Transitions (`document.startViewTransition`), Lenis is stopped (a wheel or a
swipe during the cut is swallowed, not queued), `html[data-vt]` is set to `down` or `up`,
and the update callback jumps with `lenis.scrollTo(target, { immediate: true, force: true })`,
then runs `ScrollTrigger.update()` and `drawFilm(true)`. Every trigger callback (the film
state, the word, the captions, the end word's scrub, the ghost) runs synchronously, so
the new snapshot is already right. Neither end needs a decoded frame: at the enquiry the
mist covers the film, and at the top the sky has not come in yet, so the film is paper and
`#cut` redraws the house from the key it holds.

- **Down:** the old view dissolves into paper from the bottom over 0.65 s, through a
  mask with the same 0.3-long soft edge as the film's closing mist (a registered
  `--vt-m` percentage drives it). The enquiry fades in from 0.55 s, and the closing
  MAGNIFICO, which has its own `view-transition-name` for this jump only, fades in last,
  from 0.8 s, so it never stands in the dissolve at full strength.
- **Up:** the enquiry fades to paper in 0.35 s, and the hero is revealed from the top
  down by the same mask, from 0.3 s to 1 s.

The nav has its own `view-transition-name`, so it and a keyboard focus ring stay still.
`::view-transition` is paper, so nothing behind the snapshots ever shows. Focus moves to
`#private-view` or the `h1` when the transition finishes. A second nav click during a cut
is ignored. Clicking "Private view" while already in the enquiry below its top is an
ordinary short scroll, and clicking where you already are only moves focus.

Without View Transitions the page jumps the same way and fades the enquiry (or the stage)
in over 0.3 s. With reduced motion there is no Lenis, and the jump stays the instant one
it always was; a `prefers-reduced-motion` rule also stops any transition animation. The
skip link and a deep link to `#private-view` are instant and unchanged.

## Resizing

A `ResizeObserver` on the stage (debounced 120 ms) re-lays everything out. On coarse
pointers a height change under 80px is ignored, so the iOS address bar never causes a
relayout. A resize or a rotation keeps the visitor's place: the same `p` in the film, or
the same distance into the enquiry, not the same pixel offset. Both are captured at the
first resize event of a burst, before the browser clamps a shorter document and fires a
scroll that would move them. A `matchMedia` on the current resolution catches a window
moving to a screen with another pixel density.

## Reduced motion

With `prefers-reduced-motion: reduce` there is no Lenis and no scrub. Only five stills
(frames 1, 33, 59, 85 and 121; 1, 25, 45, 63 and 90 on phones) and their drawings load,
so the gate is ten images; drawn live, the drawings are not needed, and the gate is the
five photographs. The held drawing does not spread: it appears at once. The canvas crossfades between stills in 0.4 s at the beat
boundaries and the placement switches with the first one. The drawing appears complete
and the photo replaces it in 0.3 s, the word only fades (0.02 to 0.08), captions fade in
0.25 s and SCALE jumps between the stills' values, the ink page fades instead of moving
(its figures show the still `STILLS[2]`), the nav does not step aside, the mist rise
becomes a fade of the frame, the end drawing is a fixed 0.12 (its strength under the enquiry in full motion), and the PiP swap is instant.

## Fail-safes

- With scripts off, the page is the name and the enquiry. `<html>` starts with the
  `no-js` class, which an inline script in the head removes. Under `.no-js` the track and
  everything on the stage except the `h1` are hidden, and the name stands in normal flow
  above the enquiry.
- If GSAP or ScrollTrigger is missing, the script adds `no-film` to `<html>` and stops.
  `.no-film` gives the same page as `.no-js`. If `app.js` itself fails to load, its
  `onerror` adds `no-film` too.
- If boot throws, the error is logged, the page falls back the same way if the film never
  started, and the scroll lock is always released.
- Every request is abandoned after 8 s and tried three times. A frame that still fails,
  or that will not decode, is skipped (its neighbours stand in), and after 12 s the film
  starts without what is missing.
- The sky key needs pixel access. Over `file://` the canvas is tainted and the key is
  skipped rather than throwing.

## The watermark

The source frames carry a "KlingAI" mark at roughly 87–98% across and 93–97% down. It is
never drawn:

1. Every photo frame is decoded from its top 90% only, with
   `createImageBitmap(blob, 0, 0, 1280, 648)` (960 × 486 on phones): rows 0–647 of 720,
   0–485 of 540. The watermark rows are never in memory, on the GPU or in a texture, and
   the live drawing is computed from the cropped bitmap. The ink page's figures crop inside
   it too, their source rect clamped to its bounds. Where a frame is an `<img>`
   (drawing 1's preload aside, only without `createImageBitmap`), `drawImage` uses the
   nine-argument form with the source rect `(0, 0, naturalWidth, round(naturalHeight ×
   0.9))`. All placement maths uses the cropped aspect, 1280 / 648. The crop removes only
   rock and terrace in the foreground, and a horizontal crop can never bring the mark back.
   Under `?debug`, frame 1 is measured once uncropped (and closed at once), and a size
   other than 1280 × 720 (960 × 540) is logged as an error, because the crop rect assumes it.
2. The line-drawing frames are rendered from the same cropped decode (960 × 486 is the
   top 90% of 960 × 540), and the sky key is built from it, so no derived image contains
   watermark pixels.
3. The bottom of the viewport is solid paper mist anyway, and the footer says the imagery
   is computer-generated.

## Testing

`test/scroll.test.js` drives an installed Chrome over the DevTools Protocol with no npm
dependencies, at 1440 × 900, 390 × 844 (2×, touch), 375 × 667 (2×, touch) and 1440 × 900
with reduced motion, plus `fallbacks` (the phone with every optional path off:
`document.startViewTransition` deleted before any page script runs, and `?gl=0`), `lines`
(the phone on the live drawing's low tier, `?debug&gl=lines`) and a short run with GSAP
blocked. Each profile in `PROFILES` may set `query` (the URL's query
string, `?debug` by default) and `noViewTransitions`. The desktop profile has 39 checks,
the two phones 41, reduced motion 36, fallbacks 37, lines 38, and the GSAP-blocked run 4. With
`MAGNIFICO_GL=swiftshader` (a machine without a GPU) `test/cdp.js` starts Chrome with
`--use-angle=swiftshader --enable-unsafe-swiftshader` and the test adds `&gl=force`.
Details worth knowing if you extend it:

- It sets `prefers-reduced-motion` explicitly. Headless Chrome otherwise inherits the
  operating system's setting, and with animations turned off in Windows every "full
  motion" run would silently test the reduced-motion path.
- The boot check waits for every scheduled image (`__magnifico.scheduled`): all photo
  frames and the drawings the page does not draw live.
- The drawing's path must be `gl` (drawn live) everywhere but `fallbacks`, where it is
  `2d`, and `lines` (`?debug&gl=lines`), where it is the low tier; drawn live only
  `line_0001` and `line_0121` may be downloaded, and the low tier downloads all 61. Then,
  with the hold set without a tween (`__magnifico.draw.setHoldV`): the held film must hash
  the same on every redraw; on phones its stroke edges (paper above luminance 225 to ink
  below 110 along a row) must complete within 2 device pixels at least half the time (the
  live drawing manages about 92%, the low tier about 68%), with 0.8–25% of the view darker
  than 128 (the live pen line covers 1.5–2%, the low tier about 2.3%; `fallbacks` checks only
  the ink, about 1.1%, and prints its share for comparison, about 21%); and, except with reduced motion, at 0.35 the paper beside the PiP must rise by
  0.2 more than in the far corner, and 0 must restore the film exactly. On the phones drawn
  live, `WEBGL_lose_context` then loses the context (the path must be `2d`) and restores it:
  within 5 s the path must be `gl` again, and the held drawing must hash as before.
- Forward/reverse is checked twice. `__hash()` reads `#film` six times and then forces a
  redraw before hashing every pixel: Chrome moves a canvas from GPU to CPU memory after
  repeated readbacks, and the two paths can differ by one level, which would show up as a
  false mismatch. Because that redraw would also hide a stale frame, `__sig()` first
  records the canvas exactly as it is on screen, as the mean colour of a 32 × 18 grid,
  and the test allows two levels of difference per cell.
- Both comparisons skip positions where the ink page fully covers the film, because the
  hidden canvas is deliberately not redrawn there. The figures' windows close that gap: at
  0.50, 0.53 and 0.56, on the way down and then up from 0.62, each `.ink-win` must have
  drawn the photo frame under the page (`Math.round(frame)`, from the per-canvas log; the
  still `STILLS[2]` with reduced motion, where the three positions must also be identical),
  and its pixels must hash the same both ways (read back and redrawn first, as `__hash()`
  does for the film).
- The figures themselves are read from a screenshot at 0.53: their glyph pixels (more than
  ΔE 12 from the ink, at least 2 device px inside the glyph, so the anti-aliased rim is left
  out) must reach 3:1 against the ink at their darkest 5%, and at least 30% of them must be
  more than ΔE 8 from paper. Figures under 64 px must have no window; at the rotated or
  resized size the test checks that rule again (a phone held sideways has plain figures).
- Contrast is measured against real pixels, for visible text only: elements that are not
  displayed, hidden, or below 0.95 opacity are skipped, and each box is the union of the
  element's visible text, so visually hidden text is never measured. The test makes the
  text transparent, takes a screenshot, and compares each text colour with the worst 5%
  of the pixels behind it (the darkest for dark text, the brightest for light text). The
  ink page's figures are measured this way only where they are plain paper text.
- The watermark corner is sampled at each caption beat and must be within ΔE 3 of paper:
  the bottom-right 14% × 10% on desktop, and on phones the bottom-right 40% from 0.87 of
  the height down, below the point where the mist turns solid.
- The PiP must read as a drawing: at least 1% of its pixels darker than 200.
- The watermark check wraps `createImageBitmap`, `CanvasRenderingContext2D.prototype.drawImage`
  and `WebGL2RenderingContext.prototype.texImage2D`/`texSubImage2D` with
  `Page.addScriptToEvaluateOnNewDocument`, before any page script runs. A photo Blob must
  be decoded with the five-argument form from row 0, 648 or 486 rows tall; a photo bitmap
  drawn or uploaded must itself be 648 or 486 rows tall, and an `<img>` photo must be drawn
  from its top 90%. A photo frame is recognised by its URL (the page tags each Blob and
  `ImageBitmap` with `__src`) and by its size (1280 × 720 or 960 × 540 for anything, and
  1280 × 648 or 960 × 486 for a bitmap that is not a drawing), so an untagged copy cannot
  slip through, and no untagged 1280 × 720 or 960 × 540 image may be uploaded to WebGL at all.
- On a phone profile, a page wider than the viewport silently widens the layout viewport,
  so overflow and fit are checked against the configured width, never `innerWidth`.
- The resize check changes the viewport with `Emulation.setDeviceMetricsOverride` (to
  1280 × 760 on desktop, a rotation on phones) and back, and requires the same `p`, the
  same caption, and an identical frame afterwards.
- The same wrapper keeps a per-canvas log of the photo frames drawn
  (`__draws.frames.film` for the film) and counts `startViewTransition` calls
  (`__draws.viewTransitions`).
- The nav checks wait for arrival (no `html[data-vt]`, focus on the target, up to 4 s)
  rather than a fixed time. The jump to the enquiry may draw at most two distinct photo
  frames into `#film` (today it draws none), and a wheel turned during the cut must not
  move the page. The jump back from the enquiry must land at `p` 0 with the name whole,
  the `h1` focused and the film identical to the forward pass at `p` 0. Both jumps must be
  view transitions where the API exists, and none may start with reduced motion.
- The flick check (desktop and phones) scrolls 3,600 px/s for 1.5 s down from `p` 0.16 and
  back, after every frame has loaded, and reads `__magnifico.lastDraw` (the frame the
  camera wanted and the bitmap drawn) per film redraw: at most 10% stand-ins, none more
  than 2 frames off. It is paced by the rAF clock, because headless Chrome does not run
  rAF at 60 Hz. The hash checks before it read `#film` back often enough that Chrome moves
  the canvas to a CPU backing store (desktop rAF falls to about 27 Hz), which no visitor's
  canvas ever is, so the flick first resizes the canvas by a pixel and back, which gives it
  a fresh GPU-backed store. It depends on the machine's decode speed, and a busy machine
  can starve the decoder for a moment, so a failed flick is run again (up to three times).
  It prints every attempt, and the last one appears in the summary table.
- The GSAP-blocked run checks that the page falls back to the enquiry, scrolls, still has
  an `h1` with the name, and throws no script errors.

The page exposes `window.__magnifico` only when the URL contains `?debug`.
