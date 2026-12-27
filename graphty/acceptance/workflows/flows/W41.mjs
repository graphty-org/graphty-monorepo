/**
 * W41 Hub Interpretation with Domain-Aware Normalization: Les Miserables' hubs measured with the
 * shared-chapters weight read as "closer": Degree, Betweenness, PageRank, Louvain and a seeded Leiden
 * run (re-executed to show it is reproducible), a Broker score of betweenness minus degree, size by
 * PageRank, color by Louvain group and a filter to Valjean's neighborhood. The walk shows the legend
 * and reads Valjean's details in the inspector. Hub role maps, nulls and robustness are pending.
 *
 * Against the plan: the app's Run of Leiden paints its groups in layers above the Louvain groups
 * and the Everything layer, so the prepare switches the Leiden layers off, as a reader would, for
 * color by Louvain group to show.
 *
 * Also against the plan: it expects the Betweenness record to name the reading "closer".
 * graphty-element's Betweenness has no weighted form: it reads no weight and says it counts paths
 * by hops (caveat fact "paths.hop-lengths", graphty-element/src/algorithms/BetweennessCentralityAlgorithm.ts),
 * so the check reads that.
 *
 * The neighborhood filter is on when the checks run, and the element's readers without a scope read
 * only what is shown, so the checks over every node or edge name the whole graph.
 *
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W41.
 */
import assert from "node:assert/strict";

import { findNode, legend } from "../steps.mjs";

// the seeded Leiden groups before the re-execution, recorded by the prepare
let leidenBefore = null;

const inspector = (g) => g.page.getByRole("complementary", { name: "Inspector" });

export default {
    id: "W41",
    name: "Hub Interpretation with Domain-Aware Normalization",
    data: "Sample: Les Miserables (77 nodes, 254 edges; edge column shared_chapters used as the weight)",

    async prepare(p) {
        await p.openSample("Les Miserables");
        leidenBefore = await p.session(async (s) => {
            // set-edge-weight-meaning: closer (the UI's Closer is "strength")
            await s.config.set({ data: { knownFields: { edgeWeightMeaning: "strength" } } });
            // run-an-algorithm, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
            const style = (name) => ({
                name,
                groups: "layers",
                groupName: ({ rank, taken }) => {
                    let n = rank;
                    while (taken.includes(`Group ${n}`)) n += 1;
                    return `Group ${n}`;
                },
                groupPalettes: s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id),
            });
            const degree = s.runs.start("degree", {}, { style: style("Degree") });
            await degree;
            const betweenness = s.runs.start("betweenness", {}, { style: style("Betweenness") });
            await betweenness;
            const pagerank = s.runs.start("pagerank", {}, { style: style("PageRank") });
            await pagerank;
            const louvain = s.runs.start("louvain", {}, { seed: 1, style: style("Louvain") });
            await louvain;
            const leiden = s.runs.start("leiden", { randomSeed: 3 }, { style: style("Leiden") });
            await leiden;
            const before = Object.fromEntries(
                s.data.nodes().map((n) => [n.id, s.results.get(leiden.id).node(n.id)?.group]),
            );
            await s.runs.get(leiden.id).rerun();
            // combine-results-into-a-score: Broker score
            await s.data.deriveScore(
                "Broker score",
                [
                    { path: s.results.path(betweenness.id), weight: 1 },
                    { path: s.results.path(degree.id), weight: -1 },
                ],
                { kind: "node" },
            );
            // the Leiden runs' group layers paint node color above the Louvain ones and the Everything
            // layer, so the reader switches them off for color by Louvain group to show
            for (const id of s.runs.layers(leiden.id)?.present ?? []) await s.styles.update(id, { enabled: false });
            // bind-a-node-style-to-a-column: size by PageRank, color by the Louvain group
            for (const [channel, run, field] of [
                ["node.size", pagerank.id, "value"],
                ["node.color", louvain.id, "group"],
            ]) {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const proposal = s.styles.proposeEncoding({ run, field, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding for ${run}: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            }
            // filter-to-a-neighborhood: Valjean and the characters one hop away
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "neighborhood", seeds: ["Valjean"], depth: 1 },
            });
            return before;
        });
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
        await u.step("12. Read a hub's details: Find Valjean, Enter, then Values", async () => {
            await findNode(u, "Valjean");
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("tab", { name: "Values", exact: true })
                .click();
        });
    },

    checks: {
        "the inspector lists Valjean's Degree, Betweenness and PageRank as the results hold them": async (g) => {
            const values = await g.session((s) =>
                Object.fromEntries(
                    [
                        ["degree", "Degree"],
                        ["betweenness", "Betweenness"],
                        ["pagerank", "PageRank"],
                    ].map(([algorithm, label]) => {
                        const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === algorithm);
                        return [label, s.results.get(run.id).node("Valjean").value];
                    }),
                ),
            );
            const results = inspector(g).getByRole("group", { name: "Results" });
            for (const [label, value] of Object.entries(values)) {
                const text = (await results.getByRole("group", { name: label, exact: true }).innerText())
                    .replace(label, "")
                    .trim();
                // "1,624, #1 of 77": the value, then its rank
                const shown = Number(text.split(", #")[0].replaceAll(",", ""));
                assert.ok(
                    Math.abs(shown - value) <= 5e-4 * Math.max(1, Math.abs(value)),
                    `${label}: shown ${text}, the result holds ${value}`,
                );
            }
        },
        "the inspector lists Valjean's Louvain group and Broker score as the results hold them": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "louvain");
                const result = s.results.get(run.id);
                const group = result.node("Valjean").group;
                return {
                    rank: result.summary().groups.find((x) => x.group === group)?.rank ?? null,
                    broker: s.data.node("Valjean")["Broker score"],
                };
            });
            assert.equal(typeof facts.broker, "number");
            const row = async (scope, label) =>
                (await scope.getByRole("group", { name: label, exact: true }).innerText()).replace(label, "").trim();
            // a membership row is a button (it opens the group): "Louvain" then the group's name
            const membership = (
                await inspector(g)
                    .getByRole("group", { name: "Memberships" })
                    .getByRole("button", { name: /^Louvain\b/ })
                    .innerText()
            )
                .replace("Louvain", "")
                .replaceAll(/\s+/g, " ")
                .trim();
            assert.equal(membership, `Group ${facts.rank}`, "the Louvain membership row");
            const text = await row(inspector(g), "Broker score");
            const shown = Number(text.split(", #")[0].replaceAll(",", ""));
            assert.ok(
                Math.abs(shown - facts.broker) <= 5e-4 * Math.max(1, Math.abs(facts.broker)),
                `Broker score: shown ${text}, the data holds ${facts.broker}`,
            );
        },
        "PageRank values sum to 1": async (g) => {
            const sum = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "pagerank");
                return s.data
                    .nodes({ scope: "graph" })
                    .reduce((total, n) => total + s.results.get(run.id).node(n.id).value, 0);
            });
            assert.ok(Math.abs(sum - 1) < 1e-6, `sum ${sum}`);
        },
        "size grows with PageRank and color is one per Louvain group": async (g) => {
            const facts = await g.session((s) => {
                const pr = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "pagerank").id;
                const lv = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "louvain").id;
                return s.data.nodes().map((n) => {
                    const merged = s.styles.explain({ node: n.id }).merged;
                    const c = merged["node.color"];
                    return {
                        id: n.id,
                        pr: s.results.get(pr).node(n.id).value,
                        group: s.results.get(lv).node(n.id).group,
                        size: merged["node.size"] ?? null,
                        color: c && typeof c === "object" && "hex" in c ? c.hex : (c ?? null),
                    };
                });
            });
            assert.deepEqual(
                facts.filter((f) => f.size === null || f.color === null).map((f) => f.id),
                [],
            );
            const sorted = [...facts].sort((a, b) => a.pr - b.pr);
            for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].size >= sorted[i - 1].size, sorted[i].id);
            const byGroup = {};
            for (const f of facts) {
                byGroup[f.group] ??= new Set();
                byGroup[f.group].add(f.color);
            }
            for (const [group, set] of Object.entries(byGroup)) assert.equal(set.size, 1, `group ${group}`);
        },
        "the neighborhood filter shows Valjean and his neighbors only": async (g) => {
            const facts = await g.session((s) => {
                const neighbors = new Set(["Valjean"]);
                for (const e of s.data.edges({ scope: "graph" })) {
                    if (e.source === "Valjean") neighbors.add(e.target);
                    if (e.target === "Valjean") neighbors.add(e.source);
                }
                return {
                    shown: s.data
                        .nodes({ scope: "visible" })
                        .map((n) => n.id)
                        .sort(),
                    expected: [...neighbors].sort(),
                };
            });
            assert.deepEqual(facts.shown, facts.expected);
        },
        "the seeded Leiden groups are the same after it is re-executed": async (g) => {
            const after = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "leiden");
                return Object.fromEntries(
                    s.data.nodes({ scope: "graph" }).map((n) => [n.id, s.results.get(run.id).node(n.id)?.group]),
                );
            });
            assert.deepEqual(after, leidenBefore);
        },
        "the Betweenness record reads no weight and says it counts paths by hops": async (g) => {
            const reading = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "betweenness");
                const { caveats } = s.runs.get(run.id).record;
                return {
                    weight: caveats.weight ?? null,
                    skipped: caveats.weightSkipped ?? null,
                    hops: (caveats.facts ?? []).some((f) => f.code === "paths.hop-lengths"),
                };
            });
            assert.deepEqual(reading, { weight: null, skipped: null, hops: true });
        },
    },

    pending: [
        {
            step: "deliverable",
            action: "The Betweenness record names the weight reading 'closer'",
            reason: "missing: graphty-element's Betweenness has no weighted form; it counts paths by hops whatever the weight and its meaning (graphty-element/src/algorithms/BetweennessCentralityAlgorithm.ts, caveat fact paths.hop-lengths), so the record names no reading; the check reads the hop-lengths fact instead",
        },
        {
            step: 8,
            action: "Within-module degree z-score and participation coefficient; hub role map",
            reason: "missing: no within-module degree z-score, participation coefficient or hub role map in the app or packages",
        },
        {
            step: 13,
            action: "Compare rankings against a null model",
            reason: "pending shared step generate-a-null-ensemble (missing: no null of the loaded graph)",
        },
        {
            step: 14,
            action: "Check ranking robustness to missing data",
            reason: "pending shared step check-result-stability (missing in the app)",
        },
    ],
    knownBugs: [],
};
