/**
 * W1060 Immune Repertoire Similarity Network to Public and Disease-Associated Clusters: two samples'
 * clones (AIRR-style tables, 20 clones each) and a precomputed clone distance table; links at
 * distance 1 or less are kept, Connected components and Louvain group the clones, color shows the
 * sample, and a clone of the cluster that spans both samples is found. The walk switches GPU
 * acceleration on in Settings. Building the edit-distance network inside the app and exporting one
 * file per cluster are pending.
 *
 * w1060-distances.csv: 60 pairs, 25 at distance 1 forming 4 clusters (7, 6, 6 and 10 clones); the
 * 7-clone cluster holds clones of both samples.
 *
 * Differences from the plan, from the source: the clone tables are node tables read keyed by
 * clone_id (session.data.prepare and load with that mapping, after "Open a file" of the first); the
 * second sample and the distances are added as sources (session.data.import, mode "merge"), the
 * distances as edges between clones already there; opening the large pooled file is a second load
 * the checks could not read past (below).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1060.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { addSource, bindStyle, fixturePath, look } from "../prepare-data.mjs";
import { hideRunLayers, runFor } from "../prepare-analysis.mjs";

const CROSS = ["S1C01", "S1C02", "S1C03", "S1C04", "S2C01", "S2C02", "S2C03"];

export default {
    id: "W1060",
    name: "Immune Repertoire Similarity Network to Public and Disease-Associated Clusters",
    data: "fixtures/w1060-sample-1.tsv and w1060-sample-2.tsv (20 clones each) and w1060-distances.csv (60 pairs)",

    async prepare(p) {
        await p.openFile("w1060-sample-1.tsv");
        await p.session(
            async (s, f) => {
                const file = new File([f.text], f.name, { type: "text/tab-separated-values" });
                const draft = await s.data.prepare({ config: { file }, name: f.name }, { guess: "values" });
                await draft.load({ mapping: { rowsAre: "nodes", key: "clone_id" }, mode: "replace" });
            },
            { name: "w1060-sample-1.tsv", text: readFileSync(fixturePath("w1060-sample-1.tsv"), "utf8") },
        );
        await addSource(p, "w1060-sample-2.tsv", { rowsAre: "nodes", key: "clone_id" });
        await addSource(p, "w1060-distances.csv", { rowsAre: "edges", source: "clone_a", target: "clone_b" });
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Distance <= 1",
                rule: { kind: "range", attribute: "data.distance", max: 1 },
            }),
        );
        const components = await runFor(p, "components", "Connected components");
        const louvain = await runFor(p, "louvain", "Louvain");
        // the reader hides the two runs' group layers in the Style tree, so the sample colors show
        // (each run's color layers sit above the binding and would paint over it)
        await hideRunLayers(p, [components, louvain]);
        await bindStyle(p, "node.color", "sample");
        await p.session(async (s) => {
            const cdr3 = s.data.node("S2C01").cdr3;
            const hit = s.find(String(cdr3)).records.find((r) => r.kind === "node");
            await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
        });
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [40, 60],
            "40 clones and 60 distance pairs",
        );
    },

    async walk(u) {
        await u.step("2. Switch GPU acceleration on", async () => {
            await u.click("Settings");
            const dialog = u.page.getByRole("dialog", { name: "Settings" });
            await dialog.getByText("Performance", { exact: true }).first().click();
            await dialog.getByText("Required", { exact: true }).click();
        });
    },

    checks: {
        "GPU acceleration is required on the element, which reports whether it is available": async (g) => {
            const { policy, reported } = await g.element((e) => ({
                policy: e.acceleration,
                // the element reports acceleration on its session (session.capabilities), as the app's chip reads it
                reported: JSON.stringify(e.session.capabilities.acceleration ?? null),
            }));
            assert.equal(policy, "required");
            assert.notEqual(reported, "null", "the element reports its acceleration");
        },
        "Connected components finds exactly 4 clusters of more than one clone": async (g) => {
            // the run reads what the 'Distance <= 1' card keeps, so a clone with no kept link may
            // carry no group at all rather than a group of its own
            const { sizes, ungrouped } = await g.session((s) => {
                const r = s.results.get(s.runs.list().find((x) => x.algorithm === "components").id);
                const size = {};
                let none = 0;
                for (const n of s.data.nodes({ scope: "graph" })) {
                    const group = r.node(n.id)?.group;
                    if (group === undefined) none += 1;
                    else size[group] = (size[group] ?? 0) + 1;
                }
                return { sizes: Object.values(size).sort((a, b) => b - a), ungrouped: none };
            });
            assert.deepEqual(
                sizes.filter((n) => n > 1),
                [10, 7, 6, 6],
            );
            assert.equal(sizes.filter((n) => n === 1).length + ungrouped, 11);
        },
        "one cluster holds clones of both samples": async (g) => {
            const samples = await g.session((s, ids) => {
                const r = s.results.get(s.runs.list().find((x) => x.algorithm === "components").id);
                const group = r.node(ids[0]).group;
                return {
                    same: ids.every((id) => r.node(id).group === group),
                    samples: [...new Set(ids.map((id) => s.data.node(id).sample))].sort(),
                };
            }, CROSS);
            assert.deepEqual(samples, { same: true, samples: ["sample1", "sample2"] });
        },
        "node color follows sample": async (g) => {
            const colors = await look(g, "node", "node.color");
            const nodes = await g.session((s) => s.data.nodes().map((n) => [String(n.id), n.sample]));
            const by = {};
            for (const [id, sample] of nodes) {
                by[sample] ??= new Set();
                by[sample].add(colors[id]);
            }
            assert.deepEqual(
                Object.values(by).map((set) => set.size),
                [1, 1],
            );
            assert.notEqual([...by.sample1][0], [...by.sample2][0]);
        },
        "the found clone is the cross-sample cluster's S2C01, selected": async (g) =>
            assert.deepEqual(await g.session((s) => s.selection.nodes.map(String)), ["S2C01"]),
    },

    pending: [
        {
            step: 1,
            action: "Join clones whose CDR3 differs by at most one amino acid",
            reason: "sequence-edit-distance-network (pending: missing; shared step build-a-network-from-a-matrix): no edit-distance network builder; a precomputed pairwise distance CSV can be loaded instead",
        },
        {
            step: 2,
            action: "Open the large pooled file with GPU acceleration on",
            reason: "a runner limit, not a plan gap: the plan walks this step in its own short test from the start page, and the runner gives a workflow test one case with one base open (tracked as bug workflow-test-has-one-case, #11728); nothing else proves a large load yet, since open-a-sample's Large case is itself pending (offline)",
        },
        {
            step: 3,
            action: "Export one file per cluster",
            reason: "export-by-cluster (missing): no per-cluster export",
        },
    ],
    knownBugs: [],
};
