/**
 * W327 Filter, Group, Focus and Expand from a Topic in a Note Graph: a note vault narrowed to the
 * Reading list's neighborhood. Prepared: a "No daily notes" card, nodes colored by folder, the
 * Reading list found and selected, the canvas filtered to its one-hop neighborhood, the path from
 * Paper A to Paper C, a seeded ForceAtlas2 layout and a saved camera. The walk shows the legend.
 * Expanding from a filtered set is missing in the app.
 *
 * Data: fixtures/notes-nodes.csv (21 rows) and fixtures/notes-links.csv (24 typed links), directed.
 * n06 (Reading list) links to n07, n09, n10, t01 and is linked from n02, n08, d02.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W327.
 */
import assert from "node:assert/strict";

import { legendNames, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, loadTables } from "../prepare-data.mjs";

/**
 * The nodes a shortest-path run's result puts on its path, in order.
 * @param s the session
 * @returns their ids
 */
function pathNodes(s) {
    const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
    const result = s.results.get(run.id);
    return s.data
        .nodes()
        .filter((n) => result.node(n.id)?.onPath === true)
        .sort((a, b) => result.node(a.id).order - result.node(b.id).order)
        .map((n) => String(n.id));
}

export default {
    id: "W327",
    name: "Filter, Group, Focus and Expand from a Topic in a Note Graph",
    data: "fixtures/notes-nodes.csv (21 rows) and fixtures/notes-links.csv (24 typed links), directed",

    async prepare(p) {
        await loadTables(p, {
            nodes: "notes-nodes.csv",
            edges: "notes-links.csv",
            roles: {
                nodes: { key: "id", label: "title" },
                edges: { source: "source", target: "target", kind: "kind" },
            },
            directed: true,
        });
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [21, 24]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "exclude",
                name: "No daily notes",
                rule: { kind: "categories", attribute: "data.kind", values: ["daily"] },
            });
        });
        await bindStyle(p, "node.color", "folder");
        await p.session(async (s) => {
            // find-a-node: Reading list, selected
            const hit = s.find("Reading list").records.find((r) => r.kind === "node");
            await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
            // filter-to-a-neighborhood: n06, one hop (the rule walks edges both ways)
            await s.visibility.addCondition({
                effect: "keep",
                name: "Neighbors of Reading list",
                rule: { kind: "neighborhood", seeds: ["n06"], depth: 1 },
            });
            // find-a-path: n07 to n09, following edges either way
            await s.runs.start(
                "shortest-path",
                { source: "n07", target: "n09", direction: "all" },
                { style: { name: "Shortest path" } },
            );
        });
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await p.session(async (s) => {
            await s.views.save([{ name: "Topic: Reading list" }]);
        });
    },

    async walk(u) {
        await u.step("4. Show the legend", () => showLegend(u));
    },

    checks: {
        "the legend shows one entry per folder value shown, as graphty-element's legend lists them": async (g) => {
            const { values, shown } = await g.session((s) => ({
                values: (s.styles.legend().find((b) => b.channel === "node.color")?.swatches ?? [])
                    .filter((w) => !w.hidden)
                    .map((w) => String(w.value)),
                shown: [
                    ...new Set(
                        s.data
                            .nodes()
                            .filter((n) => s.visibility.nodes.has(n.id))
                            .map((n) => n.folder),
                    ),
                ],
            }));
            for (const folder of shown.filter(Boolean)) assert.ok(values.includes(folder), `${folder} in ${values}`);
            await legendNames(g, shown.filter(Boolean));
        },
        "the shown nodes are n06, n02, n07, n08, n09, n10 and t01 (d02 is a daily note)": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.visibility.nodes].map(String).sort()), [
                "n02",
                "n06",
                "n07",
                "n08",
                "n09",
                "n10",
                "t01",
            ]),
        "the path is n07, n06, n09": async (g) => assert.deepEqual(await g.session(pathNodes), ["n07", "n06", "n09"]),
        "the 'Topic: Reading list' view exists": async (g) =>
            assert.ok(await g.session((s) => s.views.has("Topic: Reading list"))),
        "node colors follow folder (off the path, which the Shortest path layer paints)": async (g) => {
            const rows = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const result = s.results.get(run.id);
                return s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => n.folder && result.node(n.id)?.onPath !== true)
                    .map((n) => [n.folder, s.styles.explain({ node: n.id }).merged["node.color"]?.hex]);
            });
            const byFolder = new Map(rows);
            for (const [folder, color] of rows) assert.equal(color, byFolder.get(folder), folder);
            assert.equal(byFolder.size, 4);
            assert.equal(new Set(byFolder.values()).size, byFolder.size);
        },
    },

    pending: [
        {
            step: 8,
            action: "Filter first, then expand",
            reason: "filter-then-expand (missing): no expansion that respects an active filter",
        },
    ],
    knownBugs: [],
};
