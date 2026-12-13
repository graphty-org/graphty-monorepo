/**
 * W198 Participatory Systems Mapping Workshop with Sub-Map Analysis: a workshop's factor map (heat
 * pump uptake) cleaned of a repeated link, typed by kind and controllability, with the sub-map
 * downstream of the subsidy, every route from the campaign to emissions, out-degree and betweenness,
 * a rationale note, and a layer for drivers and sinks. All of it is prepared through graphty-element.
 * The walk shows the legend and, with the source-steps experiment on, compares the alternative map
 * (staged, its merge drafted and not committed in the prepare) through the join workspace's Before /
 * After switch. Reading PRSM, Kumu or draw.io files and the redundant-link check are missing in the
 * app.
 *
 * Differences from the plan:
 *  - Undo and Redo of the last prepared change (step 20) are pending: the runner clears the element's
 *    history once the prepare is done (run.mjs, walkAndCheck), so no prepared change can be undone,
 *    and the plan's exception for that one call cannot be made in a test file (recorded as the runner
 *    gap runner-clears-history-the-plan-keeps, #11728).
 *  - The comparison needs the source-steps experiment, which a run turns on with
 *    `--features source-steps`; in a run without it that step is reported pending. The drafted merge
 *    is the last prepared call: while a source draft is open graphty-element refuses other data writes.
 *  - "Downstream of Subsidy" is the app's Downstream of rule (hops following arrows out) from Subsidy,
 *    the one step of the card's union, as the app's filter card writes it;
 *    "in-degree 0 or out-degree 0" is graphty-element's degree rule, either way.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W198.
 */
import assert from "node:assert/strict";

import { toggleLegend } from "../steps.mjs";
import { joinKeyMatches } from "../prepare-analysis.mjs";
import { fileText, legendMatches } from "../prepare-data.mjs";

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

/**
 * The staged map's drafted merge, as the join workspace shows it: Shift+J opens the workspace on the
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
    id: "W198",
    name: "Participatory Systems Mapping Workshop with Sub-Map Analysis",
    data: "fixtures/psm-links.csv (10 signed links, one repeated) with fixtures/psm-factors.csv joined onto its nodes; fixtures/psm-links-alt.csv staged",

    async prepare(p) {
        await p.openFile("psm-links.csv");
        await p.session(
            async (s, { factors, alternative, staged }) => {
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
                // fix-a-data-issue: the repeated Uptake -> Emissions link, merged
                const repeated = s.data.issues().find((issue) => issue.code === "repeated-edge");
                if (!repeated) throw new Error(`no repeated-edge issue: ${JSON.stringify(s.data.issues())}`);
                await s.data.fix(repeated, "merge");
                const file = new File([factors], "psm-factors.csv", { type: "text/csv" });
                await (
                    await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
                ).load({ join: { keys: [{ file: "id", graph: "id" }], columns: ["kind", "controllability"] } });
                await bind("edge", "edge.style", { column: { kind: "edge", name: "sign" } });
                // add-a-filter-card: Downstream of Subsidy, then switched off before the routes and runs
                const { id } = await s.visibility.addCondition({
                    name: "Downstream of Subsidy",
                    effect: "keep",
                    // a hops leaf is valid only as a step of a union: the card's one step keeps what is
                    // downstream of Subsidy (Subsidy itself is hop 0 of it)
                    rule: {
                        kind: "union",
                        side: "nodes",
                        within: "graph",
                        branches: [
                            {
                                start: "all",
                                steps: [
                                    {
                                        op: "keep",
                                        rule: { kind: "hops", direction: "out", of: { nodes: ["Subsidy"] } },
                                    },
                                ],
                            },
                        ],
                    },
                });
                await s.visibility.updateCondition(id, { on: false });
                await s.selection.apply({ nodes: ["Campaign", "Emissions"] }, "replace");
                await s.runs.start(
                    "all-paths",
                    { source: "Campaign", target: "Emissions", direction: "out" },
                    { style: { name: "Every route" } },
                );
                await s.runs.start("degree", { direction: "out" }, { style: style("Degree") });
                const betweenness = await s.runs.start("betweenness", {}, { style: style("Betweenness") });
                await bind("node", "node.size", { run: betweenness.runId, field: "value" });
                const edge = s.data.edges().find((e) => e.source === "Price" && e.target === "Uptake");
                s.notes.add({ text: "Agreed in session 2", tags: ["rationale"], targets: [{ edge: edge.id }] });
                await s.styles.add({
                    name: "Drivers and sinks",
                    target: "node",
                    selector: {
                        match: "rule",
                        where: {
                            kind: "any",
                            of: [
                                { kind: "degree", max: 0, direction: "in" },
                                { kind: "degree", max: 0, direction: "out" },
                            ],
                        },
                    },
                    set: { "node.color": "#FFA500" },
                });
                if (!staged) return;
                const alt = new File([alternative], "psm-links-alt.csv", { type: "text/csv" });
                // staged in the open map's id space, so the same names are the same nodes (graphty-element keeps
                // two loads' keys apart unless they share a space)
                const base = s.data.sources().find((x) => x.name === "psm-links.csv");
                const key = await s.data.stage(
                    { config: { file: alt }, name: alt.name },
                    {
                        guess: "values",
                        space: `source:${base.key}`,
                    },
                );
                s.data.draft().add(key, { overlap: "merge" });
            },
            {
                factors: fileText("psm-factors.csv"),
                alternative: fileText("psm-links-alt.csv"),
                staged: SOURCE_STEPS,
            },
        );
    },

    async walk(u) {
        await u.step("23. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown with line pattern by sign and size by betweenness": async (g) => {
            await legendMatches(g);
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "edge.style" && b.path.includes("sign")),
                JSON.stringify(blocks),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.size" && b.path.includes("betweenness")),
                JSON.stringify(blocks),
            );
        },
        "the repeated link is merged: 10 factors and 9 links": async (g) =>
            assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [10, 9]),
        "every route from Campaign to Emissions is Campaign - Awareness - Uptake - Emissions": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const run = s.runs.list().find((r) => r.algorithm === "all-paths");
                    const result = s.results.get(run.id);
                    return s.data
                        .nodes()
                        .filter((n) => result.node(n.id)?.in === true)
                        .map((n) => n.id)
                        .sort();
                }),
                ["Awareness", "Campaign", "Emissions", "Uptake"],
            ),
        "the Drivers and sinks layer holds the six factors with no arrow in or no arrow out": async (g) => {
            const matched = await g.session((s) => {
                const layer = s.styles.list().find((l) => l.name === "Drivers and sinks");
                return s.styles.counts(layer.id, { scope: "graph" }).matched;
            });
            assert.equal(matched, 6, "Subsidy, Campaign, Regulation, Isolated factor, Emissions and Lonely sink");
            const orange = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    // a merged color is a ColorValue ({ r, g, b, a, hex }), not a string
                    .filter(
                        (n) =>
                            String(s.styles.explain({ node: n.id }).merged["node.color"]?.hex).toUpperCase() ===
                            "#FFA500",
                    )
                    .map((n) => n.id)
                    .sort(),
            );
            assert.deepEqual(orange, [
                "Campaign",
                "Emissions",
                "Isolated factor",
                "Lonely sink",
                "Regulation",
                "Subsidy",
            ]);
        },
        "the rationale note is on Price -> Uptake": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.notes.list().map((n) => {
                        // a note saves an edge by its ends (an EdgeMember), not by its session id
                        const e = n.targets[0]?.edge;
                        return { text: n.text, edge: e && `${e.source} -> ${e.target}` };
                    }),
                ),
                [{ text: "Agreed in session 2", edge: "Price -> Uptake" }],
            ),
        ...(SOURCE_STEPS
            ? {
                  "Before / After: the key counts the alternative's join, which adds Grid capacity and removes two factors":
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
                          assert.equal(
                              draft.nodes.removed,
                              2,
                              `Isolated factor and Lonely sink are removed: ${JSON.stringify(draft)}`,
                          );
                          assert.equal(draft.before.nodes, draft.graph.nodes, JSON.stringify(draft));
                          assert.equal(draft.nodes.added, 1, `Grid capacity is new: ${JSON.stringify(draft)}`);
                      },
              }
            : {}),
        // last: it switches the card back on, as a reader would after the walk
        "switched on, Downstream of Subsidy shows Subsidy, Uptake, Emissions, Installer demand and Price": async (g) =>
            assert.deepEqual(
                await g.session(async (s) => {
                    const card = s.visibility.conditions.find((c) => c.name === "Downstream of Subsidy");
                    if (!card.on) await s.visibility.updateCondition(card.id, { on: true });
                    return [...s.visibility.nodes].sort();
                }),
                ["Emissions", "Installer demand", "Price", "Subsidy", "Uptake"],
            ),
    },

    pending: [
        {
            step: 1,
            action: "Open a PRSM, Kumu or draw.io file",
            reason: "missing capability: no PRSM, Kumu or draw.io import",
        },
        {
            step: 5,
            action: "Flag A-to-C links duplicated by an A-to-B-to-C chain",
            reason: "missing capability: no redundant-link check",
        },
        {
            step: 20,
            action: "Roll back the last edit with Undo, then Redo it",
            reason: "runner gap runner-clears-history-the-plan-keeps, #11728: the runner clears the element's history after every prepare (run.mjs, walkAndCheck), so the layer the plan keeps undoable cannot be undone",
        },
        ...(SOURCE_STEPS
            ? []
            : [
                  {
                      step: 19,
                      action: "Compare an alternative map with the main one",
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
        await u.step("23. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
        await u.step("19. Compare an alternative map with the main one", () => beforeAndAfter(u));
    },
};

export default SOURCE_STEPS ? compared : plain;
