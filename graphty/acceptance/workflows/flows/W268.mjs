/**
 * W268 Diagnose Misclassified Nodes: a citation graph of 120 papers (fixtures/cora-like-edges.csv,
 * fixtures/cora-like-nodes.csv with label, prediction and whether it was right), colored by label,
 * with the 12 errors filtered. The walk opens one error's two-hop neighborhood, shows the legend,
 * selects the neighbors to read their labels and notes the diagnosis.
 *
 * The node table's "label" column is the paper's class, not its name, so the load names each paper
 * by its id (the Fields' Name set to none), as a reader whose papers all read "Methods" would.
 *
 * Step 14 is walked before step 10: its note needs the error node selected, and select-all is then
 * the last action, so the Summary still holds the neighbors' label counts at the end.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W268.
 */
import assert from "node:assert/strict";

import { bindStyle, filterCard, legendShows, loadTables, look, oneNoteOn } from "../prepare-data.mjs";
import { addNote, filterToNeighbors, findNode, legend, neighborhood, place, setHops, useFilter } from "../steps.mjs";

/**
 * The inspector's Summary of the selection.
 * @param page the page
 * @returns its locator
 */
const summary = (page) =>
    page.getByRole("complementary", { name: "Inspector" }).getByRole("group", { name: "Summary", exact: true });

// the first misclassified paper of the fixture: labeled Methods, cited among Theory papers
const ERROR = "P005";

export default {
    id: "W268",
    name: "Diagnose Misclassified Nodes",
    data: "fixtures/cora-like-edges.csv (120 papers, 300 citations) and fixtures/cora-like-nodes.csv (3 labels; 12 papers with correct 'no')",

    async prepare(p) {
        await loadTables(p, {
            nodes: "cora-like-nodes.csv",
            edges: "cora-like-edges.csv",
            roles: { nodes: { key: "id", label: null }, edges: { source: "source", target: "target" } },
            directed: true,
        });
        await bindStyle(p, "node.color", "label");
        await filterCard(p, {
            name: "Errors",
            side: "nodes",
            steps: [{ op: "keep", rule: { kind: "categories", attribute: "data.correct", values: ["no"] } }],
        });
        const errors = await p.session((s) => s.data.nodes({ scope: "visible" }).length);
        assert.equal(errors, 12, "the Errors card keeps the 12 misclassified papers");
    },

    async walk(u) {
        await u.step("6. Show the two-hop neighborhood of one misclassified node", async () => {
            await place(u, "Data");
            await useFilter(u, "Errors", false);
            await findNode(u, ERROR);
            await neighborhood(u, ERROR);
            await setHops(u, 2);
            await filterToNeighbors(u);
        });
        await u.step("9. Show the legend", () => legend(u));
        await u.step("14. Note the diagnosis and the relabel list", async () => {
            await findNode(u, ERROR);
            await addNote(u, "neighbors are mostly Theory; relabel", ["relabel"]);
        });
        await u.step("10. Select the neighbors and read their label counts", async () => {
            await u.key("Escape");
            await u.key("ControlOrMeta+a");
            await summary(u.page).getByRole("group", { name: "Nodes", exact: true }).waitFor();
        });
    },

    checks: {
        "the shown nodes are P005 and its neighbors within 2 hops": async (g) => {
            const { shown, want } = await g.session((s, id) => {
                const near = new Set([id]);
                for (let hop = 0; hop < 2; hop++) {
                    const reached = new Set(near);
                    for (const e of s.data.edges({ scope: "graph" })) {
                        if (reached.has(e.source)) near.add(e.target);
                        if (reached.has(e.target)) near.add(e.source);
                    }
                }
                return {
                    shown: s.data
                        .nodes({ scope: "visible" })
                        .map((n) => n.id)
                        .sort(),
                    want: [...near].sort(),
                };
            }, ERROR);
            assert.deepEqual(shown, want);
        },
        "the Legend region lists one color per label": (g) => legendShows(g, [["node.color", "label"]]),
        "select-all took every shown node, and the Summary's label counts are the selection's": async (g) => {
            const { selected, shown, distribution } = await g.session(async (s) => ({
                selected: s.selection.nodes.map(String).sort(),
                shown: s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
                distribution: (await s.selection.statistics()).attributes.find((a) => String(a.path).endsWith("label"))
                    ?.distribution,
            }));
            assert.deepEqual(selected, shown);
            assert.ok(distribution?.length, "the selection's statistics count labels");
            const text = await summary(g.page).getByRole("group", { name: "label", exact: true }).innerText();
            for (const { value, count } of distribution)
                assert.ok(text.includes(`${value} (${count})`), `${value} (${count}) in "${text}"`);
        },
        "the neighbors' majority label differs from P005's own": async (g) => {
            const { own, distribution } = await g.session(
                async (s, id) => ({
                    own: s.data.node(id).label,
                    distribution: (await s.selection.statistics()).attributes.find((a) =>
                        String(a.path).endsWith("label"),
                    )?.distribution,
                }),
                ERROR,
            );
            // P005 is among the selected: its own label counts once less among its neighbors
            const counts = Object.fromEntries(distribution.map((d) => [d.value, d.count - (d.value === own ? 1 : 0)]));
            const majority = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
            assert.notEqual(majority, own, JSON.stringify({ own, counts }));
        },
        "the note tagged relabel is on P005": async (g) => {
            await oneNoteOn(g, ERROR, ["relabel"]);
        },
        "the Errors card keeps 12 nodes when on, and node color has 3 values": async (g) => {
            const card = await g.session((s) => s.visibility.conditionCounts().find((c) => c.nodes)?.nodes);
            assert.equal(card?.matched, 12);
            // the whole graph's colors: the shown neighborhood of P005 holds only two of the labels
            assert.equal(new Set(Object.values(await look(g, "node", "node.color", "graph"))).size, 3);
        },
    },

    pending: [
        {
            step: 4,
            action: "Derive correct / incorrect from label and prediction columns in the app",
            reason: "partial: Combine into a score combines result columns, not data columns; the fixture carries correct",
        },
    ],
    knownBugs: [],
};
