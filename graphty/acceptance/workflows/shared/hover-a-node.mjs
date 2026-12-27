/**
 * Hover a node: the pointer resting on a node makes it the hovered node, and the Hovered layer
 * counts it (design/user-research/app-coverage/acceptance/common-functionality.md, "Hover a node").
 * The default Hovered layer writes no style (design/ui/studio/owner-decisions.md, 2026-10-12,
 * starting rows), so a fresh project's Hovered layer selects the node but paints nothing on it.
 *
 * The walk puts a node where it knows, as select-nodes-on-the-canvas does: the Find box centers the
 * node it finds. Find also selects it, so Javert stays selected while hovered; the Hovered layer is
 * keyed on the hovered node, not on the selection, so the checks read the hover alone.
 */
import assert from "node:assert/strict";

import { centerNode, hoverCanvasCenter, openSample } from "../steps.mjs";

export default {
    id: "hover-a-node",
    name: "Hover a node",
    cases: [
        {
            name: "node",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Find Javert: it is centered", () => centerNode(u, "Javert"));
                await u.step("rest the pointer on Javert", () => hoverCanvasCenter(u));
            },
            checks: {
                "Javert is the hovered node": async (g) =>
                    assert.equal(await g.session((s) => String(s.selection.hovered)), "Javert"),
                "the Hovered layer counts 1 node": async (g) =>
                    assert.equal(
                        await g.page.getByRole("treeitem", { name: /^Hovered, node layer, 1 node\b/ }).count(),
                        1,
                    ),
            },
        },
        {
            name: "edge",
            pending: [
                {
                    step: 1,
                    action: "Rest the pointer on an edge: the Hovered layer paints it",
                    reason: "the app has no edge Hovered control; graphty-element hovers edges and draws edge tooltips, but no app layer reads an edge hover",
                },
            ],
        },
    ],
};
