/**
 * Simulate removing nodes: with nodes (or an edge) selected, Quick actions' Simulate removing works out
 * which nodes would be cut off without changing the graph: the largest piece left is kept and every
 * other node left counts as cut off, edge direction ignored
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Simulate removing nodes").
 */
import assert from "node:assert/strict";

import { openSample } from "../steps.mjs";

const SAMPLE = "Les Miserables";

/**
 * A row found in the Graph place's Find box and picked from its list; Shift adds it to the selection.
 * @param u the user's hands
 * @param text what to type
 * @param option the row's name, a string or a pattern
 * @param adding whether to add it to the selection
 */
async function findAndPick(u, text, option, adding) {
    await u.page.getByRole("combobox", { name: "Find", exact: true }).click();
    await u.key("Control+a");
    await u.type(text);
    await u.page
        .getByRole("listbox", { name: "Find results" })
        .getByRole("option", typeof option === "string" ? { name: option, exact: true } : { name: option })
        .first()
        .click(adding ? { modifiers: ["Shift"] } : {});
}

/**
 * Quick actions, Simulate removing typed, then Enter.
 * @param u the user's hands
 */
async function simulateRemoving(u) {
    await u.click("Quick actions");
    await u.page.getByRole("combobox", { name: "Search commands" }).waitFor();
    await u.type("Simulate removing");
    await u.page.getByRole("option", { name: "Simulate removing", exact: true }).waitFor();
    await u.key("Enter");
}

/**
 * The nodes left out of the largest piece once some nodes and edges are taken away.
 * @param ids every node id
 * @param edges every edge ({ id, source, target })
 * @param nodes the nodes taken away
 * @param gone the edges taken away, by id
 * @returns the cut-off nodes, sorted
 */
function cutOff(ids, edges, nodes, gone) {
    const left = ids.filter((id) => !nodes.includes(id));
    const parent = new Map(left.map((id) => [id, id]));
    const root = (id) => {
        let r = id;
        while (parent.get(r) !== r) r = parent.get(r);
        return r;
    };
    for (const e of edges)
        if (!gone.includes(e.id) && parent.has(e.source) && parent.has(e.target))
            parent.set(root(e.source), root(e.target));
    const sizes = new Map();
    for (const id of left) sizes.set(root(id), (sizes.get(root(id)) ?? 0) + 1);
    const largest = [...sizes.entries()].sort((a, b) => b[1] - a[1])[0][0];
    return left.filter((id) => root(id) !== largest).sort();
}

/**
 * In the page: the removal-impact run, what it took away and cut off, and the graph.
 * @param s the session
 * @returns the run's status, what it took away and cut off, the counts, ids and edges
 */
function removalFacts(s) {
    const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
    return {
        status: run?.status,
        nodes: (run?.params.nodes ?? []).map(String),
        edges: (run?.params.edges ?? []).map(String),
        cut: (run?.result?.memberIds() ?? []).map(String).sort(),
        counts: [s.data.nodes().length, s.data.edges().length],
        ids: s.data.nodes().map((n) => String(n.id)),
        all: s.data.edges().map((e) => ({ id: String(e.id), source: String(e.source), target: String(e.target) })),
    };
}

/**
 * One simulation: select, then Simulate removing.
 * @param label the variant
 * @param select what the user selects, through the Find box
 * @param want what the run must have taken away: { nodes, edges } by count
 * @returns the case
 */
const removalCase = (label, select, want) => ({
    name: label,
    async walk(u) {
        await u.step(`open the ${SAMPLE} sample`, () => openSample(u, SAMPLE));
        await u.step(`select ${label}`, () => select(u));
        await u.step("Quick actions, then Simulate removing", () => simulateRemoving(u));
    },
    checks: {
        "the run took away what was selected": async (g) => {
            const f = await g.session(removalFacts);
            assert.equal(f.status, "succeeded");
            assert.deepEqual({ nodes: f.nodes.length, edges: f.edges.length }, want);
        },
        "the graph still has 77 nodes and 254 edges": async (g) =>
            assert.deepEqual((await g.session(removalFacts)).counts, [77, 254]),
        "the cut-off nodes are those outside the largest piece left": async (g) => {
            const f = await g.session(removalFacts);
            const expected = cutOff(f.ids, f.all, f.nodes, f.edges);
            assert.deepEqual(f.cut, expected);
            assert.ok(expected.length > 0, "the removal cuts something off");
        },
        "the inspector opens the Removal impact result": async (g) =>
            assert.equal(
                await g.page
                    .getByRole("complementary", { name: "Inspector" })
                    .getByRole("heading", { level: 2 })
                    .first()
                    .innerText(),
                "Removal impact",
            ),
        "a Removal impact layer highlights the result": async (g) =>
            assert.ok(
                await g.session((s) => s.styles.list().some((l) => l.name === "Removal impact")),
                "a layer named Removal impact",
            ),
    },
});

export default {
    id: "simulate-removing-nodes",
    name: "Simulate removing nodes",
    cases: [
        removalCase("one node, Valjean", (u) => findAndPick(u, "Valjean", "Valjean", false), { nodes: 1, edges: 0 }),
        removalCase(
            "several nodes, Valjean and Myriel",
            async (u) => {
                await findAndPick(u, "Valjean", "Valjean", false);
                await findAndPick(u, "Myriel", "Myriel", true);
            },
            { nodes: 2, edges: 0 },
        ),
        removalCase(
            "an edge, Napoleon to Myriel",
            (u) => findAndPick(u, "Napoleon", /^(Napoleon -- Myriel|Myriel -- Napoleon)$/, false),
            { nodes: 0, edges: 1 },
        ),
    ],
};
