/**
 * W189 Measuring a Reorganization or Merger with Before and After Group Networks: a team's
 * collaboration network before a reorganization (12 people, 16 weighted ties) with each person's
 * group before and after, Louvain communities, color by the old group and width by weight, all
 * prepared through graphty-element. The walk shows the legend and, with the source-steps experiment
 * on, switches between before and after: the after network (team-v2.csv, which adds Mo and Nia) is
 * staged and its merge drafted, not committed, in the prepare. Mapping group values, rolling people
 * into groups, tie change ranking, E-I, suppression and a shared edge rule are missing in the app.
 *
 * The comparison needs the source-steps experiment, which a run turns on with
 * `--features source-steps`; in a run without it that step is reported pending. The drafted merge is
 * the last prepared call (the plan has it before Louvain and the bindings): while a source draft is
 * open graphty-element refuses other data writes (E_DRAFT_OPEN).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W189.
 */
import assert from "node:assert/strict";

import { toggleLegend } from "../steps.mjs";
import { joinKeyMatches } from "../prepare-analysis.mjs";
import { fileText, legendMatches } from "../prepare-data.mjs";

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

/**
 * The staged network's drafted merge, as the join workspace shows it: Shift+J opens the workspace on
 * the open draft, After first; B flips it to Before and back to After, where its key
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
    id: "W189",
    name: "Measuring a Reorganization or Merger with Before and After Group Networks",
    data: "design/ui/studio/tool/files/team.csv (before) with fixtures/team-groups.csv joined onto its nodes; team-v2.csv (after) staged",

    async prepare(p) {
        await p.openFile("team.csv");
        await p.session(
            async (s, { groups, after, staged }) => {
                const palettes = s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id);
                const bind = async (target, channel, spec) => {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const proposal = s.styles.proposeEncoding({ ...spec, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
                };
                const file = new File([groups], "team-groups.csv", { type: "text/csv" });
                await (
                    await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
                ).load({
                    join: {
                        shape: "node-values",
                        keys: [{ file: "name", graph: "id" }],
                        columns: ["group_before", "group_after"],
                    },
                });
                await s.runs.start(
                    "louvain",
                    {},
                    {
                        seed: 1,
                        style: {
                            name: "Louvain",
                            groups: "layers",
                            groupName: ({ rank, taken }) => {
                                let n = rank;
                                while (taken.includes(`Group ${n}`)) n += 1;
                                return `Group ${n}`;
                            },
                            groupPalettes: palettes,
                        },
                    },
                );
                await bind("node", "node.color", { column: { kind: "node", name: "group_before" } });
                await bind("edge", "edge.width", { column: { kind: "edge", name: "weight" } });
                // color by the old group shows only with Louvain's own color layers, above the
                // Everything layer, turned off (W316 does the same); its groups stay a result to profile
                for (const layer of s.styles.list())
                    if (layer.source?.by === "run" && layer.enabled !== false)
                        await s.styles.update(layer.id, { enabled: false });
                if (!staged) return;
                const v2 = new File([after], "team-v2.csv", { type: "text/csv" });
                // staged in the open map's id space, so the same names are the same nodes (graphty-element keeps
                // two loads' keys apart unless they share a space)
                const base = s.data.sources().find((x) => x.name === "team.csv");
                const key = await s.data.stage(
                    { config: { file: v2 }, name: v2.name },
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
                groups: fileText("team-groups.csv"),
                after: fileText("team-v2.csv"),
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
        "the Legend region is shown, listing the groups before": async (g) => {
            await legendMatches(g);
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.color" && b.path.includes("group_before")),
                JSON.stringify(blocks),
            );
            const text = await region.innerText();
            for (const value of ["Sales", "Support", "Product", "Marketing"])
                assert.ok(text.includes(value), `the legend lists ${value}`);
        },
        "before the reorganization: 12 people and 16 ties, each with its group before and after": async (g) =>
            assert.deepEqual(
                await g.session((s) => [
                    s.data.nodes().length,
                    s.data.edges().length,
                    s.data.nodes().filter((n) => n.group_before && n.group_after).length,
                ]),
                [12, 16, 12],
            ),
        "Louvain's groups can be profiled by the group before": async (g) => {
            const profile = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const result = s.results.get(run.id);
                const out = {};
                for (const n of s.data.nodes()) {
                    const group = result.node(n.id)?.value;
                    out[group] ??= {};
                    out[group][n.group_before] = (out[group][n.group_before] ?? 0) + 1;
                }
                return { status: run.status, profile: out };
            });
            assert.equal(profile.status, "succeeded");
            const sizes = Object.values(profile.profile).map((byGroup) =>
                Object.values(byGroup).reduce((a, b) => a + b, 0),
            );
            assert.equal(
                sizes.reduce((a, b) => a + b, 0),
                12,
                "every person is in one community",
            );
        },
        ...(SOURCE_STEPS
            ? {
                  "Before is the network as it is; After adds Mo and Nia": async (g) => {
                      await joinKeyMatches(g);
                      const draft = await g.session((s) => {
                          const d = s.data.currentDraft();
                          const preview = d?.preview();
                          return {
                              side: d?.side,
                              before: preview?.before,
                              after: preview?.after,
                              nodes: preview?.nodes,
                              edges: preview?.edges,
                          };
                      });
                      assert.equal(draft.side, "after");
                      assert.equal(draft.before.nodes, 12, JSON.stringify(draft));
                      assert.equal(draft.before.edges, 16, JSON.stringify(draft));
                      assert.equal(draft.after.nodes, 14, JSON.stringify(draft));
                      assert.equal(draft.nodes.added, 2, JSON.stringify(draft));
                  },
              }
            : {}),
    },

    pending: [
        {
            step: 3,
            action: "Rename or combine group values so before and after groups line up",
            reason: "missing capability: no value mapping between two group columns",
        },
        {
            step: 6,
            action: "Roll people up into groups",
            reason: "missing capability: grouping people into one node is the AI Assistant's only",
        },
        {
            step: 8,
            action: "Rank new, lost and changed group ties by percent change",
            reason: "missing capability: no tie change ranking",
        },
        {
            step: 9,
            action: "Compute E-I index per group and flag insularity",
            reason: "missing capability: no E-I index",
        },
        {
            step: 18,
            action: "Suppress groups below the minimum size",
            reason: "missing capability: no small-group suppression",
        },
        {
            step: 19,
            action: "Apply the same edge rule to both periods",
            reason: "missing capability: no saved edge-building rule",
        },
        ...(SOURCE_STEPS
            ? []
            : [
                  {
                      step: 7,
                      action: "Switch between before and after",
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
        await u.step("15. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
        await u.step("7. Switch between before and after", () => beforeAndAfter(u));
    },
};

export default SOURCE_STEPS ? compared : plain;
