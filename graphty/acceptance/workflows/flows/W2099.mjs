/**
 * W2099 Clustered Match Matrix from a Vendor Autocluster Report: a vendor's 40 clustered matches
 * and the pairs of its grid, colored by cluster and laid out with a seeded ForceAtlas2, cluster 2
 * named "Maternal grandmother's line", the report replaced with its next run (cluster 5 gone, A41
 * new) and a note placing A41. The walk reads each cluster's members with their shared cM in the
 * Table dock, sorted by cluster. Reading the report's thresholds, opening and drawing the square
 * matrix, and carrying cluster labels into the export are pending.
 *
 * Correction to the plan, from the source: a color binding has no style row per value; the app
 * names one value of a binding with session.data.setValueLabel (graphty/src/workspace/style/Groups.tsx
 * rename), so the prepare names value 2 of the cluster column that way, and the check reads the
 * label after the replace.
 *
 * Data: fixtures/autocluster-members.csv (A01-A40, clusters 1-5 of 8), fixtures/autocluster-pairs.csv
 * (pairs inside each cluster, and A41's four pairs with cluster 2, left out while A41 is not a
 * match) and fixtures/autocluster-members-run2.csv (clusters 1-4 and A41), built into
 * fixtures/autocluster.graphty.json by fixtures/build-law-genealogy-evidence-projects.mjs; the
 * replacement reads the next run's members with the same pairs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W2099.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bind, fileOf } from "../fixtures/prepared-state.mjs";
import { table, tableSort } from "../steps.mjs";

const LABEL = "Maternal grandmother's line";
const NOTE = "A41 sits in the maternal grandmother's line";
const text = (name) => readFileSync(fileOf(name), "utf8");

export default {
    id: "W2099",
    name: "Clustered Match Matrix from a Vendor Autocluster Report",
    data: "fixtures/autocluster.graphty.json (40 matches, clusters 1-5), replaced by fixtures/autocluster-members-run2.csv",

    async prepare(p) {
        await p.openProject("autocluster.graphty.json");
        assert.equal(await p.session((s) => s.data.nodes().length), 40);
        await bind(p, { channel: "node.color", column: "cluster" });
        await p.session(
            async (s, o) => {
                await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
                await s.layout.settle();
                await s.data.setValueLabel("data.cluster", 2, o.label);
                const key = s.data.sources()[0].key;
                await s.data.replaceSource(
                    key,
                    {
                        config: {
                            nodeFile: new File([o.members], "autocluster-members-run2.csv"),
                            edgeFile: new File([o.pairs], "autocluster-pairs.csv"),
                        },
                        name: "autocluster-members-run2.csv + autocluster-pairs.csv",
                    },
                    {
                        unmatched: "leave-out",
                        mapping: {
                            tables: {
                                nodes: { rowsAre: "nodes", key: "id" },
                                edges: { rowsAre: "edges", source: "source", target: "target", weight: "weight" },
                            },
                        },
                    },
                );
                await s.notes.add({ text: o.note, targets: [{ node: "A41" }] });
            },
            {
                label: LABEL,
                note: NOTE,
                members: text("autocluster-members-run2.csv"),
                pairs: text("autocluster-pairs.csv"),
            },
        );
    },

    async walk(u) {
        await u.step("4. Read each cluster's members with shared centimorgans", async () => {
            await table(u, "Nodes");
            await tableSort(u, "cluster", "ascending");
        });
    },

    checks: {
        "the Table dock lists one row per match, sorted by cluster, with its shared cM": async (g) => {
            const grid = g.page.getByRole("region", { name: "Table" }).getByRole("grid", { name: "Nodes" });
            const count = await g.session((s) => s.data.nodes().length);
            assert.equal(
                await grid.getAttribute("aria-rowcount"),
                String(count + 1),
                "one row per match and the header",
            );
            // A header cell is a plain <th> (columnheader by its tag, no role attribute) and each row's
            // id cell is a rowheader (compact-mantine DataTable), so both are read with the gridcells.
            const rows = await grid
                .getByRole("row")
                .evaluateAll((els) =>
                    els.map((el) =>
                        [...el.querySelectorAll('th,[role="columnheader"],[role="rowheader"],[role="gridcell"]')].map(
                            (c) => c.innerText.trim(),
                        ),
                    ),
                );
            const [head, ...body] = rows;
            const cluster = head.findIndex((h) => /^cluster\b/.test(h));
            const cm = head.findIndex((h) => /^shared_cM\b/.test(h));
            assert.ok(cluster >= 0 && cm >= 0, JSON.stringify(head));
            const clusters = body.map((r) => r[cluster]);
            for (let i = 1; i < clusters.length; i++)
                assert.ok(
                    clusters[i - 1].localeCompare(clusters[i], undefined, { numeric: true }) <= 0,
                    JSON.stringify(clusters),
                );
            for (const r of body) assert.match(r[cm], /^\d+$/, JSON.stringify(r));
        },
        "after the replace, cluster 2 keeps its name, cluster 5 is gone, and A41's matches are all in cluster 2":
            async (g) => {
                const r = await g.session((s) => ({
                    label: s.data.valueLabels("data.cluster").get("2") ?? null,
                    five: s.data.nodes().filter((n) => n.cluster === 5).length,
                    a41: s.data
                        .neighbors("A41", { limit: Infinity })
                        .records.map((x) => s.data.node(x.node.id).cluster),
                }));
                assert.equal(r.label, LABEL);
                assert.equal(r.five, 0);
                assert.ok(r.a41.length > 0 && r.a41.every((c) => c === 2), JSON.stringify(r.a41));
            },
        "the note on A41 is kept": async (g) => {
            const notes = await g.session((s) =>
                s.notes.list().map((n) => ({ text: n.text, targets: JSON.stringify(n.targets) })),
            );
            assert.ok(
                notes.some((n) => n.text === NOTE && n.targets.includes('"A41"')),
                JSON.stringify(notes),
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Read the thresholds the vendor report used",
            reason: "missing: nothing reads report thresholds (analysis-provenance partial)",
        },
        {
            step: 2,
            action: "Open the report's square matrix directly",
            reason: "pending shared step import-an-adjacency-matrix (missing); the long-form pairs stand in",
        },
        {
            step: 3,
            action: "Read the clustered matrix",
            reason: "pending shared step show-an-adjacency-matrix (missing)",
        },
        {
            step: 5,
            action: "Carry user cluster labels into the exported member list",
            reason: "missing capability user-cluster-labels (labels live on style rows, not in data)",
        },
    ],
    knownBugs: [
        // replaceSource with unmatched "leave-out" still counts the left-out pairs' ends as named by
        // the copy, so A33-A40 (cluster 5, in no row of the new members table) stay with their old values
        {
            check: "after the replace, cluster 2 keeps its name, cluster 5 is gone, and A41's matches are all in cluster 2",
            bug: 11692,
        },
    ],
};
