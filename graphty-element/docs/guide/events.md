# Events

Guide to subscribing to graph events.

## Overview

Graphty uses an event-driven architecture. Subscribe to events for user interactions, data changes, and state updates.

## Available Events

| Event                                                          | Trigger                                                                                                                                                                                                                                                             | Event Data                                                       |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `graph-settled`                                                | Layout finished                                                                                                                                                                                                                                                     | `{ settled: boolean }`                                           |
| `graph-frame-stable`                                           | The picture is final: layout converged, camera framed, frame drawn                                                                                                                                                                                                  | `{ frames }`                                                     |
| `graph-first-frame`                                            | The first frame showing the nodes is drawn (the layout may still move them)                                                                                                                                                                                         | `{ frames }`                                                     |
| `zoom-to-fit-complete`                                         | Auto-framing moved the camera around the whole graph                                                                                                                                                                                                                | `{ boundingBoxMin, boundingBoxMax }`                             |
| `data-loaded`                                                  | Initial data loaded                                                                                                                                                                                                                                                 | `{ details: { report, ... }, cause? }`                           |
| `data-added`                                                   | Incremental data added                                                                                                                                                                                                                                              | `{ dataType, count, cause? }`                                    |
| `selection-changed`                                            | Node selected/deselected                                                                                                                                                                                                                                            | `{ node, previousNode }`                                         |
| `camera-state-changed`                                         | Camera moved                                                                                                                                                                                                                                                        | `{ state }`                                                      |
| `canvas-resized`                                               | The canvas's drawing size changed (the element resized, or the browser zoom or screen density changed); read `getCanvasSize()` again                                                                                                                                | `{ width, height }` (device pixels)                              |
| `style-changed`                                                | Styles updated                                                                                                                                                                                                                                                      | `{ reason, layers, painted, unresolvedPaths, warnings }`         |
| `node-click`                                                   | User clicked node                                                                                                                                                                                                                                                   | `{ node, data, event }`                                          |
| `node-hover`                                                   | Mouse entered node                                                                                                                                                                                                                                                  | `{ node, data }`                                                 |
| `node-drag-start`                                              | Started dragging node                                                                                                                                                                                                                                               | `{ node, position, pinned }`                                     |
| `node-drag-end`                                                | Finished dragging node                                                                                                                                                                                                                                              | `{ node, position, pinned }`                                     |
| `elements-removed`                                             | Nodes and their edges removed                                                                                                                                                                                                                                       | `{ nodes, edges, cause? }`                                       |
| `data-cleared`                                                 | All data cleared (`clearData()`, a replacing load, or undo back to an empty graph)                                                                                                                                                                                  | none                                                             |
| `data-loading-progress`                                        | A chunk of a load arrived                                                                                                                                                                                                                                           | `{ nodeRecordsLoaded, edgeRecordsLoaded, chunksProcessed, ... }` |
| `data-loading-complete`                                        | A load finished                                                                                                                                                                                                                                                     | `{ nodesLoaded, edgesLoaded, report, loadId, ... }`              |
| `data-loading-error`                                           | A load failed                                                                                                                                                                                                                                                       | `{ error, format, loadId, ... }`                                 |
| `layout-progress`                                              | A layout reported how far its arrangement has got                                                                                                                                                                                                                   | `{ layoutType, fraction, message? }`                             |
| `graph-started`                                                | The render loop started                                                                                                                                                                                                                                             | `{ timestamp }`                                                  |
| `layout-changed`                                               | A new layout is now running                                                                                                                                                                                                                                         | `{ layoutType, options }`                                        |
| `layout-updated`                                               | The running layout moved the nodes after nodes were added                                                                                                                                                                                                           | `{ nodeCount }`                                                  |
| `layout-warning`                                               | A layout could not place every node (`W_NO_POSITION`) or ignored options (`W_UNKNOWN_OPTION`), a 2D view replaced `dim` (`W_DIMENSION_OVERRIDDEN`), or an edge weight's meaning was assumed or unreadable (`W_WEIGHT_MEANING_ASSUMED`, `W_WEIGHT_MEANING_MISMATCH`) | `{ layoutType, code, params }`                                   |
| `operation-canceled`                                           | A queued operation was aborted: the whole queue was cleared (`queue-cleared`) or this one operation was canceled (`canceled`)                                                                                                                                       | `{ id, code }`                                                   |
| `stats-update`                                                 | Every 60 graph updates, with the performance counters                                                                                                                                                                                                               | `{ totalUpdates, stats }`                                        |
| `input-enabled-changed`                                        | `setInputEnabled()` switched canvas input on or off                                                                                                                                                                                                                 | `{ enabled }`                                                    |
| `xr-session-started`                                           | A VR or AR session started                                                                                                                                                                                                                                          | `{ mode, requestedReferenceSpace, referenceSpace }`              |
| `xr-session-ended`                                             | A VR or AR session ended, left by the element or ended by the headset                                                                                                                                                                                               | `{ mode, cause }`                                                |
| `xr-menu-select`                                               | The reader pressed an item of the in-headset menu (`xr.menu`)                                                                                                                                                                                                       | `{ id }`                                                         |
| `input:pointer-down`, `input:pointer-move`, `input:pointer-up` | A pointer pressed, moved or released on the canvas                                                                                                                                                                                                                  | `{ x, y }` (the DOM event's `clientX`, `clientY`)                |
| `input:wheel`                                                  | The wheel turned over the canvas                                                                                                                                                                                                                                    | `{ deltaX, deltaY, deltaZ, deltaMode }`                          |
| `input:touch-start`, `input:touch-move`                        | Touches started or moved on the canvas                                                                                                                                                                                                                              | `{ array: [{ x, y }, ...] }`                                     |
| `input:touch-end`                                              | Touches ended on the canvas                                                                                                                                                                                                                                         | `{ array: [{ value: touchId }, ...] }`                           |
| `input:key-down`, `input:key-up`                               | A key pressed or released on the canvas                                                                                                                                                                                                                             | `{ key, code, ctrlKey, shiftKey, altKey, metaKey }`              |
| `input:undo`, `input:redo`, `input:select-all`                 | Ctrl or Cmd with Z, Shift+Z or Y, or A on the canvas                                                                                                                                                                                                                | none                                                             |
| `render-initialized`                                           | The renderer is ready                                                                                                                                                                                                                                               | `{ engine, scene }`                                              |
| `manager-initialized`                                          | One of the element's managers finished starting                                                                                                                                                                                                                     | `{ managerName, elapsedTime }`                                   |
| `lifecycle-initialized`                                        | Every manager finished starting                                                                                                                                                                                                                                     | `{ totalTime, managerCount }`                                    |
| `error`                                                        | Error occurred                                                                                                                                                                                                                                                      | `{ error, context }`                                             |

`cause` on the three data events is set when undo, redo, a restore or a rolled-back change added
or removed the rows: `"undo"`, `"redo"`, `"restore"` or `"rollback"`. A listener that starts work
when data arrives should skip those, or it starts the work again on every undo. See
[Undo and History](./undo#following-changes).

`code` on `operation-canceled` says why the operation stopped: `"queue-cleared"` or
`"canceled"`. Write the words you show from it.

### The two load events count different things, and say so in their field names

`data-loading-progress` counts RECORDS: how many node and edge records the source has handed over
so far. Mid-load is the wrong moment to ask how many edges the graph holds, because a record that
repeats a pair may still be merged away and a record whose endpoints do not resolve may still be
rejected.

`data-loading-complete` counts what the graph HOLDS. Its `nodesLoaded` and `edgesLoaded` are the
same numbers `session.status.counts` answers with, which means they can legitimately differ from
the record counts in both directions: an edge naming a node the file never declared creates that
node, and a repeated edge under a merging policy becomes no edge of its own.

Both sets of numbers reach you on the finished load, through `event.report`:

```typescript
graph.on("data-loading-complete", ({ nodesLoaded, edgesLoaded, report }) => {
    console.log(`${nodesLoaded} nodes and ${edgesLoaded} edges are in the graph`);
    console.log(`from ${report.counts.nodeRecords} node and ${report.counts.edgeRecords} edge records`);
    console.log(`endpoints read as ${report.endpoints.source}/${report.endpoints.target}`);
});
```

The same report is available afterwards, without keeping the event, as
`element.session.data.lastImport()`.

`data-loading-complete` and `data-loaded` are heard once the load is in the graph for good: its
step is in the history, its nodes are placed and painted, and a replacing load or `clearData` can
no longer withdraw it. A load that is withdrawn before then emits neither, and its promise rejects
with `E_SUPERSEDED`.

### Every load has an id

`addDataFromSource`, `loadFromFile` and `loadFromUrl` resolve to `{ loadId }`, and every event
about that load -- `data-loading-progress`, `data-loading-complete`, `data-loading-error` and
`data-loaded` (in `details.loadId`) -- carries the same `loadId`. A load started by assigning the
`dataSource` / `dataSourceConfig` pair has an id too, on its events. When two loads overlap, the id
says which one a report is about.

### `source:loaded` or `data-loaded`

Use the session's `source:loaded` (`graphty-source-loaded` on the element) to react to a load you
or the reader asked for, and `data-loaded` to react to the graph's data changing for any reason.
`data-loaded` also fires when undo, redo or a restore brings data back; `source:loaded` never does,
and neither does opening a project. See [graphty-source-loaded](#graphty-source-loaded).

## JavaScript API

Subscribe using the `on()` method on the Graph instance:

```typescript
const graph = element.graph;

// Layout complete
graph.on("graph-settled", () => {
    console.log("Layout complete!");
    graph.zoomToFit();
});

// Node clicked
graph.on("node-click", ({ node }) => {
    console.log("Clicked:", node.id);
    graph.selectNode(node.id);
});

// Node hover
graph.on("node-hover", ({ node }) => {
    console.log("Hovering:", node.id);
});

// Node drag events
graph.on("node-drag-start", ({ node, position }) => {
    console.log("Started dragging:", node.id, "at", position);
});

graph.on("node-drag-end", ({ node, position }) => {
    console.log("Finished dragging:", node.id, "at", position);
});

// Selection changed
graph.on("selection-changed", ({ node, previousNode }) => {
    if (node) {
        console.log("Selected:", node.id);
    } else {
        console.log("Deselected");
    }
});

// Data loaded
graph.on("data-loaded", ({ nodeCount, edgeCount }) => {
    console.log(`Loaded ${nodeCount} nodes, ${edgeCount} edges`);
});

// Error handling
graph.on("error", ({ error, context }) => {
    console.error("Graph error:", error, "in", context);
});
```

## DOM Events

Listen via standard `addEventListener` on the Web Component. These events bubble and are composed,
except `error`, which fires only on the element itself so that `window.onerror` and error reporters
never mistake it for an uncaught exception:

```javascript
const element = document.querySelector("graphty-element");

element.addEventListener("graph-settled", (e) => {
    console.log("Settled!", e.detail);
});

element.addEventListener("data-loading-complete", (e) => {
    console.log(`${e.detail.nodesLoaded} nodes, ${e.detail.edgesLoaded} edges`);
});
```

### Node events are prefixed on the DOM, and carry ids rather than objects

The four pointer events on a node reach the DOM under a `graphty-` prefix:
`graphty-node-click`, `graphty-node-hover`, `graphty-node-drag-start` and
`graphty-node-drag-end`.

Their detail is not the internal event. The internal one carries a live node object holding a
Babylon mesh, a material and a scene, which cannot be structure-cloned and which the renderer may
dispose while a listener still holds it. So the DOM detail carries the node's id and the plain
values that go with it, and you look the record up if you want it:

```javascript
element.addEventListener("graphty-node-click", (e) => {
    const { nodeId, data, button, modifiers } = e.detail;
    console.log("Clicked node:", nodeId, data);
});

element.addEventListener("graphty-node-drag-end", (e) => {
    const { nodeId, position, pinned } = e.detail;
    // `pinned` is the pin AFTER the drop, so with the default `pinOnDrag` it is true here.
    console.log(nodeId, "dropped at", position, pinned ? "and pinned" : "and left free");
});
```

When the pointer arrives on an edge, `graphty-edge-hover` carries the edge's id, and its tooltip's
words when a style layer gave it one (`edge.tooltip`):

```javascript
element.addEventListener("graphty-edge-hover", (e) => {
    const { edgeId, tooltip } = e.detail;
    console.log("Over edge:", edgeId, tooltip ?? "(no tooltip)");
});
```

A click on an edge selects it, then `graphty-edge-click` carries the edge's id, its two ends, the
pointer button and the modifier keys. Read the rest of the edge's data from the session:

```javascript
element.addEventListener("graphty-edge-click", (e) => {
    const { edgeId, source, target, button, modifiers } = e.detail;
    console.log("Clicked edge:", edgeId, source, "->", target, button, modifiers.shift);
    console.log("Its data:", element.session.data.edge(edgeId));
});
```

Everything else the element emits reaches the DOM under its own unprefixed name, with the internal
event as the detail:

```javascript
element.addEventListener("selection-changed", (e) => {
    const { currentNodeId, previousNodeId } = e.detail;
    console.log("Selection:", currentNodeId, "Previous:", previousNodeId);
});
```

In TypeScript these are typed by the element's own `addEventListener` and `removeEventListener`,
not on the global `HTMLElementEventMap`, because the names carry no prefix. On a variable typed as
the element (`document.querySelector("graphty-element")` gives you one), `e.detail` is typed with
no cast; `GraphtyForwardedEventMap` lists the names and their events. A listener added on the
document, or on an element typed only as `HTMLElement`, gets a plain `Event`.

### Three more the element mirrors on its own account

In TypeScript every `graphty-*` event's `detail` is typed: `addEventListener("graphty-run-change", (e) => e.detail.run)`
compiles without a cast. The names and their details are listed in `GraphtyElementEventMap`.

Beside the node events, `<graphty-element>` publishes three facts about itself. All three carry
ids, counts and words -- never a node, an edge or a layer -- for the same reason the node events
do: a `CustomEvent` detail crosses to listeners that may structure-clone it or post it to a
worker, and a live render object either throws on the way out or hands a listener something the
renderer is about to dispose.

```javascript
// A run started, made progress, or finished. This is what a progress bar hangs off.
element.addEventListener("graphty-run-change", (e) => {
    const { run, phase } = e.detail; // phase: "queued" | "start" | "progress" | "end" | "removed" | "restored"
    console.log(run.id, phase, run.status); // how far it got arrives as graphty-progress-change
});

// Elements joined or left the selection. Only a real movement arrives -- selecting what is
// already selected publishes nothing.
element.addEventListener("graphty-selection-change", (e) => {
    const { added, removed, nodes, edges } = e.detail;
    // `added` and `removed` are the ids that moved; `nodes` and `edges` are how many the
    // selection holds NOW.
    console.log(`${nodes} nodes and ${edges} edges selected`, added, removed);
    // A reader's change on the canvas says how it was made: `cause` is "user" and `via` is
    // "click" (a node, an edge or empty canvas), "box" (a Shift-drag region) or "keys" (Escape
    // through attachKeymap). An API call has no `via`, even one made with { cause: "user" }.
    const { cause, via } = e.detail;
    if (cause === "user" && via !== undefined) console.log("the reader selected by", via);
});

// A filter, the time window or the context flag changed what is showing. Every producer arrives
// here, because a status bar has to update for all three.
element.addEventListener("graphty-visibility-change", (e) => {
    const { visible, total, filterKind } = e.detail;
    console.log(`showing ${visible.nodes} of ${total.nodes} nodes`, `(${filterKind})`);
});
```

### graphty-progress-change

A load or an algorithm run moved on, or stopped. The detail is `{ task, run?, phase, completed,
total, fraction }`: `task` is `"load"` or `"run"`, `phase` is `"progress"` or, once at the end,
`"end"`, and `fraction` is null when the total is not known.

```javascript
element.addEventListener("graphty-progress-change", (e) => {
    const { task, phase, fraction } = e.detail;
    bar.hidden = phase === "end";
    bar.value = fraction ?? 0;
});
```

On the session the same report is `progress:changed`, which a session with no view publishes
too. See [Columns, Runs and Progress](./vocabulary#progress).

On a large graph (50,000 nodes and edges together, or more) two more tasks are reported, because
they can keep the page busy for a second or longer: `"dimension"`, a switch between 2D and 3D,
and `"layout"`, a change of layout that places every node again. Each sends one change when it
starts and one `phase: "end"` change, with its `outcome`, once the first frame showing the result
is drawn; neither knows how far along it is, so `fraction` stays null. The element lets the page
draw one frame after the first change and before the work, so an indicator you show on that change
is on screen while the work runs, even when the work keeps the main thread until it ends. Script
cannot run during that work, so to show the indicator only for work that lasts, delay it with CSS
(an animation delay on its opacity), not a timer.

```javascript
element.addEventListener("graphty-progress-change", (e) => {
    const { task, phase } = e.detail;
    if (task === "dimension" || task === "layout") {
        busy.hidden = phase === "end"; // busy's CSS fades it in after 0.5 s
    }
});
```

### graphty-label-change

How many node labels the element draws, and why the rest are not, changed. The detail is
`{ labeled, nodeHidden, hiddenByOverlap }` (the exported type `NodeLabelCounts`), the same
as `element.nodeLabelCounts`. It bubbles and is composed. It fires once the view has stopped
changing, never during a camera gesture or while a layout is moving nodes, and not when a label's
text changes without changing a count.

```javascript
element.addEventListener("graphty-label-change", (e) => {
    const { labeled, nodeHidden, hiddenByOverlap } = e.detail;
    const drawn = labeled - nodeHidden - hiddenByOverlap;
    status.textContent = `${drawn} labels drawn, ${hiddenByOverlap} hidden`;
});
```

See [Labels](./labels).

### graphty-history-change

The undo history changed: a step was recorded, merged, undone or redone, or pending work started
or finished. The detail (the exported type `GraphtyHistoryChangeDetail`) is plain values, enough
for an Undo and a Redo button:

```javascript
element.addEventListener("graphty-history-change", (e) => {
    const { reason, version, position, steps, canUndo, canRedo } = e.detail;
    undoButton.disabled = !canUndo;
    redoButton.disabled = !canRedo;
});
```

On the session the same change is `history:changed`. The session also publishes
`project:changed` with `{ slices, cause }` whenever anything a project saves changes, whatever
changed it, and `style:changed`, `visibility:changed` and `run:changed` carry a `cause` of
`"command"`, `"undo"`, `"redo"`, `"restore"` or `"rollback"`. See
[Undo and History](./undo#following-changes).

### graphty-project-status

The project's name, or whether it has unsaved changes, changed. The detail is `{ name, dirty }`,
the same as `session.project.name` and `session.project.dirty`:

```javascript
element.addEventListener("graphty-project-status", (e) => {
    const { name, dirty } = e.detail;
    saveButton.disabled = !dirty;
});
```

On the session the same change is `project:status`. See [Project Files](./project-file).

### graphty-source-loaded

A load you or the reader asked for added a source to the graph, or replaced one in place: one
event per source, once the load is in. The detail says which source it was and where it came
from, never what it holds: no file name, URL or parameters.

| Field       | What it is                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------- |
| `source`    | The source's key in `session.data.sources()`                                                        |
| `kind`      | `"file"`, `"url"`, `"server"`, `"sample"` or `"join"`, the same kind `sources()` lists              |
| `format`    | For a file or a URL: the format read, such as `"graphml"`                                           |
| `sourceId`  | For a network source: its id                                                                        |
| `mode`      | `"replace"` or `"merge"`                                                                            |
| `sample`    | For a catalog sample: `{ datasetId }`, `{ generatorId }` or, for a network example, `{ exampleId }` |
| `callerKey` | The `callerKey` you passed to the load, unchanged                                                   |
| `replaced`  | For a source replaced in place under the same key: `"replaceSource"` or `"reloadSource"`            |

```javascript
element.addEventListener("graphty-source-loaded", (e) => {
    const { kind, format, sample, callerKey } = e.detail;
    if (callerKey === "tutorial") showNextStep();
    console.log(kind, format ?? sample);
});
```

Every load method publishes it: `session.data.import`, a prepared draft's `load()`, `loadExample`,
`loadDataset` and `generate`. `replaceSource` publishes it with `replaced: "replaceSource"` and
`mode: "merge"`, and `reloadSource` and `remap` with `replaced: "reloadSource"`. Opening a
project, undo, redo, a restore and `runPendingSourceLoad` (which fills a source a project already
listed) publish none. A failed load publishes none; it ends `progress:changed` with an `error`
instead. On the session the same event is `source:loaded`.

### Autosave events

With the `autosave` attribute on, four more events report what autosave does. They live on the
element, not the session, because autosave uses the browser's storage and page lifecycle. None
fires at connect: read `element.autosaver.status` once, then listen.

```javascript
element.addEventListener("graphty-autosave-status", (e) => {
    const { state, savedAt, problem } = e.detail; // state: "off" | "saved" | "pending" | "failing"
});
element.addEventListener("graphty-autosave-restored", (e) => {
    const { entry, savedAt, revision, report } = e.detail; // the same as `await element.autosaver.ready`
});
element.addEventListener("graphty-autosave-available", (e) => {
    const { entry, reason, problem } = e.detail; // reason: "page-data-changed" | "held-by-other-tab" | "restore-failed" | "manual"
});
element.addEventListener("graphty-autosave-at-risk", (e) => {
    const { code, params } = e.detail; // "W_AUTOSAVE_ORIGIN_EPHEMERAL", once per page load
});
```

See [Autosave](./autosave).

### graphty-note-change

A note was written, edited or removed, by a call, an undo or a redo. One event per note:

```javascript
element.addEventListener("graphty-note-change", (e) => {
    const { id, change, fields, cause } = e.detail; // change: "created" | "updated" | "removed"
    const note = element.session.notes.get(id); // undefined once removed
});
```

On the session the same change is `note:changed`, whose payload also carries the frozen record as
`note`. See [Notes](./notes#hearing-about-changes).

### graphty-skybox-loaded and graphty-skybox-failed

A skybox background's image (`element.background = { backgroundType: "skybox", data }`) has
arrived, once per new image, or could not be loaded. Setting the image already shown fires neither.

```javascript
element.addEventListener("graphty-skybox-loaded", (e) => {
    const { url } = e.detail; // the background's `data`
});
element.addEventListener("graphty-skybox-failed", (e) => {
    const { code, params } = e.detail; // "E_IMAGE_LOAD", params.url: its first 256 characters
});
```

### graphty-warning

A notice that stops nothing, as a code and its parameters (`e.detail.code`, `e.detail.params`).
The codes are `W_ANTIALIAS_LATE` and `W_PRESERVE_DRAWING_BUFFER_LATE`: `antialias` or
`preserveDrawingBuffer` was changed after the engine was built. See
[Renderer](./renderer#smoothing-antialias).

### style-changed

A layer was added, changed, removed or moved. One event per EDIT rather than one per layer,
because an edit is what a consumer undoes, records and mirrors. The detail says which verb
produced it, how many layers it touched, how much of the picture was repainted, and any paths the
changed layers read that nothing in the session answers yet:

```typescript
graph.on("style-changed", (e) => {
    console.log(e.reason, `${e.layers} layer(s)`, e.painted);
    // The stack itself is read back with graph.getSession().styles.list()
});
```

One repaint can carry many edits: a grouping run such as Louvain adds a layer per group, and a
held undo passes several steps, so one pass can publish dozens of `style:changed` events in a row.
A listener that only re-reads the picture -- `styles.legend()`, `styles.counts()` -- listens to
the session's `style:batch-changed` instead. It fires once per repaint, right after the last
`style:changed` of that repaint (for an undo, a redo or a restore, in a microtask after the last
step), with `{ edits, layers, cause }`: how many `style:changed` events it closes, every layer
they touched (each once), and the cause of the last one:

```typescript
session.on("style:batch-changed", ({ edits, layers }) => {
    drawKey(session.styles.legend()); // once per repaint, however many edits it carried
});
```

`styles.list()` shows an edit as soon as it is made, while `style:changed` waits for the repaint
the edit starts. A layer list that redraws on `style:changed` would show the old layers for that
repaint. It listens to `style:list-changed` instead, with `{ cause }`: it fires as soon as what
`list()` returns has changed (an edit, an undo, a redo, a restore), before the repaint, and not
for a write that leaves the list as it was:

```typescript
session.on("style:list-changed", () => drawLayerList(session.styles.list()));
```

A layer refused for what it says about shaders rejects its run, and a run nobody awaits leaves no
trace of that. The session also publishes `style:refused` with `{ problems }`, each a
`{ code, params }` your application words, such as `shader.uses-not-a-list` for a `node.shaders`
written as something other than a list:

```typescript
session.on("style:refused", ({ problems }) => {
    report(problems); // [{ code: "shader.uses-not-a-list", params: { channel, found } }]
});
```

An edit to data alone -- `data.updateNodes()` moving a value into a new category -- repaints the
layers that read it but publishes no `style:changed`, and `project:changed` fires before that
repaint, so a legend read on it shows the previous categories. `project:derived`, with the same
`{ slices, cause }`, fires once the picture has caught up with every change made so far -- after
any repaint, including one the element put off or started on its own -- so a read on it is
current. A burst of changes made together gets one event, carrying every slice they touched. A
key that must follow every change listens to both:

```typescript
session.on("style:batch-changed", () => drawKey(session.styles.legend()));
session.on("project:derived", () => drawKey(session.styles.legend())); // data edits, undo, runs
```

These events fire in the task that finishes the repaint, before the frame that shows it, so a
listener's work there holds that frame back. On a large graph, where `styles.legend()` walks every
node, pass `{ afterFrame: true }` to hear the event once the frame showing the change is drawn:

```typescript
session.on("style:batch-changed", () => drawKey(session.styles.legend()), { afterFrame: true });
```

Each detail is still delivered, in order. With no frame coming (a hidden page, a session that draws
nothing) it arrives in the next task.

Work that follows a write of your own, such as a status line that counts what the write reached,
can wait the same way with `session.afterFrame()`:

```typescript
await session.styles.update(id, { set: { "node.color": "red" } });
await session.afterFrame();
status.textContent = `Node color now red, on ${session.styles.counts(id).matched} nodes`;
```

Any event can be heard after the frame. An event that fires before its repaint has run, such as
`history:changed` at the moment of an edit, is held until that repaint is drawn, so a listener never
lands in the middle of it.

A run reports a progress step every 1,024 elements, often many in one task. A listener that redraws
on `run:changed` or `progress:changed` can pass `{ progress: "frame" }` to hear at most one step of
each run or load a frame (16 ms); a step that starts a new phase of the work, the end and every other
event still arrive:

```typescript
session.on("run:changed", () => drawKey(session.styles.legend()), { progress: "frame" });
```

## Event Timing

Some events fire asynchronously. Understand the order:

```typescript
// Data loading sequence
graph.on("data-loaded", () => console.log("1. Data loaded"));
graph.on("graph-settled", () => console.log("2. Layout stopped moving"));
graph.on("graph-frame-stable", () => console.log("3. The picture is final"));

// When you add data
await graph.addNodes(nodes); // 'data-loaded' or 'data-added' fires
await graph.addEdges(edges);
await graph.waitForSettled(); // the operation queue is empty
await graph.waitForStableFrame(); // 'graph-frame-stable' has fired
```

`graph-settled` is NOT the finished picture. It fires the instant the layout engine converges, in
the same update pass that only ASKS for the final framing: the camera moves a pass later and is
drawn a pass after that. Anything that photographs, records or measures the view -- a screenshot,
a thumbnail, a visual regression snapshot -- should wait for `waitForStableFrame()`, which
resolves after all four of those have happened, and rejects, naming what was still moving, rather
than handing back a picture that is still changing.

## Removing Listeners

Clean up event listeners when done:

```typescript
// JavaScript API
const stop = graph.on("graph-settled", () => console.log("Settled"));

// Later, remove it
stop();
```

```javascript
// DOM API
const handler = (e) => console.log("Settled", e.detail);
element.addEventListener("graph-settled", handler);

// Later, remove it
element.removeEventListener("graph-settled", handler);
```

## Common Patterns

### Zoom After Layout

```typescript
graph.on("graph-settled", () => {
    graph.zoomToFit();
});
```

### Show Node Details

```typescript
graph.on("node-click", ({ node }) => {
    showDetailsPanel(node);
    graph.selectNode(node.id);
});

graph.on("selection-changed", ({ node }) => {
    if (!node) {
        hideDetailsPanel();
    }
});
```

### Track Node Dragging

```typescript
graph.on("node-drag-start", ({ node, position, pinned }) => {
    console.log(`Started dragging ${node.id} at`, position, pinned ? "(pinned)" : "");
});

graph.on("node-drag-end", ({ node, position, pinned }) => {
    console.log(`Dropped ${node.id} at`, position);
    // A drop pins the node by default, so it stays where the reader put it through the next
    // layout change. `pinned` is that fact after `pinOnDrag` has acted -- draw a badge off it,
    // or call `element.unpin(node.id)` to hand the node back to the layout.
});
```

### React to a removal

Removing a node removes the edges attached to it, and both go out on one event:

```typescript
graph.on("elements-removed", ({ nodes, edges }) => {
    console.log(`${nodes.length} nodes and ${edges.length} edges left the graph`);
});
```

The detail is ids only, and it names every edge that went -- including edges you never mentioned,
because they were attached to a node you did.

Clearing the whole graph -- `clearData()`, or a load that replaces the dataset -- sends one
`data-cleared` event instead, with no detail. The layout starts over for the next load.

```typescript
graph.on("data-cleared", () => {
    console.log("the graph is empty");
});
```

### Follow every data change on the session

A session -- the element's, or one from `createGraphSession()` with no view -- publishes
`data:changed` once per change to the data: a load, an add, a removal, an attribute edit, and an
undo, redo or restore of any of them. It arrives right after the change, so `data.node(id)` already
reads the new values:

```typescript
const session = createGraphSession();
session.on("data:changed", ({ added, removed, updated, fields, cause }) => {
    console.log(added.nodes, removed.edges, updated.nodes, fields.nodes, cause);
});
await session.data.addNodes([{ id: "a", type: "host" }]); // added.nodes: ["a"], cause: "command"
await session.data.updateNodes([{ id: "a", values: { type: "service" } }]); // fields.nodes: ["type"]
await session.undo(); // updated.nodes: ["a"], cause: "undo"
```

Load progress is `progress:changed` with `task: "load"` (see
[graphty-progress-change](#graphty-progress-change)); the load's `data:changed` follows when it
commits.

### Loading Indicator

```typescript
let isLoading = false;

graph.on("data-added", () => {
    isLoading = true;
    showLoadingSpinner();
});

graph.on("graph-settled", () => {
    if (isLoading) {
        isLoading = false;
        hideLoadingSpinner();
    }
});
```

### Error Handling

```typescript
graph.on("error", ({ error, context }) => {
    if (context === "data-loading") {
        showError("Failed to load data");
    } else if (context === "algorithm") {
        showError("Algorithm failed");
    } else {
        showError("An error occurred");
    }
    console.error(error);
});
```

### Camera Tracking

```typescript
graph.on("camera-state-changed", ({ state }) => {
    // Save camera state for later restoration
    localStorage.setItem("camera-state", JSON.stringify(state));
});

// Restore on load
const savedState = localStorage.getItem("camera-state");
if (savedState) {
    graph.setCameraState(JSON.parse(savedState));
}
```

## React Integration

```tsx
import { useEffect, useRef } from "react";
import "@graphty/graphty-element";

function GraphComponent({ onNodeClick }) {
    const graphRef = useRef(null);

    useEffect(() => {
        const element = graphRef.current;
        if (!element) return;

        const graph = element.graph;

        const handleClick = ({ node }) => {
            onNodeClick(node);
        };

        const stop = graph.on("node-click", handleClick);

        return stop;
    }, [onNodeClick]);

    return <graphty-element ref={graphRef} />;
}
```

## Vue Integration

```vue
<script setup>
import "@graphty/graphty-element";
import { ref, onMounted, onUnmounted } from "vue";

const graphRef = ref(null);
const emit = defineEmits(["nodeClick"]);

let cleanup = null;

onMounted(() => {
    const graph = graphRef.value.graph;

    cleanup = graph.on("node-click", ({ node }) => emit("nodeClick", node));
});

onUnmounted(() => {
    if (cleanup) cleanup();
});
</script>

<template>
    <graphty-element ref="graphRef" />
</template>
```

## Interactive Examples

- [Selection Events](https://graphty.app/storybook/graphty-element/?path=/story/selection--mode-3-d)
