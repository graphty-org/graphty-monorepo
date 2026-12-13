/**
 * W248 Cell-Cell Communication Networks (CellChat, LIANA): sender-receiver links between 8 cell
 * groups (fixtures/cellchat-a.csv, fixtures/cell-groups.csv) on a circle, edge width by weight and
 * node size by cell count. The walk keeps one pathway at a time, then replaces the first condition
 * with the second (fixtures/cellchat-b.csv: 2 sender-receiver pairs new, 3 gone) and reads the
 * receipt.
 *
 * Against the plan: the Before / After switch of step 7 is the source-steps experiment's join
 * workspace, and the runner opens the app with no experiment for one test (tracked as bug
 * workflow-test-cannot-declare-features, #11728), so that part is pending; the replace and its receipt are
 * walked. Step 5's card count is read inside the step, since the replace then changes the edges.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W248.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, cardCount, loadTables, look } from "../prepare-data.mjs";
import { filterDone, filterStep, filterValues, newFilter, place } from "../steps.mjs";

const RECEIPT = "Replaced cellchat-a.csv with cellchat-b.csv";

/**
 * The status line that speaks the replace's receipt.
 * @param u the user's hands, or the readers
 * @returns the status, as a locator
 */
const receipt = (u) =>
    u.page.getByRole("status").filter({ hasText: /^Replaced cellchat-a\.csv with cellchat-b\.csv: / });

export default {
    id: "W248",
    name: "Cell-Cell Communication Networks (CellChat, LIANA)",
    data: "fixtures/cellchat-a.csv (30 links among 8 cell groups, 2 of them self-loops) and fixtures/cell-groups.csv (cells per group)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "cell-groups.csv",
            edges: "cellchat-a.csv",
            roles: { nodes: { key: "id" }, edges: { source: "sender", target: "receiver" } },
            directed: true,
        });
        await applyLayout(p, "circular");
        await bindStyle(p, "edge.width", "weight");
        await bindStyle(p, "node.size", "n_cells");
        const opened = await p.session((s) => ({
            nodes: s.data.nodes().length,
            edges: s.data.edges().length,
            loops: s.data.edges().filter((e) => e.source === e.target).length,
        }));
        assert.deepEqual(opened, { nodes: 8, edges: 30, loops: 2 }, "8 groups and 30 links with both self-loops");
    },

    async walk(u) {
        await u.step("5. Show one pathway at a time: keep only 'CXCL' edges", async () => {
            await newFilter(u, "edges", "All");
            await filterStep(u, "pathway", "Keep");
            await filterValues(u, "pathway", ["CXCL"]);
            await filterDone(u);
            await u.page
                .getByRole("list", { name: "Filters" })
                .getByText(/^10 of 30\b/)
                .first()
                .waitFor();
        });
        await u.step(
            "7. Compare the two conditions: Replace with file... cellchat-b.csv, then the receipt",
            async () => {
                await place(u, "Data");
                await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
                await u.click("cellchat-a.csv menu");
                await u.upload(
                    u.page.getByRole("menuitem", { name: "Replace with file...", exact: true }),
                    "cellchat-b.csv",
                );
                // the receipt, as the status line speaks it (graphty/src/workspace/replace/commands.ts
                // replacedWords); the toast's chips carry a hidden "Edge" word and the toast goes
                // after 6 s, so the status line is what is read. The app says "Not replaced" when the
                // element refuses the copy: wait on either, then require the receipt
                const refused = u.page.getByRole("status").filter({ hasText: /^Not replaced$/ });
                await receipt(u).or(refused).first().waitFor();
                assert.ok(await receipt(u).isVisible(), "the replace went through (the app says Not replaced)");
            },
        );
    },

    checks: {
        "the receipt reports 2 new and 3 removed sender-receiver pairs, and the graph is 8 groups and 29 links": async (
            g,
        ) => {
            assert.equal(await receipt(g).innerText(), `${RECEIPT}: edges +2 -3`);
            const { nodes, edges, loops } = await g.session((s) => ({
                nodes: s.data.nodes({ scope: "graph" }).length,
                edges: s.data.edges({ scope: "graph" }).length,
                loops: s.data.edges({ scope: "graph" }).filter((e) => e.source === e.target).length,
            }));
            assert.deepEqual({ nodes, edges, loops }, { nodes: 8, edges: 29, loops: 2 });
        },
        "the CXCL card still keeps only CXCL edges, now 12 of 29": async (g) => {
            const shown = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.pathway));
            assert.deepEqual([...new Set(shown)], ["CXCL"]);
            assert.deepEqual(await cardCount(g, "edges"), { shown: 12, total: 29 });
        },
        "the layout is circular: every group the same distance from the center": async (g) => {
            const { id, at } = await g.session((s) => ({
                id: s.layout.id,
                at: s.data.nodes({ scope: "graph" }).map((n) => s.positions.get(n.id)),
            }));
            assert.equal(id, "circular");
            const cx = at.reduce((a, p) => a + p.x, 0) / at.length;
            const cy = at.reduce((a, p) => a + p.y, 0) / at.length;
            const r = at.map((p) => Math.hypot(p.x - cx, p.y - cy));
            assert.ok(Math.max(...r) - Math.min(...r) < 1e-3 * Math.max(...r), JSON.stringify(r));
        },
        "edge width follows weight on one scale over shown and hidden pathways alike, and node size follows cell count":
            async (g) => {
                // every edge, hidden pathways too: the scale is the column's, not the shown edges'
                const byW = await g.session((s) =>
                    s.data
                        .edges({ scope: "graph" })
                        .map((e) => ({
                            weight: e.weight,
                            width: s.styles.explain({ edge: e.id }).merged["edge.width"],
                        }))
                        .sort((a, b) => a.weight - b.weight),
                );
                assert.equal(byW.length, 29);
                for (let i = 1; i < byW.length; i++) assert.ok(byW[i].width >= byW[i - 1].width, JSON.stringify(byW));
                const [nodes, sizes] = [await g.session((s) => s.data.nodes()), await look(g, "node", "node.size")];
                const byN = [...nodes].sort((a, b) => a.n_cells - b.n_cells);
                for (let i = 1; i < byN.length; i++) assert.ok(sizes[byN[i].id] >= sizes[byN[i - 1].id]);
                assert.ok(sizes[byN.at(-1).id] > sizes[byN[0].id]);
            },
    },

    pending: [
        {
            step: 7,
            action: "Read the 2 new and 3 removed pairs on the Before / After switch (key B)",
            reason: "the plan runs with ?features=source-steps (the join workspace's Before / After switch), and the runner opens the app with no experiment unless the whole run is given --features source-steps (tracked as bug workflow-test-cannot-declare-features, #11728)",
        },
        {
            step: 7,
            action: "Color the difference network by weight change (increased red, decreased blue)",
            reason: "partial: Before / After marks new, removed and changed keys only, with no weight-difference coloring",
        },
        {
            step: 8,
            action: "Draw a chord diagram",
            reason: "missing: capability layout-circular-chord: no chord layout",
        },
        {
            step: 9,
            action: "Per-sender panels as small multiples",
            reason: "missing: capability network-collection-small-multiples: no small multiples",
        },
    ],
    knownBugs: [
        // the copy is read with fresh guesses, and no guess names sender and receiver the edge ends,
        // so replaceSource refuses cellchat-b.csv and the app says "Not replaced"
        {
            step: "7. Compare the two conditions: Replace with file... cellchat-b.csv, then the receipt",
            bug: 11421,
        },
    ],
};
