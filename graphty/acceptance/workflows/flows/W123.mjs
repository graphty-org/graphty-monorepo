/**
 * W123 Beneficial Ownership, Sanctions Ownership and Change Detection: an analyst cleans an
 * ownership register (a repeated person and a person written in two cases), narrows it to the
 * customer's chain of owners, draws it owners above owned with shares on the edges, paints the
 * sanctioned and compares the next register snapshot. Effective ownership and sanctions
 * propagation are missing, so those steps are pending.
 *
 * Differences from the plan, each because of the app or element as built:
 *  - the plan opens a project fixture made from the two tables; the test loads the same tables
 *    through the element after opening the edge file (load-tables-with-column-roles' own call);
 *  - the walk's Before / After step (12) reads the join workspace, which the app draws only under
 *    the source-steps experiment; a run turns it on with `--features source-steps`, and then the
 *    prepare stages the next snapshot and drafts its merge. In a run without it step 12 is pending;
 *  - graphty-element's case-variant check skips the id column (common.json, fix-a-data-issue),
 *    so the person written as both P11 and p11 is merged with merge-matching-nodes' call
 *    (session.data.mergeNodes), the plan's second fix. graphty-element refuses mergeNodes under
 *    the source-steps experiment (graphty-element/src/session/data.ts, mergeNodes), so in that run
 *    the merge is pending and P11 and p11 stay two entities;
 *  - the plan checks step 12 against session.data.editJoinReport, which reads only a join already
 *    in the graph; a staged source's numbers are its draft's preview, which is what the join
 *    workspace draws, so the check reads that;
 *  - "every node with a directed path into CUST-1 within 6 hops" is a hops rule with direction
 *    "in" from CUST-1: graphty-element's neighborhood rule has no direction.
 *  - the plan lays the chain out with rank direction BT and expects owners above what they own,
 *    but Graphviz's BT puts an edge's tail (the owner) below its head; owners above is TB, which
 *    the test uses.
 *  - the app keeps graphty-element's working graph on, so session.data.nodes() and edges() (and
 *    styles.counts) with no scope read only what the 'Owners of CUST-1' card keeps; the checks
 *    read the whole register (scope "graph").
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W123.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bind, fileOf, hopsRule, loadTables } from "../fixtures/prepared-state.mjs";

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

/**
 * The staged snapshot's drafted merge, as the join workspace shows it: Shift+J opens the workspace
 * on the open draft, After first; B flips it to Before.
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
 * Step 12, in a run with the source-steps experiment.
 * @param u the user's hands
 */
async function compareSnapshots(u) {
    await u.step("12. Open the join workspace for the staged new register snapshot and read Before / After", () =>
        beforeAndAfter(u),
    );
}

const plain = {
    id: "W123",
    name: "Beneficial Ownership, Sanctions Ownership and Change Detection",
    data: "fixtures/ownership-entities.csv (41 rows) and fixtures/ownership-edges.csv (52 rows, owner > owned)",

    async prepare(p) {
        await p.openFile("ownership-edges.csv");
        await loadTables(
            p,
            "ownership-entities.csv",
            "ownership-edges.csv",
            { key: "id", source: "owner", target: "owned" },
            { directed: true },
        );
        await p.session(
            async (s, a) => {
                // fix-a-data-issue: the repeated P07 row
                for (const issue of s.data.issues())
                    if (issue.code === "repeated-id" && issue.fixes.length > 0) await s.data.fix(issue, issue.fixes[0]);
                // fix-a-data-issue: P11 and p11 are one person (refused under the source-steps experiment)
                if (!a.steps) await s.data.mergeNodes(["P11", "p11"]);
                // find-a-node: CUST-1 selected
                await s.selection.apply({ nodes: ["CUST-1"] }, "replace", { cause: "user" });
                // filter-to-a-neighborhood: CUST-1 and its owners, 6 hops up
                await s.visibility.addCondition({
                    effect: "keep",
                    name: "Owners of CUST-1",
                    rule: a.owners,
                });
                // apply-a-layout: Layered, owners above what they own
                await s.layout.set("graphviz-dot", { options: { rankdir: "TB" } });
                await s.layout.settle();
            },
            { owners: hopsRule({ nodes: ["CUST-1"] }, "in", 6), steps: SOURCE_STEPS },
        );
        await bind(p, { channel: "edge.label", column: "share" });
        // add-a-style-layer-with-a-condition: the sanctioned in red
        await p.session((s) =>
            s.styles.add({
                name: "Sanctioned",
                target: "node",
                selector: { match: "expression", where: "data.sanctioned == `true`" },
                set: { "node.color": "#D62728" },
            }),
        );
        if (!SOURCE_STEPS) return;
        // add-a-second-source, staged: the next register snapshot, its merge drafted, not committed
        await p.session(
            async (s, a) => {
                const file = new File([a.text], a.name, { type: "text/csv" });
                const key = await s.data.stage({ config: { file }, name: file.name }, { guess: "values" });
                s.data.draft().add(key, { overlap: "merge" });
            },
            { name: "ownership-edges-v2.csv", text: readFileSync(fileOf("ownership-edges-v2.csv"), "utf8") },
        );
    },

    // step 12 needs the source-steps experiment; with it, the walk is compareSnapshots (below)
    async walk() {},

    checks: {
        [SOURCE_STEPS
            ? "the register holds 40 entities once the repeat is fixed, P11 and p11 still two"
            : "the register holds 39 entities once the repeat and the case variant are fixed"]: async (g) => {
            const { count, issues, ids } = await g.session((s) => ({
                count: s.data.nodes({ scope: "graph" }).length,
                issues: s.data.issues().map((i) => i.code),
                ids: s.data.nodes({ scope: "graph" }).map((n) => String(n.id)),
            }));
            assert.equal(count, SOURCE_STEPS ? 40 : 39);
            assert.ok(!issues.includes("repeated-id"), JSON.stringify(issues));
            assert.equal(ids.filter((id) => id.toLowerCase() === "p11").length, SOURCE_STEPS ? 2 : 1, "P11");
        },
        "the shown entities are CUST-1 and every owner up to 6 levels above it": async (g) => {
            const { shown, owners } = await g.session((s) => {
                const into = new Map();
                for (const e of s.data.edges({ scope: "graph" }))
                    into.set(e.target, [...(into.get(e.target) ?? []), e.source]);
                const seen = new Set(["CUST-1"]);
                let frontier = ["CUST-1"];
                for (let hop = 0; hop < 6; hop++) {
                    frontier = frontier.flatMap((id) => into.get(id) ?? []).filter((id) => !seen.has(id));
                    for (const id of frontier) seen.add(id);
                }
                return { shown: [...s.visibility.nodes].map(String).sort(), owners: [...seen].map(String).sort() };
            });
            assert.ok(owners.includes("P01") && owners.includes("C02") && owners.includes("C03"), "the planted chain");
            assert.deepEqual(shown, owners);
        },
        "every shown owner is drawn above what it owns": async (g) => {
            const below = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .filter((e) => s.visibility.isVisible(e.id))
                    .filter((e) => s.positions.get(e.source).y <= s.positions.get(e.target).y)
                    .map((e) => `${e.source}>${e.target}`),
            );
            assert.deepEqual(below, []);
        },
        "each edge's label is its share": async (g) => {
            const wrong = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .filter((e) => String(s.styles.explain({ edge: e.id }).merged["edge.label"]) !== String(e.share))
                    .map((e) => e.id),
            );
            assert.deepEqual(wrong, []);
        },
        "exactly the sanctioned entities are drawn red": async (g) => {
            const { red, sanctioned, counted } = await g.session((s) => {
                const layer = s.styles.list().find((l) => l.name === "Sanctioned");
                return {
                    red: s.data
                        .nodes({ scope: "graph" })
                        .filter(
                            (n) =>
                                // a merged color is a ColorValue ({ r, g, b, a, hex }), not a string
                                String(s.styles.explain({ node: n.id }).merged["node.color"]?.hex).toUpperCase() ===
                                "#D62728",
                        )
                        .map((n) => String(n.id))
                        .sort(),
                    sanctioned: s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => n.sanctioned === true || n.sanctioned === "true")
                        .map((n) => String(n.id))
                        .sort(),
                    counted: s.styles.counts(layer.id, { scope: "graph" }).matched,
                };
            });
            assert.deepEqual(sanctioned, ["C14", "P04", "P09"]);
            assert.deepEqual(red, sanctioned);
            assert.equal(counted, sanctioned.length);
        },
        "every ownership record carries its filing and start date": async (g) => {
            const missing = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .filter((e) => !e.source_filing || !e.start)
                    .map((e) => e.id),
            );
            assert.deepEqual(missing, []);
        },
        ...(SOURCE_STEPS
            ? {
                  "Before / After shows this register; the next snapshot adds one owner row and changes one share":
                      async (g) => {
                          const d = await g.session((s) => {
                              const draft = s.data.currentDraft();
                              const preview = draft?.preview();
                              return {
                                  side: draft?.side,
                                  before: preview && [preview.before.nodes, preview.before.edges],
                                  edges: preview?.edges,
                                  graph: [
                                      s.data.nodes({ scope: "graph" }).length,
                                      s.data.edges({ scope: "graph" }).length,
                                  ],
                              };
                          });
                          assert.equal(d.side, "before", JSON.stringify(d));
                          assert.deepEqual(d.before, d.graph, JSON.stringify(d));
                          // P30 > C02 is new; C03 > CUST-1's share goes from 60 to 70
                          assert.deepEqual(d.edges, { added: 1, removed: 0, changed: 1 }, JSON.stringify(d));
                      },
              }
            : {}),
    },

    pending: [
        {
            step: 9,
            action: "Compute effective ownership (product along paths, sum across paths, bands as ranges) and flag owners at 25 percent",
            reason: "missing capability ownership-propagation: no ownership arithmetic in the app, graphty-element or algorithms",
        },
        {
            step: 10,
            action: "Compute OFAC 50 percent sanctions ownership with blocked status propagating through intermediaries",
            reason: "missing capability ownership-propagation: no sanctions propagation exists",
        },
        ...(SOURCE_STEPS
            ? [
                  {
                      step: "prepared fix-a-data-issue",
                      action: "Merge P11 and p11, the person written in two cases",
                      reason: "graphty-element refuses mergeNodes under the source-steps experiment, which step 12 needs (graphty-element/src/session/data.ts mergeNodes, refuseUnderSteps)",
                  },
              ]
            : [
                  {
                      step: 12,
                      action: "Open the join workspace for the staged new register snapshot and read Before / After",
                      reason: "needs the source-steps experiment (the join workspace): run with --features source-steps",
                  },
              ]),
    ],
    knownBugs: [],
};

// With the source-steps experiment on, the walk also opens the join workspace.
export default SOURCE_STEPS ? { ...plain, walk: compareSnapshots } : plain;
