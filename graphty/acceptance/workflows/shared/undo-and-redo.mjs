/**
 * Undo and redo: the header's Undo (or Control+Z) takes back the last named step, and Redo (or
 * Control+Shift+Z) puts it back (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Undo and redo").
 */
import assert from "node:assert/strict";

import { everything, openSample } from "../steps.mjs";

const STARTING_NODE_COLOR = "#6366F1";

/**
 * The Everything layer's node color box, a color typed and Enter.
 * @param u the user's hands
 * @param color a color word, as a user types it
 */
async function everythingColor(u, color) {
    await everything(u);
    await u.page.getByRole("textbox", { name: /^Node color/ }).click();
    await u.type(color);
    await u.key("Enter");
}

/**
 * The Data place, then the open sample's source menu, then Remove.
 * @param u the user's hands
 */
async function removeTheSource(u) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    await u.page
        .getByRole("list", { name: "Data sources" })
        .getByRole("button", { name: / menu$/ })
        .first()
        .click();
    await u.page.getByRole("menuitem", { name: "Remove", exact: true }).click();
}

/**
 * Every node is drawn in one color.
 * @param color "#RRGGBB"
 * @returns the check
 */
const allNodes = (color) => async (g) =>
    assert.deepEqual(new Set(Object.values(await g.nodeLook("node.color"))), new Set([color]));

/**
 * The graph holds this many nodes and edges.
 * @param nodes the node count
 * @param edges the edge count
 * @returns the check
 */
const size = (nodes, edges) => async (g) => assert.deepEqual(await g.counts(), { nodes, edges });

export default {
    id: "undo-and-redo",
    name: "Undo and redo",
    cases: [
        {
            name: "after a style change, Control+Z",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("color every node red", () => everythingColor(u, "red"));
                await u.step("press Control+Z once Undo names the color change", async () => {
                    await u.page.getByRole("button", { name: /^Undo changing node color/ }).waitFor();
                    await u.key("Control+z");
                });
            },
            checks: {
                "every node is back to the starting color": allNodes(STARTING_NODE_COLOR),
                "Redo offers the color change back": async (g) =>
                    assert.ok(await g.page.getByRole("button", { name: /^Redo changing node color/ }).isEnabled()),
            },
        },
        {
            name: "after a style change, the header's Undo then Redo",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("color every node red", () => everythingColor(u, "red"));
                await u.step("the header's Undo", () =>
                    u.page.getByRole("button", { name: /^Undo changing node color/ }).click(),
                );
                await u.step("the header's Redo", () =>
                    u.page.getByRole("button", { name: /^Redo changing node color/ }).click(),
                );
            },
            checks: {
                "every node is red again": allNodes("#FF0000"),
            },
        },
        {
            name: "after a data change, Control+Z then Control+Shift+Z",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("remove the sample's source in the Data place", () => removeTheSource(u));
                await u.step("press Control+Z once Undo names the removal", async () => {
                    await u.page.getByRole("button", { name: /^Undo removing/ }).waitFor();
                    await u.key("Control+z");
                });
                await u.step("press Control+Shift+Z once Redo names the removal", async () => {
                    await u.page.getByRole("button", { name: /^Redo removing/ }).waitFor();
                    await u.key("Control+Shift+z");
                });
            },
            checks: {
                "the source is removed again: the graph is empty": size(0, 0),
            },
        },
        {
            name: "after a data change, Control+Z",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("remove the sample's source in the Data place", () => removeTheSource(u));
                await u.step("press Control+Z once Undo names the removal", async () => {
                    await u.page.getByRole("button", { name: /^Undo removing/ }).waitFor();
                    await u.key("Control+z");
                });
            },
            checks: {
                "the graph is back to the sample's 15 nodes and 20 edges": size(15, 20),
            },
        },
        {
            name: "after expanding a node from a network source",
            pending: [
                {
                    step: 1,
                    action: "Expand a node from a network source, then Undo takes the expansion back and Redo puts it back",
                    reason: "a network source needs a graph server, and the run serves only the build and stays offline",
                },
            ],
        },
    ],
};
