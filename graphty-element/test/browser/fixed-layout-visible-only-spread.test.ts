/**
 * @file A filter under `layout.visibleOnly` moves no node of the fixed layout (issue #11716).
 *
 * The fixed layout multiplies the data positions by one spread, read from the median edge of the
 * graph it first drew. A filter rebuilds the layout over the shown nodes; that rebuild read the
 * spread again from the shown edges alone, so the shown nodes were drawn at another scale than
 * before the filter, and than the hidden ones.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";

/**
 * Six nodes on a line: the first two gaps are 0.5, the last three are 1. The whole graph's median
 * edge is 1 (spread 3); among a, b and c it is 0.5 (spread 6).
 */
const XS = { a: 0, b: 0.5, c: 1, d: 2, e: 3, f: 4 } as const;
const IDS = Object.keys(XS) as (keyof typeof XS)[];

afterEach(() => {
    document.body.replaceChildren();
});

describe("a filter under Shown nodes only on the fixed layout", () => {
    it("keeps every node at its data position times the spread first drawn", async () => {
        const element: Graphty = document.createElement("graphty-element");
        element.renderer = "webgl";
        element.style.display = "block";
        element.style.width = "400px";
        element.style.height = "300px";
        document.body.appendChild(element);
        await element.updateComplete;
        const { session } = element;
        await session.data.addNodes(IDS.map((id) => ({ id, position: { x: XS[id], y: 0, z: 0 } })));
        await session.data.addEdges(IDS.slice(1).map((id, i) => ({ source: IDS[i], target: id })));
        await session.layout.set("fixed");
        element.graph.setLayoutBehavior({ layout: { visibleOnly: true } });
        await element.graph.waitForSettled();

        for (const id of IDS) {
            assert.closeTo(session.positions.get(id)?.x ?? Number.NaN, XS[id] * 3, 1e-4, `${id} before the filter`);
        }

        await session.visibility.set({ kind: "member", of: { nodes: ["a", "b", "c"] } });
        await element.graph.waitForSettled();

        for (const id of IDS) {
            assert.closeTo(session.positions.get(id)?.x ?? Number.NaN, XS[id] * 3, 1e-4, `${id} after the filter`);
        }
    });
});
