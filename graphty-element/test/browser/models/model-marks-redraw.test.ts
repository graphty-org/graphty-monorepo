/**
 * @file A fresh redraw draws what the live frame drew (issue #10784): a style layer taken off and put back gives the
 * same picture as the history that led to it, for a model node's plates and silhouette marks, and for a label shown
 * once its node grows past `labelMinNodeScreenSize`.
 */

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../../index.js";
import { operationQueueOf } from "../../../src/Graph";
import { cleanups, countIn, drawModel, drawnAsModel, type Frame, mount, nextModelEvent, readFrame } from "./helpers";

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

const BLUE = (r: number, g: number, b: number): boolean => b > 160 && r < 60 && g < 60;
const MAGENTA = (r: number, g: number, b: number): boolean => r > 170 && b > 170 && g < 110;
/** Blue at all: a label's words, sharp or not. */
const BLUEISH = (r: number, g: number, b: number): boolean => b > r + 60 && b > g + 60;
const GREEN = (r: number, g: number, b: number): boolean => g > 170 && r < 110 && b < 110;

/** A style layer as `session.styles.add` takes it. */
type Spec = Parameters<Graphty["session"]["styles"]["add"]>[0];

/**
 * The pixels two frames of the same size differ in, by any amount.
 * @param a - One frame.
 * @param b - The other.
 * @returns How many.
 */
function differ(a: Frame, b: Frame): number {
    let n = 0;
    for (let at = 0; at < a.pixels.length; at += 4) {
        if (
            a.pixels[at] !== b.pixels[at] ||
            a.pixels[at + 1] !== b.pixels[at + 1] ||
            a.pixels[at + 2] !== b.pixels[at + 2]
        ) {
            n++;
        }
    }
    return n;
}

/**
 * How many pixels of a frame pass a test.
 * @param frame - The frame.
 * @param match - Which pixels count.
 * @returns How many.
 */
function count(frame: Frame, match: (r: number, g: number, b: number) => boolean): number {
    const { left, right } = countIn(frame, match);
    return left + right;
}

/**
 * Take a style layer off and add it again, and read the frame.
 * @param element - The element.
 * @param id - The layer.
 * @param spec - What it was added as.
 * @returns The frame.
 */
async function freshRedraw(element: Graphty, id: string, spec: Spec): Promise<Frame> {
    const { styles } = element.session;
    await styles.remove(id);
    await styles.add(spec);
    await operationQueueOf(element.graph).waitForCompletion();
    return readFrame(element);
}

describe("a fresh redraw draws the live frame (#10784)", () => {
    it("builds a 2D model node's shadow and underlay round the model, not round the shape drawn while it loaded", async () => {
        const element = await mount(400, 300);
        await element.setViewMode("2d");
        await operationQueueOf(element.graph).waitForCompletion();
        await element.session.data.addNodes([{ id: "n", position: { x: 0, y: 0, z: 0 } }]);
        await element.graph.setLayout("fixed", { dim: 3 });
        const spec: Spec = {
            name: "model",
            target: "node",
            selector: { match: "everything" },
            // the plates are in the layer that names the model, so they are first built while the model loads
            set: {
                "node.model": "asset:sample/person",
                "node.size": 4,
                "node.shadowColor": "#0000ff",
                "node.shadowOpacity": 1,
                "node.shadowOffsetX": 0.4,
                "node.shadowOffsetY": 0.4,
                "node.underlayColor": "#ff00ff",
                "node.underlayOpacity": 1,
                "node.underlayPadding": 0.2,
            },
        };
        const drawn = nextModelEvent(element, (c) => c.ref === "asset:sample/person" && c.state === "drawn");
        const layer = await element.session.styles.add(spec);
        await drawn;
        await operationQueueOf(element.graph).waitForCompletion();
        assert.isTrue(drawnAsModel(element.graph, "n"), "the node draws the person");
        const live = await readFrame(element);
        assert.isAbove(count(live, BLUE), 50, "the shadow is drawn");

        const fresh = await freshRedraw(element, layer.id, spec);
        assert.strictEqual(differ(live, fresh), 0, "pixels the fresh redraw draws differently");
    });

    it("draws two model nodes' overlapping marks the same whichever node was marked first", async () => {
        const element = await mount(400, 300);
        await drawModel(element, "glb", [
            { id: "a", x: -0.15 },
            { id: "b", x: 0.15 },
        ]);
        element.graph.zoomToFit();
        const { styles } = element.session;
        const own = async (id: string): Promise<string> =>
            (await styles.add({ name: `mark ${id}`, target: "node", selector: { match: "ids", nodes: [id] }, set: {} }))
                .id;
        const layers = { a: await own("a"), b: await own("b") };
        const glow = { a: "#ff00ff", b: "#00ff00" } as const;
        // Only the order the marks are put on changes: the layers stay where they are.
        const mark = async (order: readonly ("a" | "b")[]): Promise<Frame> => {
            for (const id of order) {
                await styles.update(layers[id], { set: { "node.glow": glow[id], "node.glowStrength": 2 } });
                // each mark drawn before the next is put on, so each is made in its turn
                await readFrame(element);
            }
            const frame = await readFrame(element);
            for (const id of order) {
                await styles.update(layers[id], { set: {} });
            }
            assert.strictEqual(count(await readFrame(element), MAGENTA), 0, "the marks are taken off");
            return frame;
        };

        const aFirst = await mark(["a", "b"]);
        const bFirst = await mark(["b", "a"]);
        assert.isAbove(count(aFirst, MAGENTA), 50, "a's band is drawn");
        assert.isAbove(count(aFirst, GREEN), 50, "b's band is drawn");
        assert.strictEqual(differ(aFirst, bFirst), 0, "pixels drawn differently for the other order");
    });

    it("draws a label shown once its node grows past labelMinNodeScreenSize at its new size on screen", async () => {
        const element = await mount(400, 300);
        await element.session.data.addNodes([{ id: "n", position: { x: 0, y: 0, z: 0 } }]);
        await element.graph.setLayout("fixed", { dim: 3 });
        await element.setCameraTarget({ x: 0, y: 0, z: 0 });
        // so far that the node is a few pixels across and its label is hidden, then near enough to show it
        await element.setCameraPosition({ x: 0, y: 0, z: -400 });
        const spec: Spec = {
            name: "label",
            target: "node",
            selector: { match: "everything" },
            set: {
                "node.label": "Ab",
                "node.labelLocation": "top",
                "node.labelColor": "#0000ff",
                "node.labelMinNodeScreenSize": 20,
            },
        };
        const label = await element.session.styles.add(spec);
        await operationQueueOf(element.graph).waitForCompletion();
        // the node itself, a few pixels across, is all that is drawn
        const far = count(await readFrame(element), BLUEISH);

        await element.setCameraPosition({ x: 0, y: 0, z: -6 });
        const live = await readFrame(element);
        assert.isAbove(count(live, BLUEISH), far + 50, "the label is shown near, hidden far away");

        const fresh = await freshRedraw(element, label.id, spec);
        assert.strictEqual(differ(live, fresh), 0, "pixels the fresh redraw draws differently");
    });
});
