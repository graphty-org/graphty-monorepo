/**
 * W200 Net-Map Influence Interviews: one interviewee's influence map (six actors, eight typed
 * links) with the actors' influence and goals, sized by influence, links colored by type, the money
 * links on their own, and a second interviewee's map compared with it. The actor table, the styles,
 * the Money links card and Degree are prepared through graphty-element; the walk shows the legend
 * and, with the source-steps experiment on, compares the second map through the join workspace's
 * Before / After switch, the second map staged and its merge drafted (not committed) in the prepare.
 * Matrix import and goal badges with a contains rule are missing in the app.
 *
 * The comparison needs the source-steps experiment, which a run turns on with
 * `--features source-steps`; in a run without it that step is reported pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W200.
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
    id: "W200",
    name: "Net-Map Influence Interviews",
    data: "fixtures/netmap-links.csv (8 typed links) with fixtures/netmap-actors.csv joined onto its nodes; fixtures/netmap-links-2.csv staged",

    async prepare(p) {
        await p.openFile("netmap-links.csv");
        await p.session(
            async (s, { actors, second, staged }) => {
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
                const file = new File([actors], "netmap-actors.csv", { type: "text/csv" });
                await (
                    await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
                ).load({ join: { keys: [{ file: "id", graph: "id" }], columns: ["group", "influence", "goals"] } });
                await bind("node", "node.size", { column: { kind: "node", name: "influence" } });
                await bind("edge", "edge.color", { column: { kind: "edge", name: "link_type" } });
                await s.visibility.addCondition({
                    name: "Money links",
                    effect: "keep",
                    rule: { kind: "categories", attribute: "data.link_type", values: ["money"] },
                });
                await s.runs.start(
                    "degree",
                    {},
                    {
                        style: {
                            name: "Degree",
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
                if (!staged) return;
                // add-a-second-source, staged; merge-matching-nodes, drafted and not committed
                const map2 = new File([second], "netmap-links-2.csv", { type: "text/csv" });
                // staged in the open map's id space, so the same names are the same nodes (graphty-element keeps
                // two loads' keys apart unless they share a space)
                const base = s.data.sources().find((x) => x.name === "netmap-links.csv");
                const key = await s.data.stage(
                    { config: { file: map2 }, name: map2.name },
                    {
                        guess: "values",
                        space: `source:${base.key}`,
                    },
                );
                s.data.draft().add(key, { overlap: "merge" });
            },
            {
                actors: fileText("netmap-actors.csv"),
                second: fileText("netmap-links-2.csv"),
                staged: SOURCE_STEPS,
            },
        );
    },

    async walk(u) {
        await u.step("9. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown, listing the link types": async (g) => {
            await legendMatches(g);
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "edge.color" && b.path.includes("link_type")),
                JSON.stringify(blocks),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.size" && b.path.includes("influence")),
                JSON.stringify(blocks),
            );
        },
        "the Ministry (influence 8) is drawn largest and the Trader (2) smallest": async (g) => {
            const sizes = await g.session((s) =>
                Object.fromEntries(
                    ["Ministry", "District office", "Donor", "NGO", "Farmers union", "Trader"].map((id) => [
                        id,
                        Number(s.styles.explain({ node: id }).merged["node.size"]),
                    ]),
                ),
            );
            const values = Object.values(sizes);
            assert.equal(sizes.Ministry, Math.max(...values), JSON.stringify(sizes));
            assert.equal(sizes.Trader, Math.min(...values), JSON.stringify(sizes));
            assert.ok(sizes.Ministry > sizes.Trader);
        },
        "links have 4 colors, one per type": async (g) => {
            const byType = await g.session((s) => {
                const out = {};
                // every link, the ones the Money links card hides too
                for (const e of s.data.edges({ scope: "graph" })) {
                    out[e.link_type] ??= new Set();
                    out[e.link_type].add(JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.color"]));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            assert.deepEqual(Object.keys(byType).sort(), ["advice", "command", "information", "money"]);
            for (const colors of Object.values(byType)) assert.equal(colors.length, 1);
            assert.equal(new Set(Object.values(byType).map((c) => c[0])).size, 4);
        },
        "the Money links card shows Donor -> NGO and Trader -> Farmers union": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .edges({ scope: "graph" })
                        .filter((e) => s.visibility.edges.has(e.id))
                        .map((e) => `${e.source} -> ${e.target}`)
                        .sort(),
                ),
                ["Donor -> NGO", "Trader -> Farmers union"],
            ),
        ...(SOURCE_STEPS
            ? {
                  "Before / After shows the graph as it is, and the second map adds Bank": async (g) => {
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
                              graph: {
                                  nodes: s.data.nodes({ scope: "graph" }).length,
                                  edges: s.data.edges({ scope: "graph" }).length,
                              },
                          };
                      });
                      assert.equal(draft.side, "after");
                      assert.equal(draft.before.nodes, draft.graph.nodes, JSON.stringify(draft));
                      assert.equal(draft.before.edges, draft.graph.edges, JSON.stringify(draft));
                      assert.equal(draft.nodes.added, 1, `Bank is the one new actor: ${JSON.stringify(draft)}`);
                  },
              }
            : {}),
    },

    pending: [
        {
            step: 4,
            action: "Import one matrix per link type",
            reason: "missing capability: no adjacency matrix import",
        },
        {
            step: 7,
            action: "Show goal codes as badges and filter actors whose goal list contains a code",
            reason: "missing capability: no list-valued columns or contains rule",
        },
        ...(SOURCE_STEPS
            ? []
            : [
                  {
                      step: 14,
                      action: "Compare one interviewee's map with another's",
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
        await u.step("9. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
        await u.step("14. Compare one interviewee's map with another's", () => beforeAndAfter(u));
    },
};

export default SOURCE_STEPS ? compared : plain;
