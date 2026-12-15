# MAGNIFICO

A scroll-driven film for a fictional clifftop house above Bantry Bay, Cape Town. Property
sites usually come up out of black and sell a finished, glossy object. MAGNIFICO comes up
out of white paper. The house is first an architect's drawing, then colour soaks into it,
and the name stands in the sky behind Table Mountain. Then you fly in, frame by frame,
while a single SCALE readout falls from 1:500 to 1:1 as the camera enters the room. At any
moment you can hold the corner to see the drawing of exactly that view. At the end the
sea mist rises and the room goes back to a drawing on white.

It is plain HTML, CSS and JavaScript, with no build step.

**View it:** <https://momonimome.github.io/magnifico/>

![Scrolling through MAGNIFICO](docs/preview.webp)

![MAGNIFICO at 1440px: the name behind Table Mountain](docs/screenshot.png)

<img src="docs/screenshot-mobile.png" alt="The hero on a 390px-wide phone" width="240">

## Features

- **Drawn, then lit:** there is no loader screen. The drawing spreads out from the house
  as the first frames arrive, then the photograph soaks into it the same way.
- **The name behind the mountain:** the giant word sits between the flight and a cut-out
  of the first frame, so Lion's Head and Table Mountain stand in front of it. On the first
  scroll it evaporates upward into the sky and hands over to the small nav wordmark.
- **Scroll-scrubbed flight:** 121 frames on a canvas, crossfaded by the fractional
  position. A monotone curve maps scroll to camera, so scrolling up replays exactly the
  same images in reverse, and each caption sits over what it describes.
- **SCALE 1:500 to 1:1:** one live number, logarithmic in the camera's progress.
- **Another perspective:** a picture-in-picture shows the line drawing of the current
  view. Hold it (or tap it on a phone, or hold Space) and the drawing spreads out of it
  over the whole film. Where WebGL2 is available the drawing is drawn live from the photo
  frame on screen, at the screen's own resolution: crisp strokes on phones, every frame of
  the flight, and 59 fewer downloads. Elsewhere the same drawing comes prerendered.
- **One dark page:** an ink panel with three numbers rises over the film and lifts off
  while the camera keeps flying underneath. The numbers are windows onto what they count:
  6 shows the lit bedrooms, 18 m the pool, 40 m the Atlantic on the granite below, and the
  flight keeps moving inside them. They stay real text; a canvas blended with `darken`
  puts the picture inside the glyphs and leaves the ink around them untouched.
- **No scrims:** text sits on paper that the canvas paints itself, as mist at the bottom
  and a dissolve under the nav.
- **Light on memory:** frames stay compressed and only a window around the playhead is
  decoded, off the main thread. While you scroll, the window leans ahead in the direction
  of travel, so a fast flick still shows the right frame. Prerendered drawings are decoded
  only while the PiP or a hold needs them. The nearest frames load first.
- **A cut, not a rewind:** "Private view" and the nav mark do not scroll back through the
  whole flight. The page cuts once, through a bank of paper mist that rises from the
  bottom (View Transitions), or jumps and fades where the browser has no View Transitions.
- **Phones:** a portrait crop with a moving focal point, a lighter set of 90 photo frames
  (the prerendered drawings are the same on every device), and the text on solid paper
  below the image.
- **Reduced motion:** native scrolling, five stills crossfaded at the beats, fades only.
- **Fail-safe:** no third-party hosts (the libraries and the typeface are in the
  repository). A stalled request is retried, and after 12 seconds the film starts with
  whatever has arrived. If the scripts cannot run, the page is the name and the enquiry.
- **Watermark-free:** every photo frame is decoded from its top 90%, so the generator's
  watermark is never in memory, let alone on screen. The footer discloses computer-generated imagery.

## Run it

```sh
npm start            # http://localhost:8000/
node test/server.js 8123   # or any port
```

There are no dependencies to install and no build step. Any static file server pointed at
the repository root works. Opening `index.html` from disk does not, because the browser
blocks canvas access to the images over `file://`. Add `?debug` to the URL to expose
`window.__magnifico` (scroll progress, frame, load count, Lenis, placements, a hold
toggle, the drawing's path and timings). `?gl=0` turns the live drawing off,
`?gl=force` keeps it on a software renderer, and `?debug&gl=lines` forces its low tier.

## Test

```sh
npm test                                  # all profiles
node test/scroll.test.js phone no-film    # or some: desktop, phone, small-phone, reduced, fallbacks, lines, no-film
TEST_CSS='.x { … }' npm test              # try a CSS fix without editing css/style.css
```

The test drives an installed Chrome through the DevTools Protocol. It needs Node 22 or
later and no npm packages. Set `CHROME_PATH` if Chrome is not in its usual place.

| Script                      | What it does                                                          |
| --------------------------- | --------------------------------------------------------------------- |
| `npm start`                 | Serve the site at <http://localhost:8000/>                            |
| `npm test`                  | End-to-end test at 1440px, 390px, 375px, with reduced motion, without View Transitions, and without GSAP |
| `npm run screenshots`       | Regenerate the screenshots and the WebP/MP4 previews in `docs/`       |
| `npm run frames -- <video>` | Re-extract `frames/` and `frames-mobile/` from a video with FFmpeg    |
| `npm run drawings`          | Re-render `frames-line/` with the live drawing's shader (`js/draw-gl.js`) |
| `npm run drawings -- --sheet` | A contact sheet of today's drawings against the live one, desktop and phone crops |
| `npm run drawings -- --strip` | Every frame through the phone's crop as a WebM, to judge boil       |
| `npm run windows`           | How much picture the ink page's figures may show (`--write` sets it, `--sheet out.png` a contact sheet) |

The screenshots, the frames, `npm run drawings`, `--strip` and `npm run windows` need FFmpeg. Set `FFMPEG_PATH`
if it is not on your `PATH`. The drawing scripts need a Chrome with WebGL2. `--sheet` and `--strip` write to
`drawings-review/` (or `--out <dir>`), and `--s1=0.6`, `--g0=0.02` and so on try other
parameters without editing the shader.

## Test results

`npm test` on the development machine (Node 24.22, Chrome 158, Windows 11), 15 December
2026: **all 236 checks pass** across seven profiles. The flick depends on the machine's decode
speed and on what else it is doing: under load it can miss its 10% on all three tries, with the
code before the live drawing too.

| Profile                       | Checks | Frames | Forward / reverse          | Tightest text contrast        |
| ----------------------------- | -----: | -----: | -------------------------- | ----------------------------- |
| Desktop 1440 × 900            |  39/39 |    121 | 15 positions, 0 mismatches | 4.66:1, spec label "Inside"   |
| Phone 390 × 844 (2×, touch)   |  41/41 |     90 | 15 positions, 0 mismatches | 4.79:1, spec label "Inside"   |
| Small phone 375 × 667 (2×)    |  41/41 |     90 | 15 positions, 0 mismatches | 4.88:1, spec label "Pool"     |
| Desktop, reduced motion       |  36/36 |    121 | 13 positions, 0 mismatches | 4.66:1, spec label "Inside"   |
| Fallbacks (phone, `?gl=0`, no View Transitions) | 37/37 | 90 | 15 positions, 0 mismatches | 4.79:1, spec label "Inside" |
| Low tier (phone, `?debug&gl=lines`) | 38/38 | 90 | 15 positions, 0 mismatches | 4.79:1, spec label "Inside" |
| No film (GSAP blocked)        |    4/4 |      – | –                          | –                             |

What is checked:

- **Boot:** every scheduled image (all photo frames, and the drawings the page does not
  draw live) is loaded in 0.7–2.0 s locally, with no console errors, and the
  status region announces "Ready".
- **The name:** the h1 has its accessible name, fits the viewport width, and keeps its
  name after the letters evaporate.
- **The flight:** under real wheel input the camera never steps backwards. The frame never
  goes back as progress rises, and the canvas is identical on the way down and up.
- **SCALE:** it reads 1:500 at the top, 1:1 from `p` 0.84, and never rises on the way in.
- **Captions:** exactly the right caption shows at each beat, one at a time, and none
  between the beats.
- **The ink page:** it covers the screen at 0.53, and it is hidden and inert outside 0.46–0.60.
- **The figures as windows:** at 0.50, 0.53 and 0.56, each figure shows the photo frame under
  the page (the still with reduced motion), identically on the way down and up. On screen
  their glyphs reach 3:1 against the ink at their darkest 5% and are at least 30% picture,
  and figures under 64 px (a phone held sideways) stay plain paper text.
- **The PiP:** the thumbnail reads as a drawing (at least 1% of its pixels are ink), and
  holding it by pointer, tap or Space shows the drawing, and releasing restores the film
  (each judged once the hold has finished spreading or withdrawing, not after a fixed wait).
- **The live drawing:** it is drawn live (WebGL2) in every profile but `fallbacks`, which
  covers the 2D drawing, and `lines`, which covers the low tier a slow GPU gets; drawn live,
  only the loader's and the ending's drawings are downloaded. The held drawing is identical on every redraw; on phones at least half its
  stroke edges complete within 2 device pixels; and it spreads out of the PiP, not from
  the far corner, and withdraws back to the exact film. On phones, a lost GL context falls
  back to the 2D drawing, and a restored one takes over again with the same held drawing.
- **Resizing:** a resize, or a rotation on phones, keeps the same moment and the same frame.
- **Navigation:** the nav link reaches the enquiry and focuses it, drawing at most two
  photo frames on the way (it draws none), and a wheel turned during the cut does not move
  the page. The nav mark returns to `p` 0 with the name whole, the `h1` focused and the
  hero frame identical to the forward pass. Both are view transitions where the browser
  has them, and none starts with reduced motion; the `fallbacks` profile covers the fade.
- **A fast flick:** a 3,600 px/s scroll down and back up shows a stand-in frame in at most
  10% of redraws, never more than two frames off (desktop and phones; it depends on the
  machine, so it prints its numbers, and a failed flick is run again, up to three times).
- **The enquiry:** the CTA has an accessible name.
- **Layout and contrast:** there is no horizontal overflow, and all visible text is at
  least 4.5:1 against the pixels behind it.
- **The watermark:** the bottom-right corner of the film is solid paper at every beat, and
  no photo frame is ever decoded, drawn or uploaded from below its top 90%. Every photo
  decode and GL upload, and 1,300–1,600 `drawImage` calls, are inspected per profile.
- **No film:** with GSAP blocked, the page falls back to the name and the enquiry, scrolls,
  keeps an h1 with the name, and throws no script errors.

How it measures:

- **Frame for frame:** the `#film` canvas is hashed at 15 positions on the way down and
  again on the way up, with immediate jumps. A second, tolerant signature is taken before
  any forced redraw, so a stale frame left on screen would also be caught. Positions where
  the ink page covers the film are skipped, because the hidden canvas is deliberately not
  redrawn there; the figures' windows are hashed there instead.
- **Contrast:** only text that is actually visible is measured: hidden, undisplayed or
  faded elements and visually hidden text are left out. The test makes the text
  transparent, screenshots what is behind it, and compares the text colour with the worst
  5% of those pixels. The ink page's figures are measured from a plain screenshot instead
  where they are windows, since the picture inside them is what shows.
- **Watermark corner:** the mean colour of the bottom-right corner must be within ΔE 3 of
  the paper. On phones the sample starts at 87% of the height, below the point (86%) where
  the mist turns solid.
- **Watermark crop:** `createImageBitmap`, `drawImage` and the WebGL texture uploads are
  wrapped before the page loads. Every photo frame, recognised by URL and by size, must be
  decoded from its top 90%, and only such a bitmap may be drawn or uploaded.

## How it works

```
index.html          nav, the stage (canvases, word, captions, PiP, ink page), enquiry
css/style.css       five colour tokens, one typeface, layout for desktop and phones
js/app.js           loader and ink wash, scroll→camera curve, canvas compositing, PiP
js/draw-gl.js       the drawing, drawn live: an XDoG in WebGL2, copied into the 2D canvases
vendor/             GSAP 3.12.5, ScrollTrigger and Lenis 1.1.13
fonts/              Archivo, variable (width 62–100, weight 400–700), Latin subset
frames/             121 photo frames, 1280 × 720 WebP (7.9 MB)
frames-mobile/      90 photo frames, 960 × 540 (3.6 MB)
frames-line/        61 line-drawing frames, 960 × 486, every second frame, all devices (1.8 MB),
                    for the loader, the ending and browsers without WebGL2
test/               static server, DevTools driver, end-to-end test, screenshot, frame, drawing and window tools
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the decisions:

- the layer stack and the scroll curve;
- the decoded-frame windows, the sky key by column scan and the ink-wash mask;
- the mist compositing and the PiP hold;
- reduced motion, the fail-safes and the watermark;
- the traps in testing a canvas page in headless Chrome.

## Built with

HTML, CSS and JavaScript · Canvas 2D, WebGL2 and `createImageBitmap` ·
[GSAP](https://gsap.com) with ScrollTrigger · [Lenis](https://lenis.darkroom.engineering) ·
Archivo by Omnibus-Type · FFmpeg for the frames and line drawings · Node.js and the Chrome
DevTools Protocol for testing.

## Licence

The code is MIT ([LICENSE](LICENSE)). The video frames come from an AI-generated clip made
with Kling AI, and the line-drawing frames are derived from them. Neither is covered by
that licence. The house, the agent, the price and the contact details are fictional.
[NOTICE](NOTICE) has the details and the third-party credits: GSAP (GreenSock standard
licence), Lenis (MIT) and Archivo (SIL Open Font License 1.1, full text in
[fonts/OFL.txt](fonts/OFL.txt)).
