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
hold, still) changes, and not at all while the ink page fully covers it.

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

- **Photos:** 10 frames either side of the playhead (8 on phones).
- **Drawings:** 3 either side (`LWIN`), and only while the flight UI (and so the PiP) is
  on or a hold is in progress. Otherwise, and under the ink page, the drawings' window and
  the PiP's thumbnails are released.

Every device uses the same 61 drawings (`frames-line/`, 960 × 486, one for every second
desktop frame), because thin strokes need the pixels even on a phone. `lineAt()` maps a
photo index to a fractional line index, and `frameOfLine()` maps back.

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
with the rest of the photo frames, with four workers, while the house is being lit.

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
photograph, the photograph while the film is the drawing. At thumbnail size the
one-pixel strokes average out to pale grey, so the drawing gets a levels remap on the
small canvas, anchored on the paper: paper stays the frame's own paper, and anything
about 55 levels darker is full ink. The levelled thumbnails are cached per line index, so
scrubbing back and forth does not redo them. The PiP redraws only when the nearest whole
frame changes. On portrait phones it appears only from `p` 0.25, once the descending
picture reaches it, so it never floats on bare paper. On phones held sideways it is
88 × 45, beside SCALE, and its chip is visually hidden.

Its accessible name is the visible chip text ("Hold — drawing", or "Tap — drawing" on
coarse pointers) plus a visually hidden "(shows this view as the architect’s drawing)".
Holding it (pointer down with pointer capture, or Space or Enter) tweens `hold` to 1 in
0.25 s, and `#film` draws the line frame over the photo; pointer up or cancel, lost
capture, key up or blur release it. A click with no press before it (a screen reader, a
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
so the gate is ten images. The canvas crossfades between stills in 0.4 s at the beat
boundaries and the placement switches with the first one. The drawing appears complete
and the photo replaces it in 0.3 s, the word only fades (0.02 to 0.08), captions fade in
0.25 s and SCALE jumps between the stills' values, the ink page fades instead of moving,
the nav does not step aside, the mist rise becomes a fade of the frame, the end drawing
is a fixed 0.14, and the PiP swap is instant.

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

1. Every `drawImage` of a photo frame uses the nine-argument form with the source rect
   `(0, 0, naturalWidth, round(naturalHeight × 0.9))`: rows 0–647 of 720, 0–485 of 540.
   All placement maths uses the cropped aspect, 1280 / 648. The crop removes only rock
   and terrace in the foreground, and a horizontal crop can never bring the mark back.
2. The line-drawing frames were generated from the same crop (960 × 486 is the top 90%
   of 960 × 540), and the sky key is built from it, so no derived image contains
   watermark pixels.
3. The bottom of the viewport is solid paper mist anyway, and the footer says the imagery
   is computer-generated.

## Testing

`test/scroll.test.js` drives an installed Chrome over the DevTools Protocol with no npm
dependencies, at 1440 × 900, 390 × 844 (2×, touch), 375 × 667 (2×, touch) and 1440 × 900
with reduced motion, plus a short run with GSAP blocked. Each full profile has 26 checks
and the GSAP-blocked run has 4. Details worth knowing if you extend it:

- It sets `prefers-reduced-motion` explicitly. Headless Chrome otherwise inherits the
  operating system's setting, and with animations turned off in Windows every "full
  motion" run would silently test the reduced-motion path.
- The boot check waits for every scheduled image: all photo frames and all 61 drawings,
  or the ten reduced-motion images.
- Forward/reverse is checked twice. `__hash()` reads `#film` six times and then forces a
  redraw before hashing every pixel: Chrome moves a canvas from GPU to CPU memory after
  repeated readbacks, and the two paths can differ by one level, which would show up as a
  false mismatch. Because that redraw would also hide a stale frame, `__sig()` first
  records the canvas exactly as it is on screen, as the mean colour of a 32 × 18 grid,
  and the test allows two levels of difference per cell.
- Both comparisons skip positions where the ink page fully covers the film, because the
  hidden canvas is deliberately not redrawn there.
- Contrast is measured against real pixels, for visible text only: elements that are not
  displayed, hidden, or below 0.95 opacity are skipped, and each box is the union of the
  element's visible text, so visually hidden text is never measured. The test makes the
  text transparent, takes a screenshot, and compares each text colour with the worst 5%
  of the pixels behind it (the darkest for dark text, the brightest for light text).
- The watermark corner is sampled at each caption beat and must be within ΔE 3 of paper:
  the bottom-right 14% × 10% on desktop, and on phones the bottom-right 40% from 0.87 of
  the height down, below the point where the mist turns solid.
- The PiP must read as a drawing: at least 1% of its pixels darker than 200.
- The watermark check wraps `CanvasRenderingContext2D.prototype.drawImage` with
  `Page.addScriptToEvaluateOnNewDocument`, before any page script runs. A photo frame is
  recognised by its URL (the page tags each `ImageBitmap` with `__src`) and by its size
  (1280 × 720 or 960 × 540), so an untagged bitmap cannot slip through.
- On a phone profile, a page wider than the viewport silently widens the layout viewport,
  so overflow and fit are checked against the configured width, never `innerWidth`.
- The resize check changes the viewport with `Emulation.setDeviceMetricsOverride` (to
  1280 × 760 on desktop, a rotation on phones) and back, and requires the same `p`, the
  same caption, and an identical frame afterwards.
- The GSAP-blocked run checks that the page falls back to the enquiry, scrolls, still has
  an `h1` with the name, and throws no script errors.

The page exposes `window.__magnifico` only when the URL contains `?debug`.
