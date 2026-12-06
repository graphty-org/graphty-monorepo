/**
 * W2097 Cross-Vendor DNA Match Clustering for a Client Report: vendor A's 60 matches and their
 * in-common-with pairs, filtered to 20-400 cM without the tester, grouped with Leiden (resolution
 * 1.0, seed 1); vendor B's 30 matches added and the 10 people both vendors list merged into one node
 * each (by name); vendor A's list replaced with its next download; the group holding M01 renamed and
 * node labels taken off. Every step of the workflow's own (a resolution sweep, a seriated matrix,
 * recording the filter thresholds) is pending, so the walk is empty and the checks read the
 * reconciled picture.
 *
 * The merge by name is prepared the way the app merges without the source-steps experiment (the
 * experimental session.data.merge needs it): vendor B added as a source of its own, then each
 * matching pair folded with session.data.mergeNodes into vendor A's node.
 *
 * Data: fixtures/dna-surname-matches.graphty.json (see flows/W2096.mjs), with
 * fixtures/dna-surname-matches-vendor-b.csv (30 matches, B01-B10 the same people as M01, M06, ...,
 * M46) and fixtures/dna-surname-matches-v2.csv (M01-M60 without M57, and M61-M63; no tester row), the
 * plan's dna-matches-vendor-b.csv and dna-matches-v2.csv.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W2097.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { fileOf, run } from "../fixtures/prepared-state.mjs";

/** The Leiden run's id, and what the open reported as left out, set in the prepare. */
const SAVED = {};
const text = (name) => readFileSync(fileOf(name), "utf8");

export default {
    id: "W2097",
    name: "Cross-Vendor DNA Match Clustering for a Client Report",
    data: "fixtures/dna-surname-matches.graphty.json, then fixtures/dna-surname-matches-vendor-b.csv merged by name and fixtures/dna-surname-matches-v2.csv as the replacement",

    async prepare(p) {
        await p.openProject("dna-surname-matches.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [61, 193]);
        // Opening a project reads no file, so its own lastImport() counts nothing left out; the
        // in-common-with load's sources() entry keeps what its load left out.
        SAVED.unmatched = await p.session((s) => {
            const icw = s.data.sources().find((x) => x.name === "dna-surname-icw.csv");
            return icw?.leftOut === undefined
                ? null
                : { rows: icw.leftOut.rows, ends: icw.leftOut.edges?.map((e) => [e.source, e.target]) };
        });
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "20 to 400 cM",
                rule: { kind: "range", attribute: "data.shared_cM", min: 20, max: 400 },
            });
            await s.visibility.addCondition({
                effect: "exclude",
                name: "Tester",
                rule: { kind: "text", reads: "id", mode: "exact", text: "T00" },
            });
        });
        SAVED.leiden = await run(p, "leiden", "Leiden", { resolution: 1 }, { seed: 1 });
        // merge-matching-nodes: vendor B in, then each person both vendors list folded into vendor A's node
        SAVED.merged = await p.session(
            async (s, o) => {
                await s.data.import(
                    {
                        config: { file: new File([o.vendorB], "dna-surname-matches-vendor-b.csv") },
                        name: "dna-surname-matches-vendor-b.csv",
                    },
                    { mode: "merge", mapping: { rowsAre: "nodes", key: "id" } },
                );
                const byName = new Map(
                    s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => /^M\d\d$/.test(String(n.id)))
                        .map((n) => [n.name, n.id]),
                );
                const pairs = s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => /^B\d\d$/.test(String(n.id)) && byName.has(n.name))
                    .map((n) => [byName.get(n.name), n.id]);
                for (const [a, b] of pairs) await s.data.mergeNodes([a, b], { into: a });
                const afterMerge = s.data.nodes({ scope: "graph" }).length;
                // replace-a-source-with-a-file: vendor A's next download
                const key = s.data.sources().find((x) => x.name === "dna-surname-matches.csv").key;
                await s.data.replaceSource(
                    key,
                    {
                        config: { file: new File([o.next], "dna-surname-matches-v2.csv") },
                        name: "dna-surname-matches-v2.csv",
                    },
                    { mapping: { rowsAre: "nodes", key: "id" } },
                );
                return { pairs: pairs.length, afterMerge };
            },
            { vendorB: text("dna-surname-matches-vendor-b.csv"), next: text("dna-surname-matches-v2.csv") },
        );
        await p.session(async (s, id) => {
            const layer = s.styles
                .explain({ node: "M01" })
                .contributions.map((c) => s.styles.get(c.layerId))
                .find((l) => l?.source?.runId === id && /^Group \d+$/.test(l.name));
            await s.styles.renameRow(layer.row ?? layer.id, "Kowal x Nowak");
            const everything = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const set = Object.fromEntries(Object.entries(everything.set ?? {}).filter(([c]) => c !== "node.label"));
            await s.styles.update(everything.id, { set });
        }, SAVED.leiden);
    },

    // every step of the workflow's own is pending
    async walk() {},

    checks: {
        "the open left out the 2 in-common-with rows naming M99, which is not a match": () =>
            assert.deepEqual(SAVED.unmatched, {
                rows: 2,
                ends: [
                    ["M99", "M05"],
                    ["M12", "M99"],
                ],
            }),
        "the 10 people both vendors list are one node each: 61 + 20 new from vendor B = 81": () =>
            assert.deepEqual(SAVED.merged, { pairs: 10, afterMerge: 81 }),
        "after the replace T00 and M57 are gone, M61-M63 are in and the rest kept: 82 nodes": async (g) => {
            const r = await g.session((s) => {
                const ids = new Set(s.data.nodes({ scope: "graph" }).map((n) => String(n.id)));
                return {
                    count: ids.size,
                    gone: ["T00", "M57"].filter((x) => !ids.has(x)),
                    new: ["M61", "M62", "M63"].filter((x) => ids.has(x)),
                    kept: ["M01", "M27", "M53", "B11"].filter((x) => ids.has(x)),
                };
            });
            assert.deepEqual(r, {
                count: 82,
                gone: ["T00", "M57"],
                new: ["M61", "M62", "M63"],
                kept: ["M01", "M27", "M53", "B11"],
            });
        },
        "the renamed group layer is still there": async (g) =>
            assert.ok((await g.session((s) => s.styles.list().map((l) => l.name))).includes("Kowal x Nowak")),
        "the Leiden record names resolution 1.0 and seed 1": async (g) => {
            const record = await g.session((s, id) => JSON.stringify(s.runs.get(id).record), SAVED.leiden);
            assert.match(record, /"resolution":1\b/);
            assert.match(record, /"seed":1\b/);
        },
    },

    pending: [
        {
            step: 1,
            action: "Sweep resolution to see the group count and stability per value",
            reason: "pending shared step check-result-stability (element-only)",
        },
        {
            step: 2,
            action: "Show the clusters as a seriated matrix",
            reason: "pending shared step show-an-adjacency-matrix (missing)",
        },
        {
            step: 3,
            action: "Record the filter thresholds with the cluster table",
            reason: "missing: the methods record names the run's settings, not the filter cards it ran under (analysis-provenance partial)",
        },
    ],
    knownBugs: [
        {
            check: "after the replace T00 and M57 are gone, M61-M63 are in and the rest kept: 82 nodes",
            bug: 11691,
        },
    ],
};
