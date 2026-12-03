/**
 * @file A label that hangs into a neighboring node and an arrowhead: hidden behind them by
 * default in 3D, whole over them in 2D and with `onTop`.
 *
 * THE BEHAVIOR. A label is a flat plane in the 3D scene. By default it is depth-tested like the
 * nodes and edges around it, so where a nearer node or arrowhead stands between it and the camera,
 * that part of the label is hidden and the rest shows: the label looks cut. That is the neutral
 * behavior of the scene and it stays the default. A style that wants every label whole sets
 * `labelStyle.onTop`, which draws the label after the graph with the depth cleared.
 *
 * In 2D nothing is in front of anything else, so a label is drawn over the graph there by
 * default (issue #10942): a thick edge or a neighboring node never cuts it.
 *
 * WHAT IS MEASURED. A labeled node's label has an opaque green panel. A neighboring node in pure
 * blue and an arrowhead in pure red stand between that label and the camera, both inside the
 * label's screen rectangle. Inside that rectangle, the blue and red pixels are counted: with
 * `onTop` there are none, and by default both show through, cutting the label.
 */

import { Matrix, Vector3 } from "@babylonjs/core";
import { afterEach, assert, beforeEach, describe, it } from "vitest";

import { Graph, operationQueueOf } from "../../src/Graph";
import { styleEveryEdge, styleEveryNode } from "../helpers/testSetup";

/**
 * The labeled node sits below the middle so its label, attached above it, is near y = 0. The
 * neighbor sits at y = 0, nearer the camera (the default camera looks along +z from the -z side),
 * in the label's left half. An edge comes up to it from below, so its arrowhead stands just under
 * the neighbor, also in front of the label.
 */
const NODES = [
    { id: "alpha", position: { x: 0, y: -2, z: 0 } },
    { id: "beta", position: { x: -0.6, y: 0.3, z: -2 } },
    { id: "gamma", position: { x: 0.6, y: -6, z: -2 } },
];

/** The edge whose arrowhead hangs into the label. */
const EDGES = [{ src: "gamma", dst: "beta" }];

/** The label's panel: opaque green, so blue or red inside it can only be the neighbor or the arrowhead. */
const LABEL_STYLE = { sizePx: 120, background: "#10B981", color: "#FFFFFF" };

/** Long enough that the label is wider than the neighbor and the arrowhead together. */
const WORDS = "WWWWW";

/** How wide the canvas the graph is drawn on is. */
const WIDTH = 640;

/** How tall it is. */
const HEIGHT = 480;

/** How many pixels in from the label's projected edge to start counting, past antialiasing and rounded corners. */
const INSET = 6;

describe("a label that hangs into a neighboring node and an arrowhead", () => {
    let container: HTMLElement;
    let graph: Graph;

    beforeEach(async () => {
        container = document.createElement("div");
        container.style.width = `${String(WIDTH)}px`;
        container.style.height = `${String(HEIGHT)}px`;
        document.body.appendChild(container);
        graph = new Graph(container);
        await graph.init();

        await graph.addNodes(NODES);
        await graph.addEdges(EDGES);
        await graph.setLayout("fixed", { dim: 3 });
        await operationQueueOf(graph).waitForCompletion();
        // Gray nodes and a magenta line: neither passes for the neighbor's blue or the arrowhead's red.
        await styleEveryNode(graph, { "node.color": "#808080" });
        await graph.getSession().styles.add({
            name: "the neighbor",
            selector: { match: "ids", nodes: ["beta"] },
            set: { "node.color": "#0000FF" },
        });
        await styleEveryEdge(graph, {
            "edge.color": "#FF00FF",
            "edge.width": 2,
            "edge.arrowHead": "normal",
            "edge.arrowHeadColor": "#FF0000",
            "edge.arrowHeadSize": 2,
        });
    });

    afterEach(() => {
        graph.dispose();
        container.remove();
    });

    /**
     * Where a world position lands on the canvas, rows counted bottom first as WebGL reads them.
     * @param at - The world position.
     * @returns The pixel column and row.
     */
    function projected(at: Vector3): { x: number; y: number } {
        const { engine } = graph;
        const camera = graph.scene.activeCamera;
        assert.isNotNull(camera, "a graph that has rendered has an active camera");

        const point = Vector3.Project(
            at,
            Matrix.Identity(),
            graph.scene.getTransformMatrix(),
            camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight()),
        );

        return { x: Math.round(point.x), y: Math.round(engine.getRenderHeight() - point.y) };
    }

    /**
     * Label alpha, draw the frame and count the neighbor's and the arrowhead's pixels inside the label.
     * @param onTop - Whether the label's style sets `onTop`.
     * @returns The blue and red pixels inside the label's rectangle, and the label's green ones.
     */
    async function graphInsideLabel(onTop?: boolean): Promise<{ blue: number; red: number; green: number }> {
        await graph.getSession().styles.add({
            name: "a label",
            selector: { match: "ids", nodes: ["alpha"] },
            set: { "node.label": WORDS, "node.labelStyle": { ...LABEL_STYLE, onTop } },
        });
        await graph.waitForStableFrame();
        await graph.scene.whenReadyAsync();
        graph.scene.render();

        const { engine } = graph;
        const width = engine.getRenderWidth();
        const pixels = (await engine.readPixels(0, 0, width, engine.getRenderHeight())) as unknown as Uint8Array;

        const mesh = graph.getNode("alpha")?.label?.labelMesh;
        assert.isOk(mesh, "the label was drawn");
        mesh.computeWorldMatrix(true);
        const box = mesh.getBoundingInfo().boundingBox;
        const a = projected(box.minimumWorld);
        const b = projected(box.maximumWorld);
        const left = Math.min(a.x, b.x) + INSET;
        const right = Math.max(a.x, b.x) - INSET;
        const bottom = Math.min(a.y, b.y) + INSET;
        const top = Math.max(a.y, b.y) - INSET;

        const neighbor = graph.getNode("beta")?.mesh;
        assert.isOk(neighbor, "the neighbor was drawn");
        const beta = projected(neighbor.getAbsolutePosition());
        assert.isTrue(
            beta.x > left && beta.x < right && beta.y > bottom && beta.y < top,
            `the neighbor at ${String(beta.x)},${String(beta.y)} is not inside the label's rectangle ` +
                `${String(left)}..${String(right)} x ${String(bottom)}..${String(top)}, so this fixture no longer ` +
                "puts it in front of the label",
        );

        const counts = { blue: 0, red: 0, green: 0 };
        for (let y = bottom; y <= top; y++) {
            for (let x = left; x <= right; x++) {
                const at = (y * width + x) * 4;
                const [r, g, bl] = [pixels[at], pixels[at + 1], pixels[at + 2]];
                if (bl > 90 && r < 50 && g < 50) {
                    counts.blue++;
                } else if (r > 150 && g < 60 && bl < 60) {
                    counts.red++;
                } else if (g > 120 && r < 60 && bl > 80 && bl < 160) {
                    counts.green++;
                }
            }
        }

        return counts;
    }

    // The default: the label is depth-tested against the graph, so the nearer neighbor and the
    // arrowhead hide the parts of it behind them.
    it("hides the parts of a label behind a nearer node and arrowhead by default", async () => {
        const { blue, red, green } = await graphInsideLabel();
        assert.isAbove(green, 200, "the label's panel is drawn around the parts that are hidden");
        assert.isAbove(blue, 50, `only ${String(blue)} pixels of the nearer node cover the label`);
        assert.isAbove(red, 20, `only ${String(red)} pixels of the nearer arrowhead cover the label`);
    });

    // `onTop` draws the label after the graph with the depth cleared: the whole label, uncut.
    it("draws the whole label over a nearer node and arrowhead when its style sets onTop", async () => {
        const { blue, red, green } = await graphInsideLabel(true);
        assert.isAbove(green, 200, "the label's panel is drawn");
        assert.strictEqual(blue, 0, `${String(blue)} pixels of the nearer node cut into the label`);
        assert.strictEqual(red, 0, `${String(red)} pixels of the nearer arrowhead cut into the label`);
    });

    // In 2D the label is drawn over the graph by default: the neighbor and the arrowhead under it never show through.
    it("draws the whole label over a node and arrowhead under it in 2D by default", async () => {
        await graph.setViewMode("2d");
        await operationQueueOf(graph).waitForCompletion();
        const { blue, red, green } = await graphInsideLabel();
        assert.isAbove(green, 200, "the label's panel is drawn");
        assert.strictEqual(blue, 0, `${String(blue)} pixels of the neighboring node cut into the label`);
        assert.strictEqual(red, 0, `${String(red)} pixels of the arrowhead cut into the label`);
    });

    // Back in 3D the label is depth-tested again.
    it("hides the parts of a label behind a nearer node again after 2D switches back to 3D", async () => {
        await graph.setViewMode("2d");
        await graph.setViewMode("3d");
        await operationQueueOf(graph).waitForCompletion();
        const { blue, green } = await graphInsideLabel();
        assert.isAbove(green, 200, "the label's panel is drawn");
        assert.isAbove(blue, 50, `only ${String(blue)} pixels of the nearer node cover the label`);
    });
});
