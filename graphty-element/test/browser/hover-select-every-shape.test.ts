/**
 * @file Hover and click pick the node that is drawn, for every node shape, on both render paths, in both views and at
 * every size (issue #11056). Each case reads the node's drawn edge from the canvas -- the rightmost drawn pixel on
 * the row through its center -- never from its shape's geometry: at the center (when the shape draws it) and two
 * pixels inside that edge, `elementAt` names the node, a real pointer move hovers it and a real click selects exactly
 * it; two pixels outside that edge nothing is hovered. A shape picked by its bounding box hovers outside its edge,
 * and a thin shape a pick misses fails inside it.
 *
 * Under overlap, the pointer on the visibly front node of two that overlap by half picks the front one, in both
 * views, after the camera moves and after the nodes move.
 *
 * All input is real mouse input (test/helpers/real-input.ts); what is asserted is what a reader sees through the
 * public API and the canvas.
 */

import "../../src/graphty-element";

import { afterAll, assert, beforeAll, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import type { RenderPath } from "../../src/meshes/NodeBatch";
import { hoverUnderStillPointer } from "../../src/NodeBehavior";
import { NODE_SHAPES } from "../../src/session/styles/fileStyles/shapes";
import { sphereGlb } from "../fixtures/models/fixtures";
import { type Pixel, rowAt } from "../helpers/canvas-pixels";
import { click, drag, hover, nextFrame, type Point, wheel } from "../helpers/real-input";
import { nextModelEvent } from "./models/helpers";

/** Inside the test frame's viewport, where the real pointer reaches. */
const WIDTH = 400;
const HEIGHT = 300;
/** Where the pointer rests between cases: a corner no node reaches. */
const AWAY: Point = { x: 6, y: 6 };
/**
 * How far inside the rightmost drawn pixel "just inside" is, in CSS pixels: past that pixel's antialiased blend, which
 * may lie outside the shape's geometry.
 */
const INSIDE = 2;
/** How far a channel may differ from the background before a pixel counts as drawn. */
const DRAWN = 24;
/** How far a channel must differ for a pixel to count as solidly drawn, not an antialiased fringe. */
const SOLID = 96;

const SHAPES = [...NODE_SHAPES.keys()];
const PATHS: readonly RenderPath[] = ["objects", "batched"];
const VIEWS = ["2d", "3d"] as const;
const SIZES: readonly { name: string; set: Record<string, unknown> }[] = [
    { name: "size 0.2", set: { "node.size": 0.2, "node.sizeSpace": "scene" } },
    { name: "size 1", set: { "node.size": 1, "node.sizeSpace": "scene" } },
    { name: "size 8", set: { "node.size": 8, "node.sizeSpace": "scene" } },
    { name: "screen-sized", set: { "node.size": 1, "node.sizeSpace": "screen" } },
];

/**
 * Cases known to fail, keyed by path, view and case, each naming its issue. Such a case runs as `it.fails`: it passes
 * while the defect stands and fails once it is fixed, which tells the fix to take its entry out.
 */
const KNOWN_DEFECTS: ReadonlyMap<string, string> = new Map<string, string>([]);

/**
 * A mounted element on a render path and view, with nothing in it.
 * @param path - The render path.
 * @param view - The view.
 * @returns The element.
 */
async function mounted(path: RenderPath, view: "2d" | "3d"): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.cssText = `display:block;width:${String(WIDTH)}px;height:${String(HEIGHT)}px`;
    element.renderPath = path;
    element.viewMode = view;
    document.body.appendChild(element);
    await element.updateComplete;
    await element.waitForSettled();
    return element;
}

/**
 * Wait until what was asked is drawn.
 * @param element - The element.
 */
async function drawn(element: Graphty): Promise<void> {
    await element.session.styles.settled();
    await element.waitForSettled();
    await element.waitForStableFrame();
}

/**
 * Whether a pixel differs from the background.
 * @param pixel - The pixel.
 * @param background - The background's.
 * @param bar - How far a channel must differ.
 * @returns True when drawn on.
 */
function isDrawn(pixel: Pixel, background: Pixel, bar = DRAWN): boolean {
    return [0, 1, 2].some((c) => Math.abs(pixel[c] - background[c]) > bar);
}

/** Where one node is drawn on the row through its center, read from the canvas. */
interface DrawnRow {
    /** Its center. */
    readonly center: Point;
    /** Whether the center pixel is drawn. */
    readonly centerDrawn: boolean;
    /** The right side of the rightmost drawn pixel on the row, in CSS pixels; undefined when nothing is drawn. */
    readonly edge: number | undefined;
    /**
     * Just inside the rightmost solidly drawn pixel, in CSS pixels: {@link INSIDE} pixels in, or the middle of the solid
     * run that ends there when the run is narrower than twice that (a thin arm of a shape, or a node a few pixels wide).
     */
    readonly inside: number;
}

/**
 * Read the row through a node's center.
 * @param element - The element.
 * @param id - The node, alone on the canvas.
 * @returns What is drawn.
 */
async function drawnRow(element: Graphty, id: string): Promise<DrawnRow> {
    const at = element.nodeScreenPosition(id);
    if (at?.visible !== true) {
        throw new Error(`node ${id} is not on screen`);
    }

    const center = { x: at.x, y: at.y };
    const { row, scale } = await rowAt(element, center.y);
    const background = row[0];
    let last = -1;
    for (let x = row.length - 1; x >= 0; x--) {
        if (isDrawn(row[x], background)) {
            last = x;
            break;
        }
    }

    // The inside point is taken on the rightmost run of solidly drawn pixels, never on an antialiased fringe the
    // shape's geometry only grazes. A node a pixel or two across whose center falls between pixels may draw no pixel
    // solidly: then its whole drawn run is what a reader sees of it.
    let solid = last;
    while (solid >= 0 && !isDrawn(row[solid], background, SOLID)) {
        solid--;
    }

    const bar = solid < 0 ? DRAWN : SOLID;
    solid = solid < 0 ? last : solid;
    let first = solid;
    while (first > 0 && isDrawn(row[first - 1], background, bar)) {
        first--;
    }

    const run = (solid + 1 - first) / scale;
    return {
        center,
        centerDrawn: isDrawn(row[Math.round(center.x * scale)], background),
        edge: last < 0 ? undefined : (last + 1) / scale,
        inside: (solid + 1) / scale - Math.min(INSIDE, run / 2),
    };
}

/**
 * Hover a point and let the hover land.
 * @param element - The element.
 * @param point - Where.
 * @returns The hovered node afterwards.
 */
async function hovered(element: Graphty, point: Point): Promise<string | number | null | undefined> {
    await hover(element, point);
    await element.waitForStableFrame();
    await element.waitForStableFrame();
    return element.session.selection.hovered;
}

/**
 * Click a point and let the selection land.
 * @param element - The element.
 * @param point - Where.
 * @returns The selected nodes afterwards.
 */
async function clicked(element: Graphty, point: Point): Promise<(string | number)[]> {
    await click(element, point);
    await element.waitForStableFrame();
    return [...element.session.selection.nodes];
}

/**
 * Assert a point picks the node: `elementAt`, a hover and a click all name it, and a click away clears it again.
 * @param element - The element.
 * @param id - The node.
 * @param point - Where.
 * @param where - The point's name, for messages.
 */
async function assertPicks(element: Graphty, id: string, point: Point, where: string): Promise<void> {
    assert.deepEqual(element.elementAt(point), { kind: "node", id }, `elementAt ${where} names the node`);
    assert.strictEqual(await hovered(element, point), id, `a pointer ${where} hovers the node`);
    assert.deepEqual(await clicked(element, point), [id], `a click ${where} selects exactly the node`);
    assert.deepEqual(await clicked(element, AWAY), [], "a click on the background clears the selection");
}

for (const path of PATHS) {
    for (const view of VIEWS) {
        describe(`every node shape, ${path} path, ${view} view`, () => {
            let element: Graphty;
            let sweep: string;

            beforeAll(async () => {
                element = await mounted(path, view);
                await element.session.data.addNodes([{ id: "n", position: { x: 0, y: 0, z: 0 } }]);
                await element.graph.setLayout("fixed", { dim: view === "2d" ? 2 : 3 });
                ({ id: sweep } = await element.session.styles.add({
                    name: "sweep",
                    target: "node",
                    selector: { match: "everything" },
                    set: { "node.shape": "rectangle", ...SIZES[2].set },
                }));
                await drawn(element);
                // The camera frames the largest size once and stays there, so every size draws at its own scale.
                await element.zoomToNodes(["n"]);
                await drawn(element);
            });

            afterAll(() => {
                element.remove();
            });

            for (const size of SIZES) {
                for (const shape of SHAPES) {
                    const name = `${shape}, ${size.name}`;
                    const defect = KNOWN_DEFECTS.get(`${path} ${view} ${name}`);
                    (defect === undefined ? it : it.fails)(name, async () => {
                        await element.session.styles.update(sweep, {
                            set: { "node.shape": shape, ...size.set },
                        });
                        await hovered(element, AWAY);
                        await drawn(element);
                        const row = await drawnRow(element, "n");
                        if (row.edge === undefined) {
                            // A shape with no body draws nothing, and nothing is there to pick.
                            assert.strictEqual(shape, "none", `${shape} draws on the row through its center`);
                            assert.isNull(element.elementAt(row.center), "elementAt on an undrawn node is null");
                            assert.isNull(await hovered(element, row.center), "an undrawn node is not hovered");
                            return;
                        }

                        if (row.centerDrawn) {
                            await assertPicks(element, "n", row.center, "at the center");
                        }

                        await assertPicks(element, "n", { x: row.inside, y: row.center.y }, "just inside its edge");
                        const outside = { x: row.edge + 2, y: row.center.y };
                        assert.isNull(element.elementAt(outside), "elementAt 2 px outside the drawn edge is null");
                        assert.isNull(await hovered(element, outside), "a pointer 2 px outside hovers nothing");
                    });
                }
            }
        });
    }
}

describe("the front node of two that overlap", () => {
    for (const path of PATHS) {
        for (const view of VIEWS) {
            const defect = KNOWN_DEFECTS.get(`${path} ${view} overlap`);
            (defect === undefined ? it : it.fails)(
                `picks the visibly front one, ${path} path, ${view} view`,
                async () => {
                    const element = await mounted(path, view);
                    try {
                        // b sits nearer the camera in 3D and is added last in 2D; which one is in front is read from the
                        // canvas, not assumed.
                        await element.session.data.addNodes([
                            { id: "a", position: { x: 0, y: 0, z: 0 } },
                            { id: "b", position: { x: 1, y: 0, z: 1 } },
                        ]);
                        await element.graph.setLayout("fixed", { dim: view === "2d" ? 2 : 3 });
                        await element.session.styles.add({
                            name: "colors",
                            target: "node",
                            selector: { match: "everything" },
                            set: { "node.size": 2, "node.shape": "rectangle" },
                        });
                        await element.session.styles.add({
                            name: "a red",
                            target: "node",
                            selector: { match: "ids", nodes: ["a"] },
                            set: { "node.color": "#FF0000" },
                        });
                        await element.session.styles.add({
                            name: "b blue",
                            target: "node",
                            selector: { match: "ids", nodes: ["b"] },
                            set: { "node.color": "#0000FF" },
                        });
                        await drawn(element);
                        await element.zoomToNodes(["a", "b"]);
                        await drawn(element);

                        await assertFrontPicked(element, "at rest");

                        await drag(element, { x: 30, y: HEIGHT - 30 }, { x: 90, y: HEIGHT - 50 });
                        await drawn(element);
                        await assertFrontPicked(element, "after the camera moved");

                        await element.session.data.updateNodes([
                            { id: "a", values: { position: { x: 2, y: 1, z: 0 } } },
                            { id: "b", values: { position: { x: 3, y: 1, z: 1 } } },
                        ]);
                        await drawn(element);
                        await assertFrontPicked(element, "after the nodes moved");
                    } finally {
                        element.remove();
                    }
                },
            );
        }
    }
});

/**
 * At the middle of the overlap of a and b, the node whose color the canvas shows there is the one picked and hovered.
 * @param element - The element, drawing red a and blue b overlapping.
 * @param when - The moment, for messages.
 */
async function assertFrontPicked(element: Graphty, when: string): Promise<void> {
    const a = element.nodeScreenPosition("a");
    const b = element.nodeScreenPosition("b");
    if (a?.visible !== true || b?.visible !== true) {
        throw new Error(`a node is off screen ${when}`);
    }

    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const { row, scale } = await rowAt(element, middle.y);
    const pixel = row[Math.round(middle.x * scale)];
    let front: string | undefined;
    if (pixel[0] > pixel[2] + 60) {
        front = "a";
    } else if (pixel[2] > pixel[0] + 60) {
        front = "b";
    }

    assert.isDefined(front, `the overlap shows one node's color ${when} (read ${pixel.join(",")})`);
    assert.deepEqual(element.elementAt(middle), { kind: "node", id: front }, `elementAt picks ${front} ${when}`);
    await hover(element, AWAY);
    assert.strictEqual(await hovered(element, middle), front, `the pointer hovers ${front} ${when}`);
    assert.deepEqual(await clicked(element, middle), [front], `a click selects ${front} ${when}`);
    await clicked(element, AWAY);
}

/**
 * Two nodes side by side on a render path, drawn, with layers added first.
 * @param path - The render path.
 * @param view - The view.
 * @param set - What a layer on every node sets, besides a size of 2.
 * @returns The element; the caller removes it.
 */
async function twoApart(path: RenderPath, view: "2d" | "3d", set: Record<string, unknown> = {}): Promise<Graphty> {
    const element = await mounted(path, view);
    await element.session.data.addNodes([
        { id: "a", position: { x: -2, y: 0, z: 0 } },
        { id: "b", position: { x: 2, y: 0, z: 0 } },
    ]);
    await element.graph.setLayout("fixed", { dim: view === "2d" ? 2 : 3 });
    await element.session.styles.add({
        name: "nodes",
        target: "node",
        selector: { match: "everything" },
        set: { "node.size": 2, "node.shape": "rectangle", ...set },
    });
    await drawn(element);
    await element.zoomToNodes(["a", "b"]);
    await drawn(element);
    return element;
}

/**
 * A node's center on screen.
 * @param element - The element.
 * @param id - The node.
 * @returns The point.
 */
function centerOf(element: Graphty, id: string): Point {
    const at = element.nodeScreenPosition(id);
    if (at?.visible !== true) {
        throw new Error(`node ${id} is not on screen`);
    }

    return { x: at.x, y: at.y };
}

describe("hover follows what is under the pointer", () => {
    for (const path of PATHS) {
        const known = (defect: string): string | undefined => KNOWN_DEFECTS.get(`${path} ${defect}`);

        (known("one move") === undefined ? it : it.fails)(
            `reports one change when a move goes straight from one node onto another, ${path} path`,
            async () => {
                const element = await twoApart(path, "2d");
                try {
                    assert.strictEqual(await hovered(element, centerOf(element, "a")), "a");
                    const changes: (string | number | null)[][] = [];
                    const off = element.session.on("selection:hover-changed", ({ before, after }) => {
                        changes.push([before, after]);
                    });
                    assert.strictEqual(await hovered(element, centerOf(element, "b")), "b");
                    off();
                    assert.deepEqual(
                        changes,
                        [["a", "b"]],
                        "one change, from a to b, with no hover of nothing between",
                    );
                } finally {
                    element.remove();
                }
            },
        );

        (known("wheel") === undefined ? it : it.fails)(
            `drops the hover when a wheel zoom moves the node out from under a still pointer, ${path} path`,
            async () => {
                const element = await twoApart(path, "2d");
                // Zoomed about the canvas's center, not the pointer, so the node moves out from under it.
                element.zoomToPointer = false;
                try {
                    const a = centerOf(element, "a");
                    // Just inside a's left edge, away from the canvas's center: zooming out about the center pulls that
                    // edge toward the center, out from under the pointer.
                    const { row, scale } = await rowAt(element, a.y);
                    const background = row[0];
                    let edge = Math.round(a.x * scale);
                    while (edge > 0 && isDrawn(row[edge - 1], background)) {
                        edge--;
                    }

                    const point = { x: edge / scale + INSIDE, y: a.y };
                    assert.strictEqual(await hovered(element, point), "a", "the pointer starts on a");
                    for (let turn = 0; turn < 4; turn++) {
                        await wheel(element, point, 400);
                        await element.waitForStableFrame();
                    }

                    await drawn(element);
                    await element.waitForStableFrame();
                    const under = element.elementAt(point);
                    assert.notDeepEqual(
                        under,
                        { kind: "node", id: "a" },
                        "the zoom moved a out from under the pointer",
                    );
                    assert.strictEqual(
                        element.session.selection.hovered,
                        under?.kind === "node" ? under.id : null,
                        "hovered names what is under the still pointer",
                    );
                } finally {
                    element.remove();
                }
            },
        );

        it(`drops the hover when a camera call moves the node out from under a still pointer, ${path} path`, async () => {
            const element = await twoApart(path, "2d");
            try {
                const point = centerOf(element, "a");
                assert.strictEqual(await hovered(element, point), "a", "the pointer starts on a");
                await element.zoomToNodes(["b"]);
                await drawn(element);
                await element.waitForStableFrame();
                const under = element.elementAt(point);
                assert.notDeepEqual(under, { kind: "node", id: "a" }, "the camera moved a out from under the pointer");
                assert.strictEqual(
                    element.session.selection.hovered,
                    under?.kind === "node" ? under.id : null,
                    "hovered names what is under the still pointer",
                );
            } finally {
                element.remove();
            }
        });

        for (const view of VIEWS) {
            (known(`${view} halo`) === undefined ? it : it.fails)(
                `does not hover a node from its outer ring, which no click selects, ${path} path, ${view} view`,
                async () => {
                    const element = await twoApart(path, view, {
                        "node.outerBorderColor": "#FF0000",
                        "node.outerBorderOpacity": 1,
                        "node.outerBorderWidth": 0.25,
                    });
                    try {
                        const a = centerOf(element, "a");
                        const { row, scale } = await rowAt(element, a.y);
                        const background = row[0];
                        // Walk right from a's center to the end of everything drawn for a: its body, then its ring.
                        let x = Math.round(a.x * scale);
                        while (x + 1 < row.length && isDrawn(row[x + 1], background)) {
                            x++;
                        }

                        const point = { x: (x - 1) / scale, y: a.y };
                        const under = element.elementAt(point);
                        const hover = await hovered(element, point);
                        assert.strictEqual(
                            hover,
                            under?.kind === "node" ? under.id : null,
                            "hover and elementAt agree at the outer edge of the ring",
                        );
                        assert.deepEqual(
                            await clicked(element, point),
                            hover === null ? [] : [hover],
                            "a click there selects what the hover named",
                        );
                    } finally {
                        element.remove();
                    }
                },
            );
        }
    }
});

describe("a pointer held still while a layout runs keeps the hover a click there gives (issue #11291)", () => {
    for (const path of PATHS) {
        for (const kind of ["model", "tiny"] as const) {
            it(`${kind} node, ${path} path`, async () => {
                const element = await twoApart(path, "3d");
                try {
                    if (kind === "model") {
                        const asset = await element.session.assets.add(sphereGlb(24, 12));
                        const landed = nextModelEvent(element, (change) => change.state === "drawn");
                        await element.session.styles.add({
                            name: "a model",
                            target: "node",
                            selector: { match: "ids", nodes: ["a"] },
                            set: { "node.model": asset.id },
                        });
                        await landed;
                    } else {
                        // Drawn about a pixel across: hit within the small-node allowance, never exactly.
                        await element.session.styles.add({
                            name: "a tiny",
                            target: "node",
                            selector: { match: "ids", nodes: ["a"] },
                            set: { "node.size": 0.02 },
                        });
                    }

                    await drawn(element);
                    const point = centerOf(element, "a");
                    assert.deepEqual(element.elementAt(point), { kind: "node", id: "a" }, "elementAt names a");
                    assert.strictEqual(await hovered(element, point), "a", "a pointer move hovers a");
                    // What a running layout does each frame, the pointer never moving and nothing moving under it.
                    for (let frame = 0; frame < 6; frame++) {
                        hoverUnderStillPointer(element.graph.scene);
                    }

                    await nextFrame();
                    assert.strictEqual(element.session.selection.hovered, "a", "the still pointer keeps hovering a");
                } finally {
                    element.remove();
                }
            });
        }
    }
});
