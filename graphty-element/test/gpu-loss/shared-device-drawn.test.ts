/**
 * @file The layout fills the row table on the GPU (design/rendering/row-renderer.md 4.5): under
 * renderPath "batched" on a shared device, a landing copies the batch's drawn ring slot into the
 * `rowPosition` texture, so a running layout uploads no positions, and the texture holds what the CPU
 * copy holds. Under "objects" nothing changes. A software adapter never shares, so it is made to say
 * it is hardware. At rest the texture holds what the upload path would have sent, and a click while
 * the layout runs picks the node where the card shows it.
 */

import { assert, describe, it } from "vitest";

import { WRITABLE_LANE } from "../../src/data/lane";
import { stillHoverWork } from "../../src/NodeBehavior";
import { click, hover } from "../helpers/real-input";
import { edgeBetween } from "../helpers/testSetup";
import {
    adapterSays,
    copied,
    landed,
    layoutOf,
    nextFrame,
    open,
    running,
    startLayout,
    submitLayout,
    textureDiff,
    toldRowsLanded,
} from "./shared-device";

describe("the layout filling the row table on a shared device", () => {
    it("copies each landing into the texture and uploads no positions while it runs", async () => {
        const graph = await running("batched");
        const table = graph.getRowTable();
        assert.isNotNull(table);
        // the ring is attached a batch after the load
        await copied(graph);
        const { copies } = table;
        const uploads = table.positionUploads;
        await landed(graph);
        await landed(graph);

        assert.isAtLeast(table.copies - copies, 2);
        assert.strictEqual(table.positionUploads - uploads, 0);

        const uploadsBeforeRead = table.positionUploads;
        assert.isBelow((await textureDiff(graph)).worst, 1e-5);
        assert.strictEqual(table.positionUploads - uploadsBeforeRead, 0);
    });

    // A frame publishes whether or not a batch landed. While a software adapter's queue ran behind the page, every
    // frame copied the one landing again and sent the rows told to the ring over it: an upload a frame (issue #9806).
    it("copies a landing once, however many frames publish it before the next one lands", async () => {
        const graph = await running("batched");
        const table = graph.getRowTable();
        assert.isNotNull(table);
        await copied(graph);
        const engine = layoutOf(graph);
        // nothing lands between these calls: a landing is taken in a promise callback, and none runs here
        engine.publishPositions();
        table.flush();
        const { copies } = table;
        const uploads = table.positionUploads;
        const landings = engine.landedBatchesPublished;
        engine.publishPositions();
        table.flush();
        engine.publishPositions();
        table.flush();

        assert.strictEqual(engine.landedBatchesPublished, landings);
        assert.strictEqual(table.copies - copies, 0);
        assert.strictEqual(table.positionUploads - uploads, 0);
    });

    it("touches no row on the CPU per landing, and publishes the rows when something reads them", async () => {
        const graph = await running("batched");
        const table = graph.getRowTable();
        assert.isNotNull(table);
        await copied(graph);
        await landed(graph);
        const lane = graph.getDataManager()[WRITABLE_LANE];
        const engine = layoutOf(graph);
        const { copies, repackedRows } = table;
        const written = lane.changes;
        const { generation } = lane;
        const walked = engine.rowsWalked;
        await landed(graph);
        await landed(graph);
        await landed(graph);

        // each landing went up by copy, and no row was written, repacked or walked on the CPU for it
        assert.isAtLeast(table.copies - copies, 2);
        assert.strictEqual(lane.changes - written, 0);
        assert.strictEqual(table.repackedRows - repackedRows, 0);
        assert.strictEqual(engine.rowsWalked - walked, 0);
        // yet the public generation says the coordinates moved, once a landing
        assert.isAtLeast(lane.generation - generation, 3);

        // a read of one node answers where the card shows it and writes no row; a read of the table writes them
        const at = graph.getNode("n0")?.getPosition();
        assert.isTrue(Number.isFinite(at?.x));
        assert.strictEqual(lane.changes - written, 0);
        assert.isBelow((await textureDiff(graph)).worst, 1e-5);
        assert.isAbove(lane.changes - written, 0);
    });

    // Two labels on two texture lines (1024 rows a line): a frame that sent every line between them would
    // bring over a thousand rows up to the owed landing one at a time. No larger: on SwiftShader the GPU process
    // keeps memory for each workgroup of the layout's barrier kernels, and a 2,100-node graph came within 4% of
    // what crashes it (issue #9748).
    const SPREAD = 1100;
    for (const renderer of ["webgpu", "webgl"] as const) {
        for (const which of [
            "one labeled node",
            "two labels far apart",
            "two pinned labels far apart",
            "a hidden labeled node",
            "a hundred labels spread",
            "one arrowed edge",
        ] as const) {
            it(`writes no row per landing with ${which}, and draws it where the card does (${renderer})`, async () => {
                // a hundred labels over 1100 rows: fewer than the rows an owed landing answers one at a time (1024),
                // more than the 64 it once answered (issue #9161)
                const many = which === "a hundred labels spread";
                const pinned = which === "two pinned labels far apart";
                const spread = many || pinned || which === "two labels far apart";
                const graph = await running("batched", undefined, renderer, spread ? SPREAD : undefined);
                const { styles } = graph.getSession();
                if (which !== "one arrowed edge") {
                    let nodes = spread ? ["n0", `n${String(SPREAD - 1)}`] : ["n0"];
                    if (many) {
                        nodes = Array.from({ length: 100 }, (_, i) => `n${String(i * 11)}`);
                    }
                    await styles.add({
                        name: "labels",
                        target: "node",
                        selector: { match: "ids", nodes },
                        set: { "node.label": "n0" },
                    });
                    if (pinned) {
                        // a pinned row is one the owed landing leaves where it is: a labeled one is put there each frame
                        await graph.getSession().positions.pin(nodes);
                    }
                    if (which === "a hidden labeled node") {
                        await styles.add({
                            name: "hidden",
                            target: "node",
                            selector: { match: "ids", nodes },
                            set: { "node.visible": false },
                        });
                    }
                } else {
                    const edge = edgeBetween(graph, "n0", "n1");
                    assert.isDefined(edge);
                    await styles.add({
                        name: "one arrow",
                        target: "edge",
                        selector: { match: "ids", edges: [edge.id] },
                        set: { "edge.arrowHead": "normal" },
                    });
                }

                // the style's own first paints are sent once, over the batches in flight: not a landing's cost
                await toldRowsLanded(graph);
                const lane = graph.getDataManager()[WRITABLE_LANE];
                const engine = layoutOf(graph);
                const table = graph.getRowTable();
                assert.isNotNull(table);
                const written = lane.changes;
                const walked = engine.rowsWalked;
                const { repackedRows, owedRowsCaughtUp } = table;
                const landings = engine.landedBatchesPublished;
                for (let i = 0; i < 4; i++) {
                    await landed(graph);
                }

                // the labeled node and the arrowed edge's ends were drawn each landing, yet no landing was
                // written, walked or repacked on the CPU
                assert.isAtLeast(engine.landedBatchesPublished - landings, 4);
                assert.strictEqual(lane.changes - written, 0);
                // A pinned row makes the layout walk its rows each landing to find the ones its ring leaves, labeled or
                // not: a cost of pins the same on unfixed code, not of drawing a row from the CPU.
                if (!pinned) {
                    assert.strictEqual(engine.rowsWalked - walked, 0);
                }
                assert.strictEqual(table.repackedRows - repackedRows, 0);
                // nor brought up to it row by row: a labeled node put where the card draws it sends nothing
                assert.strictEqual(table.owedRowsCaughtUp - owedRowsCaughtUp, 0);

                // where n0 is drawn now is where the owed publish puts it
                graph.engine.stopRenderLoop();
                const drawn = graph.getNode("n0")?.drawnPosition.clone();
                assert.isDefined(drawn);
                lane.settle();
                table.flush();
                const settled = table.centerOf(graph.getNode("n0")?.index ?? -1);
                assert.isBelow(drawn.subtract(settled).length(), 1e-4, `${drawn.toString()} ${settled.toString()}`);
                // and the lines the touched rows sent carried the landing the card holds, not an older one
                assert.isBelow((await textureDiff(graph)).worst, 1e-5);
            });
        }
    }

    // Every edge arrowed: every node is built and both ends of every edge are read each frame (2200 reads, past the
    // 1024 rows an owed landing answers one at a time), so the frame writes the owed landing before its first read
    // rather than answering a thousand rows one at a time first.
    for (const renderer of ["webgpu", "webgl"] as const) {
        it(`writes a landing once, before any row is read one at a time, with every edge arrowed (${renderer})`, async () => {
            const graph = await running("batched", undefined, renderer, SPREAD);
            await graph.getSession().styles.add({
                name: "arrows",
                target: "edge",
                selector: { match: "everything" },
                set: { "edge.arrowHead": "normal" },
            });
            await landed(graph);
            await landed(graph);
            const lane = graph.getDataManager()[WRITABLE_LANE];
            const engine = layoutOf(graph);
            const read = lane.owedRowsRead;
            const written = lane.changes;
            const landings = engine.landedBatchesPublished;
            for (let i = 0; i < 4; i++) {
                await landed(graph);
            }

            const published = engine.landedBatchesPublished - landings;
            assert.isAtLeast(published, 4);
            assert.strictEqual(lane.owedRowsRead - read, 0, "no row answered one at a time");
            assert.isAtMost(lane.changes - written, published * SPREAD, "each landing written at most once");
        });
    }

    // A batch lands between frames, so a frame's work before its publish (a style paint, a label refit) reads
    // rows while the owed publish is a landing behind (issue #9490): each such read wrote every row.
    it("answers a row read after a batch lands and before it is published, writing no row", async () => {
        // one row read is under the owed landing's budget at any size, so the default graph proves it
        const graph = await running("batched");
        await copied(graph);
        await landed(graph);
        const lane = graph.getDataManager()[WRITABLE_LANE];
        const engine = layoutOf(graph);
        // no frame publishes from here: a batch is sent, and it lands with nothing published after it
        graph.engine.stopRenderLoop();
        engine.step();
        const written = lane.changes;
        while (engine.landedBatches <= engine.landedBatchesPublished) {
            await nextFrame();
        }

        const node = graph.getNode("n199");
        assert.isDefined(node);
        const at = node.getPosition();
        assert.isTrue(Number.isFinite(at.x));
        assert.strictEqual(lane.changes - written, 0, "a row read before the publish writes no row");

        // and it is where the publish writes it
        lane.settle();
        const out = { x: 0, y: 0, z: 0 };
        lane.read(node.index, out);
        assert.deepEqual([at.x, at.y, at.z], [out.x, out.y, out.z]);
    });

    it("hands a snapshot read while a landing is owed the coordinates the card shows", async () => {
        const graph = await running("batched");
        await copied(graph);
        await landed(graph);
        const lane = graph.getDataManager()[WRITABLE_LANE];
        const written = lane.changes;
        await landed(graph);
        await landed(graph);
        assert.strictEqual(lane.changes - written, 0);

        // the public snapshot writes the owed publish before it copies the coordinates
        const snapshot = graph.getSession().data.snapshot();
        assert.isAbove(lane.changes - written, 0);
        const row = snapshot.ids.indexOf("n0");
        const column = snapshot.nodes.byRole("position");
        assert.strictEqual(column?.dtype, "f32");
        const at = graph.getNode("n0")?.getPosition();
        assert.isDefined(at);
        const data = column?.dtype === "f32" ? column.data : new Float32Array(0);
        assert.deepEqual(Array.from(data.subarray(3 * row, 3 * row + 3)), [at.x, at.y, at.z]);
        assert.isBelow((await textureDiff(graph)).worst, 1e-5);
    });

    it("draws a layout switched to while a landing is owed on the card", async () => {
        const graph = await running("batched");
        await copied(graph);
        await landed(graph);
        const lane = graph.getDataManager()[WRITABLE_LANE];
        const written = lane.changes;
        await landed(graph);
        await landed(graph);
        assert.strictEqual(lane.changes - written, 0);

        // the switch writes the owed publish (which copies that landing again), then its own rows
        await graph.setLayout("circular");
        await nextFrame();
        assert.isBelow((await textureDiff(graph)).worst, 1e-5);
    });

    it("keeps a pinned node in the box it frames while a landing is owed on the card", async () => {
        const graph = await running("batched");
        await copied(graph);
        await landed(graph);
        const { positions } = graph.getSession();
        await positions.set([{ id: "n0", x: 500, y: -400, z: 300 }]);
        await positions.pin(["n0"]);
        const lane = graph.getDataManager()[WRITABLE_LANE];
        await copied(graph);
        await landed(graph);
        const written = lane.changes;
        await landed(graph);
        await landed(graph);

        // the landings were owed, not written, and the box still holds the pinned node
        assert.strictEqual(lane.changes - written, 0);
        const box = layoutOf(graph).publishedBounds();
        assert.isNotNull(box);
        assert.isAtLeast(box[3], 500);
        assert.isAtMost(box[1], -400);
        assert.isAtLeast(box[5], 300);
    });

    // The layout reloads before the table grows to the added row: the ring then waited for a later edge edit, and every
    // landing in between went up by upload.
    it("keeps copying landings after a node with no edges is added mid-run", async () => {
        const graph = await running("batched");
        const table = graph.getRowTable();
        assert.isNotNull(table);
        await copied(graph);
        await graph.addNodes([{ id: "late" }]);
        // the load's first landing goes up by upload (the ring is attached a batch after a load), and the added row,
        // told to the ring as the layout places it, is sent again over the landings of the batches then in flight
        await toldRowsLanded(graph);
        const { copies } = table;
        const uploads = table.positionUploads;
        await landed(graph);
        await landed(graph);
        await landed(graph);

        assert.isAtLeast(table.copies - copies, 2, `uploads ${String(table.positionUploads - uploads)}`);
        assert.strictEqual(table.positionUploads - uploads, 0);
        assert.isBelow((await textureDiff(graph)).worst, 1e-5);
    });

    it("shows the rows added while it runs once the layout places them", async () => {
        const graph = await running("batched");
        const table = graph.getRowTable();
        assert.isNotNull(table);
        await copied(graph);
        const added = Array.from({ length: 40 }, (_, i) => ({ id: `added${String(i)}` }));
        await graph.addNodes(added);
        await graph.addEdges(added.map((node, i) => ({ src: node.id, dst: `n${String(i)}` })));
        const { copies } = table;
        const shown = (): number =>
            Array.from(table.rowPosition.subarray(0, 4 * table.rows)).filter((v, i) => i % 4 === 3 && v === 1).length;
        // the rows show once a landing places them, and only a copy puts that landing in the texture
        while (table.copies === copies || shown() <= 200) {
            await nextFrame();
        }

        assert.isAbove(table.copies - copies, 0);
        assert.isAbove(shown(), 200);
        const diff = await textureDiff(graph);
        assert.isBelow(diff.wWorst, 1e-5);
        assert.isBelow(diff.worst, 1e-5);
    });

    it("never copies under objects, even with the row table open", async () => {
        adapterSays("test-hardware");
        const graph = await open();
        graph.setRenderPath("objects");
        // under "objects" the table is only opened by tests and the benchmark harness; opened, it would
        // take landings from the ring if the path did not keep the ring off
        const table = graph.openRowTable();
        await startLayout(graph);
        assert.strictEqual(graph.rendererStatus?.layoutDevice, "shared");
        assert.isNull(graph.getDrawnTarget());
        const uploads = table.positionUploads;
        await landed(graph);
        await landed(graph);

        assert.strictEqual(table.copies, 0);
        assert.isNull(table.drawnMirror);
        assert.isAbove(table.positionUploads - uploads, 0);
    });

    // Hiding every node told the ring one row at a time: a queue write per ring slot per row, twice (issue #10323). The
    // rows go in runs of consecutive rows, and the landings after still draw them hidden.
    it("tells the ring a hidden layer in a few runs of rows, and keeps it hidden over the landings", async () => {
        const nodes = 1100;
        const graph = await running("batched", undefined, "webgpu", nodes);
        const table = graph.getRowTable();
        assert.isNotNull(table);
        await copied(graph);
        await toldRowsLanded(graph);
        const told = table.rowsTold;
        const runs = table.mirrorRuns;
        await graph.getSession().styles.add({
            name: "hidden",
            target: "node",
            selector: { match: "everything" },
            set: { "node.visible": false },
        });
        while (table.rowsTold - told < nodes) {
            await nextFrame();
        }
        await landed(graph);
        await landed(graph);

        // a few runs a paint batch, never one a row
        assert.isAtLeast(table.rowsTold - told, nodes);
        assert.isAtMost(table.mirrorRuns - runs, 64);
        const diff = await textureDiff(graph);
        assert.isBelow(diff.wWorst, 1e-6, "every row is drawn hidden");
        const shown = Array.from({ length: nodes }, (_, row) => table.rowPosition[4 * row + 3]).filter((w) => w !== 0);
        assert.strictEqual(shown.length, 0, "no row keeps a w");
    });

    it("rests with the texture equal to what the upload path sends", async () => {
        const graph = await running("batched", 150);
        const table = graph.getRowTable();
        assert.isNotNull(table);
        await copied(graph);
        const { copies } = table;
        while (!layoutOf(graph).isSettled) {
            await nextFrame();
        }
        // the settling batch repacks from the lane, which is the upload path
        await graph.waitForSettled();

        assert.isAbove(table.copies, 0);
        assert.isAtLeast(table.copies, copies);
        const diff = await textureDiff(graph);
        assert.isBelow(diff.worst, 1e-6);
        assert.isBelow(diff.wWorst, 1e-6);
    });

    // The ring must hold every batch in flight plus the landed one: a ring of four at four in flight handed the batch
    // submitted after a landing the slot that landing's publish then copied, so the texture showed a batch not landed.
    for (const maxInFlight of [2, 4]) {
        it(`holds the landed batch in the texture with ${String(maxInFlight)} batches in flight`, async () => {
            const graph = await running("batched");
            await graph.setLayout("forceatlas2", {
                maxIter: 1_000_000_000,
                maxInFlight,
                iterationsPerStep: 256,
                settleThreshold: 1e-12,
            });
            await landed(graph);
            await copied(graph);
            for (let i = 0; i < 20; i++) {
                await landed(graph);
            }
            assert.isBelow((await textureDiff(graph)).worst, 1e-5, "the row texture holds the landed batch");
        });
    }

    it("draws its first landings at the size the layout measures", async () => {
        adapterSays("test-hardware");
        const graph = await open();
        graph.setRenderPath("batched");
        await submitLayout(graph);
        // the farthest any node stands from the origin, over the first landings: a seeded ForceAtlas2
        // spreads some 3,000 times over in its first batches, and a landing drawn with the map measured
        // before them stood some 2,000 times the size of the next (#6584)
        const reach = (): number =>
            Math.max(
                ...Array.from({ length: 200 }, (_, i) => {
                    const { x, y, z } = graph.getNode(`n${String(i)}`)?.getPosition() ?? { x: 0, y: 0, z: 0 };
                    return Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
                }),
            );
        const reaches: number[] = [];
        for (let i = 0; i < 4; i++) {
            await landed(graph);
            reaches.push(reach());
        }

        assert.isAbove(graph.getRowTable()?.copies ?? 0, 0);
        assert.isBelow(Math.max(...reaches) / Math.min(...reaches), 2, reaches.join(", "));
    });

    it("selects the node a click lands on while the layout copies", async () => {
        const graph = await running("batched");
        await copied(graph);
        // the node farthest from its nearest neighbor on screen, framed whole, so the click can only
        // land on it
        const shown = Array.from({ length: 200 }, (_, i) => `n${String(i)}`).flatMap((id) => {
            const at = graph.nodeScreenPosition(id);
            return at?.visible === true ? [{ id, x: at.x, y: at.y }] : [];
        });
        const gap = (node: { x: number; y: number }): number =>
            Math.min(
                ...shown
                    .filter((other) => other !== node)
                    .map((other) => Math.hypot(other.x - node.x, other.y - node.y)),
            );
        const target = shown.reduce((best, node) => (gap(node) > gap(best) ? node : best)).id;
        // textureDiff stops the frames, so the node stands where the card shows it while the camera
        // frames it and the pointer travels; the layout is still mid-run, with its batch in flight. Framed
        // before the frames stop, the next landing moved the node out of a frame one node wide: a fitted
        // landing is copied from the run's first batch, while the arrangement still collapses (issue #9665).
        assert.isBelow((await textureDiff(graph)).worst, 1e-5);
        assert.isFalse(layoutOf(graph).isSettled);
        await graph.zoomToNodes(target, { extent: "drawn" });
        const at = graph.nodeScreenPosition(target);
        assert.isTrue(at?.visible);
        assert.isNull(graph.getSelectedNode());

        await click(graph.canvas, { x: at?.x ?? 0, y: at?.y ?? 0 });
        // Babylon tells a tap from a double tap after the release, so the selection follows it
        while (graph.getSelectedNode() === null) {
            await nextFrame();
        }

        assert.strictEqual(graph.getSelectedNode()?.id, target);
    });

    // A pointer held still over the canvas is checked every third frame for what the layout moved under it. The check
    // walked the rows' bounds, which wrote the owed landing into every row and repacked the table first: about 77 ms
    // at 100,000 rows, every third frame of the run (issue #11867). It reads the owed landing ahead instead.
    it("checks what lies under a still pointer while the layout copies, writing no row", async () => {
        const graph = await running("batched");
        const table = graph.getRowTable();
        assert.isNotNull(table);
        await copied(graph);
        await landed(graph);
        await hover(graph.canvas, { x: 240, y: 180 });
        await landed(graph);
        const lane = graph.getDataManager()[WRITABLE_LANE];
        const written = lane.changes;
        const { repackedRows } = table;
        const { rowsReadAhead } = lane;
        const { checks } = stillHoverWork;
        while (stillHoverWork.checks - checks < 3) {
            await landed(graph);
        }

        assert.isFalse(layoutOf(graph).isSettled, "the layout still runs");
        assert.strictEqual(lane.changes - written, 0, "no row written for the still pointer");
        assert.strictEqual(table.repackedRows - repackedRows, 0, "no row repacked for the still pointer");
        assert.isAbove(lane.rowsReadAhead - rowsReadAhead, 0, "the scan read the owed landing ahead");
    });
});
