/**
 * @file A layout set before its data, with pre-steps, publishes no coordinate until it has paid them (issue #11843).
 *
 * The start page sets a seeded force layout with 1000 pre-steps before its data import. The pre-steps are owed, and
 * paid on the first frame that has the whole graph. Until then, every write that added nodes published the engine's
 * starting coordinates (the seed's scatter), so `positions.placedCount` reached `positions.count` inside the import,
 * before any frame. A reader that took that as "the graph is placed" read the scatter, and the frame that paid the
 * pre-steps then moved every node -- 38 scene units on Les Miserables. Whether a reader saw it depended on whether it
 * looked before or after that frame.
 *
 * The coordinates are read at every freeze, synchronously inside the write, where no frame can run.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";

const SIZE = 40;
const nodes = Array.from({ length: SIZE }, (_, at) => ({ id: `n${String(at)}` }));
const edges = nodes.slice(1).map((node, at) => ({ source: nodes[Math.floor(at / 2)].id, target: node.id }));
const DATA = JSON.stringify({ nodes, edges });

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Every node's coordinates, row by row.
 * @param element - The element.
 * @returns x, y and z of each row in turn.
 */
function positionsOf(element: Graphty): number[] {
    const { positions } = element.session;
    const out = { x: 0, y: 0, z: 0 };
    const all: number[] = [];
    for (let row = 0; row < positions.count; row++) {
        positions.read(row, out);
        all.push(out.x, out.y, out.z);
    }

    return all;
}

describe.each([
    ["with every experiment off", undefined],
    ["with every experiment on", ["all"]],
])("a seeded layout with pre-steps, set before its data, %s", (_, features) => {
    it("publishes no coordinate before the pre-steps, so its first placed positions are its final ones", async () => {
        const element = document.createElement("graphty-element");
        element.style.cssText = "display:block;width:400px;height:300px";
        if (features !== undefined) {
            element.features = features;
        }

        element.layoutBehavior = { rendering: { onDemand: true }, layout: { preSteps: 1000 } };
        document.body.appendChild(element);
        cleanups.push(() => {
            element.remove();
        });
        await element.updateComplete;

        // Every freeze at which each node reads as placed, read inside the write.
        const placedAtFreeze: number[][] = [];
        element.graph.eventManager.onGraphEvent.add((event) => {
            const { positions } = element.session;
            if (
                event.type === "snapshot-replaced" &&
                positions.count > 0 &&
                positions.placedCount === positions.count
            ) {
                placedAtFreeze.push(positionsOf(element));
            }
        });

        await element.session.layout.set("force", { options: { seed: 9 } });
        await element.session.data.import({ type: "json", config: { data: DATA }, name: "tree.json" });
        await element.session.runs.start("louvain");
        await element.waitForStableFrame();

        const final = positionsOf(element);
        assert.lengthOf(final, 3 * SIZE);
        for (const first of placedAtFreeze) {
            const moved = Math.max(...final.map((value, at) => Math.abs(value - first[at])));
            assert.isBelow(moved, 1e-6, "a node read as placed during the load moved after it");
        }
    });
});
