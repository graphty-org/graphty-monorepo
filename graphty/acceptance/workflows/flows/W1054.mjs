/**
 * W1054 Pollutant to Disease Mechanism Network (Network Toxicology): a STRING protein network with
 * a chemical's targets and a disease's genes joined on; cards keep the genes in both lists inside
 * the largest component at score 0.7, Degree, Betweenness and Closeness rank them, a Hubs card keeps
 * the genes in all three top 10s, and Degree is run again without SwissTargetPrediction and at score
 * 0.9. Every runnable step is a shared step, so the test is the prepared state and the deliverable
 * check; gene identifier normalization is pending.
 *
 * w1054-string.tsv: 30 proteins, 70 links (45 at 0.7 or more, 20 at 0.9 or more); G28 to G30 are a
 * triangle off the main part. The chemical's targets are G01 to G14 and the disease's genes G05 to
 * G22, so the 10 genes in both are G05 to G14. The rankings run on those 10 (the cards are on), so
 * a top 10 would keep all of them; the Hubs card keeps the top 5 of each ranking, ties included,
 * which over the 10 genes' links at 0.7 is G08 to G12 (degree's top 5 with ties is 8 genes, and
 * betweenness and closeness both rank G09, G10, G08, G11, G12 first).
 *
 * Differences from the plan, from the source:
 *  - the tables are loaded through graphty-element after "Open a file" (load-tables-with-column-roles'
 *    own call), not from a saved project;
 *  - "is set" is a text test that any value passes (a regular expression matching one character): an
 *    element without a value fails it;
 *  - each robustness run is a run of its own (the start option `as` names it), so the three Degree
 *    runs and their records stay side by side; rerunning one run in place (rerun-a-stale-result)
 *    would keep only the last record. The cards are then put back to the 0.7 state the deliverable
 *    is read in;
 *  - the Hubs card keeps each ranking's top 5, not 10, with ties kept (ties: "all"), so that it
 *    removes something from the 10 genes the rankings scored.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1054.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, joinOntoNodes, loadTables, look } from "../prepare-data.mjs";
import { runFor } from "../prepare-analysis.mjs";

const BOTH = ["G05", "G06", "G07", "G08", "G09", "G10", "G11", "G12", "G13", "G14"];
const HUBS = ["G08", "G09", "G10", "G11", "G12"];
const HUB_TOP = 5;

/**
 * A union card that keeps what every step keeps, as the card editor writes one.
 * @param p the prepared-state helpers
 * @param name the card's name
 * @param rules the steps' rules, each a Keep
 * @param [effect] "keep" or "exclude"
 * @returns the card's id
 */
const card = (p, name, rules, effect = "keep") =>
    p.session(
        async (s, o) =>
            (
                await s.visibility.addCondition({
                    effect: o.effect,
                    name: o.name,
                    rule: {
                        kind: "union",
                        side: "nodes",
                        within: "graph",
                        branches: [{ start: "all", steps: o.rules.map((rule) => ({ op: "keep", rule })) }],
                    },
                })
            ).id,
        { name, rules, effect },
    );

/**
 * Degree as a run of its own, named, waited for.
 * @param p the prepared-state helpers
 * @param as the run's id
 * @returns when it is done
 */
const degreeAs = (p, as) =>
    p.session(async (s, id) => {
        const run = s.runs.start("degree", {}, { as: id });
        await run;
    }, as);

export default {
    id: "W1054",
    name: "Pollutant to Disease Mechanism Network (Network Toxicology)",
    data: "fixtures/w1054-string.tsv (70 links), w1054-nodes.csv (30 proteins), w1054-chemical-targets.csv and w1054-disease-genes.csv",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w1054-nodes.csv",
            edges: "w1054-string.tsv",
            roles: {
                nodes: { key: "id", kind: "tier" },
                edges: { source: "protein1", target: "protein2", weight: "combined_score" },
            },
            directed: false,
        });
        await joinOntoNodes(p, "w1054-chemical-targets.csv", "symbol", ["source"]);
        await joinOntoNodes(p, "w1054-disease-genes.csv", "symbol", ["disease"]);
        const isSet = (column) => ({ kind: "text", reads: `data.${column}`, mode: "regex", text: "." });
        await card(p, "Intersection", [isSet("source"), isSet("disease")]);
        const string = await p.session(
            async (s) =>
                (
                    await s.visibility.addCondition({
                        effect: "keep",
                        name: "STRING 0.7",
                        rule: { kind: "range", attribute: "data.combined_score", min: 0.7 },
                    })
                ).id,
        );
        await card(p, "Largest component", [{ kind: "member", of: "largest-component" }]);
        const runs = [
            await runFor(p, "degree", "Degree"),
            await runFor(p, "betweenness", "Betweenness"),
            await runFor(p, "closeness", "Closeness"),
        ];
        await p.session(
            async (s, o) => {
                await s.visibility.addCondition({
                    effect: "keep",
                    name: "Hubs",
                    rule: {
                        kind: "union",
                        side: "nodes",
                        within: "graph",
                        branches: [
                            {
                                start: "all",
                                steps: o.runs.map((run) => ({
                                    op: "keep",
                                    rule: { kind: "threshold", path: s.results.path(run), top: o.top, ties: "all" },
                                })),
                            },
                        ],
                    },
                });
            },
            { runs, top: HUB_TOP },
        );
        await applyLayout(p, "layers", { options: { groupBy: "tier" } });
        await bindStyle(p, "node.color", "tier");
        // rerun-a-stale-result, twice: without SwissTargetPrediction, then at score 0.9
        const swiss = await card(
            p,
            "No SwissTargetPrediction",
            [{ kind: "categories", attribute: "data.source", values: ["SwissTargetPrediction"] }],
            "exclude",
        );
        await degreeAs(p, "degree-without-swiss");
        await p.session(
            (s, id) =>
                s.visibility.updateCondition(id, {
                    name: "STRING 0.9",
                    rule: { kind: "range", attribute: "data.combined_score", min: 0.9 },
                }),
            string,
        );
        await degreeAs(p, "degree-at-0.9");
        await p.session(
            async (s, o) => {
                await s.visibility.updateCondition(o.string, {
                    name: "STRING 0.7",
                    rule: { kind: "range", attribute: "data.combined_score", min: 0.7 },
                });
                await s.visibility.updateCondition(o.swiss, { on: false });
            },
            { string, swiss },
        );
    },

    async walk() {},

    checks: {
        "the rankings scored exactly the 10 genes in both lists, inside the largest component": async (g) => {
            const scored = await g.session((s) =>
                ["degree", "betweenness", "closeness"].map((key) => {
                    const r = s.results.get(key);
                    return s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => typeof r?.node(n.id)?.value === "number")
                        .map((n) => String(n.id))
                        .sort();
                }),
            );
            assert.deepEqual(scored, [BOTH, BOTH, BOTH]);
        },
        "the 'Hubs' card leaves exactly the genes in all three top-5 lists": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
            );
            assert.deepEqual(shown, HUBS);
            const out = await g.session((s, top) => {
                const tops = ["degree", "betweenness", "closeness"].map((key) => {
                    const run = s.runs.get(key);
                    const path = s.results.path(run.id);
                    const values = s.data
                        .nodes({ scope: "graph" })
                        .map((n) => [String(n.id), s.styles.valueAt({ node: n.id }, path)])
                        .filter(([, v]) => typeof v === "number")
                        .sort((a, b) => b[1] - a[1]);
                    const cut = values[top - 1][1];
                    return new Set(values.filter(([, v]) => v >= cut).map(([id]) => id));
                });
                return s.data
                    .nodes({ scope: "visible" })
                    .map((n) => [String(n.id), tops.map((t) => t.has(String(n.id)))]);
            }, HUB_TOP);
            for (const [id, inTops] of out) assert.deepEqual(inTops, [true, true, true], id);
        },
        "the two robustness runs exist, and each record names the filters it ran under": async (g) => {
            const records = await g.session((s) =>
                ["degree-without-swiss", "degree-at-0.9"].map((id) => JSON.stringify(s.runs.get(id)?.record ?? null)),
            );
            assert.match(records[0], /No SwissTargetPrediction/);
            assert.match(records[1], /STRING 0\.9|"min":0\.9/);
        },
        "one x band and one color per tier": async (g) => {
            // what is shown: the 5 hubs span the 4 tiers, and a hidden node is never laid out
            const colors = await look(g, "node", "node.color", "visible");
            const nodes = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => ({ id: n.id, tier: n.tier, x: Math.round(s.positions.get(n.id).x) })),
            );
            const by = {};
            for (const n of nodes) {
                by[n.tier] ??= { colors: new Set(), xs: new Set() };
                by[n.tier].colors.add(colors[n.id]);
                by[n.tier].xs.add(n.x);
            }
            assert.equal(Object.keys(by).length, 4);
            for (const [tier, v] of Object.entries(by)) {
                assert.equal(v.colors.size, 1, `${tier} colors`);
                assert.equal(v.xs.size, 1, `${tier} x`);
            }
            assert.equal(new Set(Object.values(by).map((v) => [...v.xs][0])).size, 4);
        },
    },

    pending: [
        {
            step: 1,
            action: "Normalize gene ids (UniProt, symbols) and list unmatched ids",
            reason: "identifier-mapping (pending: missing; shared step map-identifiers): no identifier mapping step",
        },
    ],
    knownBugs: [],
};
