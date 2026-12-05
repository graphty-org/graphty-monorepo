/**
 * W331 Academic Literature Notes from Zotero to a Concept and Citation Graph: papers and the concepts
 * they are about, as one directed graph of "cites" and "about" links. Prepared: the links' kind
 * declared, an "About" card keeping only the about links, Degree counted in, nodes colored by type
 * and links by kind, the canvas filtered to C1's neighborhood, a Tree layout and the papers' year as
 * the nodes' time. The walk shows the legend and clicks C1 to read which papers share it. Importing
 * from Zotero or a vault is missing in the app.
 *
 * Data: fixtures/literature-nodes.csv (P1..P8 papers 2015..2022, C1..C4 concepts) and
 * fixtures/literature-edges.csv (8 cites, 10 about links).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W331.
 */
import assert from "node:assert/strict";

import { hideRunLayers, legendNames, runFor, showLegend } from "../prepare-analysis.mjs";
import { bindStyle, filterCard, loadTables } from "../prepare-data.mjs";
import { centerNode, clickCanvasCenter } from "../steps.mjs";

export default {
    id: "W331",
    name: "Academic Literature Notes from Zotero to a Concept and Citation Graph",
    data: "fixtures/literature-nodes.csv (12 rows) and fixtures/literature-edges.csv (18 typed links), directed",

    async prepare(p) {
        await loadTables(p, {
            nodes: "literature-nodes.csv",
            edges: "literature-edges.csv",
            roles: {
                nodes: { key: "id", label: "title" },
                edges: { source: "source", target: "target", kind: "kind" },
            },
            directed: true,
        });
        await filterCard(p, {
            name: "About",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "categories", attribute: "data.kind", values: ["about"] } }],
        });
        const degree = await runFor(p, "degree", "Degree (In)", { direction: "in" });
        // the run's own color layer sits above Everything and would paint over the type and kind colors
        await hideRunLayers(p, [degree]);
        await bindStyle(p, "node.color", "type");
        await bindStyle(p, "edge.color", "kind");
        await p.session(async (s) => {
            // filter-to-a-neighborhood: C1, one hop
            await s.visibility.addCondition({
                effect: "keep",
                name: "Neighbors of C1",
                rule: { kind: "neighborhood", seeds: ["C1"], depth: 1 },
            });
            // Tree grows from a start node, as the app's Tree starts from the node chosen: C1
            await s.layout.set("hierarchical", { options: { seed: 1, start: "C1" } });
            await s.layout.settle();
            // declare-a-field-role, Time on nodes: year, in years
            await s.time.setField({ nodes: { start: "data.year", unit: "year" } });
        });
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [12, 18],
        );
    },

    async walk(u) {
        await u.step("8. Show the legend", () => showLegend(u));
        await u.step("12. Read the concept's details to see which papers share it", async () => {
            // Find puts the node in the middle of the drawing, then the click
            await centerNode(u, "centrality");
            await clickCanvasCenter(u);
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("heading", { name: "centrality", level: 2 })
                .waitFor();
        });
    },

    checks: {
        "the legend shows the two node types and the edge kinds, as graphty-element's legend lists them": async (g) => {
            const blocks = await g.session((s) =>
                s.styles
                    .legend()
                    .map((b) => ({ channel: b.channel, values: b.swatches.map((w) => String(w.value)).sort() })),
            );
            const node = blocks.find((b) => b.channel === "node.color");
            const edge = blocks.find((b) => b.channel === "edge.color");
            assert.deepEqual(node?.values, ["concept", "paper"], JSON.stringify(blocks));
            assert.ok(edge?.values.includes("about"), JSON.stringify(blocks));
            await legendNames(g, [...node.values, ...edge.values]);
        },
        "the inspector is on C1, centrality, with in-degree 4, first of 12": async (g) => {
            const panel = g.page.getByRole("complementary", { name: "Inspector" });
            assert.equal(await panel.getByRole("heading", { name: "centrality", level: 2 }).count(), 1);
            // the Results group names a run by its algorithm: "Degree 4, #1 of 12"
            assert.equal(await panel.getByRole("button", { name: /^Degree 4, #1 of 12$/ }).count(), 1);
        },
        "the shown nodes are C1, P1, P2, P4 and P5": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.visibility.nodes].map(String).sort()), [
                "C1",
                "P1",
                "P2",
                "P4",
                "P5",
            ]),
        "Degree (In) ranks C1 (4) above C2 (3), C3 (2) and C4 (1)": async (g) => {
            const values = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const path = s.results.path(run.id);
                return ["C1", "C2", "C3", "C4"].map((id) => s.styles.valueAt({ node: id }, path));
            });
            assert.deepEqual(values, [4, 3, 2, 1]);
        },
        "the nodes' time is year": async (g) =>
            assert.equal(await g.session((s) => s.time.field?.nodes?.start), "data.year"),
    },

    pending: [
        {
            step: 1,
            action: "Import literature notes from Zotero or a vault",
            reason: "data-import (partial): no note-vault importer",
        },
    ],
    knownBugs: [],
};
