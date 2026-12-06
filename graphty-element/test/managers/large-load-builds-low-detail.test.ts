/**
 * @file A node built by a load that takes the graph past `limits.fullDetailTriangleBudget` is built at low detail.
 *
 * WHY. The first style pass over a graph past the budget paints every node no layer gives a detail at "low"
 * (StylePainter's `coarsened`). A node built from the full-detail bootstrap paint then had its mesh disposed and built
 * again by that pass: at 50,000 nodes the rebuild was over a second of opening a file (issue #10556). Built at the
 * detail the pass paints, the pass keeps the mesh.
 */

import { assert, describe, it } from "vitest";

import { FULL_DETAIL_NODE_TRIANGLES } from "../../src/session/limits";
import { sessionBoundDataManager } from "../helpers/session-bound-data-manager";

/** The mesh key a node is drawn from; private to the node, read here as the fact under test. */
function keyOf(node: unknown): string {
    return (node as { meshKey: string }).meshKey;
}

/** The detail a node's mesh was built at; private to the node, read here as the fact under test. */
function detailOf(node: unknown): unknown {
    return (node as { drawnStyle: { shape?: { detail?: unknown } } | null }).drawnStyle?.shape?.detail;
}

/**
 * A data manager whose budget holds exactly `fits` full-detail nodes.
 * @param fits - How many nodes fit the budget.
 * @returns The harness.
 */
function withBudgetFor(fits: number): ReturnType<typeof sessionBoundDataManager> {
    const h = sessionBoundDataManager();
    h.dataManager.renderLimits = {
        ceilings: () => undefined,
        batched: () => false,
        fullDetailTriangleBudget: () => fits * FULL_DETAIL_NODE_TRIANGLES,
    };
    return h;
}

describe("a load past the full-detail budget", () => {
    it("builds every node of the batch at low detail, the first ones included", async () => {
        const h = withBudgetFor(2);
        await h.session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);

        for (const id of ["a", "b", "c"]) {
            const node = h.dataManager.getNode(id);
            assert.strictEqual(keyOf(node), "graphty-bootstrap|low", `node ${id} is built from the low-detail paint`);
            assert.strictEqual(detailOf(node), "low");
        }
    });

    it("builds a batch that fits at full detail", async () => {
        const h = withBudgetFor(3);
        await h.session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);

        assert.strictEqual(keyOf(h.dataManager.getNode("a")), "graphty-bootstrap");
        assert.isUndefined(detailOf(h.dataManager.getNode("a")));
    });
});
