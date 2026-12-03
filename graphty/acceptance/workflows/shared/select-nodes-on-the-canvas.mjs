/**
 * Select nodes on the canvas: a click selects a node, Shift-click and Ctrl-click add it (or take it
 * out), Mod+A selects every node and Escape clears the selection
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Select nodes on the canvas").
 *
 * A walk cannot ask the element where it drew a node, so it puts one where it knows: the Find box
 * centers the node it finds (Camera > Focus selected, on by default), and with reduced motion, the
 * reader's system setting the app follows, it is there at once. Focus selected is then switched off
 * and a second node added with a Shift-click on its row in the Find box's list, so the camera stays and the click lands
 * on the first.
 */
import assert from "node:assert/strict";

import { centerNode, clickCanvasCenter, openSample } from "../steps.mjs";

/**
 * Les Miserables with Myriel centered on the canvas and Valjean selected.
 * @param u the user's hands
 */
async function myrielCenteredValjeanSelected(u) {
    await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
    await u.step("Find Myriel: it is centered; Camera > Focus selected off; select Valjean from Find", () =>
        centerNode(u, "Myriel", "Valjean"),
    );
}

/**
 * The check that the selection is exactly these nodes, as the element reports it.
 * @param ids the node ids
 * @returns the checks
 */
const selected = (ids) => ({
    [`the selection is ${ids.length ? ids.join(" and ") : "empty"}`]: async (g) =>
        assert.deepEqual((await g.session((s) => s.selection.nodes.map(String))).sort(), [...ids].sort()),
});

export default {
    id: "select-nodes-on-the-canvas",
    name: "Select nodes on the canvas",
    cases: [
        {
            name: "click",
            async walk(u) {
                await myrielCenteredValjeanSelected(u);
                await u.step("click Myriel", () => clickCanvasCenter(u));
            },
            checks: {
                ...selected(["Myriel"]),
                "the inspector shows Myriel": async (g) =>
                    assert.equal(await g.page.getByRole("heading", { name: "Myriel", level: 2 }).count(), 1),
            },
        },
        {
            name: "Shift-click",
            async walk(u) {
                await myrielCenteredValjeanSelected(u);
                await u.step("Shift-click Myriel", () => clickCanvasCenter(u, ["Shift"]));
            },
            checks: selected(["Valjean", "Myriel"]),
        },
        {
            name: "Ctrl-click",
            async walk(u) {
                await myrielCenteredValjeanSelected(u);
                await u.step("Ctrl-click Myriel", () => clickCanvasCenter(u, ["Control"]));
            },
            checks: selected(["Valjean", "Myriel"]),
        },
        {
            name: "Ctrl-click again takes it out",
            async walk(u) {
                await myrielCenteredValjeanSelected(u);
                await u.step("Ctrl-click Myriel", () => clickCanvasCenter(u, ["Control"]));
                await u.page.getByRole("treeitem", { name: /^Selected, .*\b2 nodes\b/ }).waitFor();
                await u.step("Ctrl-click Myriel again", () => clickCanvasCenter(u, ["Control"]));
            },
            checks: selected(["Valjean"]),
        },
        {
            name: "Mod+A",
            async walk(u) {
                await myrielCenteredValjeanSelected(u);
                await u.step("click Myriel", () => clickCanvasCenter(u));
                await u.step("Control+A", () => u.key("ControlOrMeta+a"));
            },
            checks: {
                "every node is selected": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => [s.selection.nodes.length, s.data.nodes().length]),
                        [77, 77],
                    ),
            },
        },
        {
            name: "Escape",
            async walk(u) {
                await myrielCenteredValjeanSelected(u);
                await u.step("click Myriel", () => clickCanvasCenter(u));
                await u.step("Control+A", () => u.key("ControlOrMeta+a"));
                await u.page.getByRole("treeitem", { name: /^Selected, .*\b77 nodes\b/ }).waitFor();
                await u.step("Escape", () => u.key("Escape"));
            },
            checks: {
                ...selected([]),
                "the Selected layer counts no nodes": async (g) =>
                    assert.equal(await g.page.getByRole("treeitem", { name: /^Selected, .*\b0 nodes\b/ }).count(), 1),
            },
        },
    ],
};
