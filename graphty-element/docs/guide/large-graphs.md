# Large Graphs

By default graphty-element draws every node and edge as an object of its own. That is the most
flexible way to draw, and it is slow and heavy past a few tens of thousands of nodes. The
**batched render path** draws every node that shares a look in one draw call, and reads plain
edge lines straight from a table on the graphics card, so a graph of 100,000 nodes and 1,000,000
edges loads and moves far faster and uses far less memory. The picture stays the same.

## Turning it on

Set `render-path="batched"` as an attribute, or `renderPath = "batched"` as a property:

```html
<graphty-element render-path="batched" view-mode="2d" layout="random"></graphty-element>
<script type="module">
    import "@graphty/graphty-element";
    const graph = document.querySelector("graphty-element");
    await graph.session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
    await graph.session.data.addEdges([
        { src: "a", dst: "b" },
        { src: "b", dst: "c" },
    ]);
    console.log(graph.rowCounts); // { batchedNodes: 3, objectNodes: 0, pulledEdges: 2, objectEdges: 0 }
</script>
```

The path can be changed at any time; `"objects"` is the default. Everything else -- styles,
selection, hover, dragging, layouts, algorithms, events, undo -- works the same on both paths.

One thing differs while a layout runs on the GPU: the batched path skips the frames between two
landings of the layout's batches, even with `render-on-demand` off, because such a frame shows the
same positions again and takes GPU time from the layout. A camera move, hover or restyle still draws
at once, and a settled graph is drawn every frame unless `render-on-demand` is on. A property your own
code sets on something already in the Babylon.js scene (through `graph.scene`) is drawn at the
layout's next landing; use `"objects"` if it must show at once.

## Switching by graph size

If you do not know how large the graph will be, let the element choose. `batched-above-nodes`
moves it to the batched path once the graph holds more nodes than you give, and
`at-rest-above-edges` smooths only the frame the view rests on (`antialias` `"at-rest"`) while it
holds more edges than you give:

```html
<graphty-element batched-above-nodes="10000" at-rest-above-edges="100000"></graphty-element>
<script type="module">
    import "@graphty/graphty-element";
    const graph = document.querySelector("graphty-element");
    const nodes = Array.from({ length: 20_000 }, (_, id) => ({ id }));
    await graph.session.data.addNodes(nodes.slice(0, 10_000));
    console.log(graph.renderPath); // "objects": not past 10,000 yet
    await graph.session.data.addNodes(nodes.slice(10_000));
    console.log(graph.renderPath); // "batched"
</script>
```

The switch to batched happens before the nodes that cross the threshold are stored, whether they
arrive in one call or many, and it is one way: a graph that shrinks again stays batched, which
draws the same picture. The antialias switch follows the edge count both ways, and only when
`antialias` is `true` (the default). Neither is set by default, so nothing switches unless you ask.
As properties they are `batchedAboveNodes` and `atRestAboveEdges`.

## What it covers

`rowCounts` tells you how each node and edge is being drawn: `batchedNodes` and `pulledEdges`
are on the fast path, `objectNodes` and `objectEdges` are drawn as objects of their own.

A **node** is drawn in a batch when its style sets only its shape (type, size, detail, z order),
its color, opacity, gradient or picture, its wireframe, flat or unlit effect, whether it is
visible, and its label or tooltip. A node with anything else, such as a border, an outline or a
3D model, is drawn as an object, and the rest of the graph stays batched.

An **edge** is read from the card's table when it is a plain solid line between two node centers:
straight in 2D, straight or curved in 3D, with no arrowhead, dash, label or band, and, if it is
animated, straight and opaque. Any other edge is drawn as an object. An edge that ends at a group's
outline, or at a 2D node drawn behind the edges, is drawn as an object too.

So for the most speed on a big graph, keep the styles of most nodes and edges plain, and give the
extra looks (borders, arrowheads, dashes, edge labels) to the few rows that need them.

## Loading more than 100,000 nodes

A load past 100,000 nodes or 1,000,000 edges is refused with `E_TOO_LARGE`. On the batched path
you can raise either number with `limits` (experimental). Set it before you load:

```js
const graph = document.querySelector("graphty-element");
graph.renderPath = "batched";
graph.limits = { renderCeiling: 1_000_000, edgesDrawn: 2_000_000 };
console.log(graph.session.capabilities.limits.renderCeiling); // 1000000
```

On `"objects"` the `limits` are ignored and the element fires `limits-warning` with the code
`W_LIMITS_IGNORED`. See [Renderer](./renderer.md#loading-past-the-size-caps) for the caps on
how many object rows a batched graph may hold.

## Less detail past a triangle budget

Round node shapes are drawn at full detail until the nodes would draw more than
`limits.fullDetailTriangleBudget` triangles (1,000,000 by default), each node counted as the
default shape's 320 -- so past 3,125 nodes. Past the budget a node whose style layers set no
`node.meshDetail` is drawn as if they set `"low"` (a 20-triangle icosphere), and it goes back to
full detail when the graph shrinks under the budget. The default was measured: 30 frames a second
held to about 8 million node triangles on an RTX 4070 SUPER and to about 130,000 in software
rendering, and the default leaves room for a GPU ten times slower than that card.

On a fast GPU, raise the budget (honored on both render paths):

```js
graph.limits = { fullDetailTriangleBudget: 8_000_000 };
```

Or choose the detail yourself in a layer, which wins at any size:

```js
await graph.session.styles.add({
    name: "Full detail",
    target: "node",
    selector: { match: "everything" },
    set: { "node.meshDetail": "full" },
});
```

Past `DEFAULT_LIMITS.largeGraphThreshold` nodes (10,000), `session.recommendLayout()` suggests a
random layout rather than a force simulation.

## Loading the fastest way

If your graph is already arrays (edge endpoints as row numbers), hand them over with
`session.data.importColumns` instead of building one record per node and edge. It makes the same
graph as `addNodes` and `addEdges`, in a fraction of the time:

```js
await graph.session.data.importColumns({
    sources: new Uint32Array([0, 1, 2]),
    targets: new Uint32Array([1, 2, 0]),
    nodeCount: 3,
});
```

## Faster frames with many edges

With a million edges, most of each frame is smoothing the lines. `antialias="false"` turns
smoothing off, for harder edges and faster frames. `antialias="shader"` costs about as little and
keeps plain straight lines smooth, though nodes stay hard-edged; see
[Renderer](./renderer.md#smoothing-antialias).

```html
<graphty-element render-path="batched" antialias="false"></graphty-element>
```
