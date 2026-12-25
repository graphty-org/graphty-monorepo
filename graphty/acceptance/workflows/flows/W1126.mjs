/**
 * W1126 Crop Co-expression Hub Genes With Release-Specific Ids and Ortholog Annotation: a 60-gene
 * co-expression network in 3 modules, thresholded at weight 0.25; Degree finds the hubs, ortholog
 * symbols are joined on and shown as labels, and a card finds the genes with no ortholog. Every
 * runnable step of the module is a shared step, so the test is the prepared state and the
 * deliverable check; converting ids between genome releases is pending.
 *
 * w1126-edges.csv: 200 links, 90 at weight 0.25 or more; w1126-orthologs.csv names 48 of the 60 genes.
 *
 * Differences from the plan, from the source: the tables are loaded through graphty-element after
 * "Open a file" (load-tables-with-column-roles' own call), not from a saved project; "symbol is
 * empty" is the negation of a text test any value passes; the 10,000-gene module is a second load
 * the checks could not read past (below).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1126.
 */
import assert from "node:assert/strict";

import { bindStyle, csvRows, joinOntoNodes, loadTables } from "../prepare-data.mjs";
import { runFor } from "../prepare-analysis.mjs";

const HAS_SYMBOL = new Set(csvRows("w1126-orthologs.csv").map((r) => r.gene));
// a keep card on an edge value keeps only the nodes at the ends of a passing edge, so with
// "Weight >= 0.25" on, a gene shows only when one of its links weighs 0.25 or more
const STRONG = new Set(csvRows("w1126-edges.csv").flatMap((r) => (r.weight >= 0.25 ? [r.gene_a, r.gene_b] : [])));
const NO_ORTHOLOG_SHOWN = csvRows("w1126-modules.csv")
    .map((r) => r.gene)
    .filter((gene) => !HAS_SYMBOL.has(gene) && STRONG.has(gene))
    .sort();

export default {
    id: "W1126",
    name: "Crop Co-expression Hub Genes With Release-Specific Ids and Ortholog Annotation",
    data: "fixtures/w1126-edges.csv (200 links), w1126-modules.csv (60 genes) and w1126-orthologs.csv (48 genes)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w1126-modules.csv",
            edges: "w1126-edges.csv",
            roles: {
                nodes: { key: "gene", kind: "module" },
                edges: { source: "gene_a", target: "gene_b", weight: "weight" },
            },
            directed: false,
        });
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Weight >= 0.25",
                rule: { kind: "range", attribute: "data.weight", min: 0.25 },
            }),
        );
        const degree = await runFor(p, "degree", "Degree");
        await joinOntoNodes(p, "w1126-orthologs.csv", "gene", ["symbol", "go"]);
        await p.session(async (s) => {
            const card = await s.visibility.addCondition({
                effect: "keep",
                name: "No ortholog",
                rule: { kind: "not", of: { kind: "text", reads: "data.symbol", mode: "regex", text: "." } },
            });
            await s.visibility.updateCondition(card.id, { on: false });
        });
        await bindStyle(p, "node.size", { run: degree, field: "value" });
        await bindStyle(p, "node.label", "symbol");
    },

    async walk() {},

    checks: {
        "90 links show at weight 0.25 or more": async (g) =>
            assert.equal(await g.session((s) => s.data.edges({ scope: "visible" }).length), 90),
        "turning 'No ortholog' on leaves exactly the 11 genes with no symbol and a link at weight 0.25 or more": async (
            g,
        ) => {
            const shown = await g.session(async (s) => {
                const card = s.visibility.conditions.find((c) => c.name === "No ortholog");
                await s.visibility.updateCondition(card.id, { on: true });
                const ids = s.data.nodes({ scope: "visible" }).map((n) => [String(n.id), n.symbol]);
                await s.visibility.updateCondition(card.id, { on: false });
                return ids;
            });
            assert.deepEqual(shown.map(([id]) => id).sort(), NO_ORTHOLOG_SHOWN);
            assert.equal(NO_ORTHOLOG_SHOWN.length, 11);
            assert.ok(
                shown.every(([, symbol]) => symbol === undefined || symbol === ""),
                JSON.stringify(shown),
            );
        },
        "the top hubs carry their degree, gene id and symbol": async (g) => {
            const hubs = await g.session((s) => {
                const r = s.results.get(s.runs.list().find((x) => x.algorithm === "degree").id);
                return s.data
                    .nodes()
                    .map((n) => ({ id: String(n.id), degree: r.node(n.id)?.value, symbol: n.symbol }))
                    .sort((a, b) => b.degree - a.degree)
                    .slice(0, 5);
            });
            for (const h of hubs) assert.ok(typeof h.degree === "number" && h.id.startsWith("Os"), JSON.stringify(h));
            assert.ok(
                hubs.some((h) => typeof h.symbol === "string" && h.symbol.startsWith("SYM")),
                JSON.stringify(hubs),
            );
        },
        "node labels show the ortholog symbols": async (g) => {
            const pairs = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => n.symbol)
                    .map((n) => [n.symbol, String(s.styles.explain({ node: n.id }).merged["node.label"] ?? "")]),
            );
            assert.equal(pairs.length, 48);
            for (const [symbol, label] of pairs) assert.equal(label, symbol);
        },
        "the Degree run's record names the weight threshold it ran under": async (g) => {
            const record = await g.session((s) =>
                JSON.stringify(s.runs.get(s.runs.list().find((x) => x.algorithm === "degree").id).record),
            );
            assert.match(record, /Weight >= 0\.25|"min":0\.25/);
        },
    },

    pending: [
        {
            step: 1,
            action: "Convert ids between genome releases and record the release",
            reason: "dataset-version-tracking (pending: missing; shared step map-identifiers): no dataset version or id remap step",
        },
        {
            step: 2,
            action: "Open a 10,000-gene module and threshold it",
            reason: "a runner limit, not a plan gap: the plan walks this step in its own short test from the start page, and the runner gives a workflow test one case with one base open (tracked as bug workflow-test-has-one-case, #11728); the plan walks it because thresholding at 10,000 genes is this workflow's own scale need, and its file w1126-module-10k.csv is made when the step can run",
        },
    ],
    knownBugs: [],
};
