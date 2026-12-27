/**
 * W435 Prescription Mining into a Weighted Herb Co-occurrence Network: twelve herbs, with the
 * processed 'Zhi Gancao' merged into 'Gancao', are linked by the prescriptions they share (the
 * shared count is the weight); the ubiquitous Gancao is dropped, weak links are filtered out, and
 * the herbs at the highest core number are painted and selected. Every runnable step is a shared
 * step, so the test is the prepared state and the deliverable check; association-rule mining is
 * pending.
 *
 * Differences from the plan, from the source:
 *  - the synonym merge is graphty-element's session.data.mergeNodes (merge-matching-nodes' call for
 *    two spellings of one name), keeping 'Gancao';
 *  - project-shared-value-edges is graphty-element's shared-value link join (shape "link"), whose
 *    edges carry the shared count as "shared": that is the weight the card and the width read;
 *  - "saved and reopened" is read from the saved project's text, which names both cards and their
 *    on state; reopening it is save-and-reopen-a-project, proven once.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W435.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { applyLayout, bindStyle, csvRows, fixturePath, look, rises } from "../prepare-data.mjs";
import { layerMembers, runFor, selectNodes } from "../prepare-analysis.mjs";

/** Herb pair ("a|b", sorted) to the number of prescriptions both are in, from the fixture. */
const SHARED = (() => {
    const by = new Map();
    for (const { prescription, herb } of csvRows("w435-prescriptions.csv"))
        by.set(prescription, [...(by.get(prescription) ?? []), herb]);
    const out = {};
    for (const herbs of by.values())
        for (const a of herbs) for (const b of herbs) if (a < b) out[`${a}|${b}`] = (out[`${a}|${b}`] ?? 0) + 1;
    return out;
})();

export default {
    id: "W435",
    name: "Prescription Mining into a Weighted Herb Co-occurrence Network",
    data: "fixtures/w435-herbs.csv (12 herbs), w435-prescriptions.csv (20 prescriptions, 80 rows) and w435-synonyms.csv",

    async prepare(p) {
        await p.openFile("w435-herbs.csv");
        assert.equal(await p.session((s) => s.data.nodes().length), 12, "the herb table opens as 12 nodes");
        await p.session(async (s) => {
            await s.data.mergeNodes(["Gancao", "Zhi Gancao"], { into: "Gancao" });
        });
        await p.session(
            async (s, f) => {
                const file = new File([f.text], f.name, { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file }, name: f.name }, { onto: "graph" });
                await draft.load({
                    join: {
                        keys: [{ file: "herb", graph: "id" }],
                        shape: "link",
                        link: { columns: ["prescription"], minShared: 1 },
                    },
                });
                await s.visibility.addCondition({
                    effect: "exclude",
                    name: "Drop Gancao",
                    rule: { kind: "text", reads: "id", mode: "exact", text: "Gancao" },
                });
                await s.visibility.addCondition({
                    effect: "keep",
                    name: "Co-occurrence >= 3",
                    rule: { kind: "range", attribute: "data.shared", min: 3 },
                });
            },
            { name: "w435-prescriptions.csv", text: readFileSync(fixturePath("w435-prescriptions.csv"), "utf8") },
        );
        const degree = await runFor(p, "degree", "Degree");
        const core = await runFor(p, "k-core", "Core number");
        await runFor(p, "louvain", "Louvain");
        await bindStyle(p, "node.size", { run: degree, field: "value" });
        await bindStyle(p, "edge.width", "shared");
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await p.session(async (s, run) => {
            const path = s.results.path(run);
            const values = s.data
                .nodes({ scope: "visible" })
                .map((n) => s.styles.valueAt({ node: n.id }, path))
                .filter((v) => typeof v === "number");
            await s.styles.add({
                name: "Highest core",
                target: "node",
                selector: { match: "rule", where: { kind: "range", attribute: path, min: Math.max(...values) } },
                set: { "node.color": "#D62728" },
            });
        }, core);
        // select-nodes-on-the-canvas: the layer menu's "Select what it paints"
        await selectNodes(p, await layerMembers(p, "Highest core"));
    },

    async walk() {},

    checks: {
        "the synonym is merged: one Gancao and 11 herbs": async (g) => {
            // over the whole graph: the Drop Gancao card hides Gancao from what is shown
            const ids = await g.session((s) => s.data.nodes({ scope: "graph" }).map((n) => String(n.id)));
            assert.equal(ids.length, 11);
            assert.ok(ids.includes("Gancao") && !ids.includes("Zhi Gancao"), JSON.stringify(ids));
        },
        "every edge's weight is its herbs' shared prescription count": async (g) => {
            const edges = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .map((e) => [[String(e.source), String(e.target)].sort().join("|"), e.shared]),
            );
            assert.equal(edges.length, Object.keys(SHARED).length);
            for (const [pair, shared] of edges) assert.equal(shared, SHARED[pair], pair);
        },
        "with both cards on, Gancao is hidden and every visible edge has weight 3 or more": async (g) => {
            const { nodes, weights } = await g.session((s) => ({
                nodes: s.data.nodes({ scope: "visible" }).map((n) => String(n.id)),
                weights: s.data.edges({ scope: "visible" }).map((e) => e.shared),
            }));
            assert.ok(!nodes.includes("Gancao"));
            assert.ok(weights.length > 0 && weights.every((w) => w >= 3), JSON.stringify(weights));
        },
        "node size grows with degree": async (g) => {
            const sizes = await look(g, "node", "node.size");
            const records = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const r = s.results.get(run.id);
                return s.data.nodes({ scope: "visible" }).map((n) => ({ id: n.id, degree: r.node(n.id)?.value }));
            });
            rises(records, sizes, (r) => r.degree, "node size by degree");
        },
        "'Highest core' paints exactly the herbs at the maximum core number, and they are selected": async (g) => {
            const { top, selected } = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "k-core");
                const path = s.results.path(run.id);
                const values = s.data
                    .nodes({ scope: "visible" })
                    .map((n) => [String(n.id), s.styles.valueAt({ node: n.id }, path)]);
                const max = Math.max(...values.map(([, v]) => v).filter((v) => typeof v === "number"));
                return {
                    top: values
                        .filter(([, v]) => v === max)
                        .map(([id]) => id)
                        .sort(),
                    selected: s.selection.nodes.map(String).sort(),
                };
            });
            assert.ok(top.length > 0);
            assert.deepEqual(await layerMembers(g, "Highest core"), top);
            assert.deepEqual(selected, top);
        },
        "the saved project, reopened, keeps both named cards, both on": async (g) => {
            // the last check: it saves the project and opens the saved text in place of the open one
            const cards = await g.session(async (s) => {
                const saved = await s.project.save({ format: 1 });
                await s.project.open(saved.text);
                return s.visibility.conditions.map((c) => [c.name, c.on]);
            });
            assert.deepEqual(cards, [
                ["Drop Gancao", true],
                ["Co-occurrence >= 3", true],
            ]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Mine association rules (Apriori at a support and confidence)",
            reason: "computed-attributes (missing): no association-rule mining in the app or the packages",
        },
    ],
    knownBugs: [],
};
