/**
 * @file A repaint too large for one frame paints the nodes in view first (issue #10800), but where two nodes overlap at
 * one depth the later row still draws over the earlier one, as when the repaint fits in one frame. Which of the two
 * draws on top follows the order their meshes were made, and painting the nearest node first made it first, under
 * the rows before it: the same file drew one way when the nodes stood where the layout put them as the repaint
 * started and another way when they did not yet (issue #11384).
 *
 * Three overlapping nodes in a row, the middle one nearest the camera; enough others far away that the repaint
 * spans frames. Counted: the pixels of each color along the middle row of the canvas.
 */

import { afterEach, assert, describe, it } from "vitest";

import { Graph } from "../../src/Graph";
import { readCanvas } from "../helpers/whole-canvas";

/** Enough nodes that one frame paints only some of them (a REPAINT_FRAMES-th, at least 128). */
const FILLERS = 300;

const NODES = [
    { id: "a", position: { x: 0.7, y: 0, z: 0 } },
    { id: "b", position: { x: 0, y: 0, z: 0 } },
    { id: "c", position: { x: -0.7, y: 0, z: 0 } },
    ...Array.from({ length: FILLERS }, (_unused, index) => ({
        id: `far${String(index)}`,
        position: { x: (index % 20) * 3, y: 100 + Math.floor(index / 20) * 3, z: 0 },
    })),
];

const COLORS = { a: [255, 0, 0], b: [0, 0, 255], c: [0, 255, 0] } as const;

/** A border color apart for each, so each is a look of its own, drawn from a source mesh of its own. */
const BORDERS = { a: "#110000", b: "#000011", c: "#001100" } as const;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

describe("a repaint that paints the nodes in view first", () => {
    it("draws the later of two overlapping rows on top", async () => {
        const container = document.createElement("div");
        container.style.width = "480px";
        container.style.height = "320px";
        document.body.appendChild(container);
        const graph = new Graph(container);
        cleanups.push(() => {
            graph.dispose();
            container.remove();
        });
        await graph.init();
        graph.setRenderPath("objects");
        await graph.setViewMode("2d");
        await graph.addNodes(NODES);
        await graph.setLayout("fixed", { dim: 2 });
        const { styles } = graph.getSession();
        for (const [id, [r, g, b]] of Object.entries(COLORS)) {
            const border = BORDERS[id as keyof typeof BORDERS];
            await styles.add({
                name: `node ${id}`,
                target: "node",
                selector: { match: "ids", nodes: [id] },
                set: {
                    "node.color": `rgb(${String(r)}, ${String(g)}, ${String(b)})`,
                    "node.shape": "rectangle",
                    "node.size": 1,
                    "node.borderColor": border,
                    "node.borderWidth": 0.01,
                },
            });
        }
        await graph.zoomToNodes(["a", "b", "c"]);
        await graph.waitForStableFrame();

        // A new look for every node, three new sources made as their rows are painted: a repaint that spans frames, with b nearest the camera.
        await styles.add({
            name: "bordered",
            target: "node",
            selector: { match: "everything" },
            set: { "node.borderWidth": 0.02 },
        });
        await graph.waitForPainted();

        const frame = await readCanvas(graph);
        const row = Math.floor(frame.height / 2);
        const count = { a: 0, b: 0, c: 0 };
        for (let x = 0; x < frame.width; x++) {
            const i = (row * frame.width + x) * 4;
            for (const [id, [r, g, b]] of Object.entries(COLORS)) {
                const near =
                    Math.abs((frame.pixels[i] ?? 0) - r) < 40 &&
                    Math.abs((frame.pixels[i + 1] ?? 0) - g) < 40 &&
                    Math.abs((frame.pixels[i + 2] ?? 0) - b) < 40;
                if (near) {
                    count[id as keyof typeof count]++;
                }
            }
        }

        // Row order a, b, c: b covers part of a, c covers part of b, and c shows whole.
        assert.isAbove(count.c, 0, `c is drawn: ${JSON.stringify(count)}`);
        assert.isBelow(count.a, count.c * 0.85, `b draws over a: ${JSON.stringify(count)}`);
        assert.isBelow(count.b, count.c * 0.85, `c draws over b: ${JSON.stringify(count)}`);
    });
});
