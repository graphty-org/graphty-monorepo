/**
 * Read the selection summary: with several nodes selected, the inspector's Summary counts them, the
 * edges joining them, their degree range and how many carry each column, as graphty-element's
 * selection statistics give them
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Read the selection summary").
 */
import assert from "node:assert/strict";

import { findNode, openSample } from "../steps.mjs";

const SAMPLE = "Les Miserables";

/**
 * A node found in the Graph place's Find box and Shift-picked from its list: added to the selection.
 * @param u the user's hands
 * @param name the node's name
 */
async function addFromFind(u, name) {
    await u.page.getByRole("combobox", { name: "Find", exact: true }).click();
    await u.key("Control+a");
    await u.type(name);
    await u.page
        .getByRole("listbox", { name: "Find results" })
        .getByRole("option", { name, exact: true })
        .click({ modifiers: ["Shift"] });
}

const summary = (g) =>
    g.page.getByRole("complementary", { name: "Inspector" }).getByRole("group", { name: "Summary", exact: true });

/**
 * One labeled value of the Summary, as it reads.
 * @param g the readers
 * @param name the label
 * @returns its text
 */
async function valueOf(g, name) {
    const text = await summary(g).getByRole("group", { name, exact: true }).innerText();
    return text.replace(name, "").replaceAll(/\s+/g, " ").trim();
}

/** The checks: the Summary's numbers equal the selection's statistics. */
const summaryChecks = {
    "the Summary's nodes and joining edges equal the selection statistics": async (g) => {
        const st = await g.session(async (s) => structuredClone(await s.selection.statistics()));
        assert.ok(st.nodes >= 2, `${st.nodes} nodes are selected`);
        assert.equal(await valueOf(g, "Nodes"), String(st.nodes));
        assert.equal(await valueOf(g, "Edges joining these nodes"), String(st.inducedEdges));
    },
    "the Summary's degree range equals the selection statistics": async (g) => {
        const st = await g.session(async (s) => structuredClone(await s.selection.statistics()));
        assert.equal(await valueOf(g, "Degree"), `${st.degree.min} to ${st.degree.max}`);
    },
    "each column's line counts the selected nodes carrying it": async (g) => {
        const st = await g.session(async (s) => structuredClone(await s.selection.statistics()));
        for (const a of st.attributes)
            assert.match(await valueOf(g, a.plainName), new RegExp(`^${a.count} of ${st.nodes} have a value`));
    },
};

export default {
    id: "read-the-selection-summary",
    name: "Read the selection summary",
    cases: [
        {
            name: "two nodes",
            async walk(u) {
                await u.step(`open the ${SAMPLE} sample`, () => openSample(u, SAMPLE));
                await u.step("Find Valjean, then Shift-pick Javert", async () => {
                    await findNode(u, "Valjean");
                    await addFromFind(u, "Javert");
                    await u.page.getByRole("heading", { name: "2 nodes selected", level: 2 }).waitFor();
                });
            },
            checks: {
                "the inspector is headed 2 nodes selected": async (g) =>
                    assert.equal(await g.page.getByRole("heading", { name: "2 nodes selected", level: 2 }).count(), 1),
                ...summaryChecks,
            },
        },
        {
            name: "a neighborhood",
            async walk(u) {
                await u.step(`open the ${SAMPLE} sample`, () => openSample(u, SAMPLE));
                await u.step("Find Valjean, then Shift-pick Javert", async () => {
                    await findNode(u, "Valjean");
                    await addFromFind(u, "Javert");
                });
                // Escape clears the Find box, a second Escape in the empty box leaves it for the
                // drawing; G there grows the two to their neighborhood. (One node's neighborhood
                // opens the neighborhood view instead of the Summary.)
                await u.step("Escape twice, then Neighborhood (G)", async () => {
                    await u.key("Escape");
                    await u.key("Escape");
                    await u.key("g");
                    await u.page.getByRole("heading", { name: /^\d+ nodes selected$/, level: 2 }).waitFor();
                });
            },
            checks: {
                "Valjean, Javert and their neighbors are selected": async (g) => {
                    const { selected, expected } = await g.session((s) => {
                        const near = new Set(["Valjean", "Javert"]);
                        for (const e of s.data.edges())
                            for (const [a, b] of [
                                [e.source, e.target],
                                [e.target, e.source],
                            ])
                                if (a === "Valjean" || a === "Javert") near.add(String(b));
                        return { selected: s.selection.nodes.map(String).sort(), expected: [...near].sort() };
                    });
                    assert.deepEqual(selected, expected);
                },
                ...summaryChecks,
            },
        },
    ],
};
