# cosmos.gl and Cosmograph: how they reach a million points, and what graphty can borrow

This note explains how cosmos.gl, an open-source WebGL graph renderer and force simulation, draws
and lays out graphs of a million points in a browser; what it gives up to do that; how it compares
with graphty-element and @graphty/webgpu-graph-algorithms; and which of its techniques graphty
should adopt, in priority order.

Sources:

- **cosmos.gl**: the repository https://github.com/cosmosgl/graph at commit
  [`68f18038d5`](https://github.com/cosmosgl/graph/tree/68f18038d5367e2682b5726b62976f26e6d65586)
  (2026-10-14), released as `@cosmos.gl/graph` 3.5.1 under the MIT license. Every cosmos.gl path
  below (`src/...`, `docs/...`, `history/...`) is relative to that commit. Its `history/` folder
  is the authors' own engineering log, and most of cosmos.gl's measured numbers come from it.
- **graphty**: this repository's `golden` branch on 2026-10-20 for sections 1 to 8.6, master on 2026-11-15 for 8.7,
  and master at `0ab8dac1b4` on 2026-11-24 for the current numbers and 8.8. graphty paths are relative to the
  repository root.

Every claim is marked as one of three kinds, and the three are never mixed in one sentence:

- **Fact**: read from code or from a document, with the file or URL named.
- **Vendor claim**: something Cosmograph's marketing says with no measurement behind it.
- **Judgment**: this note's conclusion from the facts.

Measured numbers are facts and name their hardware. The two sides were measured on different
machines: cosmos.gl's numbers come from an Apple M3, an integrated GPU with roughly one tenth of the
peak throughput of the NVIDIA RTX 4070 SUPER that graphty's numbers come from. Where graphty is
slower on the stronger card, the real gap is larger than the tables show. Section 8 measures both
on the same machine.

---

## Current numbers (measured 2026-11-24)

Sections 1 to 8.7 are the record of how this comparison developed, and their numbers are dated. This section is the
latest measurement; section 8.8 gives its method and detail.

Measured on 2026-11-24 (Pacific time) on the machine of section 8.1: an NVIDIA RTX 4070 SUPER, headless Chromium 143,
WebGL through ANGLE on Vulkan. graphty-element is master at `0ab8dac1b4` (the page was built from `4fea332375`, which
adds only the harness changes), measured on both render paths:
`renderPath: "batched"` (the row renderer) and `"objects"` (the default). cosmos.gl is 3.5.1. The harness is
`benchmarks/compare`. Every figure is the median of three runs, interleaved round by round with the order rotated,
each run on four CPU cores reserved for it and holding the machine's shared GPU lock. The look is 2D lean (box nodes,
plain lines, no arrowheads), the drawing area 1,200 x 900 CSS pixels, device pixel ratio 1 unless stated. The graphs are
random G(n, m) graphs (seed 42), and both libraries start from the same random positions. A ratio to cosmos.gl is in
brackets; below 1x graphty-element is faster or smaller. At 1,000,000 nodes only batched runs, with `limits` raised past
the default render ceiling of 100,000 nodes; objects refuses that load.

**10,000 nodes, 100,000 edges**

| Measure                           | cosmos.gl | batched         | objects          |
| --------------------------------- | --------- | --------------- | ---------------- |
| First frame                       | 0.16 s    | 0.48 s (3.0x)   | 2.28 s (14x)     |
| Still frame, median / p99         | 3.6 / 6.7 ms | 7.9 / 8.4 ms (2.2x) | 13.0 / 16.1 ms (3.6x) |
| Moving frame, median / p99        | 3.5 / 3.9 ms | 7.9 / 8.4 ms (2.3x) | 15.9 / 22.8 ms (4.5x) |
| JavaScript heap                   | 23 MB     | 74 MB (3.2x)    | 303 MB (13x)     |
| Renderer and GPU processes        | 428 MB    | 477 MB (1.1x)   | 756 MB (1.8x)    |
| Hover                             | 3.8 ms    | 1.2 ms (0.3x)   | 4.4 ms (1.2x)    |
| Lasso over the middle of the view | -         | 1.6 ms          | 8.1 ms           |
| Frame while the layout runs       | 4.6 ms *  | 24.0 ms         | 105 ms           |
| Hover while the layout runs       | - *       | 2.5 ms          | 2.6 ms           |
| One layout step plus readback     | 3.3 ms *  | 5.5 ms          | 10.3 ms          |
| Layout step in a batch            | 2.0 ms *  | 2.1 ms          | 1.4 ms           |

**100,000 nodes, 1,000,000 edges**

| Measure                           | cosmos.gl | batched         | objects          |
| --------------------------------- | --------- | --------------- | ---------------- |
| First frame                       | 0.59 s    | 4.07 s (6.9x)   | 36.8 s (62x)     |
| Still frame, median / p99         | 28.5 / 30.2 ms | 74.0 / 77.0 ms (2.6x) | 121 / 145 ms (4.2x) |
| Moving frame, median / p99        | 29.0 / 30.2 ms | 74.4 / 75.9 ms (2.6x) | 167 / 208 ms (5.8x) |
| JavaScript heap                   | 161 MB    | 359 MB (2.2x)   | 2,601 MB (16x)   |
| Renderer and GPU processes        | 602 MB    | 879 MB (1.5x)   | 3,502 MB (5.8x)  |
| Hover                             | 29.0 ms   | 1.7 ms (0.06x)  | 48.1 ms (1.7x)   |
| Lasso over the middle of the view | -         | 16.5 ms         | 85.9 ms          |
| Frame while the layout runs       | 5.8 ms *  | 80.5 ms         | 1,794 ms         |
| Hover while the layout runs       | - *       | 5.6 ms          | 22.8 ms          |
| One layout step plus readback     | 5.4 ms *  | 90.6 ms         | 97.8 ms          |
| Layout step in a batch            | 3.9 ms *  | 17.5 ms         | 6.0 ms           |

**1,000,000 nodes, 1,000,000 edges**

| Measure                           | cosmos.gl | batched         |
| --------------------------------- | --------- | --------------- |
| First frame                       | 1.05 s    | 10.1 s (9.6x)   |
| Still frame, median / p99         | 28.9 / 29.8 ms | 76.4 / 81.1 ms (2.6x) |
| Moving frame, median / p99        | 29.1 / 30.0 ms | 76.7 / 78.3 ms (2.6x) |
| JavaScript heap                   | 270 MB    | 739 MB (2.7x)   |
| Renderer and GPU processes        | 787 MB    | 1,325 MB (1.7x) |
| Hover                             | 28.9 ms   | 8.0 ms (0.3x)   |
| Lasso over the middle of the view | -         | 125 ms          |
| Frame while the layout runs       | 22.3 ms * | 85.9 ms         |
| Hover while the layout runs       | - *       | 53.2 ms         |
| One layout step plus readback     | 38.3 ms * | 47.1 ms         |
| Layout step in a batch            | 31.0 ms * | 24.1 ms         |

\* cosmos.gl's force simulation does not work on this card above 4,096 points: within a few steps every point is
pushed against the edge of its simulation space (8.8.2). Its layout rows time that broken simulation, so they are not
compared with graphty-element's, and its points leave the view, so no hover target was left to measure while its layout
ran.

**Device pixel ratio 2** (a 2,400 x 1,800 drawing buffer; no layout in these runs):

| Graph       | Measure                    | cosmos.gl | batched         | objects        |
| ----------- | -------------------------- | --------- | --------------- | -------------- |
| 10k + 100k  | First frame                | 0.17 s    | 0.56 s (3.3x)   | 2.49 s (15x)   |
| 10k + 100k  | Still frame                | 6.9 ms    | 17.8 ms (2.6x)  | 23.2 ms (3.4x) |
| 10k + 100k  | Moving frame               | 6.8 ms    | 17.9 ms (2.6x)  | 29.1 ms (4.3x) |
| 10k + 100k  | Hover                      | 7.2 ms    | 1.6 ms (0.2x)   | 6.2 ms (0.9x)  |
| 100k + 1M   | First frame                | 0.69 s    | 4.79 s (7.0x)   | 38.3 s (56x)   |
| 100k + 1M   | Still frame                | 60.6 ms   | 175 ms (2.9x)   | 226 ms (3.7x)  |
| 100k + 1M   | Moving frame               | 60.6 ms   | 175 ms (2.9x)   | 281 ms (4.6x)  |
| 100k + 1M   | Hover                      | 61.0 ms   | 1.7 ms (0.03x)  | 53.9 ms (0.9x) |
| 1M + 1M     | First frame                | 1.33 s    | 11.5 s (8.7x)   | -              |
| 1M + 1M     | Still frame                | 60.5 ms   | 178 ms (2.9x)   | -              |
| 1M + 1M     | Moving frame               | 60.5 ms   | 178 ms (2.9x)   | -              |
| 1M + 1M     | Hover                      | 61.0 ms   | 4.6 ms (0.08x)  | -              |

**Layout quality** (8.8.3). Planted partition graphs with 100 communities, scored for stress against hop distance,
neighborhood preservation and community purity (the share of a node's 10 nearest nodes on screen that are in its own
community; 0.01 is chance). graphty-element ran on the card; cosmos.gl's quality comes from SwiftShader, Chromium's
software renderer, where its simulation works, so its column is the result after a number of steps, not after a time.

| Graph               | graphty-element (batched)                              | cosmos.gl (SwiftShader)                         |
| ------------------- | ------------------------------------------------------ | ----------------------------------------------- |
| 10k nodes, 100k edges | purity 0.28 after 1 s, 0.29 after 60 s               | 0.35 after 100 steps, 0.27 when it ends (5,000) |
| 100k nodes, 990k edges | 0.02 after 60 s, 0.35 after 120 s                   | 0.41 after 100 steps, 0.39 after 1,000          |
| 1M nodes, 2M edges  | 0.01 after 60 s, 0.07 after 360 s                      | not run (too slow in software)                  |

Judgments:

- **Drawing: batched is 2.2-2.6x cosmos.gl's frame at every size at ratio 1 and 2.6-2.9x at ratio 2; objects is
  3.4-5.8x.** The million-edge frames are
  bound by GPU fill (8.7), so the batched ratio no longer moves with the graph's size. A hover answers faster than
  cosmos.gl's at every size on batched, because cosmos.gl answers in its next frame.
- **Loading is the largest gap left: 3x at 10,000 nodes, 7x at 100,000 and 10x at 1,000,000 on batched**, and 14-62x on
  objects. Memory is 2-3x cosmos.gl's on batched, 13-16x on objects.
- **At 10,000 nodes the two force layouts reach the same quality, and graphty-element gets there within a second.** At
  100,000 nodes cosmos.gl's algorithm separates the communities within 100 steps, while graphty-element's default GPU
  layout needs 60-120 s; at 1,000,000 it has barely started after six minutes. That is the main layout finding
  (issue #10057). In its
  first 60 s at 100,000 nodes graphty-element ran 1,875 iterations, about 31 a second, against a kernel that takes
  under 2 ms an iteration in Node (6.2), and its picture still looked random after them, where 100 of cosmos.gl's steps
  were enough. So it both runs fewer iterations than the card allows and gains less from each: every node moves at ngraph's speed
  clamp, a fixed 0.5 units an iteration (8.8.3.1); at `timeStep` 5 the same graph separates in 400 iterations. Its step in a batch is
  also slower on batched than on objects at that size (17.5 ms against 6.0 ms), which nobody has explained yet.
- **cosmos.gl's simulation is unusable on this machine's card at the sizes measured**, a defect in cosmos.gl or the
  driver stack, not in the comparison; it also explains the unexplained layout frame of 8.7.

Open gaps, not estimated:

- **Integrated GPU and Apple machines**: this machine has only the RTX 4070 SUPER, so neither was measured (issue
  #10058).
- **cosmos.gl's layout speed on a card where its simulation works**, and its settings tuned to match graphty-element's
  (also issue #10058).
- **Labels and the 3D default look** were not measured again since 8.3.

---

## 1. Summary

Written on 2026-10-20, before the row renderer; its graphty-element numbers are out of date. The current state is in
"Current numbers" above.

**Judgment: cosmos.gl's scale comes from one rule -- positions never leave the GPU.** Positions
live in a float texture. Each force is a full-screen fragment pass. All points are one draw call
and all links are one draw call, and both read positions from the texture in the vertex shader.
There is no JavaScript object per element and no CPU loop over elements per frame.

**Fact: the rendering gap is about 10x in graph size and about 50x in load time.**

- cosmos.gl, on an Apple M3, draws 1M points in 15-29 ms a frame, loads 1M points and 1M links in
  about 0.5 s, and loads 1M points and 5M links in about 1.5 s.
- graphty-element, on an RTX 4070 SUPER, refuses graphs above 100,000 nodes or 1,000,000 edges. At
  that ceiling it loads in 27.5 s and draws a still frame in about 51 ms.
- The cause in graphty-element: one Babylon.js mesh instance and one JavaScript `Node` object per
  node, one JavaScript `Edge` object per edge, a CPU loop that copies every position into the
  meshes, and CPU ray-cast picking.

**Judgment: graphty's GPU layout is not behind cosmos.gl's; it is probably ahead.**
webgpu-graph-algorithms' ForceAtlas2 grid tier already reimplements cosmos.gl's current many-body
approximation as WebGPU compute kernels, with sorted cells and with 3D. On an RTX 4070 SUPER one
iteration takes 0.55 ms of kernel time (1.8 ms wall) at 100,000 nodes and 1,000,000 edges, and
5.3 ms of kernel time at 1M nodes and 10M edges. cosmos.gl publishes no per-iteration numbers at
those sizes. What graphty lacks is the path from the layout to the screen: positions are read back
to the CPU and every node is then visited in JavaScript.

**Fact: on one machine and one browser (section 8), the gap holds.** At 100,000 nodes and
1,000,000 edges graphty-element took 28-30 s to a first frame and 86-111 ms per still frame;
cosmos.gl took 0.7 s and 28 ms, and drew 1,000,000 nodes in 29 ms a frame. A hover takes
graphty-element 53-153 ms at 100,000 nodes on current golden, against cosmos.gl's 17 ms; the
benchmark's own graphty-element build was older and much slower to hover (section 8.4).

**Judgment: what to borrow, in order:** drawing nodes and edges straight from a GPU position
texture, with layout positions handed to the renderer without a CPU loop; typed-array columns
instead of per-element objects; GPU picking through an ID buffer; edge trimming and curves in the
vertex shader; GPU sampling of which labels to show. Little is left to take on the layout side.

**Judgment: what graphty does that cosmos.gl cannot** -- real 3D meshes and XR, in-scene text
labels, stacked per-element style layers, 15+ layouts and 60+ algorithms, and a node and edge
attribute model. None of these requires a scene object per node, so none of them blocks the
techniques above.

---

## 2. What cosmos.gl and Cosmograph are

**cosmos.gl** (`@cosmos.gl/graph`) is a library: a WebGL 2 renderer for points and links plus a
force simulation that runs on the GPU. A host page hands it flat typed arrays of positions, colors,
sizes and link endpoints, and it draws them and runs the layout.

**Cosmograph** is the commercial product built on it. It adds DuckDB-WASM, Apache Arrow and Mosaic
for loading, filtering and cross-linked charts, and a React wrapper.

Facts about the product line:

- Cosmograph shipped 3D in August 2026: `spaceDimensions: 3`, drawn as sprites with sphere shading
  and depth fade (https://cosmograph.app/docs-lib/features/3d/). The open-source library's released
  code (`main`) is 2D only.
- Rendering uses WebGL 2 through luma.gl 9.3, a peer dependency; version 3.0 moved off regl.
  There is no WebGPU path: "WebGL 2 fragment shaders over ping-pong FBOs throughout"
  (`docs/host-embedding/README.md`, lines 338 and 429-430). It requires float textures and the
  `EXT_float_blend` extension.

Vendor claims, none with fps, timings or hardware attached:

- https://cosmograph.app/library and its comparison page set Cosmograph against Sigma.js and
  react-force-graph-3d: "Force Simulation for more than 50K points" (Cosmograph only), "Rendering
  more than 1M points and links" (Cosmograph and Sigma.js), and "WebGL rendering, zero-copy data
  flow, multi-million node graphs."
- The concept page (https://cosmograph.app/docs-general/concept/) says CPU force layouts "hit
  performance walls around 50,000 nodes".

Facts about the public evidence:

- The live benchmark (https://cosmograph.app/library/benchmark/) measures only time-to-ready, on
  the visitor's own machine, at 5K, 10K and 50K points, and publishes no results.
- Nikita Rokotyan's article "How to visualize a graph with a million nodes" (Nightingale,
  2022-08-23, https://nightingaledvs.com/how-to-visualize-a-graph-with-a-million-nodes/) uses
  sample graphs up to 475k nodes and 1.01M edges, says the simulation runs on "a square grid", and
  gives no fps.

The measured numbers in this note therefore come from the repository's engineering log, not from
the marketing pages.

---

## 3. How cosmos.gl reaches a million points

### 3.1 Positions on the GPU

Facts:

- Point positions are an `rgba32float` texture whose side is `ceil(sqrt(n))`, with two
  framebuffers that the simulation alternates between, reading one and writing the other
  ("ping-pong") (`src/simulation.ts`, lines 706 and 913-917). In 3D, on a branch, z is stored in
  the alpha channel.
- Links are a texture of side `ceil(sqrt(2 * links))` holding a per-point compressed sparse row:
  each point's first-link texel and count, then the neighbor texels
  (`src/modules/ForceLink/index.ts`, lines 41-108). On the CPU this is three `Uint32Array`s,
  rebuilt only when the links change (`history/2026/2026-09-24-links-by-point.md`).
- Every texture read is by integer texel (`texelFetch`). Reads by float coordinate misread a
  neighbor's texel on 2,284 of 4,095 texture sizes on an M3
  (`history/2026/2026-07-30-data-texture-addressing.md`).
- Limits: a texture side up to the device's `maxTextureDimension2D`; indices stored as floats are
  exact only up to 2^24 (16.7M); depth order stays distinct to about 8.4M points; the finest
  simulation grid is at most 512 x 512; the simulation space (`spaceSize`, default 4096) is clamped
  to the texture limit (`src/modules/Store/index.ts`, lines 236-260).

### 3.2 One draw call for points

Facts:

- All points are a single point-list draw with one vertex per point, drawn as `gl_PointSize`
  sprites (`src/modules/Points/index.ts`, lines 846-878). The vertex shader fetches each position
  from the texture by point index (`src/modules/Points/draw-points.vert`). This is "vertex
  pulling": the shader pulls its own data by index instead of receiving it per vertex.
- Shapes are signed distance fields; images come from an atlas; anti-aliasing is a ramp one device
  pixel wide at the edge.
- Overlapping opaque points are drawn in two passes: an opaque front-to-back pass that writes depth
  and does not blend, so the GPU can skip hidden fragments early, then a blended pass for the
  anti-aliased fringe. Each point gets depth `z = 1 - 2(i + 0.5) / N`. 1M points at 8 px took
  28.8 ms a frame with this culling and 39.4 ms without, on an M3
  (`history/2026/2026-09-10-edge-ramps.md`, lines 157-164).

### 3.3 One draw call for links

Facts:

- All links are one instanced triangle-strip draw. Each instance carries the two endpoint texel
  indices, colors, widths, an arrow flag, an index and a style; the vertex shader fetches both
  endpoints from the position texture (`src/modules/Lines/index.ts`, lines 1135-1170;
  `src/modules/Lines/draw-curve-line.vert`).
- Curves are conic sections evaluated in the shader over a fixed strip of 19 segments
  (`src/variables.ts`, lines 52-55; `src/modules/Lines/conic-curve-module.ts`). Curvature is one
  global switch, not per link.
- Arrows, dashes and dots, gradients and zoom-scaled width are all computed in the shader.
- One level-of-detail rule, `linkVisibilityDistanceRange` (default 50-150 px), fades links toward
  0.25 opacity as their length on screen grows (`src/config.ts`, lines 360-377).
  `linkBlending: false` turns blending off for dense graphs.
- 50k points and 500k links draw in 10.1-25.9 ms a frame on an M3
  (`history/2026/2026-09-10-edge-ramps.md`, lines 165-169).

### 3.4 The force simulation as fragment passes

Facts:

- Each simulation tick is a sequence of full-screen fragment passes with one texel per point
  (`src/simulation.ts`, lines 897-960), in this order: gravity, center, many-body, link (incoming),
  link (outgoing), clusters, collision. Each force writes a velocity texture; a final pass
  integrates velocity with friction and a clamp (`src/modules/Points/update-position.frag`).
- This one force model is cosmos.gl's only layout.

**Many-body repulsion** (`docs/many-body-force/README.md`; `src/modules/ForceManyBody/`) has two
paths. Facts:

- **Exact, up to 4,096 points**: all pairs (`ALL_PAIRS_MAX_POINTS`,
  `src/modules/ForceManyBody/index.ts`, line 75). It takes 1.8 ms a step at 2k points.
- **Approximate, above 4,096 points**: a particle-particle particle-mesh (P3M) style scheme.
  1. Points are drawn as one-pixel points into a pyramid of grids, from 4 x 4 up to a finest side
     of about `2 * sqrt(n)`, capped at 512. Additive blending makes each cell hold the sum of x,
     the sum of y and the count.
  2. Far field: the coarsest level covers every cell outside a point's own 3 x 3 neighborhood;
     each finer level covers its 6 x 6 block of children minus its own 3 x 3. Space is tiled
     exactly once, so there is no accuracy parameter like Barnes-Hut's theta.
  3. Near field (the finest 3 x 3): every point gets a hash (`lowbias32`), and K depth-peeling
     passes pick each cell's K smallest-hash points -- 32 up to 16k points, 16 up to 65k, 8 above.
     The sampled pairs' exact forces are scaled by (others / sampled), the Horvitz-Thompson
     estimator, which keeps the estimate unbiased.
  4. Points at identical positions get a random kick, and a point's movement per tick is clamped to
     two cells.
- The authors measured this at 1.2-4x faster per step than the Barnes-Hut quadtree it replaced.
  No absolute numbers at large sizes are published.

**3D.** Facts: the released code is 2D only. Branch `feat/3d` is exact O(n^2), "practical up to
roughly 10-20k points". Branch `feat/3d-merged` (2026-07-13) has a 3D grid pyramid (64^3, tiled
into a 512 x 512 texture), brute force at or below 4,096 points, and 8 near-field samples.

**Link springs.** Fact: each point gathers over its own row of the link texture
(`src/modules/ForceLink/force-spring.ts`; `src/modules/ForceLink/index.ts`, line 199). The loop
bound is a compile-time constant equal to the graph's largest degree, guarded by
`if (i < linkAmount)`. Judgment: the cost is about n x (largest degree), so one hub makes every
point pay for it.

**Other forces.** Facts: gravity, center, clusters (centroids computed on the GPU), repulsion from
the mouse, and collision (a spatial hash with a 3 x 3 search, allocated only when switched on;
`history/2026/2026-06-13-collision-force.md`).

### 3.5 Picking from an ID buffer

Facts (`docs/picking/README.md`; `history/2026/2026-07-09-picking.md`):

- Points: a half-resolution ID buffer (capped at 1536 px, `rgba32float`) holds each pixel's point
  index and position. A hover reads the 9 x 9 window under the cursor.
- Links: a full-resolution index buffer, read at the cursor's pixel.
- Both buffers are redrawn only when stale and read back asynchronously (a pixel buffer object and
  a fence), so a hover never stalls the GPU. A click reads synchronously.
- Rectangle and lasso selection are GPU passes (`src/modules/Points/find-points-in-rect.frag`,
  `src/modules/Points/find-points-in-polygon.frag`).

### 3.6 Label sampling

Facts:

- cosmos.gl draws no text.
- A GPU pass divides the screen into cells of `pointSamplingDistance` (default 100 px) and keeps
  one point per cell (`src/modules/Points/fill-sampled-points.vert`).
  `getSampledPointPositionsMap` reads the result back (`src/modules/Points/index.ts`, line 2601),
  and the host page draws DOM labels for those points only. `getSampledLinks` does the same for
  links.
- Positions the host asks to track are read without blocking, one frame behind
  (`history/2026/2026-09-28-nonblocking-position-reads.md`).

### 3.7 On-demand rendering

Fact: when nothing moves, cosmos.gl draws no frames at all; a still scene costs nothing
(`history/2026/2026-07-07-on-demand-rendering.md`).

### 3.8 The load path

Facts: the input API is flat typed arrays, uploaded as textures. Measured with 1M points in
headless Chrome on an M3 (`history/2026/2026-09-24-links-by-point.md`, lines 44-53):

| Links | Whole load (`Graph.render()`) | Link texture build, per direction |
| ----- | ----------------------------- | --------------------------------- |
| 1M    | 521-566 ms                    | 100-108 ms                        |
| 5M    | 1,464-1,581 ms                | 442-501 ms                        |

---

## 4. What cosmos.gl gives up

Facts:

- Points are sprites only: no meshes, and no 3D in the released library.
- Styling is a fixed set of channels (color, size, shape, width) with no layers or selectors.
- Curvature is one global switch.
- No text rendering and no attribute model: the host owns the data.
- One layout and no graph algorithms.
- WebGL 2 only.

Judgments:

- Near-field sampling shimmers in dense hubs above 4k points while the simulation is still hot; the
  authors describe this as mitigated, not removed.
- The link force costs n x (largest degree), which punishes graphs with hubs.

---

## 5. graphty today

### 5.1 graphty-element rendering

Facts:

- **Nodes**: one Babylon.js `InstancedMesh` per node (`graphty-element/src/meshes/MeshCache.ts`,
  lines 37-59), so 10,000 nodes make 10,003 scene meshes, plus a JavaScript `Node` object each
  (`graphty-element/src/Node.ts`).
- **Edges**: batched as thin instances (`graphty-element/src/meshes/EdgeLineBatch.ts`), 14 floats
  per piece computed on the CPU. A curved edge is up to 64 pieces built on the CPU. Arrows are
  thin instances (`graphty-element/src/meshes/ArrowCapBatch.ts`). Patterned and animated lines get
  a mesh each. Every edge has a JavaScript `Edge` object (`graphty-element/src/Edge.ts`).
- **Labels**: a plane, a material and a `DynamicTexture` each
  (`graphty-element/src/meshes/RichTextLabel.ts`).
- **Picking**: Babylon's CPU `scene.pick`, against nodes only; edges cannot be picked
  (`graphty-element/src/NodeBehavior.ts`, lines 38-45; `graphty-element/src/Graph.ts`).
- **Per frame** (`graphty-element/src/managers/UpdateManager.ts`, lines 1296-1540; `Node.ts`,
  lines 620-660; `Edge.ts`, lines 662-721 and 1624-1700): the layout steps; a JavaScript loop over
  every node sets mesh positions; if anything moved, a loop over every edge recomputes where the
  edge stops at its nodes' surfaces ("trimming") -- closed-form for round nodes, two ray casts
  otherwise.
- Still frames freeze Babylon's active-mesh list and may skip drawing
  (`graphty-element/src/managers/RenderManager.ts`, lines 573-617).
- **Ceiling**: the default limits are 100,000 nodes and 1,000,000 edges; a larger graph is refused
  with `E_TOO_LARGE` (`graphty-element/src/session/limits.ts`, lines 96-119;
  `graphty-element/src/session/project/ingest.ts`). There is no level of detail.
- **GPU layout**: opt-in through the `@graphty/graphty-element/webgpu` entry, on its own GPU
  device. Positions are read back to the CPU per batch of iterations, then a loop publishes every
  node's position (`graphty-element/src/layout/SimulationLayoutEngine.ts`, lines 1036-1070). The
  default layout is ngraph on the main thread; it switches to the GPU spring-electrical layout at
  2,000 nodes or more when the GPU package is installed
  (`graphty-element/src/managers/LayoutManager.ts`, lines 926-949).

### 5.2 webgpu-graph-algorithms

Facts:

- ForceAtlas2, Fruchterman-Reingold and spring-electrical, in 2D and 3D.
- An exact tier up to 32,768 nodes. That threshold is an accuracy choice; the speed crossover is at
  2k-4k nodes.
- A grid tier that is cosmos.gl's P3M scheme re-expressed as compute kernels: cells sorted by radix
  sort, a centroid pyramid built without atomics, the same tile-once far field, and a near field
  over 9 cells (27 in 3D) that is exact up to 64 points per cell and otherwise takes 64 `lowbias32`
  samples weighted by Horvitz-Thompson
  (`webgpu-graph-algorithms/src/wgsl/grid-near-field.wgsl.ts`).
- Attraction is a gather over the compressed sparse rows in three degree tiers, so a hub does not
  slow down every other node.
- Positions stay on the GPU within a batch of iterations.

---

## 6. Comparison

Hardware: cosmos.gl's numbers are from an Apple M3; graphty's are from an RTX 4070 SUPER unless a
row says T4 (an NVIDIA T4 in CI). The M3 has roughly a tenth of the 4070 SUPER's peak throughput.

### 6.1 Rendering and load

All numbers are measured facts unless marked.

| Measure                       | cosmos.gl (M3)                                 | graphty-element (4070 SUPER)                                                                        |
| ----------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Largest graph                 | no ceiling; 1M points with 5M links measured   | 100k nodes / 1M edges; larger is refused                                                            |
| Load, 1M points + 1M links    | 0.52-0.57 s                                    | not accepted                                                                                        |
| Load, 100k nodes + 1M edges   | not published                                  | 27.5 s (`graphty-element/src/session/limits.ts`, lines 31-37)                                       |
| Load, 10k nodes + 100k edges  | not published                                  | 3.3 s                                                                                               |
| Still frame, 1M points        | 15-29 ms                                       | not accepted                                                                                        |
| Still frame, 100k + 1M        | not published                                  | 1,120 ms in the `limits.ts` table; about 51 ms with later rendering-performance changes             |
| 100k nodes, no edges          | not published                                  | 58.6 ms still, 105 ms while orbiting                                                                |
| Frame, 50k + 500k             | 10-26 ms                                       | 488 ms (the `limits.ts` table)                                                                      |
| 60 fps holds up to            | judgment: about 1M small points                | about 40k edges; 30 fps to about 80k (`limits.ts`, lines 53-56)                                     |
| Memory, 100k + 1M             | fact: a few textures of n texels               | 2.0 GB JavaScript heap, 3.3 GB renderer process                                                     |

Facts about where graphty-element's frame time goes:

- Babylon's active-mesh selection is 70-87% of a WebGL frame
  (`graphty-element/docs/decisions/renderer-webgpu.md`).
- At a million edges, the per-edge walk of a still frame took 207 ms against 41 ms of drawing
  (`graphty-element/src/managers/UpdateManager.ts`, lines 1503-1506).
- At 2,000 nodes, ray-cast edge trimming took 137 of 151 ms (`graphty-element/src/Edge.ts`, lines
  1628-1634).

### 6.2 Layout

| Measure                       | cosmos.gl                                                   | webgpu-graph-algorithms                                                                                       |
| ----------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Backend                       | WebGL fragment passes                                       | WebGPU compute                                                                                                |
| Near field                    | depth peeling, K = 8-32 samples                             | sorted cells; exact to 64 per cell, else 64 samples                                                           |
| 3D                            | on a branch only (64^3 grid)                                | released (128^3 grid)                                                                                         |
| Iteration, 100k + 1M edges    | not published (see below)                                   | 4070 SUPER: 0.55 ms kernel, 1.77 ms wall in Node, 3.7 ms with readback in Chromium; T4: 1.5 ms / 4.5 ms        |
| Iteration, 1M + 10M edges     | not published                                               | 4070 SUPER: 5.3 ms kernel / 9.2 ms wall; T4: 28 ms / 40 ms                                                    |
| Link force cost               | n x (largest degree)                                        | gather in three degree tiers                                                                                  |
| Path to the renderer          | none needed: the renderer reads the simulation's texture    | readback to the CPU, then a JavaScript loop per node                                                          |

Fact: graphty's WebGPU plan quotes 6.6 ms at 100k and 13.8 ms at 200k for cosmos.gl
(`design/webgpu/webgpu-acceleration-plan.md`, section 7.21) but names no source or hardware, so
this note does not use those figures.

Judgments:

- On kernel speed graphty is at least competitive and likely faster. The same-machine measurement
  in section 8 ran different layout algorithms on the two sides, so it does not settle this; it
  does show that graphty-element's time goes to publishing positions, not to the kernel.
- Inside graphty-element, publishing positions and drawing dominate the frame, not the layout. That
  matches the earlier finding in `graphty-element/docs/decisions/G6.md`.

### 6.3 Features

Facts:

| Feature                     | cosmos.gl                                            | graphty-element                                              |
| --------------------------- | ---------------------------------------------------- | ------------------------------------------------------------ |
| 3D                          | product only, as sprites                             | the default, with meshes and lighting                        |
| XR (VR and AR)              | no                                                   | yes                                                          |
| Node shapes                 | signed-distance sprites and images                   | 3D meshes                                                    |
| Styling                     | fixed channels                                       | stacked style layers with selectors                          |
| Labels                      | none; GPU sampling for the host's DOM labels         | in-scene rich text                                           |
| Edges                       | straight or one global curve; arrows, dashes, gradient | per-edge curves and bends, joins, arrows, patterns, animation |
| Edge picking                | yes                                                  | no                                                           |
| Lasso and rectangle select  | yes, on the GPU                                      | no                                                           |
| Algorithms                  | none                                                 | 60+                                                          |
| Layouts                     | 1                                                    | 15+                                                          |
| No frames when still        | yes                                                  | partly                                                       |

---

## 7. Recommended improvements, in priority order

Each item names where it goes in graphty, the expected gain (a judgment unless a number is cited),
the cost, and what it conflicts with. The order follows the same-machine measurement in section 8:
the per-element CPU work of drawing and of publishing layout positions comes first, picking is a
scaling item, and layout work stays low because the GPU kernel was not the slow part.

### 7.1 Draw nodes from a GPU position texture (vertex pulling)

- **What**: replace one `InstancedMesh` per node with one thin-instance batch per shape and
  material. The shader reads each node's position and size by instance index from a float texture
  or storage buffer; the other channels (color, opacity, outline) sit in per-instance buffers that
  the style layers write.
- **Where**: `graphty-element/src/meshes/MeshCache.ts`, `graphty-element/src/Node.ts`, the node
  update in `graphty-element/src/managers/UpdateManager.ts`, and a Babylon `ShaderMaterial` or
  `NodeMaterial`.
- **Gain**: removes Babylon's active-mesh selection (70-87% of a frame) and the per-node position
  loop. Confirmed by section 8: at 10,000 nodes graphty-element's still frame is 30-33 ms against
  cosmos.gl's 4 ms, and at 100,000 nodes 86-111 ms against 28 ms. A still frame at 100k nodes
  should fall to a few milliseconds of CPU work, and a ceiling well above 100k nodes becomes
  realistic.
- **Cost**: large, weeks. Highlight and outline, per-node visibility, XR and anything that reads a
  node's mesh need rework; `Node` becomes a handle into the batch.
- **Conflicts**: style layers are compatible (their values go into instance buffers instead of
  materials). Node shapes become one batch per shape, the pattern edges already use. Picking must
  move to the ID buffer (7.4), because there are no per-node meshes left to ray-cast.

### 7.2 Hand layout positions to the renderer without a CPU loop

- **What**: on WebGL, upload each batch's readback as one texture instead of looping over nodes;
  this needs only 7.1. On WebGPU, share one GPU device between Babylon.js and
  webgpu-graph-algorithms so the renderer reads the layout's buffer directly -- a risk the WebGPU
  plan deferred.
- **Where**: `graphty-element/src/layout/SimulationLayoutEngine.ts` and the WebGPU entry.
- **Gain**: removes the per-node publish loop, which section 8 measured at about 370 ms of a
  394 ms layout step at 100k nodes and 1M edges; it is why a frame takes 1.6-2.3 s while the
  layout runs there, against cosmos.gl's 19 ms. The shared device also removes up to 3.7 ms of
  readback per iteration.
- **Conflicts**: code that reads node positions on the CPU needs cosmos.gl's pattern of
  non-blocking reads that are one frame behind.

### 7.3 Typed-array columns instead of `Node` and `Edge` objects

- **What**: element state lives in typed-array columns, with `Node` and `Edge` as lazy facades
  created on demand. This matches the column layout of `@graphty/graph-format` snapshots.
- **Where**: `graphty-element/src/Graph.ts`, the data manager, `Node.ts`, `Edge.ts`.
- **Gain**: load time and memory. Confirmed by section 8: at 100k nodes and 1M edges
  graphty-element took 28-30 s to a first frame against cosmos.gl's 0.7 s, and 2.5-3.0 GB of heap
  against 160 MB.
- **Cost**: large, and it may touch public API that hands out `Node` and `Edge` objects.
- **Conflicts**: style selectors are evaluated per element today; they need an evaluator that runs
  over columns.

### 7.4 GPU ID-buffer picking, with edge picking and lasso

- **Why here**: facts from section 8.4: on current golden a hover takes 53-153 ms at 100,000
  nodes, and with the fix for #3244 30-53 ms, against cosmos.gl's 17 ms. Each pick still visits
  every mesh, so the cost grows linearly with the graph. Judgment: a scaling item, not a defect;
  an ID buffer makes a hover cost the same at any size. It must land no later than 7.1, which
  removes the per-node meshes the CPU pick tests.
- **What**: draw node and edge indices into an offscreen target only when something changed; a
  hover reads a small window around the cursor asynchronously, a click reads synchronously.
  Rectangle and lasso selection become GPU passes over the same data.
- **Where**: `graphty-element/src/NodeBehavior.ts` and the element-at-point lookup in
  `graphty-element/src/Graph.ts`.
- **Gain**: hover cost no longer depends on the number of elements (cosmos.gl answered a hover in
  17-24 ms at 100,000 and 1,000,000 points); edges become pickable; lasso and rectangle selection
  become possible at any size.
- **Cost**: medium.
- **Conflicts**: XR picks along a controller ray, not at a screen pixel; there, keep a CPU ray test
  against an array of node bounding spheres. Required by 7.1.

### 7.5 Edge trimming and curves in the vertex shader

- **What**: an edge instance carries only its two endpoint indices and its style. The shader
  fetches positions and node sizes, trims the edge at the node surface (closed-form for round
  nodes, a per-shape table of boundary radius by angle for the others, which needs no ray cast),
  and draws curves over a fixed strip of segments, as cosmos.gl does.
- **Where**: the shaders of `graphty-element/src/meshes/EdgeLineBatch.ts` and
  `graphty-element/src/meshes/ArrowCapBatch.ts`; the update in `graphty-element/src/Edge.ts`.
- **Gain**: removes the per-edge CPU walk (207 ms per still frame at a million edges) and CPU
  curve building, which once took more than 10 s for 359 curved edges.
- **Cost**: medium to large. Joins on bent edges need neighboring positions in the shader.
- **Conflicts**: patterned and animated lines would move to distance fields in the shader, which
  also removes their per-edge meshes. Per-edge curves stay per-edge: unlike cosmos.gl, the curve
  parameters are per-instance data, not a global switch.

### 7.6 GPU screen-grid label sampling, with an instanced glyph-atlas text batch

Labels were not part of the section 8 measurement, so this item rests on section 3.6 alone.

- **What**: choose one node per screen cell on the GPU and label only those, drawing the text from
  one instanced batch over a glyph atlas instead of a texture per label.
- **Where**: `graphty-element/src/meshes/LabelBatch.ts` and
  `graphty-element/src/meshes/RichTextLabel.ts`.
- **Gain**: label cost is bounded by the screen area, not by the node count.
- **Cost**: medium for the sampling; large for the atlas text renderer.
- **Conflicts**: rich-text styling is harder in an atlas renderer. Which labels a reader sees is a
  presentation choice, so the sampling must be an option with its distance as a setting, off by
  default.

### 7.7 Smaller items

- An option to draw at the screen's device pixel ratio. The build measured in section 8 always
  drew one pixel per CSS pixel, a quarter of cosmos.gl's pixels on a ratio 2 screen. Fact:
  graphty-element 3.29.0 added it as the `pixelRatio` property (`pixel-ratio="device"`), default 1;
  what remains is to rerun the ratio 2 measurement with it.
- Fade long edges, as an option off by default (the `EdgeLineBatch.ts` shader).
- An option to turn edge blending off for dense graphs.
- Two guards cosmos.gl added after bugs: check that graphty's kernels kick nodes at identical
  positions apart and clamp per-tick movement. graphty already uses `lowbias32` hashing and
  integer-indexed storage buffers, which avoid cosmos.gl's texture-addressing bug.
- A collision force for the force-simulation layouts, like d3's `forceCollide`. Fact: graphty-element
  added it as the `nodeGap` option of every force layout; ForceAtlas2 had none, its `nodeSize` being
  deferred, so it treated nodes as points.
- A cluster force with centroids computed on the GPU, pulling together the communities an
  algorithm found.

### 7.8 What not to borrow

- Depth peeling for the near-field sample: a WebGL workaround; graphty's sorted compute is better.
- The link-force loop bounded by the largest degree.
- WebGL-only compute.

---

## 8. Measured comparison (2026-10-21)

Every comparison in sections 1 to 7 sets numbers from two different machines side by side. This
section measures cosmos.gl and graphty-element in the same browser on the same machine, on the
same graphs. Everything in 8.1 to 8.3 is a measured fact unless marked as a judgment.

### 8.1 Setup

- **Machine**: Intel Core i9-14900, about 90 GB of RAM, Linux (kernel 5.15), NVIDIA GeForce RTX
  4070 SUPER with driver 580.178.04.
- **Browser**: Playwright's headless Chromium 143.0.7499.4, one fresh browser profile per
  measured configuration. WebGL 2 ran on ANGLE over Vulkan 1.4.312 on the NVIDIA card, and WebGPU
  reported the same card. Vsync and the frame-rate limit were switched off. The drawing area was
  1200 x 900 CSS pixels.
- **cosmos.gl**: `@cosmos.gl/graph` 3.5.1 with luma.gl 9.3. The simulation was paused for the
  rendering measurements, and the test page drew one frame per animation frame through
  `renderOneFrame()`.
- **graphty-element**: built from this repository's source on 2026-10-17, between the 3.28.5 and
  3.29.0 releases, with the `@graphty/graphty-element/webgpu` entry loaded so the layout could run
  on WebGPU. Layout `fixed` for the rendering measurements. Two configurations:
  - **2D lean**: `viewMode` `2d`, every node a box, no arrowheads (both set through style layers);
  - **3D default**: `viewMode` `3d` with the default style.
- **CPU layout runs**: both configurations were also run with `acceleration` `off`. Only their
  layout numbers appear below.
- **Graphs**: random graphs from graph-samples' `erdosRenyiGnmGraph` (seed 42) at 10,000 nodes and
  100,000 edges, 100,000 nodes and 1,000,000 edges, and 1,000,000 nodes and 1,000,000 edges. Every
  node got a random position in a square, and both libraries received the same positions.
- **Device pixel ratio**: every configuration ran at ratio 1, and most also at ratio 2. The tables
  show ratio 1; 8.3 covers ratio 2.

### 8.2 Method

- **Load**: from handing over the data to the first frame that shows every node and edge. For
  graphty-element, "ready" is when it also reports a stable frame; for cosmos.gl the two are the
  same moment. cosmos.gl got typed arrays, graphty-element got `nodeData` and `edgeData` arrays of
  objects: each library's own input API.
- **Still frame**: 200 frames of an unchanging view. Each frame is followed by a blocking read of
  one pixel, so the interval between frames is the whole CPU and GPU cost of one frame. The read
  itself costs 0.3-0.4 ms.
- **Moving frame**: 200 frames while the camera moves: a pan in 2D (cosmos.gl and 2D lean), an
  orbit in 3D.
- **Hover**: a real pointer move, made by Playwright, onto a node's position on screen. The time
  runs from the browser's `pointermove` event to the library's hover callback (cosmos.gl's
  `onPointMouseOver`, graphty-element's `graphty-node-hover` event). Ten nodes for cosmos.gl, three
  for graphty-element.
- **Memory**: the JavaScript heap after a forced garbage collection; the resident memory of the
  renderer and GPU processes; and the growth of the card's used memory as `nvidia-smi` reports it.
- **Layout**: cosmos.gl's own force simulation against graphty-element's default force layout
  (ngraph, running on WebGPU). Three numbers: the frame interval while the layout runs (up to 200
  frames or 30 s); one step plus reading positions back; and the time per step in a batch of steps
  (50 for cosmos.gl, 16 for graphty-element) with one read at the end.
- **Hover profile**: a Chrome CPU profile of one graphty-element hover at 10,000 nodes and 100,000
  edges in the 3D default configuration.
- **Hover re-measured**: after the main runs, graphty-element's hover was measured again with the
  same test page on a build of current golden, and on a build of the fix for #3244 (8.4).

### 8.3 Results

Where cosmos.gl was run twice, a cell gives the range of the two runs. Times are medians, with the
95th percentile after the slash.

**10,000 nodes, 100,000 edges**

| Measure                             | cosmos.gl            | graphty-element 2D lean | graphty-element 3D default |
| ----------------------------------- | -------------------- | ----------------------- | -------------------------- |
| First frame                         | 0.17-0.24 s          | 1.36 s                  | 3.08 s                     |
| Ready                               | 0.17-0.24 s          | 3.30 s                  | 6.76 s                     |
| Still frame                         | 3.8-4.1 / 5.9-7.0 ms | 33.4 / 37.3 ms          | 30.0 / 36.8 ms             |
| Moving frame                        | 3.7-4.0 / 4.0-4.3 ms | 40.6 / 60.1 ms          | 47.8 / 68.8 ms             |
| Hover                               | 7.4 ms (ratio 2)     | 30.7 s (26.1-36.6 s)    | 51.3 s (35.0-61.1 s)       |
| Hover, graphty-element on golden    | -                    | 7.6-17.7 ms             | 7.6-17.7 ms                |
| Hover, graphty-element, #3244 fix   | -                    | 2.9-15.7 ms             | 2.9-15.7 ms                |
| JavaScript heap                     | 22 MB                | 345 MB                  | 289 MB                     |
| Renderer and GPU processes          | 429-431 MB           | 791 MB                  | 733 MB                     |
| Frame while the layout runs         | 6.9-7.2 / 8.5-9.3 ms | 117.6 / 187.3 ms        | 215.4 / 326.7 ms           |
| One layout step plus readback       | 6.1-8.4 ms           | 27.3 ms                 | 2.9 ms                     |
| Layout step in a batch              | 3.9-5.7 ms           | 2.7 ms                  | 2.3 ms                     |

**100,000 nodes, 1,000,000 edges**

| Measure                             | cosmos.gl              | graphty-element 2D lean    | graphty-element 3D default |
| ----------------------------------- | ---------------------- | -------------------------- | -------------------------- |
| First frame                         | 0.67-0.72 s            | 28.3 s                     | 30.3 s                     |
| Ready                               | 0.67-0.72 s            | 52.7 s                     | 49.8 s                     |
| Still frame                         | 28.4-28.5 / 28.7-28.8 ms | 86.1 / 120.1 ms          | 110.9 / 145.9 ms           |
| Moving frame                        | 28.7 / 29.2-29.5 ms    | 126.2 / 236.5 ms           | 211.3 / 404.5 ms           |
| Hover                               | 16.5-16.9 ms           | no answer (see below)      | no answer (see below)      |
| Hover, graphty-element on golden    | -                      | 53-153 ms                  | 53-153 ms                  |
| Hover, graphty-element, #3244 fix   | -                      | 30-53 ms                   | 30-53 ms                   |
| JavaScript heap                     | 160 MB                 | 3,045 MB                   | 2,466 MB                   |
| Renderer and GPU processes          | 610-622 MB             | 3,762 MB                   | 3,215 MB                   |
| Frame while the layout runs         | 18.9-19.1 / 22.7-25.4 ms | 1,575 / 2,751 ms         | 2,276 / 3,547 ms           |
| One layout step plus readback       | 9.0-9.2 ms             | 394 ms                     | 489 ms                     |
| Layout step in a batch              | 3.8-3.9 ms             | 23.4 ms                    | 30.5 ms                    |

**1,000,000 nodes, 1,000,000 edges**

| Measure                       | cosmos.gl                |
| ----------------------------- | ------------------------ |
| First frame and ready         | 1.57-1.91 s              |
| Still frame                   | 29.1-29.3 / 29.5-29.6 ms |
| Moving frame                  | 29.3-29.5 / 29.9-30.1 ms |
| Hover                         | 23.2-23.5 ms             |
| JavaScript heap               | 270 MB                   |
| Renderer and GPU processes    | 795-805 MB               |
| Frame while the layout runs   | 27.3-38.1 / 68.3-69.0 ms |
| One layout step plus readback | 41.9-45.9 ms             |
| Layout step in a batch        | 30.9-31.0 ms             |

graphty-element refused this graph: it stops at 100,000 nodes (`E_TOO_LARGE`).

Notes on the tables:

- **Hover**: graphty-element's "Hover" row comes from the 2026-10-17 build every other
  graphty-element number in these tables used (8.5). At 100,000 nodes that build never answered
  the first pointer move: in all five runs at that size the page was still busy when the run's
  30-minute limit closed it. The "on golden" and "#3244 fix" rows were measured later with the
  same test page, and give one range across both configurations.
- **The card's memory**: `nvidia-smi` reports the whole card, so its growth is noisy and was
  sometimes negative for graphty-element. For cosmos.gl it grew by 88 MB at 10,000 nodes, 350-366
  MB at 100,000 and 571-581 MB at 1,000,000; for graphty-element by under 100 MB at every size.
- **The CPU layout**: with `acceleration` `off`, a frame while the layout runs took 525-572 ms at
  10,000 nodes and 8,062 ms at 100,000 nodes; one CPU step took 30.5-49.8 ms and 795 ms.
- **Device pixel ratio 2**: cosmos.gl drew a 2400 x 1800 buffer and roughly doubled its frame
  times: still frames of 7.0-7.3 ms at 10,000 nodes and 60.3-61.0 ms at 100,000 and 1,000,000
  nodes, and hovers of 61-121 ms at 100,000 nodes. graphty-element's buffer stayed 1200 x 900 at
  ratio 2, so its ratio 2 runs drew the same pixels as its ratio 1 runs and are left out.

### 8.4 Why graphty-element is slower

**Picking.** Facts:

- **The 2026-10-17 build was quadratic.** In it every node had its own hover observer, and each
  one picked the whole scene with Babylon.js's CPU `scene.pick`. The hover profile shows the cost:
  one pointer move at 10,000 nodes kept the main thread busy for 60.5 s, about 31.6 s of it
  building picking rays (matrix multiplies and inversions) and about 11.4 s in intersection tests.
  That is where the 26-61 s hovers and the unanswered hovers at 100,000 nodes come from. The fix
  for #2941 landed after that build and gave the nodes one shared observer.
- **Current golden is linear.** Measured with the same test page, a hover takes 7.6-17.7 ms at
  10,000 nodes and 53-153 ms at 100,000 nodes, and the page stays responsive at 100,000.
- **The fix for #3244 trims the rays.** It adds a bounding-sphere test before Babylon.js builds a
  picking ray, cutting the rays per pointer move from 20,003 to 7 at 10,000 nodes and from 200,003
  to 7 at 100,000. A hover then takes 2.9-15.7 ms at 10,000 nodes and 30-53 ms at 100,000.
- **It stays linear.** Each pick still visits every mesh to run the pick filter, about 15-20 ms
  per pick at 100,000 nodes, with three picks per pointer move.

Judgment: picking is no longer a defect that freezes the page but a scaling cost: about twice
cosmos.gl's 17 ms at 100,000 nodes with the fix, and growing with the graph. An ID buffer, as
cosmos.gl uses, would make it constant; a spatial index over node bounds would make it grow far
more slowly (7.4).

**Publishing layout positions.** Fact: at 100,000 nodes, one layout step with its readback took
394-489 ms, while a step inside a batch of 16 took 23-31 ms, and that batch still includes one
readback at its end. A run with nothing drawn between steps gave the same picture (341 ms against
20 ms). Judgment: almost all of that time is the JavaScript loop that copies every read-back
position into its `Node` object and mesh (`graphty-element/src/layout/SimulationLayoutEngine.ts`,
lines 1036-1070), not the GPU kernel, which the earlier Node measurement puts at 1.77 ms wall
(section 6.2). That loop is why a frame takes 1.6-2.3 s while the layout runs at 100,000 nodes,
against cosmos.gl's 19 ms, where the renderer reads the simulation's texture directly.

**Per-element JavaScript walks every frame.** Fact: a still frame at 10,000 nodes costs
graphty-element 30-33 ms against cosmos.gl's 4 ms, and a moving frame 41-48 ms against 4 ms.
Judgment: this matches the costs measured earlier (section 6.1): Babylon's active-mesh selection
over one mesh per node, and the loops over every node and edge in
`graphty-element/src/managers/UpdateManager.ts`. cosmos.gl's frame time hardly depends on how much
moved; graphty-element's grows when the camera moves, because more per-element work runs.

**Device pixel ratio.** Fact: the measured graphty-element build always drew one pixel per CSS
pixel, so on a high-resolution screen it draws a quarter of the pixels cosmos.gl draws, and looks
softer. graphty-element 3.29.0, released after this build, added the `pixelRatio` property
(`pixel-ratio="device"`), with 1 as the default. Judgment: at ratio 2 the comparison flatters
graphty-element, and a fair high-resolution comparison needs a rerun with `pixel-ratio="device"`.

**Load and memory.** Judgment: the 40-fold load gap at 100,000 nodes (28-30 s against 0.7 s) and
the 15- to 19-fold heap gap (2.5-3.0 GB against 160 MB) follow from one JavaScript object, one mesh
instance and their bookkeeping per node and edge, against cosmos.gl's flat typed arrays uploaded
as textures.

### 8.5 Biases in this measurement

- **Different work per frame.** cosmos.gl draws flat sprites; graphty-element's 3D default draws
  lit meshes with arrowheads. The 2D lean configuration narrows the gap but does not close it.
  Neither drew labels, so labels were not measured.
- **Different layouts.** cosmos.gl's force model and graphty-element's ngraph engine are different
  algorithms; equal step times would not mean equal progress toward a finished drawing.
- **Easy graphs for cosmos.gl.** Random graphs have no hubs, and cosmos.gl's link force costs n x
  (largest degree) (section 3.4). A graph with hubs would slow its layout; it would not slow its
  rendering.
- **Different camera motion.** The moving frame is a pan for cosmos.gl and 2D lean and an orbit for
  3D default.
- **Who drives the frames.** The test page drove cosmos.gl's frames; graphty-element drove its own
  and was timed from its after-render event. The blocking one-pixel read puts both on the same
  footing for the still and moving numbers.
- **An old graphty-element build.** The test page imported a graphty-element build made on
  2026-10-17 at 09:19, before 3.29.0 and before the fix for #2941, and every graphty-element
  number in 8.3 comes from it except the two re-measured hover rows. Its
  hover numbers were wrong by three orders of magnitude for the reason in 8.4. Load, frame times,
  memory and the layout numbers were not re-measured on golden, and any change landed since then
  (rendering, data loading, the layout's publish path) could move them; only hover is known to
  have changed. The device pixel ratio option of 3.29.0 was not measured either.
- **Few samples.** One run per graphty-element configuration and two per cosmos.gl configuration;
  three hover samples for graphty-element. At 10,000 nodes and ratio 1, cosmos.gl's hover test
  found no target on screen (a defect of the test page), so its hover number at that size is from
  ratio 2.
- **The card's memory** is read for the whole card and is only a rough figure.
- **One machine.** A desktop GPU hides costs that an integrated GPU would show, for both libraries.

### 8.6 What the measurement changes

Judgments:

- **Vertex pulling and handing layout positions to the renderer without a CPU loop are
  confirmed.** The publish loop costs about 370 ms of a 394 ms layout step at 100,000 nodes, and
  the per-element frame work costs 26-44 ms at 10,000 nodes that cosmos.gl does not pay (7.1 and
  7.2).
- **Typed-array columns are confirmed.** Load is about 40 times slower and the heap 15-19 times
  larger at 100,000 nodes (7.3).
- **Picking is a scaling item.** The page-freezing hovers came from an old build. On golden, and
  with the fix for #3244, a hover costs 30-153 ms at 100,000 nodes and grows linearly; an ID buffer
  would make it constant (7.4).
- **An option to render at the device pixel ratio** is added as a small item, and 3.29.0 already
  ships it (7.7).
- **Labels were not measured**, so label sampling keeps its place on the evidence of section 3.6
  alone (7.6).
- **Layout borrowing stays low priority.** The GPU kernel was not the slow part anywhere in this
  measurement; the path from the kernel to the screen was.

### 8.7 After the row renderer (2026-11-15)

The row renderer (`design/rendering/row-renderer.md`) built most of section 7's recommendations behind
`renderPath: "batched"`: node batches drawn from a GPU row table, layout positions handed to the renderer
without a CPU loop, a column door for typed arrays, an ID-buffer pick, lazy `Node` and `Edge` objects, and a
render ceiling a consumer can raise to a million nodes. Its close-out measured the same harness again, with
cosmos.gl, both graphty-element paths and the starting build interleaved in one session, every counted run at
a one-minute load of 8 or lower. Full tables: `benchmarks/results/close-out/summary.md`.

Medians, 2D lean, ratio to cosmos.gl in brackets:

| Graph      | Figure      | cosmos.gl | batched           | objects (default) | starting build |
| ---------- | ----------- | --------- | ----------------- | ----------------- | -------------- |
| 10k + 100k | First frame | 0.15 s    | 0.41 s (2.7x)     | 1.70 s (11x)      | 2.25 s (15x)   |
| 10k + 100k | Still frame | 3.6 ms    | 7.75 ms (2.2x)    | 30.6 ms (8.5x)    | 29.8 ms (8.3x) |
| 100k + 1k  | First frame | 0.12 s    | 0.47 s (4.0x)     | 3.58 s (31x)      | -              |
| 100k + 1k  | Still frame | 1.5 ms    | 1.9 ms (1.3x)     | 60.4 ms (40x)     | -              |
| 100k + 1M  | First frame | 0.56 s    | 3.47 s (6.2x)     | 22.9 s (41x)      | 38.5 s (69x)   |
| 100k + 1M  | Still frame | 28.7 ms   | 73.3 ms (2.6x)    | 132 ms (4.6x)     | 133 ms (4.6x)  |
| 100k + 1M  | Hover       | 28.6 ms   | 1.75 ms (0.06x)   | 30.3 ms (1.1x)    | -              |
| 100k + 1M  | JS heap     | 161 MB    | 461 MB (2.9x)     | 2,473 MB (15x)    | 2,848 MB (18x) |
| 100k + 1M  | Layout frame | 6.7 ms   | 77.5 ms (12x)     | 1,674 ms (250x)   | -              |
| 1M + 10k   | First frame | 0.45 s    | 4.38 s (9.7x)     | refused           | refused        |
| 1M + 10k   | Still frame | 2.1 ms    | 4.8 ms (2.3x)     | refused           | refused        |
| 1M + 1M    | First frame | 0.92 s    | 9.97 s (11x)      | refused           | refused        |
| 1M + 1M    | Still frame | 29.3 ms   | 76.3 ms (2.6x)    | refused           | refused        |
| 1M + 1M    | Hover       | 59.7 ms   | 6.75 ms (0.11x)   | refused           | refused        |

At a million nodes the batched path runs with `limits` raised past the 100,000-node default ceiling. "-" is a
figure the starting build could not give (it predates the selection API the harness's hover uses) or a size
not run for it.

Judgments:

- **Section 7's ranking held.** Vertex pulling, positions without a CPU loop and the ID buffer took the
  100k + 1M first load from 69x to 6.2x cosmos.gl, the heap from 18x to 2.9x and hover from level (the objects path)
  to 16x faster. The default `"objects"` path still carries the old costs.
- **The million-edge frame is GPU fill.** 71.6 ms of the 73.3 ms still frame is GPU time, so it stays about
  2.6x cosmos.gl with the default antialiased lines. Only cheaper lines, which change the picture, move it.
- **The load stops at the session.** What remains of the first load is the session's history, the derivation
  pass, garbage collection and Babylon's first render, as `design/rendering/cosmos-gap.md` predicted. The
  column door, expected to be the fastest load, measured slower than record arrays (4.02 s against 3.47 s at
  100k + 1M) while holding less heap.
- **The layout frame ratio (12x at 100k + 1M) is not like for like.** graphty-element's layout frame, 77.5 ms,
  is about its still frame, the same fill. cosmos.gl's, 6.7 ms, is far below its own 28.7 ms still frame, so it
  does not draw the same work in each layout frame; why was not established. (8.8.2 answers it: on this card
  cosmos.gl's simulation collapses, and its points pile up against the edge of its space, mostly out of view.)

### 8.8 Layout quality, hover during the layout and ratio 2 (2026-11-24)

The numbers that lead this document. Raw rows and generated tables: `benchmarks/results/finish-1910-cosmos/`,
`finish-1910-batched/`, `finish-1910-objects/` (one per library or render path) and `finish-1910-quality/`, each with a
`results.jsonl` and a `summary.md` from `benchmarks/compare/summarize.mjs`. How to run them again:
`benchmarks/compare/RUNBOOK.md`.

#### 8.8.1 Method

- **The rendering and layout stages** are those of 8.2, on the batched and objects render paths and cosmos.gl, at
  10,000 + 100,000, 100,000 + 1,000,000 and 1,000,000 + 1,000,000. Three rounds, the order of the three rotating each
  round. The one-minute load average of the shared machine was 5.9-62 when a run began; each run held four reserved
  CPU cores and the GPU lock, so other work did not share its cores or its card. The first frame is the figure that
  load moves most (up to 1.5x in 8.7); each summary file gives every figure's range across its runs.
- **Hover while the layout runs** was broken in the harness until now: it picked ten targets before the first hover,
  the layout moved the nodes away, and the first hover that found no node waited three minutes and ended the stage.
  Each hover now picks its own target just before the pointer moves, and one that finds no node within 10 s is
  counted as a miss rather than a latency.
- **Ratio 2**: graphty-element runs with `pixel-ratio="device"` and cosmos.gl with `pixelRatio: 2`, so both draw a
  2,400 x 1,800 buffer, which section 8.3 could not compare. No layout in these runs.
- **Layout quality**: a planted partition graph from graph-samples (`plantedPartitionGraph`, seed 42): 100 equal
  communities, 80% of each node's edges inside its community, about 10,000 + 100,000, 100,000 + 990,000 (kept under
  the default limit of 1,000,000 drawn edges) and 1,000,000 + 2,000,000 edges. The layout starts from the same random
  positions for every library and runs while the page draws; its positions are copied at 1, 5, 15 and 30 s and after
  60 s, and scored after the run by `benchmarks/compare/quality.js`:
  - **stress**: the mean of (s x drawn distance / hop distance - 1)^2 over every node reached from 32 sampled sources,
    with the one scale s that minimizes it; 0 is a drawing whose distances are the hop distances. Lower is better.
  - **edge spread**: the standard deviation of the edge lengths over their mean. A random drawing scores about 0.48
    and a drawing that pulls each community together about 1.0, because a few edges between communities stay long;
    compare it only between drawings that both show the communities.
  - **neighborhood**: for 500 sampled nodes, the share of a node's k nearest drawn nodes that are its k graph
    neighbors. Higher is better.
  - **silhouette**: the mean silhouette of the sampled nodes against the planted communities. With 100 communities
    and the closest other community taken as the comparison, a random drawing scores below zero (-0.01 to -0.10 here),
    so read it against the start.
  - **purity**: the share of a sampled node's 10 nearest drawn nodes in its own community; chance is 0.01.
  Each run also draws its final positions, one dot per node colored by community, which is where the pictures below
  come from. graphty-element's default force layout (`ngraph`, on the GPU through webgpu-graph-algorithms) ran on the
  card, two runs per size and path, and one longer run of six minutes at 100,000 and 1,000,000 nodes.

#### 8.8.2 cosmos.gl's simulation collapses on this card

Facts:

- On the RTX 4070 SUPER under ANGLE on Vulkan, cosmos.gl's points leave the middle of its simulation space within
  the first steps and pile up against two of its edges. Stepped by hand with no frames drawn, a 10,000-point graph
  whose points start between x = 548 and 3,548 (of a 4,096 space) has every x between 23 and 59 after 10 steps. With
  repulsion set to 0, every point lands on the same position. The layout's purity never rises above about 0.04.
- It happens above 4,096 points and not below: 3,000 points stay in the middle and their communities separate (purity
  0.26 after 10 steps); 5,000 points collapse. 4,096 is where cosmos.gl switches its many-body force from exact pairs
  to the grid approximation (3.4).
- It happens with only `--use-angle=vulkan` and `--enable-features=Vulkan` on the command line, without the harness's
  other flags, and in every run at 10,000, 100,000 and 1,000,000 points.
- On SwiftShader, Chromium's software renderer, the same graphs, positions and steps work: 5,000 and 10,000 points
  separate their communities (purity 0.31-0.35), and 100,000 reach 0.41.

Judgments:

- The cause is in cosmos.gl's grid many-body path or in how this driver stack runs it; this comparison cannot tell
  which. It is not something the harness does: the same page works on SwiftShader.
- Every cosmos.gl layout figure measured on this card, here and in 8.3 and 8.7, times a collapsed simulation. That
  explains 8.7's open question of why cosmos.gl's frame while its layout runs (5.8 ms at 100,000 nodes) is far below
  its still frame (28.5 ms): the points are piled on the edge of the space, mostly outside the view. Its step costs
  may still be about right, since the passes run over every point whatever their positions, but they are not used.

![cosmos.gl's 10,000-point layout on the RTX 4070 SUPER after 60 s: the points are piled on two edges of its space](cosmos-gl/layout-10k-cosmos-rtx.png)

#### 8.8.3 Layout quality

Medians of two runs (one for the six-minute runs), scored at the time or step named. The start row is the same
random drawing for every library.

| Graph | Layout | At | Stress | Edge spread | Neighborhood | Silhouette | Purity |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 10k + 100k | random start | - | 0.221 | 0.476 | 0.002 | -0.103 | 0.008 |
| 10k + 100k | graphty-element batched | 1 s | 0.202 | 1.024 | 0.044 | -0.063 | 0.278 |
| 10k + 100k | graphty-element batched | 60 s | 0.201 | 1.032 | 0.047 | -0.060 | 0.292 |
| 10k + 100k | graphty-element objects | 5 s | 0.201 | 1.031 | 0.048 | -0.062 | 0.289 |
| 10k + 100k | graphty-element objects | 60 s | 0.201 | 1.032 | 0.047 | -0.060 | 0.292 |
| 10k + 100k | cosmos.gl, SwiftShader | 100 steps | 0.212 | 1.065 | 0.061 | -0.043 | 0.347 |
| 10k + 100k | cosmos.gl, SwiftShader | 5,000 steps (its end) | 0.192 | 1.020 | 0.041 | -0.080 | 0.273 |
| 10k + 100k | cosmos.gl, on the card | 60 s | 0.342 | 0.705 | 0.004 | -0.422 | 0.025 |
| 100k + 990k | random start | - | 0.209 | 0.476 | 0.000 | -0.038 | 0.011 |
| 100k + 990k | graphty-element batched | 60 s | 0.206 | 0.505 | 0.001 | -0.231 | 0.024 |
| 100k + 990k | graphty-element batched | 120 s | 0.195 | 1.102 | 0.006 | -0.046 | 0.353 |
| 100k + 990k | graphty-element batched | 360 s | 0.195 | 1.106 | 0.005 | -0.042 | 0.348 |
| 100k + 990k | graphty-element objects | 60 s | 0.205 | 0.492 | 0.001 | -0.186 | 0.015 |
| 100k + 990k | cosmos.gl, SwiftShader | 100 steps | 0.214 | 1.125 | 0.007 | 0.008 | 0.406 |
| 100k + 990k | cosmos.gl, SwiftShader | 1,000 steps | 0.198 | 1.143 | 0.007 | -0.016 | 0.386 |
| 100k + 990k | cosmos.gl, on the card | 60 s | 0.381 | 0.780 | 0.000 | -0.069 | 0.008 |
| 1M + 2M | random start | - | 0.196 | 0.476 | 0.000 | -0.011 | 0.011 |
| 1M + 2M | graphty-element batched | 60 s | 0.215 | 0.620 | 0.000 | -0.019 | 0.012 |
| 1M + 2M | graphty-element batched | 360 s | 0.182 | 0.655 | 0.000 | -0.134 | 0.068 |
| 1M + 2M | cosmos.gl, on the card | 60 s | 0.340 | 0.689 | 0.000 | -0.017 | 0.009 |

Facts:

- graphty-element's layout never reported itself settled within a run, at any size. It ran about 70,000 iterations in
  60 s at 10,000 nodes, 1,875 at 100,000 and about 2,300 at 1,000,000 (33,404 in the six-minute run).
- cosmos.gl's simulation ends by itself after 5,000 steps (its alpha decays to its floor). On SwiftShader a step took
  about 40-60 ms at 10,000 points and about 180-300 ms at 100,000, so its 100,000-point run was stopped at 1,000 steps
  and the 1,000,000-point graph was not run.
- The render path does not change the result: batched and objects reach the same scores at 10,000 nodes once each
  has started. Objects is slower to start (its first positions land after 1-5 s instead of under 1 s).

Judgments:

- At 10,000 nodes graphty-element and cosmos.gl's algorithm are equal on every measure; cosmos.gl's peaks early (step
  100) and loses a little as it cools.
- At 100,000 nodes graphty-element needs 60-120 s of wall time to do what cosmos.gl's algorithm does in 100 steps, and
  at 1,000,000 it is far from done after six minutes. On this card cosmos.gl's 100 steps would take well under a
  second if its step cost the same when the simulation works (3.9 ms at 100,000 points here, 3.8 ms in 8.3). This
  is the largest layout gap the comparison found; neither stress nor neighborhood separates the two at the end.

Pictures of the final positions (one dot per node, colored by community):

| 10,000 nodes | 100,000 nodes |
| --- | --- |
| ![graphty-element batched, 10k, after 60 s](cosmos-gl/layout-10k-graphty-element.png) graphty-element batched, 60 s | ![graphty-element batched, 100k, after 360 s](cosmos-gl/layout-100k-graphty-element-360s.png) graphty-element batched, 360 s |
| ![cosmos.gl on SwiftShader, 10k, 5,000 steps](cosmos-gl/layout-10k-cosmos-swiftshader.png) cosmos.gl on SwiftShader, 5,000 steps | ![cosmos.gl on SwiftShader, 100k, 1,000 steps](cosmos-gl/layout-100k-cosmos-swiftshader.png) cosmos.gl on SwiftShader, 1,000 steps |

![graphty-element batched, 1,000,000 nodes, after 60 s](cosmos-gl/layout-1m-graphty-element-60s.png)

graphty-element batched, 1,000,000 nodes and 2,000,000 edges, after 60 s.

#### 8.8.3.1 Why each iteration gains less (2026-11-28, issue #10577)

Counted in iterations, not seconds, with `webgpu-graph-algorithms/benchmarks/layout-progress.ts`: the planted
partition graph and random start of 8.8.1, graphty-element's force constants (`gravity` -12, `springCoefficient`
0.8, which the element always passes), purity after every 100 iterations. Run on lavapipe (Mesa's software Vulkan);
an iteration does the same work on any adapter, so the counts hold on the card.

The two force models, from the code (cosmos.gl 3.5.1's shaders; `fa2-integrate.wgsl.ts` APPLY 2, ngraph's
integrator):

| | graphty-element (ngraph's model on the GPU) | cosmos.gl |
| --- | --- | --- |
| Step | velocity += (timeStep / mass) x (force - drag x velocity); speed clamped at 1; move timeStep x velocity | velocity is the sum of the forces' displacements, times friction 0.85; no speed clamp (the near field alone is capped at 2 grid cells) |
| Cooling | none: timeStep stays 0.5 | alpha decays from 1 to 0.001 over 5,000 steps and scales every force |
| Repulsion | Coulomb, 12 / d^2, exact up to 32,768 nodes, grid above | 1 / d, exact up to 4,096 points, grid pyramid with a sampled near field above |
| Gravity | none | a pull to the center of 0.025 x alpha x distance |
| Edge | Hooke, 0.8 x (d - 10) per edge, summed over the degree | a share (d - L) / d of the stretch, times sqrt(1 / smaller degree) and the degree share of the end |

Facts:

- With the element's constants every node moves at the speed clamp from the first iteration on: the mean
  displacement is timeStep x 1.000 at 10,000 nodes and 0.5000 of 0.5 at 100,000, for every iteration measured.
  Each iteration therefore moves every node exactly 0.5 units, a twentieth of the spring length, however far it is
  from where its edges pull it. cosmos.gl's step is proportional to the stretch and the forces, so its first steps
  move a node most of the way.
- 10,000 nodes: purity 0.083 after 600 iterations at timeStep 0.5; at timeStep 2 it is 0.215 after 300 and 0.263
  after 400, which is what the bench reached after 1 s.
- 100,000 nodes: purity 0.010 after 800 iterations at timeStep 0.5 (chance is 0.01; the bench's 0.02 after 1,875
  iterations agrees); at timeStep 5 it is 0.116 after 300, 0.297 after 400 and 0.329 after 500, against cosmos.gl's
  0.41 after 100 steps.
- Starting from a square a quarter as wide changes little (10,000 nodes, timeStep 0.5: 0.113 instead of 0.083 after
  600 iterations): the layout spreads to its own size first, so the distance to cover is the layout's, which grows
  with n.
- At the clamp the layout never slows down: the mean displacement stays at timeStep after the communities have
  formed, which is why it never reported itself settled in 8.8.3.

Judgments:

- The per-iteration gap is the speed clamp with a fixed step, not the repulsion approximation or the start: the
  distance to cover grows with the graph and each iteration covers a fixed 0.5 units of it. Progress per iteration
  scales with `timeStep`, the step length the element already publishes on both drivers.
- At the batched path's 96-131 iterations a second (issue #10057), timeStep 5 would show the communities of the
  100,000-node graph in about 3-4 s. The default stays ngraph's 0.5: a larger step is the choice of a consumer
  drawing large graphs, and the default is the mechanism's own. A cooling schedule like cosmos.gl's alpha is what
  lets a large step also come to rest: `coolingIterations` (below).

#### 8.8.3.2 The `coolingIterations` option (2026-11-29, issue #10577)

`coolingIterations` N, on `spring-electrical` and on `ngraph` (both drivers of the default force layout), cools the
step as cosmos.gl's alpha does: timeStep x 0.001^(i / N) at iteration i, then timeStep / 1,000. A reheat (a drag, an
unpin, setParams) resumes the accelerated driver 70% of the way through, as Fruchterman-Reingold's temperature does;
the processor driver cools again from the start at every restart. The default is null, no cooling, so nothing
changes for a consumer who does not set it.

Facts, counted in iterations with `layout-progress.ts --cooling-iterations` on lavapipe (10,000 nodes, the planted
partition graph of 8.8.1, gravity -12, springCoefficient 0.8, timeStep 5):

| Cooling | purity after 250 | after 500 | after 1,500 | clampShare after 1,500 | settled |
| --- | --- | --- | --- | --- | --- |
| none | 0.248 | 0.257 | 0.266 | 1.000 | no |
| 2,000 iterations | 0.271 | 0.282 | 0.279 | 0.003 | at 1,500 |
| 500 iterations | 0.028 after 100, 0.061 after 200 | 0.077 | -- | 0.001 | at 500 |

- ngraph on the processor, Les Miserables in 2D at timeStep 5, seed 1: 544 steps to rest without cooling, 67 with
  `coolingIterations` 200 (`test/layout/ngraph-settle-budget.test.ts`).

Judgments:

- A long schedule (2,000 iterations, about 15-20 s on the batched path's 96-131 iterations a second) keeps the
  separation of the hot step and then comes to rest; a short one (500) freezes the drawing before the communities
  form. The schedule has to be longer than the separation, which is why the option is a count the consumer sets
  and not a fixed rule.
- The 100,000-node graph is too slow for lavapipe; it was measured on the RTX 4070 SUPER below.

Facts, 100,000 nodes (2026-12-01, RTX 4070 SUPER, `benchmarks/compare/matrix.sh quality-lean-m`, renderPath batched,
WebGL renderer with the layout on its own WebGPU device, one run each, seed 7, options through
`BENCH_LAYOUT_OPTIONS`, 60 s cap; purity at each mark, chance 0.01):

| Options | after 1 s | 5 s | 15 s | 30 s | 60 s | iterations in the run | settled |
| --- | --- | --- | --- | --- | --- | --- | --- |
| default | 0.009 | 0.016 | 0.333 | 0.345 | 0.348 | 46,032 in 60 s (767 a second) | no |
| timeStep 5 | 0.009 | 0.338 | 0.339 | 0.345 | 0.339 | 44,480 in 60 s (741 a second) | no |
| timeStep 5, coolingIterations 2,000 | 0.009 | -- | -- | -- | 0.185 at 4.6 s | 1,776 in 4.6 s | at 4.6 s |

- cosmos.gl's algorithm on the same graph: 0.41 after 100 steps, 0.39 after 1,000 (stepped on SwiftShader, table
  above). Per step graphty-element is still far behind: the default needs a few thousand iterations (5 to 15 s at
  about 770 a second) where cosmos.gl needs 100. Per second the gap the issue reported is gone: purity 0.33 within
  15 s by default and 0.34 within 5 s at timeStep 5, against 0.02 after 60 s when the issue was filed (the batching of
  #10109 and the edge draw of #10057). The level it reaches, 0.34-0.35, stays below cosmos.gl's 0.39-0.41.
- `coolingIterations` 2,000 does not close the gap at 100,000 nodes: the step cools below the settle threshold after
  1,776 iterations, before the communities form, and the layout stops at purity 0.185. The schedule has to outlast the
  separation, which at 100,000 nodes and timeStep 5 takes more than 2,000 iterations; a longer count was not measured.
- The frame bench (`force-100k-frame.bench.test.ts`, WebGPU renderer sharing the layout's device): 0.57 ms an
  iteration on the device, 89 iterations a second, a frame 161 ms, the device's queue draining 195 ms after a draw.
  Sharing the device with the renderer runs about a ninth as many iterations a second as the WebGL row above. Its
  teardown printed two unhandled `GpuContext "BabylonWebGPUDevice0" is disposed` rejections after the test passed.

#### 8.8.4 Hover while the layout runs

Facts (medians of each run's hits, then the median across three runs):

| Graph | batched | objects | hovers that found no node (batched, objects) |
| --- | --- | --- | --- |
| 10k + 100k | 2.5 ms | 2.6 ms | 4 and 4 of 10 |
| 100k + 1M | 5.6 ms | 22.8 ms | 6 and 4 of 10 |
| 1M + 1M | 53.2 ms | - | 8 of 10 |

- A still hover on batched takes 1.2, 1.7 and 8.0 ms at the three sizes; while the layout runs a hover waits for the
  frame in progress, and a frame then takes 24, 80 and 86 ms.
- A miss means the node had moved before the pointer arrived. At 1,000,000 nodes a node is under a pixel wide, so most
  hovers miss.

#### 8.8.5 Ratio 2

Facts:

- Both libraries drew a 2,400 x 1,800 buffer in every run (the harness records the canvas size).
- Going from ratio 1 to ratio 2, four times the pixels, multiplied the still frame by 1.9-2.1 for cosmos.gl, 2.3-2.4
  for batched and 1.8-1.9 for objects. Memory did not change.
- cosmos.gl's hover equals its frame time at both ratios (29 ms, then 61 ms at 100,000 nodes), since it detects the
  hover while drawing its next frame; batched's hover stays under 5 ms.

Judgment: at a million edges both libraries are bound by filling pixels, and batched pays a little more per pixel
than cosmos.gl, so its ratio to cosmos.gl grows from 2.6x to 2.9x at ratio 2. Cheaper lines are the only lever on it,
as 8.7 found.

---

## 9. Open questions and stale statements in graphty

Facts:

- `graphty-element/docs/decisions/G6.md`, lines 134-140, records no moving-frame number at 100k
  nodes and 1M edges with the GPU layout attached, and the share of time spent on readback as not
  measured. Section 8 now measures both: a frame takes 1.6-2.3 s while the layout runs, and the
  readback and publish take about 370 ms of each 394 ms step.
- `graphty-element/src/acceleration/types.ts`, lines 442-444, still cites a 50k / 100k ceiling.
- The documentation of `largeGraphThreshold` (`graphty-element/src/session/limits.ts`, line 98)
  promises "less visual detail" above 10k nodes, but no code does that.
