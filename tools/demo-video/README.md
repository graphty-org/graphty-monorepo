# demo-video: scripted clips of the graphty app

Records the clips of the graphty demo video (design/launch/demo-video-plan.md) from the real, built
app with a calm human-like hand, then edits them into finished videos. A clip is a small script, so
when the app changes, the clip is re-recorded, never re-edited by hand.

Everything generated goes to `tmp/demo-video/` in the main checkout (never into a worktree):

| Path                                                                            | What                                                                                                                              |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `clips/<id>.mp4`, `clips/<id>.json`                                             | one clip: 1920x1080 H.264, 30 fps, no captions; its json has the caption, timings, cursor path, clicks and keys with target boxes |
| `out/<cut>.mp4`, `out/<cut>-chapters.txt`, `out/chapters.txt`, `out/index.html` | finished videos, YouTube chapter lists (the tour's is also `chapters.txt`), a page to watch them                                  |
| `review/<name>/`                                                                | review frames and a contact sheet                                                                                                 |
| `bench/`                                                                        | capture measurements                                                                                                              |
| `bin/ffmpeg`                                                                    | ffmpeg (a link to a static build; set `DEMO_FFMPEG` to use another)                                                               |

## Commands

From the repository root:

```bash
# the app the clips film is this checkout's graphty/dist (below); DEMO_DIST=<dist> films another
node tools/demo-video/record.mjs --list                    # every clip
node tools/demo-video/record.mjs --only find-groups        # record clips (--chapter 2, --all)
node tools/demo-video/frames.mjs find-groups               # a frame every 0.5 s + sheet.jpg, to check a take
node tools/demo-video/assemble.mjs tools/demo-video/cuts/tour.json    # tour.mp4 (also highlight.json, proof.json)
node --test tools/demo-video/lib/path.test.mjs             # self-check of the mouse and typing math
node --test tools/demo-video/lib/chapters.test.mjs         # chapter names held long enough to read, numbered by place
node --test tools/demo-video/lib/text.test.mjs             # every caption and card line by the text rules; every clip a cut names exists
node --test tools/demo-video/lib/cut-shows.test.mjs        # the main cut shows the layout settle and the location roles assigned, uncut
node tools/demo-video/settle-check.mjs gpu-resolve         # a layout take takes shape and comes to rest on screen
node tools/demo-video/clips/r5-intro-growth/globe-edges.check.js  # the growth intro's globe: no glow at its edge, on a drawn frame
node tools/demo-video/data/make-data.mjs                   # re-make the prepared files from the sample
node tools/demo-video/data/round2/make-fraud.mjs           # the bank, transfers.csv, watchlist.csv
node tools/demo-video/data/round2/export-from-app.mjs      # alzheimer-network.gexf, by the app's own Export
```

## The recording build

The clips film this checkout's `graphty/dist` (`pnpm exec nx run graphty:build`); `DEMO_DIST`
films another build, and the experiment list is read from the checkout the build came from.

`record.mjs` and `assemble.mjs` run themselves inside a recording slot (a lock under
`tmp/demo-video/rec-slots`) and the machine's browser gate, on the NVIDIA card; they refuse to run
on a software renderer. One recording at a time is the default and the measured limit (below).

Knobs (environment): `DEMO_FEATURES_OFF=cosmograph,file-styles` leaves experiments off (to compare
a take with and without them), `DEMO_REC_SLOTS` recordings at once, `DEMO_FPS` (30), `DEMO_DIST`
another build, `DEMO_FFMPEG` another ffmpeg.

## Writing a clip

One file per clip: `tools/demo-video/clips/<NN-chapter>/<id>.mjs`, default-exporting. Round 2's
clips (tmp/demo-video/rework/script.md) live in `clips/r2-<n>-<chapter>/`; a round 1 clip whose id
round 2 reuses is replaced there, not kept beside it (ids are unique).

```js
export default {
    id: "find-groups", // unique; the output file name
    chapter: 2,
    caption: "Color accounts by community", // 3-7 words, one line, at most 42 characters
    tag: "Synthetic data", // optional small label at the caption band's right
    dataset: "Les Miserables", // optional: a Samples card opened before setup
    featuresOff: ["file-styles"], // optional: experiments left off for this clip (say why in a comment)
    browserArgs: ["--use-fake-device-for-media-stream"], // optional: extra Chromium flags (a voice clip's fake microphone)
    async setup(h) {
        // NOT recorded: get to the starting state, park the cursor
        await h.app.mode("2D");
        await h.app.settled();
        await h.app.camera("Fit");
        await h.app.settled();
        await h.park({ x: 1040, y: 880 });
    },
    async run(h) {
        // recorded: one action, one result
        await h.click("Analyze");
        await h.click(h.page.getByRole("option", { name: "Louvain", exact: true }));
        await h.click(h.page.getByRole("button", { name: "Run Louvain" }));
        await h.waitFor(h.page.getByText("Color: Louvain"));
        await h.move({ x: 1460, y: 760, width: 120, height: 80 }); // hand off the result
    },
    holdMs: 2000, // optional hold on the result (default 2000, never under 1500)
};
```

Before `setup` the runner opens the app with every experiment on (`?features=` lists every id in
graphty-element/src/features/registry.ts), answers the usage question, closes its notice and opens
`dataset`. Recording starts after `setup`: a 0.8 s still lead-in, `run`, then the hold.

A **placeholder** clip has no `setup`/`run`; it renders a card of `seconds` (default 6) saying what
will go there. `assemble.mjs` refuses to put a placeholder (or a clip not recorded yet) into a
finished video: give the cut item a `skip` reason until real footage exists, or pass `--draft` to
build a review copy with the cards in. Use it for anything the app cannot do yet, anything filmed by hand (AR, VR, voice) and
anything that needs a secret (the Assistant needs a provider key; a script never reads one):

```js
export default {
    id: "desk-or-around",
    chapter: 5,
    caption: "Put it on your desk, or step inside it.",
    placeholder: "AR on a phone, then VR in a headset -- filmed by hand (placeholder)",
};
```

## The hand (`h`)

A target is a Playwright Locator, a button's exact accessible name, a box `{x, y, width, height}` or a
point `{x, y}`. It must already be on screen: the hand never scrolls by itself.

| Call                                            | Does                                                                                                                                                                                                                                                                              |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `h.move(target, {slow})`                        | curved Bezier path (long moves always bend; the path stays on screen), minimum-jerk speed, Fitts's-law time, lands at a random point in the target's inner half, sometimes overshoots and corrects                                                                                |
| `h.click(target, {button, dwell})`              | move, 140-260 ms dwell, 60-120 ms press, a ring at the press                                                                                                                                                                                                                      |
| `h.rightClick(target)`                          | the same with the right button (blue ring)                                                                                                                                                                                                                                        |
| `h.hover(target, ms = 900)`                     | move and rest; hover effects fire                                                                                                                                                                                                                                                 |
| `h.type(text)`                                  | 5.5 characters a second (66 wpm), log-normal, slower after spaces and before capitals; a 350-600 ms look before the first key and 300-500 ms after the last; no typos; refuses over 25 characters. Click the field first                                                          |
| `h.paste(text, {near})`                         | a Ctrl+V badge, then the text inserted at once (a web address, anything a person would not type)                                                                                                                                                                                  |
| `h.press(key)`                                  | one key, no badge (Enter, Escape)                                                                                                                                                                                                                                                 |
| `h.shortcut("Shift+T", {near, label})`          | the keys, with a key badge for about a second near the cursor or just above `near` (the button it stands for); `label` says what the key does ("Table")                                                                                                                           |
| `h.badge("5", {near, label})`                   | only the badge, no key: shown while the hand clicks the button the key stands for                                                                                                                                                                                                 |
| `h.drag(from, to, {slow})`                      | press, glide, release                                                                                                                                                                                                                                                             |
| `h.scroll(target, dy, {ms = 700})`              | eased wheel scroll over a target                                                                                                                                                                                                                                                  |
| `h.openFile(button, path, {folder, files})`     | the way to open a file on camera: click the app's real Open a file, then a drawn Open dialog (the folder, 4-6 named files with their kinds) where the hand picks the file and clicks Open; the real file chooser gets it. Up at least 2.5 s                                       |
| `h.dropFile(path, target, {folder, files, at})` | a drawn folder window at the left lists the files; the hand presses on the file and drags it over the app: a real browser drag (CDP `Input.dispatchDragEvent`), trusted drag events, a file chip by the cursor                                                                    |
| `h.pause(ms)`                                   | a deliberate human pause                                                                                                                                                                                                                                                          |
| `h.waitFor(locator)`                            | wait for something the app does on its own time (never a sleep)                                                                                                                                                                                                                   |
| `h.mark(name)`                                  | a named moment in the clip's json                                                                                                                                                                                                                                                 |
| `h.park(point)`                                 | put the cursor somewhere at once (setup only; off screen hides it)                                                                                                                                                                                                                |
| `h.file(name)`                                  | path of a file in `tools/demo-video/data`                                                                                                                                                                                                                                         |
| `h.app.*`                                       | helpers on this page (lib/app.mjs): `start()`, `openSample(name)`, `openFile(path)`, `ready2D()`, `layerEdges(layer, {color, width})`, `mode("2D")`, `camera("Fit")`, `settled(canvas?)`, `closeToast()`, `frames(n)`; `settled` takes unclipped captures, so it is safe in `run` |
| `h.page`, `h.random`                            | the Playwright page; the clip's seeded random source                                                                                                                                                                                                                              |

Randomness is seeded by the clip id, so a re-record moves the same way. The cursor, click ring, key
badge and file chip are drawn in the page (lib/overlay.mjs), above the app and invisible to its hit
testing and accessibility tree. The drawn Open dialog and folder window take the hand's real pointer
input (rows highlight and select under it) and keep it from the app beneath, as a real dialog would.

Why a drawn Open dialog, not a drag: round 1 dragged a file chip in from the screen edge and the
app's drop target whitened most of the screen (the app now only outlines the window: #9282), and viewers could not tell where the file came from.
The Open dialog starts from a button the viewer can find in the app, shows the folder and the file
names large enough to read, and the click on Open is the moment the file arrives. A drag is kept only
for the clip whose point is drag and drop, and it starts from a visible folder window.

Rules: `run` drives the app only with the hand (the intro's cinematic shots excepted, below): no `page.evaluate`, no private element state, no
synthetic events. `setup` may click straight through Playwright, still only through the app's UI.
Wait on conditions (`h.waitFor`, `h.app.settled`), never on a clock; pauses are only for pacing.

## Cinematic shots

The intro is shot like a film, not a screen recording, so its clips (clips/r4-intro) break the rule
above on purpose: `run` drives graphty-element's public API with `page.evaluate`, as any page that
embeds the element would, and the cursor is never on screen. Their helpers are in
`clips/r4-intro/cine.js` (`cine-check.mjs` there is the worked example):

| Helper                                                               | Does                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CINE_CLIP`                                                          | spread into the clip: chapter 0, cosmograph and file-styles off, no still lead-in                                                                                                                                                                                                                                                       |
| `noCursor(h)`                                                        | cursor off screen, the app's notices closed (end of `setup`)                                                                                                                                                                                                                                                                            |
| `fly(h, keys)`                                                       | eased camera keyframes, flown in the page one after another (`setCameraState` with `animate`, `duration`, `easing`); a key is a camera state (`position`+`target`, `alpha`/`beta`/`radius`, 2D `zoom`/`pan`) or `{ node, distance, azimuth, elevation }`, plus `ms`, `easing`, `mark` (logged at its start, `<mark>:end` when it lands) |
| `camera(h)`, `nodePosition(h, id)`                                   | the camera state now; a node's drawn position                                                                                                                                                                                                                                                                                           |
| `slowMotion(h, { layoutSeconds, transition, params, cameraMs })`     | in-app slow motion: the project's `layoutTransition` (how long nodes travel to a new layout, and how) and the element's `cameraTransitionDuration`                                                                                                                                                                                      |
| `layout(h, type, opts)`                                              | `element.setLayout`                                                                                                                                                                                                                                                                                                                     |
| `shade(h, { shader, params, nodes, edges, name })`, `unshade(h, id)` | a style layer adding a shader preset to every node or edge (or the ids given), through `session.styles`, as the Style panel's Shaders section writes them; returns the layer id                                                                                                                                                         |
| `backdrop(h, { color, shader, params })`                             | the project `background`: a color and a background shader such as `nebula`                                                                                                                                                                                                                                                              |
| `addLayer(h, spec)`, `tween(h, id, from, to, ms)`                    | a plain style layer (`session.styles.add`, such as a dim over everything), and its numeric and `#rrggbb` color channels eased from one value to another in the page (`"background"` as the layer eases the canvas color)                                                                                                                |
| `showRow(h, name, shown)`, `edgesAmong(h, ids)`                      | a style row shown or hidden by name, as its eye does (an algorithm folder: "Louvain"); the ids of the edges among some nodes                                                                                                                                                                                                            |
| `tweenShader(h, id, param, from, to, ms, ease)`                      | one numeric parameter of a shade layer's shader animated in the page, once a frame: plays a one-shot effect by hand (a shockwave's `ringAge`, a reticle's `lockTime`), since the `since.*` clocks do not advance in the recording build                                                                                                 |
| `orbit({ node, distance, from, to, ms, ... })`                       | `fly` keys that circle a node in linear steps (an arc, not a chord); `distance` and `elevation` may be `[start, end]`                                                                                                                                                                                                                   |
| `element(h)`, `onElement(h, fn, arg)`                                | the workspace's graphty-element, and a function run on it in the page                                                                                                                                                                                                                                                                   |

A looping shader (neon, comets, the nebula) keeps the drawing changing, so `h.app.settled()` never
returns once one is on: settle and frame first, then add shaders and wait with `h.app.frames(n)`. A
style layer's `node.opacity` or `edge.opacity` does not dim a shader's glow. A clip that fails to
load is skipped (with a warning) when `--only` picks others, so another author's file half-written
does not stop a recording.

When a layout or style change runs during a camera move, fly the camera with `rig` in
`clips/r4-intro-shape/shape.js` instead of `fly`: it sets the camera itself every frame, so the
element's queue cannot hold the move up. A `rig` key may give `node: "<id>"` instead of a target, to
ride along with a node while a layout moves it, and `along: ["<a>", "<b>"]` (with `dAlpha`, `dBeta`)
to look down the line between two nodes wherever the layout puts them. `lockRing(h, ring)` in
`clips/r4-intro-hunt/hunt.js` is the lock-on payoff (reticle, shockwave round the ring, the rest
dark) that two intros end on.

Under load the screencast films fewer frames: shoot a fast move k times slower (layout seconds and
`ms` times k, shader speeds divided by k), declare it on the clip (`undercrank: k`) and give the cut
item `speed: k` or a `ramp` no faster than k (chapters.test.mjs fails an intro cut past it). The page
itself also stops drawing while a script updates style layers every frame (each update costs tens
of milliseconds): step such tweens (`tweenShader`'s `stepMs`). After every take, run
`node tools/demo-video/frame-gate.mjs <clip>`: it fails when any 2 s of the raw take holds fewer
than 20 frames that differ from the one before (`--min`, `--window`, `--from`, `--to`), which is
judder however the ramp speeds it up.

## Conventions

The numbers below come from tmp/demo-video/rework/research-craft.md ("Rules").

- One action and one result per clip, 4-10 s; `record.mjs` warns over 10 s. Hold at least 1.5 s on
  the result (5 s on a key moment), and move the hand off it before the hold.
- Captions: 3-7 words (at most 10), one line, at most 42 characters, in correct graph terms (nodes,
  edges, community, layout, path, layer; never "dots"); they name the goal or the finding. Check
  names and results against the take. `record.mjs` prints a CAPTION problem when one breaks a rule.
- Every other line on screen (a card's lines, a chapter's name and subtitle, a marker) follows the
  same rules; a credit line (`smallLines`) may run longer. `assemble.mjs` refuses a cut whose words
  break a rule (`--draft` builds it anyway), and `lib/text.test.mjs` checks every clip and cut.
- A real em dash in every caption and card: write it as the escape `\u2014` (source files stay
  ASCII), never "--".
- Every clip a cut names exists, or the cut's item says why it is skipped (`skip`).
- A layout settles on screen once in the whole video, from start to finish (`gpu-resolve`, sized so
  it does). Every other clip starts on a drawing settled
  in `setup` (`h.app.ready2D()`: table closed, 2D, settled, Fit, one notch out); the app seeds every
  new project, so the drawing is the same on every take.
- The check that decides is measured: record.mjs logs graphty-element's layout motion and the data's
  fingerprint through every take (`layout` entries in its json), and assemble.mjs refuses a cut whose
  parts show the same data running through the same layout twice -- opened, switched between 2D and
  3D, or re-run after a reload -- naming both clips. Trim the earlier part to end before the run
  (`to: ["file chosen", -0.1]`) or start the later one after it settles. A take recorded before the
  log existed is refused outside `--draft`: record it again. A clip that opens data on camera also
  says what settles there (`forceOnCamera: "<data>"`, or `false`), an early check from its source.
- Files open on camera only through `h.openFile`, a helper built on it, `h.dropFile` or a sample card
  the hand clicks; never `h.app.openFile`, `h.app.openSample` or the file chooser directly.
  assemble.mjs refuses a cut that breaks either rule (lib/cut-rules.mjs; lib/cut-rules.test.mjs checks
  every cut in cuts/). The file rule also holds while filming, whatever helper `run` calls: record.mjs
  films with `app.film`, so a setup shortcut on camera throws and a file chooser opened with no drawn
  Open dialog is listed under `problems` ("a file came from nowhere"), which assemble.mjs refuses
  (lib/film.test.mjs).
- Bank-data clips carry `tag: "Synthetic data"` and leave the file-styles experiment off (below).
- Check every take with `frames.mjs`: the cursor is visible and curves, the ring shows, the action
  and its result are on screen, no error dialog, and the clip's json lists no `problems`.

## Cuts

`cuts/*.json` lists the parts of a finished video:

```json
{
    "name": "tour",
    "crossfadeMs": 400,
    "music": null,
    "sections": [
        {
            "marker": "Find what matters",
            "chapter": { "number": 2, "title": "Find what matters", "seconds": 2 },
            "items": [
                { "clip": "find-groups", "seconds": 6 },
                { "card": "end", "seconds": 5, "big": "graphty.app", "lines": ["..."] }
            ]
        }
    ]
}
```

`marker` makes a chapter mark (mp4 chapters and the chapter list). `chapter` (`number`, `title`,
optional `sub`; no `number` for "And more") adds a card over the blurred first frame of the section.
A section's `name` (`title`, optional `subtitle`, a second line under the large name only, and optional `bigSeconds`) shows the chapter's name
without a card: large in the lower third from the section's start for as long as a chapter card would
hold it (its reading time, at least 4 s; `bigSeconds` can only lengthen that), over as many parts as
that takes, then small at the top right of the caption band (above any tag) for the rest of the
section. Names are numbered by their place in the cut; a `number` that disagrees stops the build.
Cards hold `1.0 s + 0.33 s a word + 0.8 s` at full opacity (a web address counts three words), with
the two crossfades on top: a chapter card at least 4 s, the title 3-3.4 s (it follows the cold open),
the end card 6 s; a chapter's `short: true` makes a 2 s mini card (the highlight's change of
domain); a card's `seconds` can only lengthen that. A `title` card's `laterLines` fade in `laterSec`
(1.5) after it appears; a card's `hold` sets its seconds at full opacity outright (a title cut to the music), and a `title` over footage takes `veil` (how dark the footage is made, 0-1, default 0.62) `strong: true` (its first line larger, bold and white) and `gap` (px: the logo, smaller, above and the lines below a clear band that tall across the middle, for a subject centered in the footage), or `logoY` and `linesY` (px from the top: the logo's middle, full size, and where the lines start: the logo over a subject, the lines under it) with `scrim` (0-1: how dark a soft ellipse behind the logo is, so it reads over bright footage). A full-bleed clip's `vf` (and a title's `over.vf`) lays an ffmpeg filter chain on its footage, a grade such as `eq=gamma=0.85` (its `t` is seconds into the item), and a cut's `grain: 2` lays light film grain over the whole video, so dark gradients do not band. A clip's `seconds` trims it to its last `seconds` (the result and its whole hold); `from` starts it that many seconds in (with `seconds`, that long from there). A
clip shows its own caption unless the cut's item sets `caption` (`""` for none). `at: ["settled", 0.5]`
starts the clip that long after one of its marks (counted after any drops), so a re-take needs no new
numbers. `cut: true` is a hard cut into the item, with no crossfade; `speed: N` plays it N times
faster, tagged "Nx speed".
A `title` card with `smash: true` is a smash cut to the title: pure black, its own length (`seconds`,
default 2.8, no reading floor), fading to black over its last `fadeOut` (0.8) s; `strong: true` makes
the tagline large and white.
`bleed: true` shows the app's canvas alone, full-bleed (a 16:9 crop of the canvas, x 300, y 112,
1378 wide, scaled to fill the frame), with no stage and no caption band; its caption becomes a short
label at the top left. `bleed: { x, y, w }` picks another 16:9 box; `fadeIn: s` fades a full-bleed
item up from black (the opening shot). The video always fades up from black over its first crossfade, unless the cut sets
`"openOnPicture": true` (a cold open already moving on its first frame). The intro uses it; its takes
(clips/r3-intro) are made for the crop: dark canvas, larger nodes, the hand resting on the layer
panel outside it. A `title` card's `over: { clip, at: [mark, s] }` plays that clip full-bleed behind
the title, instead of a blurred still.
`drop: [a, b]` cuts the stretch from `a` to `b` s out of the take first (a freeze the app made);
`dropMarks: ["opened", 0.8, "settled", 0]` does the same between two of the take's marks plus offsets
(a layout settling while the hand rests), so a re-take needs no new numbers; `drop` may also be a
list of spans.
An item with `skip: "<reason>"` is left out and the reason is printed.

Item kinds besides `clip`:

- cards: `title` (`lines`), `chapter`, `placeholder` (`text`, `caption`), `end` (`big`, `lines`, and `smallLines`: small print such as a developer line or a data credit, not counted in the hold);
- `{ "video": "~/ch9/x.webm", "caption", "seconds" }`: a file the app made (`~` is tmp/demo-video), framed like a clip;
- `{ "montage": [{ "clip": "find-groups", "sec": 0.3 }], "caption" }`: the outro: one result frame
  from each clip (`sec` before its end), at most four, 2.5 s each (`each`), joined by 500 ms
  crossfades, framed with one caption; never a push-in or a hard cut.

An item's `ramp: [[t, speed], ...]` is a speed ramp: from source second `t` (of the take, after its
drops) to the next entry's `t` (the last runs to the take's end) it plays at `speed`, and the take
before the first `t` is cut: `"ramp": [[2.0, 4], [3.1, 1], [4.0, 0.5]]` races in at 4x, lands at
normal speed, and lingers at half speed. Frames are dropped or repeated, never blended (trim, setpts,
concat), so shoot slow motion slowed down in the app (clips/r4-intro/cine.js `slowMotion`) and ramp
it up, rather than ramping real-time footage below 1x. Marks and `from`/`at` follow the ramp; `seconds`
is the ramped length. A ramp adds no tag (unlike `speed`) and cannot be combined with `speed`. A ramp's
`t` may be `[mark, s]` (s of the take after one of its marks), and an item's `to: [mark, s]` ends it
there (its `seconds` follow), so a re-take needs no new numbers.

Sound, all mixed under the video as one AAC track:

- `music`: a path to an audio file (laid under the video, faded out over the last 2 s), or
  `{ "file", "from", "gain", "fadeIn", "fadeOut" }`: the file from `from` s, `gain` in dB, fades in
  seconds (none unless given). `~/` is tmp/demo-video: `"~/audio/trailer.wav"`.
- `sfx` on the cut: `[{ "file", "at", "gain" }]`, `at` in seconds of the finished video; on an item:
  the same, `at` counted from the item's start (default 0: on the cut into it). Either may give
  `onBeat: n` instead of `at`.
- `music.duck`: `[{ "at" | "onBeat", "seconds", "gain" }]` lowers the music by `gain` dB (default -40)
  for the `seconds` before that time: a held breath before a hit.
- `bpm` and `offset` on the cut (beat 0's time in the music file) define a beat grid: beat n is at
  `offset - music.from + n * 60 / bpm` s of the video. An item's `onBeat: n` makes it start on beat n
  by making the part before it in its section again, longer or shorter (its start kept), and warns
  when that part's take is too short to reach the beat. Fractions work (`24.5`, the off-beat).
  `node tools/demo-video/data/audio/fetch-audio.mjs` fetches the intro's music and sound effects into
  `~/audio/`; their sources, licenses and the music's measured beat grid are in data/audio/LICENSES.md.

Each clip is framed at 80% (1536x864 at x 192, y 132) on the ink background, its caption in a band
above it (y 24-120, Inter 600 at 46 px, left-aligned with the stage, an optional `tag` at the right):
a player's scrubber and buttons cover the bottom 10% of the frame, so nothing that must be read is
there. Each crossfade is cut as its own short piece and the pieces are joined end to end, so memory
stays flat for a cut of any length.

Push-ins are gentle and rare: while the hand works in the app's panels and popovers (Locator
targets; a box or point is the canvas or a drawn window and never zoomed), the shot may push in at
most 1.5x (none under 1.3x), easing 1 s in and 1 s out in log scale, held at least 2.5 s, only for
a run of input on controls lasting 2.5 s (typing after a click on a field extends the run, so the
shot is in before the first key); at most one push-in a clip, at least 6 s of wide shot between two
(counted across clips and cards), and never in a clip's first or last 500 ms, so none crosses a cut.
A clip item takes `"zoom": false` (never) or `"zoom": "hold"` (stay pushed in to the end, for a
result shown in a panel), and `"zoomAfter": "<mark>"` to give no push-in to input before that `h.mark`
(the menu clicks that open a dialog, so the push-in frames the dialog). A `title` card takes `"over": { "clip": "<id>" }` to sit on that clip's
result frame. Every length and cut point is a whole number of frames, so chapter marks do not drift.
`cuts/round2-proof.json` is a small cut that shows all of it.

## How the page is filmed

`bench/capture-bench.mjs` measures each method on the same busy scene (College football opening in
3D, its layout settling, then a camera drag) at 1920x1080 on the NVIDIA card. Measured 2026-11-19:

| Method                                            | Frames delivered                     | Page's own rate | Notes                                                                                     |
| ------------------------------------------------- | ------------------------------------ | --------------- | ----------------------------------------------------------------------------------------- |
| CDP screencast (JPEG q80, headless shell)         | 28-31 fps, gaps p50 30 ms, p90 37 ms | 53-55 fps       | chosen; each frame put in the 30 fps slot nearest its own timestamp (lib/grid.mjs)        |
| CDP screencast, full Chromium                     | 22 fps, p90 59 ms                    | 42 fps          | slower on both sides                                                                      |
| getDisplayMedia + MediaRecorder (VP9, VP8, H.264) | 18-19 fps                            | 38-40 fps       | slows the app; stopping the capture track crashes headless Chromium 143's browser process |
| Playwright recordVideo                            | 25 fps file, 21 unique fps           | 54 fps          | VP8 at a low bitrate, soft                                                                |

So clips are 30 fps: the screencast cannot deliver 60 at 1920x1080. Deterministic frame stepping was
not tried: the app's layouts, workers and WebGPU run on real time, so stepping the page's clock
would film a different app. Two recordings at once lost 2-3 times more frames (and the page's own
frames got longer); three, more again. So `DEMO_REC_SLOTS` defaults to 1.

The frames are written as a numbered image sequence, one file per 30 fps slot, and encoded at
exactly 30 fps. An ffconcat list of JPEGs, the first way, is read through a 1/25 s time base and
dropped every sixth frame, so a moving cursor juddered five times a second in every clip. Each clip's
json has `slotsFilled`, the share of slots that got a new frame (a still screen sends none, so it is
below 1 even in a perfect take). Measured on find-groups: no repeated frame while the cursor moves fast, against 17% before.

The machine's own load matters as much: the same clip filmed at 18.7 fps with a load average of 75
from other work, and at 30-37 fps when quieter. `record.mjs` warns when the load is above the thread
count; check `capturedFps` in the clip's json and record again if it is under about 27.

## Prepared data

Round 2 (`data/round2/`, credits in its LICENSES.md):

| File                     | What                                                                                                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fraud-network.json`     | synthetic bank, seed 2026: 623 nodes (499 accounts, 74 addresses, 50 devices), 1,752 edges; a 12-account ring at one Chicago address, 5 mules forwarding to a collector in Riga (`make-fraud.mjs`) |
| `transfers.csv`          | 77 of its transfers (from, to, amount, time): victims to mules, mules to the collector, the ring's circle and payouts; about 43 accounts                                                           |
| `watchlist.csv`          | 10 flagged accounts (account, risk, reason) to join onto that graph                                                                                                                                |
| `alzheimer-network.json` | real: Open Targets' Alzheimer's targets and STRING v12.5 links, 308 proteins, 1,160 edges (`make-alzheimer.mjs`)                                                                                   |
| `alzheimer-network.gexf` | the same, written by the app's Export > Data > GEXF after a seeded 2D layout, with positions (`export-from-app.mjs`)                                                                               |

`fetch-round2.mjs` writes the 50,000-account bank to tmp/demo-video/data. The flights and BioPlex
networks are the app's own Samples. Not made yet: `alzheimer-network.cys` (made by hand in Cytoscape;
until then the clip uses round 1's les-miserables.cys) and the saved `bank-case` and
`alzheimer-case` projects (made by the chapter 1 and 2 clips' own steps).

## Known app defects the clips work around

- file-styles experiment: a plain JSON file gets stray "Draw order", "Drawing", "Defaults",
  "Corners" layers and the legend opens on the draw order. Bank and Alzheimer clips set
  `featuresOff: ["file-styles"]`. Repro: open data/round2/fraud-network.json with every experiment on.
- The data table opens with every newly opened file and takes the lower half of the canvas;
  `ready2D` closes it.
- The app's shortest path from ACHE to APOE runs through APP (ACHE, APP, APOE), not BACE1.
- BioPlex 3.0 opens as a ball and runs Force (minutes, a hairball) although its file carries x and y;
  Layout > Keep positions keeps the ball and Data has no role for x and y. Chapter 5 lays it out with
  ForceAtlas2 in setup (`clips/r2-5-go-big/big.js`).
- A GEXF file with positions opens into a new Force layout; Layout > Keep positions, 2D, then shows the
  saved drawing (clip `drop-gephi` does this on camera).
- A Cytoscape session (.cys) opens with its nodes drawn tiny, a long notice listing each style "not kept"
  across the canvas, the table dock and a "Draw order" legend: `opens-looking-same` does not show
  styles kept.
- A 3D model shape (Shape > Model... > Person) is drawn far smaller than the sphere it replaces at the
  same size; `models-and-pictures` sets Size 6 after picking it.
- Rings by group defaults Group by to `name` even after Louvain has run.
- The Layout list holds 28 layouts; the start page's fact bar says 22.
- Picking a find box Values row ("Select where drugStage is Approved (16)") pans the camera toward
  the selection and leaves part of the network off the canvas; later Alzheimer setups Fit again
  (`fitWide` in clips/r2-2-alzheimer/alz.js).
- Quick actions > "Louvain" + Enter opens Analyze on Louvain but does not run it; a second Enter
  does nothing either, so the clip clicks Run.
- A re-run Shortest path reuses the "Shortest path" layer with its style and its eye: a layer hidden
  in setup stays hidden when the clip finds a new path, so a bold path cannot be prepared off camera.
- The app's notices close through a button named "Dismiss"; "Selection cleared" has no other close.
- Node labels draw in a serif font unless the label's Font is set; `labelLayer` sets Sans serif.
- Map layout lines nodes with no location up in a row along the bottom of the map (and says "N of M
  nodes unplaced") instead of leaving them out; the bank's devices now carry their owners' city.
- Switching 3D to 2D with the cosmograph experiment on lays the graph out again from a jumble (big
  nodes for about half a second) instead of flattening the 3D drawing (settle-2d shows it).

Round 1: `data/` holds files made by `make-data.mjs` from graphty/public/samples/les-miserables.gml with
graph-io: `les-miserables.gexf`, `.graphml`, `.dot`, `.cys` and `les-miserables-links.csv`
(character, linked_to, shared_chapters). `les-miserables-characters.csv` (name, first_volume) is
written by hand from the novel: check it before recording the join clip. The styled Cytoscape session
the plan names is made in Cytoscape, not here. Big datasets come from the app's own Samples.
