/**
 * Where each program lays out a file that stores no positions (`ownLayouts`), where a node sits is each layout's own,
 * but how large the nodes are beside the whole drawing is what a reader sees at one frame size: a drawing spread 1.6
 * times wider than the program's draws every node too small to read, which the comparator passed (issue #11110).
 */
import { assert, describe, it } from "vitest";

import { compareOracle } from "./compare-oracle";
import type { PNode, PScene, Pt } from "./primitives";

const IDS = Array.from({ length: 12 }, (_, i) => `n${String(i)}`);
const GRID: Pt[] = IDS.map((_, i): Pt => [375 + 150 * (i % 4), 300 + 150 * Math.floor(i / 4)]);
/** The same places, assigned to other nodes: a layout no similarity relates to the grid. */
const SHUFFLED: Pt[] = [7, 2, 11, 4, 9, 0, 5, 10, 3, 8, 1, 6].map((k) => GRID[k]);
const CENTER: Pt = [600, 450];

/**
 * The twelve nodes, each 40 across, at their places spread `spread` times about the canvas's center.
 * @param side - whose drawing
 * @param places - where each node is
 * @param spread - how much wider than `places` the drawing runs
 * @returns the scene
 */
function drawing(side: PScene["side"], places: Pt[], spread = 1): PScene {
    const nodes = IDS.map((id, i): PNode => ({
        id,
        cx: CENTER[0] + (places[i][0] - CENTER[0]) * spread,
        cy: CENTER[1] + (places[i][1] - CENTER[1]) * spread,
        w: 40,
        h: 40,
        shape: "ellipse",
        fill: { color: "#cccccc", opacity: 1, gradient: null },
        stroke: null,
        label: null,
    }));
    return {
        side,
        width: 1200,
        height: 900,
        background: "#ffffff",
        nodes,
        edges: [],
        groups: [],
        texts: [],
        strays: [],
    };
}

describe("node.sizeToExtent where each program lays the file out itself", () => {
    const OWN = { ownLayouts: true } as const;

    it("passes a drawing at the program's extent and fails one spread 1.6 times wider", () => {
        const o = drawing("oracle", GRID);
        const alike = compareOracle("t", o, drawing("graphty", SHUFFLED), null, OWN);
        assert.isTrue(alike.transform?.unrelatedLayout, "the two layouts are each program's own");
        assert.strictEqual(alike.properties["node.sizeToExtent"].passRate, 1);
        assert.isUndefined(alike.failures["node.position"], "where a node sits stays unjudged");

        const spread = compareOracle("t", o, drawing("graphty", SHUFFLED, 1.6), null, OWN);
        assert.isTrue(spread.transform?.unrelatedLayout);
        assert.strictEqual(spread.properties["node.sizeToExtent"].passRate, 0);
    });
});
