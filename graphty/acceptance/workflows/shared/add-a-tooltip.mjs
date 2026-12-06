/**
 * Add a tooltip: the Everything layer's Text "+", Tooltip, a column; resting the pointer on a node
 * then shows that node's value (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Add a tooltip").
 *
 * The data is five nodes in a plus (fixtures/five-points-in-a-plus.csv): a file with positions
 * opens drawn by Keep positions and framed, so Center is drawn in the middle of the canvas, where
 * the pointer goes.
 */
import assert from "node:assert/strict";

import { everything, openFile } from "../steps.mjs";

export default {
    id: "add-a-tooltip",
    name: "Add a tooltip",
    cases: [
        {
            name: "node tooltip",
            async walk(u) {
                await u.step("open five-points-in-a-plus.csv", () => openFile(u, "five-points-in-a-plus.csv"));
                await u.step("Everything, Text +, Tooltip, Node id (the name column)", async () => {
                    await everything(u);
                    await u.click("Add to node text");
                    await u.page.getByRole("menuitem", { name: /^Tooltip/ }).click();
                    // the file's name column spells each node's id, so the picker lists it as "Node id"
                    await u.page
                        .getByRole("listbox", { name: "Tooltip" })
                        .getByRole("option", { name: "Node id" })
                        .click();
                    await u.page.getByRole("button", { name: "Tooltip source: Node id" }).waitFor();
                });
                await u.step("rest the pointer on Center", async () => {
                    const box = await u.page.getByRole("img", { name: "Graph drawing" }).boundingBox();
                    await u.page.mouse.move(box.x + box.width / 2 - 20, box.y + box.height / 2);
                    await u.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
                });
            },
            checks: {
                "the plus is drawn where its file places it (Keep positions)": async (g) =>
                    assert.equal(await g.session((s) => s.layout.id), "fixed"),
                "the Everything layer's tooltip reads the node id": async (g) =>
                    assert.ok(await g.page.getByRole("button", { name: "Tooltip source: Node id" }).isVisible()),
                "every node's tooltip is its name": async (g) => {
                    const tips = await g.session((s) =>
                        s.data.nodes().map((n) => [n.name, s.styles.explain({ node: n.id }).merged["node.tooltip"]]),
                    );
                    for (const [name, tip] of tips) assert.equal(tip, name, JSON.stringify(tips));
                },
                "the pointer rests on Center": async (g) =>
                    assert.equal(await g.session((s) => s.selection.hovered), "Center"),
                // graphty-element draws a node's tooltip on the canvas (a text plane over the node,
                // graphty-element/src/Node.ts showTooltip), not as an HTML element, so there is no
                // role="tooltip" in the page. The node's `tooltip` is the drawn text, set only while
                // the pointer rests on it, and `tooltipText` is the words it draws.
                "a tooltip saying Center is shown": async (g) => {
                    const shown = await g.element((e) => {
                        const node = e.graph.getNode("Center");
                        return { drawn: node?.tooltip !== undefined, text: node?.tooltipText };
                    });
                    assert.deepEqual(shown, { drawn: true, text: "Center" });
                },
            },
        },
        {
            name: "edge tooltip",
            pending: [
                {
                    step: 1,
                    action: "Edge tab, Text +, Tooltip, a column; rest the pointer on an edge",
                    reason: "edge tooltips are behind the file-styles experiment, and this test runs the app with no experiments on",
                },
            ],
        },
    ],
};
