/**
 * @file A filter hides through a style layer, on a real canvas: what the filters leave out stays
 * drawn, in the state "filteredOut", and the Filtered Out starting row hides it. Giving that row a
 * faint look ghosts it instead, turning its eye off shows it, and every reader (the counts) still
 * reads what the filters keep. With the working graph on, as the graphty app runs, and off.
 */

import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import type { ElementSession } from "../../src/session/types";
import { readDrawn } from "../fidelity/drawn-scene";
import { nextFrame } from "../helpers/real-input";

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Let the styles repaint and a few frames draw.
 * @param element - The element.
 */
async function settle(element: Graphty): Promise<void> {
    await element.session.styles.settled();
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    for (let frame = 0; frame < 3; frame++) {
        element.graph.scene.render();
        await nextFrame();
    }
}

/**
 * Five nodes on a line, a to e, with the starting rows drawn.
 * @param working - The session's working graph option.
 * @returns The element.
 */
async function line(working: boolean): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.workingGraph = working;
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.config.set({ startingRows: true });
    const ids = ["a", "b", "c", "d", "e"];
    await element.session.data.addNodes(ids.map((id, i) => ({ id, position: { x: i * 3 - 6, y: 0, z: 0 } })));
    await element.session.data.addEdges(ids.slice(1).map((id, i) => ({ src: ids[i], dst: id })));
    await element.graph.setLayout("fixed", { dim: 3 });
    await settle(element);
    return element;
}

/**
 * Each node's drawn state.
 * @param element - The element.
 * @returns Node id to whether it is drawn and its opacity.
 */
function drawn(element: Graphty): Map<string, { shown: boolean; opacity: number }> {
    return new Map(
        [...readDrawn(element.graph).nodes].map(([id, node]) => [id, { shown: node.shown, opacity: node.fillOpacity }]),
    );
}

/**
 * The Filtered Out row's layers, found by name the way a test does (code never does).
 * @param element - The element.
 * @returns The node part and the edge part.
 */
function filteredOutRow(element: Graphty): ReturnType<Graphty["session"]["styles"]["list"]> {
    return element.session.styles.list().filter((layer) => layer.name === "Filtered Out");
}

describe("a filter hides through the Filtered Out style layer", () => {
    for (const working of [true, false]) {
        it(`hides, ghosts and shows what the filter leaves out by the layer (working graph ${working ? "on" : "off"})`, async () => {
            const element = await line(working);
            const row = filteredOutRow(element);
            assert.sameMembers(
                row.map((layer) => layer.target),
                ["node", "edge"],
                "a starting row on the state filteredOut",
            );
            for (const layer of row) {
                assert.deepEqual(layer.selector, { match: "state", state: "filteredOut" });
            }

            await element.session.visibility.set({ kind: "member", of: { nodes: ["a", "b", "c"] } });
            await settle(element);

            // Hidden by the layer, not removed: still in the drawn masks, not shown.
            const { visibility } = element.session as ElementSession;
            const graph = element.session.data.snapshot();
            const d = graph.ids.requireIndex("d");
            assert.isTrue(visibility.drawnMasks.nodes().has(d), "d stays drawn for the layer to hide");
            let now = drawn(element);
            assert.isFalse(now.get("d")?.shown, "the layer hides d");
            assert.isFalse(now.get("e")?.shown, "the layer hides e");
            assert.isTrue(now.get("a")?.shown);
            // Every reader still reads what the filter keeps.
            assert.strictEqual(element.session.visibility.summary.visibleNodes, 3);
            const node = row.find((layer) => layer.target === "node");
            if (!working) {
                // The working graph's readers count only what the filters keep.
                assert.strictEqual(element.session.styles.counts(node?.id ?? "").matched, 2);
            }

            // Ghost is the layer's look.
            for (const layer of row) {
                const t = layer.target;
                await element.session.styles.update(layer.id, {
                    set: { [`${t}.visible`]: true, [`${t}.opacity`]: 0.2 },
                });
            }
            await settle(element);
            now = drawn(element);
            for (const id of ["d", "e"]) {
                assert.isTrue(now.get(id)?.shown, `${id} is drawn as a ghost`);
                assert.closeTo(now.get(id)?.opacity ?? 1, 0.2, 0.01, `${id} is faint`);
            }
            assert.closeTo(now.get("a")?.opacity ?? 0, 1, 0.01, "a keeps its own look");

            // The row's eye off: what the filter leaves out looks as any other.
            await element.session.styles.update(node?.id ?? "", { enabled: false });
            await settle(element);
            now = drawn(element);
            assert.isTrue(now.get("d")?.shown);
            assert.closeTo(now.get("d")?.opacity ?? 0, 1, 0.01);
            assert.strictEqual(element.session.visibility.summary.visibleNodes, 3, "the counts never move");
        });
    }

    it("keeps a held condition's removals drawn, and keeps the filtered out hidden in a branches view", async () => {
        // The working graph off: on, a hold draws nothing outside the view (`visibility.notDrawn`).
        const element = await line(false);
        const session = element.session as ElementSession;
        const { id } = await session.visibility.addCondition({
            effect: "keep",
            rule: { kind: "member", of: { nodes: ["a", "b", "c"] } },
        });
        await settle(element);
        assert.isFalse(drawn(element).get("e")?.shown, "the condition's removals are hidden by the layer");

        // Editing the condition: what it would remove stays drawn, as ghosts, under the Filtered Out row.
        session.visibility.hold(id);
        await settle(element);
        assert.isTrue(drawn(element).get("e")?.shown, "a held condition's removals stay drawn");
        session.visibility.hold(null);
        await settle(element);
        assert.isFalse(drawn(element).get("e")?.shown);

        // A branches view suspends the stack: what the filters leave out stays hidden there.
        const view = session.styles.showBranches({
            rule: {
                kind: "union",
                side: "nodes",
                within: "visible",
                branches: [
                    {
                        start: "none",
                        color: "#009E73",
                        steps: [{ op: "add", rule: { kind: "member", of: { nodes: ["a"] } } }],
                    },
                ],
            },
            rest: "faint",
        });
        await settle(element);
        const now = drawn(element);
        assert.isTrue(now.get("a")?.shown);
        assert.isFalse(now.get("d")?.shown, "d stays hidden in the view");
        assert.isFalse(now.get("e")?.shown, "e stays hidden in the view");
        view.end();
    });
});
