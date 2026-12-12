/**
 * W1158 Inspect a Structural Variant Bubble in a Pangenome Subgraph with Haplotype Paths: 16
 * segments (a reference path R1 to R8, a 3-segment bubble B1 to B3 from R4 to R6 beside R5, and
 * side segments X1 to X5) drawn left to right, sized by length; the reference is the shortest path
 * from R1 to R8, everything else dimmed, and gene names label their segments. The walk selects the
 * bubble's three rows in the Table. GFA reading, haplotype path tracks and a linearized path view are
 * pending.
 *
 * Differences from the plan, from the source: the tables are loaded through graphty-element after
 * "Open a file" (load-tables-with-column-roles' own call), not from a saved project, and the load's
 * counts are read before the gene table's join (whose own report would replace them); the
 * left-to-right drawing is the Layered layout (graphviz-dot, rankdir LR): the Tree layout takes no
 * direction.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1158.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, joinOntoNodes, latestPath, loadTables } from "../prepare-data.mjs";
import { table } from "../steps.mjs";

const REFERENCE = ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8"];
const BUBBLE = ["B1", "B2", "B3"];

/** The segments and links load's counts, read before the join. */
const seen = { counts: null };

export default {
    id: "W1158",
    name: "Inspect a Structural Variant Bubble in a Pangenome Subgraph with Haplotype Paths",
    data: "fixtures/w1158-segments.csv (16 segments), w1158-links.csv (20 directed links) and w1158-genes.csv (4 genes)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w1158-segments.csv",
            edges: "w1158-links.csv",
            roles: { nodes: { key: "id" }, edges: { source: "from", target: "to" } },
            directed: true,
        });
        seen.counts = await p.session((s) => ({ ...s.data.lastImport().counts }));
        await applyLayout(p, "graphviz-dot", { options: { rankdir: "LR" } });
        await bindStyle(p, "node.size", "length");
        await p.session(async (s) => {
            const run = s.runs.start(
                "shortest-path",
                { source: "R1", target: "R8", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await run;
            await s.styles.add({
                name: "Rest dimmed",
                target: "node",
                selector: { match: "expression", where: `!(${s.results.path(run.id, "onPath")} == \`true\`)` },
                set: { "node.opacity": 0.2 },
            });
        });
        await joinOntoNodes(p, "w1158-genes.csv", "segment", ["gene"]);
        await bindStyle(p, "node.label", "gene");
    },

    async walk(u) {
        await u.step("3. Select the bubble's rows in the table and see them on the canvas", async () => {
            const region = await table(u, "Nodes");
            await region
                .getByRole("row", { name: /\bB1\b/ })
                .first()
                .click();
            await region
                .getByRole("row", { name: /\bB3\b/ })
                .first()
                .click({ modifiers: ["Shift"] });
        });
    },

    checks: {
        "the selection is exactly the 3 bubble segments": async (g) =>
            assert.deepEqual(await g.session((s) => s.selection.nodes.map(String).sort()), BUBBLE),
        "the load read 16 segments and 20 links": async () => {
            assert.equal(seen.counts.nodes, 16);
            assert.equal(seen.counts.edges, 20);
        },
        "x increases along the reference": async (g) => {
            const x = await g.session((s, ids) => ids.map((id) => s.positions.get(id).x), REFERENCE);
            for (let i = 1; i < x.length; i++)
                assert.ok(x[i] > x[i - 1], `${REFERENCE[i]} is right of ${REFERENCE[i - 1]}`);
        },
        "the shortest path is the reference, and every other segment has opacity 0.2": async (g) => {
            assert.deepEqual((await latestPath(g)).nodes, REFERENCE);
            const opacity = await g.session((s) =>
                s.data.nodes().map((n) => [String(n.id), s.styles.explain({ node: n.id }).merged["node.opacity"]]),
            );
            for (const [id, o] of opacity) if (!REFERENCE.includes(id)) assert.equal(o, 0.2, id);
            for (const [id, o] of opacity) if (REFERENCE.includes(id)) assert.notEqual(o, 0.2, id);
        },
        "labeled segments show their gene names": async (g) => {
            const labels = await g.session((s) =>
                Object.fromEntries(
                    ["R1", "R3", "B2", "R8"].map((id) => [id, s.styles.explain({ node: id }).merged["node.label"]]),
                ),
            );
            assert.deepEqual(labels, { R1: "dnaA", R3: "gyrB", B2: "ins1", R8: "recF" });
        },
    },

    pending: [
        {
            step: 1,
            action: "Open the GFA assembly graph (segments, oriented links, paths)",
            reason: "gfa-sequence-graph-import (pending: missing; shared step open-an-unsupported-format): no GFA or FASTG reader; segments and links written as two CSVs load instead",
        },
        {
            step: 2,
            action: "Show the reference path and chosen haplotypes as colored tracks",
            reason: "path-track-overlay (missing): no path track drawing",
        },
        {
            step: 4,
            action: "Show a linearized path-by-segment matrix linked to the graph",
            reason: "linearized-path-matrix-view (missing): no linearized view",
        },
    ],
    knownBugs: [],
};
