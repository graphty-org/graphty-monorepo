/**
 * W432 Measured Chemistry and Omics Overlay on a Herb Network: the herb network without measurements,
 * with an LC-MS detection table joined onto the compounds and a fold-change table joined onto the
 * targets. Prepared: node color by fold change around 0, a "Detected" layer with a thick border, a
 * "Measured support" card (herbs, pathways, detected compounds, targets with |fold change| of 1 or
 * more), Degree and Betweenness combined into a Hub score, Columns by group on type, then the
 * fold-change table replaced by a newer copy (ESR1 now -1.4) and every stale run rerun. The walk
 * reads the legend. Comparing before and after the overlay is the join's Before / After switch,
 * proven in compare-before-and-after, and is not walked here.
 *
 * What the reader saw before the replacement is read at that point of the prepare and checked with
 * the rest.
 *
 * Data: fixtures/herb-base.graphty.json (herb-base-nodes.csv, the herb nodes without disease_gene,
 * and herb-edges.csv; built by fixtures/build-research-network-projects.mjs), fixtures/lcms-detected.csv,
 * fixtures/fold-change.csv and fixtures/fold-change-v2.csv.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W432.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { legendNames, runFor, score, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, fixturePath, joinOntoNodes, legendShows } from "../prepare-data.mjs";

const SUPPORTED = ["AKT1", "C1", "C2", "C4", "CASP3", "H1", "H2", "IL6", "P1", "P2", "TNF", "VEGFA"];

const REPLACE = "prepared replace-a-source-with-a-file and rerun-a-stale-result";

// what the reader saw before the fold-change table was replaced
let before = null;

export default {
    id: "W432",
    name: "Measured Chemistry and Omics Overlay on a Herb Network",
    data: "fixtures/herb-base.graphty.json (18 nodes, 35 edges), lcms-detected.csv, fold-change.csv and fold-change-v2.csv",

    async prepare(p) {
        await p.openProject("herb-base.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [18, 35]);
        const detected = await joinOntoNodes(p, "lcms-detected.csv", "compound", ["detected"]);
        const fold = await joinOntoNodes(p, "fold-change.csv", "gene", ["fold_change"]);
        assert.deepEqual([detected.matched, fold.matched], [7, 7], "7 of 7 matched each");
        await bindStyle(p, "node.color", "fold_change", { midpoint: 0 });
        await p.session(async (s) => {
            await s.styles.add({
                name: "Detected",
                target: "node",
                selector: { match: "expression", where: "data.detected == 'yes'" },
                set: { "node.borderWidth": 3 },
            });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Measured support",
                rule: {
                    kind: "any",
                    of: [
                        { kind: "categories", attribute: "data.type", values: ["herb", "pathway"] },
                        { kind: "categories", attribute: "data.detected", values: ["yes"] },
                        { kind: "range", attribute: "data.fold_change", min: 1 },
                        { kind: "range", attribute: "data.fold_change", max: -1 },
                    ],
                },
            });
        });
        const degree = await runFor(p, "degree", "Degree");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        await score(p, "Hub score", [degree, betweenness]);
        await applyLayout(p, "layers", { options: { groupBy: "data.type" } });
        before = await p.session((s) => ({
            shown: [...s.visibility.nodes].map(String).sort(),
            detected: s.styles.counts(s.styles.list().find((l) => l.name === "Detected").id).matched,
        }));
        // replace-a-source-with-a-file, then rerun-a-stale-result: replaceSource keeps the load's join
        await p.u.step(REPLACE, () =>
            p.session(
                async (s, text) => {
                    const source = s.data.sources().find((x) => String(x.name ?? "").includes("fold-change"));
                    const file = new File([text], "fold-change-v2.csv", { type: "text/csv" });
                    await s.data.replaceSource(source.key, { config: { file }, name: file.name });
                    for (const run of s.runs.list().filter((r) => r.stale)) await s.runs.get(run.id).rerun();
                },
                readFileSync(fixturePath("fold-change-v2.csv"), "utf8"),
            ),
        );
    },

    async walk(u) {
        await u.step("1. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "before the replacement, Measured support showed the herbs, pathways, C1, C2, C4 and five targets": () =>
            assert.deepEqual(before.shown, SUPPORTED),
        "before the replacement, Detected counted 3": () => assert.equal(before.detected, 3),
        "after the replacement ESR1 (now -1.4) is shown too": async (g) =>
            assert.deepEqual(
                await g.session((s) => [...s.visibility.nodes].map(String).sort()),
                [...SUPPORTED, "ESR1"].sort(),
            ),
        "no run is stale": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.runs
                        .list()
                        .filter((r) => r.stale)
                        .map((r) => r.algorithm),
                ),
                [],
            ),
        "every shown node has a Hub score": async (g) => {
            const missing = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .filter((n) => typeof n["Hub score"] !== "number")
                    .map((n) => n.id),
            );
            assert.deepEqual(missing, []);
        },
        "the Legend card shows the fold-change scale and the Detected layer": async (g) => {
            await legendShows(g, [["node.color", "fold_change"]]);
            await legendNames(g, ["Detected"]);
        },
    },

    pending: [],
    // replaceSource reads the newer copy with fresh guesses, not the load's own choices (its
    // node-values join), so the two-column fold-change copy is refused as an edge table with no ends
    knownBugs: [{ step: REPLACE, bug: 11421 }],
};
