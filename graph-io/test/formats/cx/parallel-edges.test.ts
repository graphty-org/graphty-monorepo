/**
 * What Cytoscape desktop 3.10.5 draws for parallel edges in CX, where its specimen sheets showed graph-io read
 * otherwise.
 */

import { describe, expect, it } from "vitest";

import { createRegistry } from "../../../src/registry.js";
import { type ExtractedStyles, resolveStyles } from "../../../src/styles/internal.js";

const registry = createRegistry();

/**
 * Imports a CX document of two nodes, `s` left of `t`, joined by two edges from `s` to `t`, with its styles.
 * @param ids - the node ids of `s` and `t`, and the two edges' ids
 * @param idsAs - how the import reads ids (`string`, as graphty-element asks)
 * @param edgeStyle - more of the edges' default visual properties
 * @param nodeStyle - more of the nodes' default visual properties
 * @returns a getter of what graphty draws for an edge property of both edges
 */
async function pair(
    ids: readonly [s: number, t: number, a: number, b: number],
    idsAs?: "string",
    edgeStyle: Record<string, string> = {},
    nodeStyle: Record<string, string> = {},
) {
    const [s, t, a, b] = ids;
    const doc = JSON.stringify([
        {
            nodes: [
                { "@id": s, n: "s" },
                { "@id": t, n: "t" },
            ],
        },
        {
            edges: [
                { "@id": a, s, t },
                { "@id": b, s, t },
            ],
        },
        {
            cartesianLayout: [
                { node: s, x: 0, y: 0 },
                { node: t, x: 100, y: 0 },
            ],
        },
        {
            cyVisualProperties: [
                { properties_of: "nodes:default", properties: { NODE_WIDTH: "20", NODE_HEIGHT: "20", ...nodeStyle } },
                { properties_of: "edges:default", properties: { EDGE_CURVED: "true", ...edgeStyle } },
            ],
        },
        { status: [{ error: "", success: true }] },
    ]);
    const { snapshot, styles } = await registry.importGraph(new TextEncoder().encode(doc), {
        format: "cx",
        styles: true,
        ...(idsAs === undefined ? {} : { ids: idsAs }),
    });
    return (property: string): readonly unknown[] =>
        resolveStyles(styles as ExtractedStyles, "edge", property as never, snapshot);
}

/**
 * The side a bend lies on, left of its edge's direction (1) or right (-1), or null without one.
 * @param bends - an edge's bends
 * @returns the side
 */
function side(bends: unknown): number | null {
    return typeof bends === "string" ? Math.sign(Number(bends.split(" ")[0].split(",")[1])) : null;
}

describe("CX parallel edges fanned by Cytoscape desktop", () => {
    it("bows the fanned edge to the side desktop's hash-ordered creation puts it", async () => {
        // cx-specimen-edges-lines parallel-2 bows up, cx-specimen-mappings-bypass-p10 down, from files whose node
        // and edge order is the same: desktop's CX reader creates nodes as a HashMap of their ids iterates, makes
        // views newest node first, and fans from the node whose view it made first
        const before = await pair([1, 2, 3, 4]);
        expect(before("bends").map(side)).toEqual([1, null]);
        expect(before("bendCurve")[0]).toBe("bezier");
        // the newest edge in hash order stays straight; the other is desktop's cubic toward an anchor twice its fan
        // spacing (10) off the middle, (50, 20), from where the lines to it leave the 20 x 20 boxes, (10, 4) and
        // (90, 4): its middle lies sqrt 2 - 1 of the way from theirs to the anchor, 10.627 off the line. graphty's
        // cubic between the centers leaves each toward the anchor, and puts its middle there (3/8 of 2 x 14.17)
        expect(before("bends")[0]).toBe("0.3542,0.1417 0.6458,0.1417");
        const [[u1, v1], [u2, v2]] = String(before("bends")[0])
            .split(" ")
            .map((p) => p.split(",").map(Number));
        expect((3 * (v1 + v2) * 100) / 8).toBeCloseTo(4 + (Math.SQRT2 - 1) * 16, 1);
        expect(v1 / u1).toBeCloseTo(20 / 50, 3);
        expect(v2 / (1 - u2)).toBeCloseTo(20 / 50, 3);
        const swapped = await pair([2, 1, 3, 4]);
        expect(swapped("bends").map(side)).toEqual([-1, null]);
        // ids read as text are still the file's integers
        const text = await pair([2, 1, 3, 4], "string");
        expect(text("bends").map(side)).toEqual([-1, null]);
    });

    it("ends the fanned curve at an arrowhead's back, as desktop does", async () => {
        // desktop ends the curve under a DELTA 2 (6 + 1) = 14 on from the target's outline (90, 4) toward the anchor
        // (50, 20), at (77.0, 9.2) (cx2-signor-aml's SVG: every arrowed fan ends at its head's back), so the
        // curve's middle lies sqrt 2 - 1 of the way from the middle of (10, 4) and that point to the anchor
        const arrowed = await pair([1, 2, 3, 4], undefined, { EDGE_TARGET_ARROW_SHAPE: "DELTA", EDGE_WIDTH: "1" });
        const [[u1, v1], [u2, v2]] = String(arrowed("bends")[0])
            .split(" ")
            .map((p) => p.split(",").map(Number));
        const back = [90 - (14 * 40) / Math.hypot(40, 16), 4 + (14 * 16) / Math.hypot(40, 16)];
        const bow = Math.SQRT2 - 1;
        expect((100 + 3 * (u1 + u2) * 100) / 8).toBeCloseTo((1 - bow) * ((10 + back[0]) / 2) + bow * 50, 1);
        expect((3 * (v1 + v2) * 100) / 8).toBeCloseTo((1 - bow) * ((4 + back[1]) / 2) + bow * 20, 1);
    });

    it("starts the fanned curve on a hexagon's outline, spaced by its unsquashed height, as desktop does", async () => {
        // desktop draws a w x h hexagon with corners (+-w/2, 0) and (+-w/4, +-h sqrt(3)/4), and its fanned curve
        // leaves that outline (a probe of 8 shapes x 3 sizes in its SVG, within 0.03); it spaces the fan by its
        // NODE_HEIGHT, not the drawn height. For 20 x 20 the anchor is (50, 20) and the line to it leaves the
        // hexagon's lower right side x / 10 + y / 17.32 = 1 at (8.124, 3.250); for 20 x 40 the anchor is (50, 40)
        // and the same side x / 10 + y / 34.64 = 1 at (8.124, 6.499). The box would give (10, 4) and (10, 8)
        const bow = Math.SQRT2 - 1;
        for (const [height, offset, outY] of [
            [20, 20, 3.2496],
            [40, 40, 6.4992],
        ]) {
            const hex = await pair([1, 2, 3, 4], undefined, {}, { NODE_SHAPE: "HEXAGON", NODE_HEIGHT: String(height) });
            const [[u1, v1], [u2, v2]] = String(hex("bends")[0])
                .split(" ")
                .map((p) => p.split(",").map(Number));
            expect((100 + 3 * (u1 + u2) * 100) / 8).toBeCloseTo(50, 2);
            expect((3 * (v1 + v2) * 100) / 8).toBeCloseTo((1 - bow) * outY + bow * offset, 2);
        }
    });

    it("leaves the fan to graphty in a collection, whose elements desktop creates in list order", async () => {
        const doc = JSON.stringify([
            { cySubNetworks: [{ "@id": 9, nodes: "all", edges: "all" }] },
            { nodes: [{ "@id": 1 }, { "@id": 2 }] },
            {
                edges: [
                    { "@id": 3, s: 1, t: 2 },
                    { "@id": 4, s: 1, t: 2 },
                ],
            },
            {
                cartesianLayout: [
                    { node: 1, x: 0, y: 0, view: 9 },
                    { node: 2, x: 100, y: 0, view: 9 },
                ],
            },
            { status: [{ error: "", success: true }] },
        ]);
        const { snapshot, styles } = await registry.importGraph(new TextEncoder().encode(doc), {
            format: "cx",
            styles: true,
        });
        const bends = resolveStyles(styles as ExtractedStyles, "edge", "bends", snapshot);
        expect(bends.every((v) => v === null)).toBe(true);
    });
});
