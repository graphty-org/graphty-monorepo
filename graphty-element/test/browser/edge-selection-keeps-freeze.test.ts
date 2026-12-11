/**
 * @file A shift-click that adds an edge to the selection, and a ctrl-click that takes one out, keep Babylon's frozen
 * list of what is drawn on the "objects" path: the band that marks a selected edge is a slot of a batch already
 * drawn, so writing it thaws nothing. Before, every edge selection change thawed the list, so the next frame
 * evaluated every mesh in the scene and the next quiet frame walked them all again to freeze it: about 100 ms of
 * each click on 10,000 nodes with labels and curved edges (issue #11330). Counted with the real mouse, never timed.
 */

import "../../src/graphty-element";

import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { afterEach, assert, describe, it, vi } from "vitest";

import type { Graphty } from "../../index.js";
import { drawnFrames } from "../helpers/drawn-frames";
import { pictureOf } from "../helpers/drawn-invariants";
import { readFrame } from "../helpers/paint-assertions";
import { click, hover, type Modifiers, type Point } from "../helpers/real-input";

const SIZE = 400;
const SIDE = 20;
/**
 * How far beside an edge's line the band is looked for, in pixels: past the line, about 3 pixels either side of its
 * middle at this zoom, and well inside the band, about 10 pixels and more. The zoom is the 16 nodes framed on the
 * 400-pixel canvas; framed before the canvas took its size, it was half that, and 3 pixels was past the line only
 * then (issue #11889).
 */
const BESIDE = 8;
const cleanups: (() => void)[] = [];

/** How the grid is drawn. */
interface Look {
    startingRows: boolean;
    curved: boolean;
}

const LOOKS: Look[] = [
    { startingRows: false, curved: false },
    { startingRows: true, curved: false },
    { startingRows: true, curved: true },
];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Whether the scene's list of what is drawn is frozen.
 * @param scene - The scene.
 * @returns True when it is.
 */
function frozen(scene: Scene): boolean {
    return (scene as unknown as { _activeMeshesFrozen: boolean })._activeMeshesFrozen;
}

/**
 * A 20 by 20 grid of nodes on the objects path, each joined to its right-hand neighbor, zoomed onto its middle,
 * settled and frozen.
 * @param look - How it is drawn.
 * @param look.startingRows - Whether the starting rows are on, so the Selected row draws the band as a style.
 * @param look.curved - Whether every edge is curved, drawn in 3D (as the latency suite's heavy look draws them).
 * @returns The element.
 */
async function grid({ startingRows, curved }: Look): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.cssText = `display:block;width:${String(SIZE)}px;height:${String(SIZE)}px`;
    element.viewMode = curved ? "3d" : "2d";
    element.renderPath = "objects";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    if (startingRows) {
        await element.session.config.set({ startingRows: true });
    }

    await element.session.data.addNodes(
        Array.from({ length: SIDE * SIDE }, (_, at) => ({
            id: `n${String(at)}`,
            position: { x: (at % SIDE) * 3, y: Math.floor(at / SIDE) * 3, z: 0 },
        })),
    );
    await element.session.data.addEdges(
        Array.from({ length: SIDE * SIDE }, (_, at) => at)
            .filter((at) => at % SIDE !== SIDE - 1)
            .map((at) => ({ src: `n${String(at)}`, dst: `n${String(at + 1)}` })),
    );
    if (curved) {
        await element.session.styles.add({
            name: "curves",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.arrowHead": "none", "edge.curvature": true },
        });
    }

    await element.graph.setLayout("fixed", { dim: curved ? 3 : 2 });
    await element.waitForSettled();
    const corner = (SIDE / 2 - 2) * SIDE + SIDE / 2 - 2;
    await element.zoomToNodes(
        Array.from({ length: 16 }, (_, k) => `n${String(corner + Math.floor(k / 4) * SIDE + (k % 4))}`),
    );
    await element.waitForStableFrame();
    await vi.waitFor(() => {
        assert.isTrue(frozen(element.graph.scene), "the settled scene's drawn list is frozen");
    });
    return element;
}

/**
 * The middle of the line from a node to its right-hand neighbor, on screen: the middle of its drawn curve when it is
 * curved, which bows away from the straight line between the nodes.
 * @param element - The element.
 * @param at - The left node's number.
 * @returns The point.
 */
function edgePoint(element: Graphty, at: number): Point {
    const { graph } = element;
    const [src, dst] = [`n${String(at)}`, `n${String(at + 1)}`];
    const edge = [...graph.getDataManager().edges.values()].find((e) => e.srcId === src && e.dstId === dst);
    const curve = edge?.drawnCurve ?? null;
    if (curve !== null && curve.length > 0) {
        const middle = curve[Math.floor(curve.length / 2)];
        const root = graph.scene.getTransformNodeByName("graph-root")?.computeWorldMatrix(true);
        return graph.worldToScreen(root === undefined ? middle : Vector3.TransformCoordinates(middle, root));
    }

    const a = element.nodeScreenPosition(src);
    const b = element.nodeScreenPosition(dst);
    if (a?.visible !== true || b?.visible !== true) {
        throw new Error(`the edge from ${src} is not drawn`);
    }

    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** What a click cost, from the press to the frames after the selection changed. */
interface ClickCounts {
    thaws: number;
    freezes: number;
}

/**
 * Click a point with the real mouse, wait until the selection it makes is drawn and the frames after it, and count
 * the thaws and freezes of the drawn list.
 * @param element - The element.
 * @param at - The point.
 * @param modifiers - The keys held.
 * @returns The counts and the edges selected after it.
 */
async function clickCounted(
    element: Graphty,
    at: Point,
    modifiers?: Modifiers,
): Promise<ClickCounts & { edges: string[] }> {
    const { scene } = element.graph;
    await hover(element, at);
    await element.waitForStableFrame();
    await vi.waitFor(() => {
        assert.isTrue(frozen(scene), "the list is frozen before the click");
    });

    const counts = { thaws: 0, freezes: 0 };
    const unfreeze = scene.unfreezeActiveMeshes.bind(scene);
    const freeze = scene.freezeActiveMeshes.bind(scene);
    scene.unfreezeActiveMeshes = () => {
        counts.thaws++;
        return unfreeze();
    };
    scene.freezeActiveMeshes = (...args) => {
        counts.freezes++;
        return freeze(...args);
    };
    try {
        const selected = new Promise<void>((resolve) => {
            const off = element.session.on("selection:changed", () => {
                off();
                resolve();
            });
        });
        await click(element, at, modifiers);
        await selected;
        await drawnFrames(scene, 4);
        await element.waitForStableFrame();
    } finally {
        scene.unfreezeActiveMeshes = unfreeze;
        scene.freezeActiveMeshes = freeze;
    }

    return { ...counts, edges: [...element.session.selection.edges].map(String) };
}

/**
 * Whether a selected edge's band is drawn in the frame on the canvas: a pixel just beside the line, inside the band,
 * differs from the same pixel before.
 * @param element - The element.
 * @param at - The middle of the line.
 * @param offset - How far beside the line, in pixels.
 * @returns The pixel there.
 */
async function pixelBeside(element: Graphty, at: Point, offset: number): Promise<readonly number[]> {
    const picture = pictureOf(element, await readFrame(element.graph));
    return picture.at(at.x, at.y + offset) ?? picture.background;
}

describe("an edge added to or taken out of the selection on the objects path", () => {
    for (const look of LOOKS) {
        it(`keeps the drawn list frozen: ${JSON.stringify(look)}`, async () => {
            const element = await grid(look);
            const middle = (SIDE / 2) * SIDE + SIDE / 2 - 1;
            const first = edgePoint(element, middle);
            const second = edgePoint(element, middle - 2 * SIDE);
            const unmarked = await pixelBeside(element, second, BESIDE);

            // The first selected edge builds the band's batch, which may thaw once.
            const select = await clickCounted(element, first);
            assert.lengthOf(select.edges, 1, "the click selected an edge");

            const add = await clickCounted(element, second, { shift: true });
            assert.lengthOf(add.edges, 2, "the shift-click added the second edge");
            assert.notDeepEqual(await pixelBeside(element, second, BESIDE), unmarked, "the added edge's band is drawn");

            const remove = await clickCounted(element, second, { ctrl: true });
            assert.deepEqual(remove.edges, select.edges, "the ctrl-click took the second edge out");
            assert.deepEqual(await pixelBeside(element, second, BESIDE), unmarked, "the removed edge's band is gone");

            for (const counts of [add, remove]) {
                const seen = JSON.stringify({ select, add, remove });
                assert.strictEqual(counts.thaws, 0, `no thaw: ${seen}`);
                assert.strictEqual(counts.freezes, 0, `no refreeze: ${seen}`);
            }
        });
    }
});
