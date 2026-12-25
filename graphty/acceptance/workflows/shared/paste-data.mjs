/**
 * Paste data: text on the clipboard becomes a graph through the Data place's Sources "+" > Paste
 * (Mod+V) (design/user-research/app-coverage/acceptance/common-functionality.md, "Paste data").
 *
 * The run's browser is granted clipboard permissions, so the edge list is put on the clipboard as a
 * user would: typed into a text box the page offers (a new note's text), selected and copied. The
 * note is then emptied and closed, so nothing of it is kept. With a graph open, a pasted table
 * arrives on the join screen, where "Add rows" adds it beside the open graph.
 *
 * The web-address case is pending: the run serves only the build and stays offline.
 */
import assert from "node:assert/strict";

import { openSample, place } from "../steps.mjs";

// Five edges between four people, with a header naming the ends.
const EDGE_LIST = ["source,target", "ann,bob", "bob,cal", "cal,ann", "cal,dee", "dee,ann"].join("\n");

/**
 * Puts text on the clipboard as a user would: N for a new note, the text typed into it, select all
 * and copy; then the note emptied and closed with Esc.
 * @param u the user's hands
 * @param text the text to copy
 */
async function copyText(u, text) {
    await u.key("Escape");
    await u.key("n");
    await u.page.getByRole("textbox", { name: "Note", exact: true }).click();
    await u.type(text);
    await u.key("ControlOrMeta+A");
    await u.key("ControlOrMeta+C");
    await u.key("Delete");
    await u.key("Escape");
    await u.page.getByRole("textbox", { name: "Note", exact: true }).waitFor({ state: "detached" });
}

export default {
    id: "paste-data",
    name: "Paste data",
    cases: [
        {
            name: "a comma-separated edge list",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("copy an edge list of 5 rows", () => copyText(u, EDGE_LIST));
                await u.step("Data > Sources '+' > Paste, then Add rows > Add as rows", async () => {
                    await place(u, "Data");
                    await u.click("Add source");
                    await u.page.getByRole("menuitem", { name: "Paste", exact: true }).click();
                    const join = u.page.getByRole("region", { name: "Join Pasted data" });
                    await join.getByRole("tab", { name: "Add rows", exact: true }).click();
                    await join.getByRole("button", { name: "Add as rows", exact: true }).click();
                    await join.waitFor({ state: "detached" });
                });
            },
            checks: {
                "the pasted source holds one edge per pasted row, 5, between the 4 people they name": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => s.data.sources().find((x) => x.name === "Pasted data")?.counts),
                        { nodes: 4, edges: 5 },
                    ),
                "the graph holds the sample's 15 nodes and 20 edges plus the pasted 4 and 5": async (g) =>
                    assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [19, 25]),
            },
        },
        {
            name: "a pasted web address of a graph file",
            pending: [
                {
                    step: 1,
                    action: "Copy a graph file's web address, then Data > Sources '+' > Paste: the file there opens",
                    reason: "the run serves only the build and stays offline, so no graph file is reachable at a web address",
                },
            ],
        },
    ],
};
