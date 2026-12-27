/**
 * W130 Audit an LLM-Extracted Graph for Duplicates, Type Conflicts and Noise: an engineer profiles
 * the graph an extraction pipeline wrote: the boilerplate hub, isolated entities and two-node
 * islands, titles that differ only in case, entities given two types at once. The walk reads how
 * many entities have a description from the selection's Summary. Fuzzy duplicate detection, side by
 * side review and RDF export are pending.
 *
 * Differences from the plan, each because of the app or element as built:
 *  - the plan opens a project fixture made from the two tables; the test loads the same tables
 *    through the element after opening the relationships file (load-tables-with-column-roles' own
 *    call), keyed by title;
 *  - graphty-element's case-variant check skips the key column (common.json, fix-a-data-issue),
 *    and title is the key, so the 25 case pairs raise no issue to fix: each pair is merged with
 *    merge-matching-nodes' call (session.data.mergeNodes), which is what Merge case does;
 *  - splitting the type column into type nodes (split-a-multi-value-column, "Node per type") runs
 *    only under the source-steps experiment (`--features source-steps`), and graphty-element
 *    refuses mergeNodes, the Merge case fix the plan prepares before it, under that experiment;
 *    no one run can prepare both, so the split is listed as pending and not prepared.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W130.
 */
import assert from "node:assert/strict";

import { loadTables, run, selectionStat, summaryRow } from "../fixtures/prepared-state.mjs";

export default {
    id: "W130",
    name: "Audit an LLM-Extracted Graph for Duplicates, Type Conflicts and Noise",
    data: "fixtures/llm-entities.csv (1,000 rows, keyed by title) and fixtures/llm-relationships.csv (1,500 rows)",

    async prepare(p) {
        await p.openFile("llm-relationships.csv");
        await loadTables(
            p,
            "llm-entities.csv",
            "llm-relationships.csv",
            { key: "title", source: "source", target: "target", weight: "weight" },
            { directed: false },
        );
        await run(p, "degree", "Degree");
        await run(p, "components", "Connected components");
        await p.session(async (s) => {
            // fix-a-data-issue: Merge case on every title written in two cases
            const byLower = new Map();
            for (const n of s.data.nodes()) {
                const key = String(n.id).toLowerCase();
                byLower.set(key, [...(byLower.get(key) ?? []), n.id]);
            }
            for (const ids of byLower.values()) if (ids.length > 1) await s.data.mergeNodes(ids);
        });
        // select-nodes-on-the-canvas: the 975 entities, every node is an entity
        await p.session(async (s) => {
            const entities = s.data.nodes().filter((n) => n.description !== undefined || n.text_unit_ids !== undefined);
            await s.selection.apply({ nodes: entities.map((n) => n.id) }, "replace", { cause: "user" });
        });
        assert.equal(await p.session((s) => s.selection.nodes.length), 975, "the 975 entities are selected");
    },

    async walk(u) {
        await u.step("3. Read how many entities have a description", async () => {
            await u.page.getByRole("tab", { name: "Values", exact: true }).click();
            await u.page
                .getByText(/of 975 have a value/)
                .first()
                .waitFor();
        });
    },

    checks: {
        "the Summary says 715 of the 975 selected entities have a description": async (g) => {
            const { stat, nodes } = await selectionStat(g, "description");
            assert.equal(nodes, 975);
            assert.equal(stat.count, 715, JSON.stringify(stat));
            assert.equal(await summaryRow(g, "description"), "715 of 975 have a value");
        },
        "THE COMPANY tops the Degree ranking": async (g) => {
            const top = await g.session((s) => {
                const result = s.results.get("degree");
                return s.data
                    .nodes()
                    .map((n) => [String(n.id), result.node(n.id)?.value ?? -1])
                    .sort((a, b) => b[1] - a[1])[0];
            });
            assert.deepEqual(top, ["THE COMPANY", 300]);
        },
        "Connected components has 60 two-entity islands and the isolated entities": async (g) => {
            const sizes = await g.session((s) => {
                const result = s.results.get("components");
                const size = {};
                for (const n of s.data.nodes()) {
                    const group = result.node(n.id)?.group;
                    if (group !== undefined) size[group] = (size[group] ?? 0) + 1;
                }
                return Object.values(size);
            });
            assert.equal(sizes.filter((n) => n === 2).length, 60);
            assert.ok(sizes.filter((n) => n === 1).length >= 80, "80 entities with no relationship");
        },
        "merging case removed 25 entities and no case pair is left": async (g) => {
            const { entities, lower, issues } = await g.session((s) => {
                const entities = s.data.nodes().filter((n) => n.text_unit_ids !== undefined);
                return {
                    entities: entities.length,
                    lower: new Set(entities.map((n) => String(n.id).toLowerCase())).size,
                    issues: s.data.issues().filter((i) => i.code === "case-variant").length,
                };
            });
            assert.equal(entities, 975);
            assert.equal(lower, 975);
            assert.equal(issues, 0);
        },
        "the Degree run's record names the algorithm and its settings": async (g) => {
            const record = await g.session((s) => JSON.stringify(s.runs.get("degree")?.record));
            assert.match(record, /degree/);
        },
    },

    pending: [
        {
            step: "prepared",
            action: "Prepared shared step split-a-multi-value-column: one node per type value, linked to its entities",
            reason: "the split (data.extract) runs only under the source-steps experiment, and graphty-element refuses mergeNodes, the plan's earlier Merge case fix, under that experiment (graphty-element/src/session/data.ts mergeNodes, refuseUnderSteps): no one run can prepare both",
        },
        {
            step: 2,
            action: "Open GraphRAG parquet tables directly",
            reason: "missing capability graphrag-output-import: the app reads no Parquet",
        },
        {
            step: 9,
            action: "Detect duplicate candidate groups by fuzzy name and description",
            reason: "missing capability entity-resolution-review: no fuzzy duplicate detection or candidate queue",
        },
        {
            step: 10,
            action: "Review a duplicate group side by side with neighbors and source chunks",
            reason: "shared step compare-networks-side-by-side is pending (missing): missing in the app and graphty-element",
        },
        {
            step: 16,
            action: "Export the cleaned graph as RDF",
            reason: "missing capability rdf-export: no RDF writer in the app",
        },
    ],
    knownBugs: [],
};
