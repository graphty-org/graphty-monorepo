/**
 * W187 Survey-Based ONA Engagement from Design to Executive Readout: an organization's advice and
 * information nominations with the staff list, read on the advice question: who is sought out
 * (in-degree) and who brokers (betweenness, closeness, eigenvector, core number), Leiden communities
 * with a fixed seed, color by team and by question, a force drawing and the readout's first camera.
 * All of it is prepared through graphty-element. The walk shows the legend and, with the
 * source-steps experiment on, compares the second survey wave (staged, its merge drafted and not
 * committed in the prepare) through the join workspace's Before / After switch. Non-respondents, the
 * formal-informal comparison, E-I, collapsing departments, privacy suppression and a saved edge rule
 * are missing in the app.
 *
 * The comparison needs the source-steps experiment, which a run turns on with
 * `--features source-steps`; in a run without it that step is reported pending. Leiden takes its
 * seed as randomSeed (common.json, run-an-algorithm).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W187.
 */
import assert from "node:assert/strict";

import { toggleLegend } from "../steps.mjs";
import { joinKeyMatches } from "../prepare-analysis.mjs";
import { fileText, legendMatches } from "../prepare-data.mjs";

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

const RUNS = [
    ["degree", "Degree", { direction: "in" }],
    ["betweenness", "Betweenness", {}],
    ["closeness", "Closeness", {}],
    ["eigenvector", "Eigenvector", {}],
    ["k-core", "Core number", {}],
    ["leiden", "Leiden", { randomSeed: 1 }],
];

/**
 * The staged wave's drafted merge, as the join workspace shows it: Shift+J opens the workspace on the
 * open draft, After first; B flips it to Before and back to After, where its key
 * counts what the commit would do.
 * @param u the user's hands
 */
async function beforeAndAfter(u) {
    await u.key("Shift+J");
    const side = u.page.getByRole("radiogroup", { name: "Before / After" });
    await side.waitFor();
    await u.key("b");
    await side.getByRole("radio", { name: "Before", checked: true }).waitFor();
    await u.key("b");
    await side.getByRole("radio", { name: "After", checked: true }).waitFor();
}

const plain = {
    id: "W187",
    name: "Survey-Based ONA Engagement from Design to Executive Readout",
    data: "fixtures/nominations.csv (22 directed nominations) with fixtures/staff.csv joined onto its nodes; fixtures/nominations-wave2.csv staged",

    async prepare(p) {
        await p.openFile("nominations.csv");
        await p.session(
            async (s, { staff, wave2, staged, runs }) => {
                const palettes = s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id);
                const style = (name) => ({
                    name,
                    groups: "layers",
                    groupName: ({ rank, taken }) => {
                        let n = rank;
                        while (taken.includes(`Group ${n}`)) n += 1;
                        return `Group ${n}`;
                    },
                    groupPalettes: palettes,
                });
                const bind = async (target, channel, spec) => {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const proposal = s.styles.proposeEncoding({ ...spec, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
                };
                await s.config.set({ data: { directed: true } });
                const file = new File([staff], "staff.csv", { type: "text/csv" });
                await (
                    await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
                ).load({
                    join: {
                        // node-values, as the join screen passes it: with id and manager both naming
                        // people, graphty-element's own guess for the staff list is a table of edges
                        shape: "node-values",
                        keys: [{ file: "id", graph: "id" }],
                        columns: ["name", "team", "manager", "level"],
                    },
                });
                await s.visibility.addCondition({
                    name: "Advice question",
                    effect: "keep",
                    rule: { kind: "categories", attribute: "data.question", values: ["advice"] },
                });
                for (const [key, name, params] of runs) await s.runs.start(key, params, { style: style(name) });
                await bind("node", "node.color", { column: { kind: "node", name: "team" } });
                await bind("edge", "edge.color", { column: { kind: "edge", name: "question" } });
                // the readout shows team colors: the runs' own color layers, above the Everything
                // layer, are turned off (W316 does the same)
                for (const layer of s.styles.list())
                    if (layer.source?.by === "run" && layer.enabled !== false)
                        await s.styles.update(layer.id, { enabled: false });
                await s.layout.set("force", { options: { seed: 1 } });
                await s.layout.settle();
                await s.views.save([{ name: "Slide 1 - informal network" }]);
                if (!staged) return;
                const file2 = new File([wave2], "nominations-wave2.csv", { type: "text/csv" });
                // staged in the open map's id space, so the same names are the same nodes (graphty-element keeps
                // two loads' keys apart unless they share a space)
                const base = s.data.sources().find((x) => x.name === "nominations.csv");
                const key = await s.data.stage(
                    { config: { file: file2 }, name: file2.name },
                    {
                        guess: "values",
                        space: `source:${base.key}`,
                    },
                );
                s.data.draft().add(key, { overlap: "merge" });
            },
            {
                staff: fileText("staff.csv"),
                wave2: fileText("nominations-wave2.csv"),
                staged: SOURCE_STEPS,
                runs: RUNS,
            },
        );
    },

    async walk(u) {
        await u.step("17. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown, listing the teams": async (g) => {
            await legendMatches(g);
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.color" && b.path.includes("team")),
                JSON.stringify(blocks),
            );
            assert.ok(
                blocks.some((b) => b.channel === "edge.color" && b.path.includes("question")),
                JSON.stringify(blocks),
            );
            const text = await region.innerText();
            for (const value of ["Programs", "Finance", "Outreach", "Operations", "Director"])
                assert.ok(text.includes(value), `the legend lists ${value}`);
        },
        "on the advice question p12 is sought out 4 times, p01, p06 and p09 twice, p04 once": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const run = s.runs.list().find((r) => r.algorithm === "degree");
                    const result = s.results.get(run.id);
                    return ["p12", "p01", "p06", "p09", "p04"].map((id) => result.node(id)?.value);
                }),
                [4, 2, 2, 2, 1],
            ),
        "the staff list matched its 12 people; p13, a nominee only, has no staff row": async (g) =>
            assert.deepEqual(
                await g.session((s) => ({
                    matched: s.data.joins().find((j) => j.table.name === "staff.csv")?.matched,
                    p13: s.data.node("p13")?.team ?? null,
                })),
                { matched: 12, p13: null },
            ),
        "all six measures finished": async (g) =>
            assert.deepEqual(
                await g.session(
                    (s, keys) => keys.map((key) => s.runs.list().find((r) => r.algorithm === key)?.status),
                    RUNS.map(([key]) => key),
                ),
                RUNS.map(() => "succeeded"),
            ),
        "the people are drawn in 5 colors, one per team": async (g) => {
            const byTeam = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes()) {
                    if (!n.team) continue;
                    out[n.team] ??= new Set();
                    out[n.team].add(JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            assert.equal(Object.keys(byTeam).length, 5, JSON.stringify(byTeam));
            for (const colors of Object.values(byTeam)) assert.equal(colors.length, 1);
            assert.equal(new Set(Object.values(byTeam).map((c) => c[0])).size, 5);
        },
        "the readout's first camera is saved": async (g) =>
            assert.ok(await g.session((s) => s.views.has("Slide 1 - informal network"))),
        "Leiden with seed 1 gives the same groups when run again": async (g) => {
            const same = await g.session(async (s) => {
                const run = s.runs.list().find((r) => r.algorithm === "leiden");
                const groups = (result) => {
                    const by = {};
                    for (const n of s.visibility.nodes) {
                        const key = result.node(n)?.value;
                        by[key] ??= [];
                        by[key].push(n);
                    }
                    return Object.values(by)
                        .map((ids) => ids.sort().join(","))
                        .sort();
                };
                const first = groups(s.results.get(run.id));
                const again = await run.rerun();
                return [first, groups(again)];
            });
            assert.deepEqual(same[1], same[0]);
        },
        ...(SOURCE_STEPS
            ? {
                  "Before / After: the key counts wave 2's join, which drops p12 -> p13, adds p05 -> p01 and no person":
                      async (g) => {
                          await joinKeyMatches(g);
                          const draft = await g.session((s) => {
                              const d = s.data.currentDraft();
                              const preview = d?.preview();
                              return {
                                  side: d?.side,
                                  before: preview?.before,
                                  nodes: preview?.nodes,
                                  edges: preview?.edges,
                                  graph: { nodes: s.data.nodes().length, edges: s.data.edges().length },
                              };
                          });
                          assert.equal(draft.side, "after");
                          assert.equal(draft.edges.removed, 1, `wave 2 drops p12 -> p13: ${JSON.stringify(draft)}`);
                          assert.equal(draft.edges.added, 1, `wave 2 adds p05 -> p01: ${JSON.stringify(draft)}`);
                          assert.equal(draft.before.nodes, draft.graph.nodes, JSON.stringify(draft));
                          assert.equal(draft.before.edges, draft.graph.edges, JSON.stringify(draft));
                          assert.equal(draft.nodes.added, 0, JSON.stringify(draft));
                      },
              }
            : {}),
    },

    pending: [
        {
            step: 4,
            action: "Mark non-respondents and carry unknown ties through the measures",
            reason: "missing capability: no non-respondent marking",
        },
        {
            step: 20,
            action: "Compare the informal network with the reporting hierarchy",
            reason: "missing capability: no formal-versus-informal comparison",
        },
        {
            step: 21,
            action: "Compute E-I index and boundary spanners per department",
            reason: "missing capability: no E-I index",
        },
        {
            step: 22,
            action: "Collapse each department into one group node",
            reason: "missing capability: grouping people into one node is the AI Assistant's only",
        },
        {
            step: 23,
            action: "Apply the agreed privacy rule: anonymize labels and suppress small groups",
            reason: "missing capability: no anonymizing or small-group suppression",
        },
        {
            step: 24,
            action: "Save the edge-building rule so the next wave is built identically",
            reason: "missing capability: no saved edge-building rule",
        },
        ...(SOURCE_STEPS
            ? []
            : [
                  {
                      step: 27,
                      action: "Compare this wave with the previous wave",
                      reason: "needs the source-steps experiment: run with --features source-steps",
                  },
              ]),
    ],
    knownBugs: [],
};

// With the source-steps experiment on, the walk then opens the join workspace on the drafted merge
// (a dialog over the canvas, so it comes last).
const compared = {
    ...plain,
    async walk(u) {
        await u.step("17. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
        await u.step("27. Compare this wave with the previous wave", () => beforeAndAfter(u));
    },
};

export default SOURCE_STEPS ? compared : plain;
