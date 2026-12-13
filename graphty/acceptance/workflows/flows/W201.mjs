/**
 * W201 Coalition Network Evaluation Across Survey Waves: a coalition's baseline wave (20 members,
 * 41 directed weighted ties) with the members' sectors, in- and out-degree, the ties of weight 3 or
 * more, colors by sector and width by weight, all prepared through graphty-element. The walk shows
 * the legend and, with the source-steps experiment on, compares the follow-up wave (staged, its merge
 * drafted and not committed in the prepare) through the join workspace's Before / After switch.
 * Matrix import, per-wave figures and the gained and lost tie lists are missing in the app.
 *
 * Difference from the plan, found in the source: the Degree runs' color layers are turned off after
 * the sector color is bound, since they paint over the sector colors the deliverable asks for.
 *
 * The comparison needs the source-steps experiment, which a run turns on with
 * `--features source-steps`; in a run without it that step is reported pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W201.
 */
import assert from "node:assert/strict";

import { toggleLegend } from "../steps.mjs";
import { joinKeyMatches } from "../prepare-analysis.mjs";
import { csvRows, fileText, legendMatches } from "../prepare-data.mjs";

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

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
    id: "W201",
    name: "Coalition Network Evaluation Across Survey Waves",
    data: "design/ui/studio/tool/files/friends.csv (baseline wave) with fixtures/coalition-members.csv joined onto its nodes; friends-v2.csv staged",

    async prepare(p) {
        await p.openFile("friends.csv");
        await p.session(
            async (s, { members, followUp, staged }) => {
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
                const file = new File([members], "coalition-members.csv", { type: "text/csv" });
                await (
                    await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
                ).load({ join: { keys: [{ file: "id", graph: "id" }], columns: ["sector"] } });
                await s.config.set({ data: { directed: true } });
                await s.runs.start("degree", { direction: "in" }, { style: style("Degree") });
                await s.runs.start("degree", { direction: "out" }, { style: style("Degree") });
                await s.visibility.addCondition({
                    name: "Weight at least 3",
                    effect: "keep",
                    rule: { kind: "range", attribute: "data.weight", min: 3 },
                });
                await bind("node", "node.color", { column: { kind: "node", name: "sector" } });
                await bind("edge", "edge.width", { column: { kind: "edge", name: "weight" } });
                // members are colored by sector: the Degree runs' color layers, above the Everything
                // layer, paint over the sector colors on every member, so they are turned off (W187
                // does the same); the runs' results stay
                for (const layer of s.styles.list())
                    if (layer.source?.by === "run" && layer.enabled !== false)
                        await s.styles.update(layer.id, { enabled: false });
                if (!staged) return;
                // add-a-second-source, staged; merge-matching-nodes, drafted and not committed
                const wave = new File([followUp], "friends-v2.csv", { type: "text/csv" });
                // staged in the open map's id space, so the same names are the same nodes (graphty-element keeps
                // two loads' keys apart unless they share a space)
                const base = s.data.sources().find((x) => x.name === "friends.csv");
                const key = await s.data.stage(
                    { config: { file: wave }, name: wave.name },
                    {
                        guess: "values",
                        space: `source:${base.key}`,
                    },
                );
                const draft = s.data.draft();
                draft.add(key, { overlap: "merge" });
                // Both have: use incoming, on the step the add made
                draft.editStep(draft.steps().length - 1, { clash: "overwrite" });
            },
            {
                members: fileText("coalition-members.csv"),
                followUp: fileText("friends-v2.csv"),
                staged: SOURCE_STEPS,
            },
        );
    },

    async walk(u) {
        await u.step("15. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown, listing the four sectors": async (g) => {
            await legendMatches(g);
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.color" && b.path.includes("sector")),
                JSON.stringify(blocks),
            );
            const text = await region.innerText();
            for (const value of ["health", "education", "housing", "faith"])
                assert.ok(text.includes(value), `the legend lists ${value}`);
        },
        "the baseline is 20 members and 41 directed ties, density 0.1079": async (g) => {
            const st = await g.session((s) => {
                const all = s.data.statistics({ scope: "all" });
                return [all.nodeCount, all.edgeCount, all.directedness, all.density];
            });
            assert.deepEqual(st.slice(0, 3), [20, 41, "directed"]);
            assert.ok(Math.abs(st[3] - 0.1079) < 1e-4, `density ${st[3]}`);
        },
        "the roster matched 19 members; Theo, not on it, has no sector": async (g) => {
            const facts = await g.session((s) => ({
                matched: s.data.joins().find((j) => j.table.name === "coalition-members.csv")?.matched,
                theo: s.data.node("Theo")?.sector ?? null,
            }));
            assert.deepEqual(facts, { matched: 19, theo: null });
        },
        "in- and out-degree finished": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.runs
                        .list()
                        .filter((r) => r.algorithm === "degree")
                        .map((r) => [r.params.direction, r.status])
                        .sort(),
                ),
                [
                    ["in", "succeeded"],
                    ["out", "succeeded"],
                ],
            ),
        "members are drawn in 4 colors, one per sector": async (g) => {
            const bySector = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes()) {
                    if (!n.sector) continue;
                    out[n.sector] ??= new Set();
                    out[n.sector].add(JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            assert.equal(Object.keys(bySector).length, 4);
            for (const colors of Object.values(bySector)) assert.equal(colors.length, 1);
            assert.equal(new Set(Object.values(bySector).map((c) => c[0])).size, 4);
        },
        "only ties of weight 3 or more are shown": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .filter((e) => s.visibility.edges.has(e.id))
                    .map((e) => Number(e.weight)),
            );
            assert.ok(
                shown.every((w) => w >= 3),
                JSON.stringify(shown),
            );
            assert.equal(
                shown.length,
                csvRows("friends.csv").filter((r) => r.weight >= 3).length,
                JSON.stringify(shown),
            );
        },
        ...(SOURCE_STEPS
            ? {
                  "Before / After shows the baseline as it is, and the follow-up adds and removes no member": async (
                      g,
                  ) => {
                      await joinKeyMatches(g);
                      const draft = await g.session((s) => {
                          const d = s.data.currentDraft();
                          const preview = d?.preview();
                          return {
                              side: d?.side,
                              before: preview?.before,
                              nodes: preview?.nodes,
                              edges: preview?.edges,
                              graph: {
                                  nodes: s.data.nodes({ scope: "graph" }).length,
                                  edges: s.data.edges({ scope: "graph" }).length,
                              },
                          };
                      });
                      assert.equal(draft.side, "after");
                      // with Both have: use incoming, each tie the follow-up gives a new weight is changed
                      const weights = new Map(
                          csvRows("friends.csv").map((r) => [`${r.source}->${r.target}`, r.weight]),
                      );
                      const changed = csvRows("friends-v2.csv").filter((r) => {
                          const held = weights.get(`${r.source}->${r.target}`);
                          return held !== undefined && held !== r.weight;
                      }).length;
                      assert.equal(draft.edges.changed, changed, `the changed weights: ${JSON.stringify(draft)}`);
                      assert.equal(draft.before.nodes, draft.graph.nodes, JSON.stringify(draft));
                      assert.equal(draft.before.edges, draft.graph.edges, JSON.stringify(draft));
                      assert.equal(draft.nodes.added, 0, JSON.stringify(draft));
                      assert.equal(draft.nodes.removed, 0, JSON.stringify(draft));
                  },
              }
            : {}),
    },

    pending: [
        {
            step: 1,
            action: "Import a respondent-by-member matrix or one worksheet per question",
            reason: "missing capability: no matrix or workbook import",
        },
        {
            step: 11,
            action: "Report reciprocity, degree centralization and mean trust and value",
            reason: "missing capability: no per-wave figures table",
        },
        {
            step: 18,
            action: "List ties gained and lost between waves",
            reason: "missing capability: no tie change list",
        },
        ...(SOURCE_STEPS
            ? []
            : [
                  {
                      step: 17,
                      action: "Compare baseline and follow-up",
                      reason: "needs the source-steps experiment: run with --features source-steps",
                  },
              ]),
    ],
    knownBugs: [{ check: "in- and out-degree finished", bug: 11542 }],
};

// With the source-steps experiment on, the walk then opens the join workspace on the drafted merge
// (a dialog over the canvas, so it comes last).
const compared = {
    ...plain,
    async walk(u) {
        await u.step("15. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
        await u.step("17. Compare baseline and follow-up", () => beforeAndAfter(u));
    },
};

export default SOURCE_STEPS ? compared : plain;
