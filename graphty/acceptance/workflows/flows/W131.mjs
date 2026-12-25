/**
 * W131 Model, Load and Verify a Property-Graph Knowledge Graph: a knowledge engineer loads a
 * property graph in Neo4j's admin-import shape and checks it arrived whole: the totals, the count
 * per label, a filter to one label, one record. The schema meta-graph and re-applying an
 * invalidation list are missing. Comparing this rebuild with the last one in the join workspace
 * needs the source-steps experiment, which a run turns on with `--features source-steps`: then the
 * prepare stages the last rebuild's node file and drafts its merge, and the walk opens the join
 * workspace and flips it to Before; in a run without it that step is reported pending.
 *
 * Differences from the plan, each because of the app as built:
 *  - the plan opens a project fixture made from the two tables; the test loads the same tables
 *    through the element after opening the relationships file (load-tables-with-column-roles' own
 *    call);
 *  - the plan checks the walk's numbers against session.data.editJoinReport, which reads only a
 *    join already in the graph; a staged source's numbers are its draft's preview, which is what
 *    the join workspace draws, so the check reads that.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W131.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { fileOf, loadTables } from "../fixtures/prepared-state.mjs";

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

/**
 * The staged rebuild's drafted merge, as the join workspace shows it: Shift+J opens the workspace on
 * the open draft, After first; B flips it to Before.
 * @param u the user's hands
 */
async function beforeAndAfter(u) {
    await u.key("Shift+J");
    const side = u.page.getByRole("radiogroup", { name: "Before / After" });
    await side.waitFor();
    await u.key("b");
    await side.getByRole("radio", { name: "Before", checked: true }).waitFor();
}

/**
 * Step 6, in a run with the source-steps experiment.
 * @param u the user's hands
 */
async function compareRebuilds(u) {
    await u.step("6. Compare this rebuild with the last one in the join workspace", () => beforeAndAfter(u));
}

const plain = {
    id: "W131",
    name: "Model, Load and Verify a Property-Graph Knowledge Graph",
    data: "fixtures/kg-nodes.csv (2,000 nodes, Neo4j admin-import shape) and fixtures/kg-rels.csv (3,500 relationships)",

    async prepare(p) {
        await p.openFile("kg-rels.csv");
        await loadTables(
            p,
            "kg-nodes.csv",
            "kg-rels.csv",
            { key: "id:ID", source: ":START_ID", target: ":END_ID" },
            { directed: true },
        );
        await p.session(async (s) => {
            await s.selection.apply({ nodes: ["person-0001"] }, "replace", { cause: "user" });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Companies",
                // a column path is the root and the column's name literally (graphty-element's Path)
                rule: { kind: "categories", attribute: "data.:LABEL", values: ["Company"] },
            });
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
        });
        if (!SOURCE_STEPS) return;
        // add-a-second-source, staged: the last rebuild's node file, its merge drafted, not committed
        await p.session(
            async (s, a) => {
                const file = new File([a.text], a.name, { type: "text/csv" });
                const key = await s.data.stage({ config: { file }, name: file.name }, { guess: "values" });
                s.data.draft().add(key, { overlap: "merge" });
            },
            { name: "kg-nodes-prev.csv", text: readFileSync(fileOf("kg-nodes-prev.csv"), "utf8") },
        );
    },

    // step 6 needs the source-steps experiment; with it, the walk is compareRebuilds (below)
    async walk() {},

    checks: {
        "the graph is 2,000 nodes and 3,500 relationships, the files' row totals": async (g) => {
            // the whole graph: absent a scope, nodes() reads the working graph, which the filter cuts
            const r = await g.session((s) => ({
                nodes: s.data.nodes({ scope: "graph" }).length,
                edges: s.data.edges({ scope: "graph" }).length,
                last: s.data.lastImport()?.counts,
            }));
            assert.deepEqual([r.nodes, r.edges], [2000, 3500]);
            assert.ok(
                JSON.stringify(r.last).includes("2000") && JSON.stringify(r.last).includes("3500"),
                JSON.stringify(r.last),
            );
        },
        "the count per label is Person 800, Company 500, Product 400, Place 300": async (g) => {
            const counts = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes({ scope: "graph" }))
                    out[n[":LABEL"] ?? n.label ?? n.labels] = (out[n[":LABEL"] ?? n.label ?? n.labels] ?? 0) + 1;
                return out;
            });
            assert.deepEqual(counts, { Person: 800, Company: 500, Product: 400, Place: 300 });
        },
        "the Companies filter shows exactly the 500 companies": async (g) =>
            assert.equal(await g.session((s) => s.visibility.summary.visibleNodes), 500),
        "the found person's record carries its name and label": async (g) => {
            const record = await g.session((s) => s.data.node("person-0001"));
            assert.equal(record.name, "Person 0001");
            assert.equal(record[":LABEL"] ?? record.label ?? record.labels, "Person");
        },
        "the force layout settled": async (g) => {
            const r = await g.session(async (s) => ({ id: s.layout.id, settled: await s.layout.settle() }));
            assert.equal(r.id, "force");
            assert.ok(r.settled !== false);
        },
        ...(SOURCE_STEPS
            ? {
                  "Before / After shows this rebuild; the last one adds its 12 nodes gone since, and the 30 new products are not in it":
                      async (g) => {
                          const d = await g.session((s) => {
                              const draft = s.data.currentDraft();
                              const preview = draft?.preview();
                              return {
                                  side: draft?.side,
                                  before: preview?.before.nodes,
                                  added: preview?.nodes.added,
                                  untouched: preview?.marks.untouched,
                                  graph: s.data.nodes({ scope: "graph" }).length,
                              };
                          });
                          assert.equal(d.side, "before", JSON.stringify(d));
                          assert.equal(d.before, d.graph, JSON.stringify(d));
                          assert.equal(d.added, 12, JSON.stringify(d));
                          assert.equal(d.untouched, 30, JSON.stringify(d));
                      },
              }
            : {}),
    },

    pending: [
        {
            step: 5,
            action: "Draw the loaded schema as a meta-graph and compare it with the intended model",
            reason: "missing capability schema-meta-graph: no schema meta-graph view",
        },
        ...(SOURCE_STEPS
            ? []
            : [
                  {
                      step: 6,
                      action: "Compare this rebuild with the last one in the join workspace",
                      reason: "needs the source-steps experiment (the join workspace): run with --features source-steps",
                  },
              ]),
        {
            step: 7,
            action: "Re-apply the reviewers' invalidation list after the rebuild",
            reason: "missing capability entity-resolution-review: no saved invalidation or merge log that re-applies",
        },
    ],
    knownBugs: [],
};

// With the source-steps experiment on, the walk also opens the join workspace.
export default SOURCE_STEPS ? { ...plain, walk: compareRebuilds } : plain;
