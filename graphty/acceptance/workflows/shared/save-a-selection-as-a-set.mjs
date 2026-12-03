/**
 * Save a selection as a named set: in the selection workspace (a style layer's Style Nodes...), a
 * card's More menu keeps what the card holds as a set named after the card, for layers, filters and
 * analysis scopes to use (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Save a selection as a named set"). The app offers it only there: a card on a rule (role is
 * board), or a card on the selection (Is in).
 */
import assert from "node:assert/strict";

import { addCondition, filterValues, newLayer, openFile, openWhich, selectWhere } from "../steps.mjs";

/**
 * The layer's selection workspace ("Layer 1 / Which nodes").
 * @param u the user's hands
 * @returns the workspace, as a locator
 */
const workspace = (u) => u.page.getByRole("dialog", { name: / \/ Which nodes$/ });

/**
 * The card's More menu, then Save as set, then the workspace's Done: while the workspace is open
 * the drawing shows its preview, not the graph.
 * @param u the user's hands
 * @param card the card's letter
 */
async function saveAsSet(u, card) {
    await u.click(`More for ${card}`);
    await u.page.getByRole("menuitem", { name: /^Save as set/ }).click();
    await workspace(u).getByRole("button", { name: "Done", exact: true }).click();
}

/**
 * The check that one set named after the card holds exactly the board members.
 * @param name the set's name
 * @returns the checks
 */
const savesBoard = (name) => ({
    [`a set named ${name} holds exactly the board members`]: async (g) => {
        const { sets, board } = await g.session((s) => ({
            sets: s.sets.list().map((set) => ({
                name: set.name,
                nodes: set.definition.kind === "fixed" ? set.definition.nodes.map(String).sort() : set.definition,
            })),
            board: s.data
                .nodes()
                .filter((n) => n.role === "board")
                .map((n) => String(n.id))
                .sort(),
        }));
        assert.ok(board.length > 0);
        assert.deepEqual(sets, [{ name, nodes: board }]);
    },
});

export default {
    id: "save-a-selection-as-a-set",
    name: "Save a selection as a named set",
    cases: [
        {
            name: "from a rule",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("a new layer, Style Nodes..., role is board", async () => {
                    await newLayer(u);
                    await u.key("Escape");
                    await addCondition(u, "role");
                    await filterValues(u, "role", ["board"]);
                });
                await u.step("More for A, Save as set, Done", () => saveAsSet(u, "A"));
            },
            checks: savesBoard("A"),
        },
        {
            name: "from a selection",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("Find role:board, its Values row: the board is selected", () =>
                    selectWhere(u, "role", "board"),
                );
                await u.step("a new layer, Style Nodes..., Is in, Reference: the selection", async () => {
                    await newLayer(u);
                    await u.key("Escape");
                    await openWhich(u);
                    await addCondition(u, "Is in");
                    await workspace(u).getByRole("button", { name: "Reference" }).last().click();
                    await u.page
                        .getByRole("listbox", { name: "References" })
                        .getByRole("option", { name: /^Selected/ })
                        .first()
                        .click();
                });
                await u.step("More for A, Save as set, Done", () => saveAsSet(u, "A"));
            },
            checks: savesBoard("A"),
        },
    ],
};
