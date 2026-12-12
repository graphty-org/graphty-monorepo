/**
 * W149 asks a plain-language question of the graph and sees the answer drawn. The question, the
 * query it becomes and undoing what the assistant did all wait on the AI Assistant, so the test
 * prepares the answer the assistant would give (node 1 of the karate club and its neighbors, shown
 * and selected) and walks the part a user does by hand: framing the selection.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W149.
 */
import assert from "node:assert/strict";

export default {
    id: "W149",
    name: "Ask the graph a question in plain language",
    data: "Sample 'Zachary's karate club' (34 nodes, 78 edges)",

    async prepare(p) {
        await p.openSample("Zachary's karate club");
        await p.session(async (s) => {
            const center = s.data.nodes().find((n) => String(n.id) === "1").id;
            // find-a-node: the match selected
            await s.selection.apply({ nodes: [center] }, "replace", { cause: "user" });
            // filter-to-a-neighborhood: the card Filter to neighbors adds (graphty/src/workspace/inspector/NodeValues.tsx)
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "neighborhood", seeds: [center], depth: 1 },
            });
            // select-a-neighborhood: node 1 and every node one hop away
            await s.selection.apply({ neighborsOf: [center], depth: 1 }, "replace", { cause: "user" });
        });
    },

    async walk(u) {
        await u.step("6. Zoom to the selection", async () => {
            await u.click("Camera");
            await u.page.getByRole("menuitem", { name: /^Fit selection/ }).click();
        });
    },

    checks: {
        "what is shown is node 1 and its neighbors, the selection": async (g) => {
            const { visible, selected } = await g.session((s) => ({
                visible: s.data.statistics({ scope: "visible" }).nodeCount,
                selected: s.selection.nodes.length,
            }));
            assert.ok(selected > 1, `node 1 and at least one neighbor are selected (${selected})`);
            assert.equal(visible, selected);
        },
        "the selected nodes are framed: inside the canvas, spanning most of it": async (g) => {
            const frame = await g.element((element) => {
                const box = element.getBoundingClientRect();
                const at = element.session.selection.nodes.map((id) => element.nodeScreenPosition(id));
                return {
                    width: box.width,
                    height: box.height,
                    at: at.map((p) => p && { x: p.x, y: p.y, visible: p.visible }),
                };
            });
            const at = frame.at.filter(Boolean);
            assert.equal(at.length, frame.at.length, "every selected node has a screen position");
            for (const p of at) {
                assert.ok(p.visible, "every selected node is drawn");
                assert.ok(
                    p.x >= 0 && p.x <= frame.width && p.y >= 0 && p.y <= frame.height,
                    `inside the canvas: ${JSON.stringify(p)} in ${frame.width}x${frame.height}`,
                );
            }
            const spanX = Math.max(...at.map((p) => p.x)) - Math.min(...at.map((p) => p.x));
            const spanY = Math.max(...at.map((p) => p.y)) - Math.min(...at.map((p) => p.y));
            assert.ok(
                spanX >= frame.width / 2 || spanY >= frame.height / 2,
                `the selection spans most of the canvas: ${spanX.toFixed(0)}x${spanY.toFixed(0)} of ${frame.width}x${frame.height}`,
            );
        },
    },

    pending: [
        {
            step: 2,
            action: "Ask a plain-language question",
            reason: "the AI Assistant needs a cloud provider key and sends data to that provider; acceptance tests run with no key",
        },
        {
            step: 3,
            action: "Review and edit the generated query before it runs",
            reason: "missing capability natural-language-query: the assistant never shows a query for review",
        },
        {
            step: 7,
            action: "Undo a change the assistant made",
            reason: "depends on step 2: there is no assistant change to undo; undo itself is proven by the undo-and-redo shared step",
        },
    ],
    knownBugs: [],
};
