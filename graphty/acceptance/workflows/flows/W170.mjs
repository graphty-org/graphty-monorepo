/**
 * W170 Building, Thresholding and Drawing a Microbial Co-occurrence Network: taxon pairs kept when
 * |r| >= 0.3 and p < 0.05, Degree, Betweenness and Louvain on what is kept, taxa colored by phylum,
 * positive links green and negative links red, in a seeded ForceAtlas2 layout. Keystone measures
 * and side-by-side conditions are missing in the app, so the test walks nothing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W170.
 * Corrections to the plan, from the source: taxa.csv added as a separate source (mode "merge"
 * alone) keeps its rows apart from the edge list's taxa, so no taxon would carry its phylum; the
 * app's join screen joins it onto the nodes by id (a draft prepared onto the graph, loaded with
 * the join), which is the prepared step here. "abs(r) >= 0.3"
 * is written as r >= 0.3 or r <= -0.3 (graphty-element's range rule has no absolute value), and
 * "p < 0.05" as p at most 0.0499 (a range is inclusive).
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hideRunLayers } from "../prepare-analysis.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's text, found as u.file finds it: fixtures/ first, then the design studio's files.
 * @param name the file's name
 * @returns its text
 */
const textOf = (name) => {
    const own = join(here, "../fixtures", name);
    return readFileSync(existsSync(own) ? own : join(here, "../../../../design/ui/studio/tool/files", name), "utf8");
};

const RUNS = [
    ["degree", "Degree"],
    ["betweenness", "Betweenness"],
    ["louvain", "Louvain"],
];

export default {
    id: "W170",
    name: "Building, Thresholding and Drawing a Microbial Co-occurrence Network",
    data: "fixtures/cooccurrence-edges.csv (14 taxon pairs with r and p over T01-T10) and fixtures/taxa.csv (phylum)",

    async prepare(p) {
        await p.openFile("cooccurrence-edges.csv");
        await p.session(
            async (s, { taxa, runs }) => {
                await s.config.set({ data: { directed: false } });
                // the taxa table joined onto the nodes by id, as the app's join screen does: a
                // draft held onto the graph, loaded with the join (session.data.import ignores a
                // join choice, issue #11096)
                const file = new File([taxa], "taxa.csv", { type: "text/csv" });
                await (
                    await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
                ).load({ join: { keys: [{ file: "id", graph: "id" }], shape: "node-values", columns: ["phylum"] } });
                // add-a-filter-card: |r| >= 0.3 and p < 0.05
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: {
                        kind: "all",
                        of: [
                            {
                                kind: "any",
                                of: [
                                    { kind: "range", attribute: "data.r", min: 0.3 },
                                    { kind: "range", attribute: "data.r", max: -0.3 },
                                ],
                            },
                            { kind: "range", attribute: "data.p", max: 0.0499 },
                        ],
                    },
                    name: "Threshold",
                });
                // run-an-algorithm, after the card, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
                const palettes = s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id);
                for (const [key, name] of runs)
                    await s.runs.start(
                        key,
                        {},
                        {
                            style: {
                                name,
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
                // bind-a-node-style-to-a-column: color by phylum
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const proposal = s.styles.proposeEncoding({
                    column: { kind: "node", name: "phylum" },
                    channel: "node.color",
                });
                if (!proposal.ok) throw new Error(`no color by phylum: ${JSON.stringify(proposal)}`);
                await s.styles.update(own.id, {
                    set: Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color")),
                    encode: { ...own.encode, "node.color": proposal.binding },
                });
                // add-a-style-layer-with-a-condition, twice
                await s.styles.add({
                    name: "Positive",
                    target: "edge",
                    selector: { match: "rule", where: { kind: "range", attribute: "data.r", min: 0 } },
                    set: { "edge.color": "#2E7D32" },
                });
                await s.styles.add({
                    name: "Negative",
                    target: "edge",
                    selector: { match: "rule", where: { kind: "range", attribute: "data.r", max: 0 } },
                    set: { "edge.color": "#D32F2F" },
                });
                // apply-a-layout
                await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
                await s.layout.settle();
            },
            { taxa: textOf("taxa.csv"), runs: RUNS },
        );
        // the runs' color layers sit above the Everything layer and would paint over the phylum
        // colors: the reader switches them off, as the Style tree's switch does
        await hideRunLayers(p, await p.session((s) => s.runs.list().map((r) => r.id)));
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "the Threshold card shows the 8 passing pairs; off it shows 14, and on again 8": async (g) => {
            const counts = await g.session(async (s) => {
                const card = s.visibility.conditions.find((c) => c.name === "Threshold");
                const shown = () => s.data.edges({ scope: "visible" }).length;
                const on = shown();
                await s.visibility.updateCondition(card.id, { on: false });
                const off = shown();
                await s.visibility.updateCondition(card.id, { on: true });
                return [on, off, shown()];
            });
            assert.deepEqual(counts, [8, 14, 8]);
        },
        "the three results cover every shown taxon and ran on the 8 shown pairs": async (g) => {
            const runs = await g.session(
                (s, keys) =>
                    keys.map((key) => {
                        const run = s.runs.list().find((r) => r.algorithm === key);
                        const result = s.results.get(run.id);
                        return {
                            key,
                            edges: run.record.scope.edges,
                            missing: s.data.nodes({ scope: "visible" }).filter((n) => !result.node(n.id)).length,
                        };
                    }),
                RUNS.map(([key]) => key),
            );
            for (const r of runs) assert.deepEqual(r, { key: r.key, edges: 8, missing: 0 });
        },
        "the 5 positive shown pairs are green and the 3 negative ones red": async (g) => {
            const rows = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => ({
                    r: e.r,
                    color: JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.color"] ?? null).toUpperCase(),
                })),
            );
            const green = rows.filter((r) => r.color.includes("#2E7D32"));
            const red = rows.filter((r) => r.color.includes("#D32F2F"));
            assert.equal(green.length, 5, JSON.stringify(rows));
            assert.equal(red.length, 3, JSON.stringify(rows));
            assert.ok(green.every((r) => r.r > 0) && red.every((r) => r.r < 0), JSON.stringify(rows));
        },
        "taxa are one color per phylum": async (g) => {
            const by = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes())
                    out[n.phylum] = (out[n.phylum] ?? new Set()).add(
                        JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]),
                    );
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            assert.deepEqual(Object.keys(by).sort(), ["Bacteroidetes", "Firmicutes"]);
            assert.equal(by.Firmicutes.length, 1, JSON.stringify(by));
            assert.equal(by.Bacteroidetes.length, 1, JSON.stringify(by));
            assert.notEqual(by.Firmicutes[0], by.Bacteroidetes[0]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Compute within-module degree Zi and participation Pi; flag keystone taxa",
            reason: "missing: capability computed-attributes",
        },
        {
            step: 2,
            action: "Compare conditions side by side",
            reason: "pending: missing (shared step compare-networks-side-by-side)",
        },
    ],
    knownBugs: [],
};
