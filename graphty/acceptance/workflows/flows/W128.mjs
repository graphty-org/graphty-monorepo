/**
 * W128 Healthcare Program Integrity Provider Networks: a program integrity analyst links providers
 * that share patients, ranks them, combines the ranks into a score, keeps the strong ties around
 * the outlier PRV-013 and draws type by color and score by size. Anomaly scoring and pattern search
 * are missing, so every step of the workflow's own is pending: the walk is empty and the checks
 * read the deliverable.
 *
 * The plan opens a project fixture built once from providers.csv and the patient table joined as
 * "Edge between providers sharing patient" (Minimum shared 1); the test makes the same graph in its
 * prepare: the provider table opened through "Open a file", read as a table of nodes, and the
 * patient table joined as that link (project-shared-value-edges' element call), whose shared count
 * is the edge's weight.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W128.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { addFile, bind, fileOf, oneLookPerValue, run } from "../fixtures/prepared-state.mjs";
import { hideRunLayers } from "../prepare-analysis.mjs";

/**
 * How many patients each pair of providers shares, from the patient table, and the most providers
 * any one patient saw (the link's hub cap must reach it, or that patient's pairs are left out).
 */
const { SHARED, MOST } = (() => {
    const byPatient = new Map();
    for (const line of readFileSync(fileOf("patient-provider-claims.csv"), "utf8").trim().split("\n").slice(1)) {
        const [patient, provider] = line.split(",");
        byPatient.set(patient, new Set([...(byPatient.get(patient) ?? []), provider]));
    }
    const out = {};
    for (const providers of byPatient.values())
        for (const a of providers) for (const b of providers) if (a < b) out[`${a} ${b}`] = (out[`${a} ${b}`] ?? 0) + 1;
    return { SHARED: out, MOST: Math.max(...[...byPatient.values()].map((providers) => providers.size)) };
})();

export default {
    id: "W128",
    name: "Healthcare Program Integrity Provider Networks",
    data: "fixtures/providers.csv (240 providers) and fixtures/patient-provider-claims.csv (1,800 rows), projected onto providers",

    async prepare(p) {
        await p.openFile("providers.csv");
        // the provider table read as nodes keyed by id, as the Data page's roles set it
        await p.session(
            async (s, text) => {
                const file = new File([text], "providers.csv", { type: "text/csv" });
                await s.data.import(
                    { config: { file }, name: "providers.csv" },
                    { mode: "replace", mapping: { rowsAre: "nodes", key: "id" } },
                );
            },
            readFileSync(fileOf("providers.csv"), "utf8"),
        );
        // the projection: providers linked by the patients they share, at least one; the hub cap
        // (default 10, "a value more nodes than this hold links none of them") raised to the most
        // providers one patient saw, so every shared patient counts, as the plan's weights need
        await addFile(p, "patient-provider-claims.csv", {
            join: {
                keys: [{ file: "provider", graph: "id" }],
                shape: "link",
                link: { columns: ["patient"], as: "edges", minShared: 1, maxShared: MOST },
            },
        });
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [240, Object.keys(SHARED).length],
            "240 providers, one edge per pair sharing a patient",
        );
        const degree = await run(p, "degree", "Degree");
        const betweenness = await run(p, "betweenness", "Betweenness");
        // combine-results-into-a-score: Degree and Betweenness, equally weighted
        await p.session(
            (s, a) =>
                s.data.deriveScore(
                    "Score",
                    [
                        { path: s.results.path(a.degree), weight: 1 },
                        { path: s.results.path(a.betweenness), weight: 1 },
                    ],
                    { kind: "node" },
                ),
            { degree, betweenness },
        );
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Strong ties",
                // a range on an edge value keeps the matching edges and the providers at their ends
                // (filter-conditions.md, "Edge values"); an edges where rule hides no node
                rule: { kind: "range", attribute: "data.shared", min: 5 },
            }),
        );
        await run(p, "components", "Connected components");
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Around PRV-013",
                rule: { kind: "neighborhood", seeds: ["PRV-013"], depth: 1 },
            }),
        );
        await bind(p, { channel: "node.color", column: "type" });
        await bind(p, { channel: "node.size", column: "Score" });
        // The Degree, Betweenness and components runs' layers paint color and size over the
        // Everything layer's bindings (each value's rank, orange to red): the analyst switches them
        // off to read type by color and Score by size, as the Style tree's switch does.
        await hideRunLayers(p, await p.session((s) => s.runs.list().map((r) => r.id)));
    },

    // every step of the workflow's own is pending
    async walk() {},

    checks: {
        "each provider link's weight is the number of patients the two share": async (g) => {
            // every link, filtered out or not: absent a scope, edges() reads the working graph
            const edges = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .map((e) => ({ pair: [String(e.source), String(e.target)].sort().join(" "), shared: e.shared })),
            );
            for (const e of edges) assert.equal(e.shared, SHARED[e.pair], e.pair);
        },
        "the Degree ranking puts PRV-013 first": async (g) => {
            const top = await g.session((s) => {
                const result = s.results.get("degree");
                return s.data
                    .nodes({ scope: "graph" })
                    .map((n) => [String(n.id), result.node(n.id).value])
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 10);
            });
            assert.equal(top[0][0], "PRV-013", JSON.stringify(top));
            assert.ok(top[0][1] > top[1][1], "PRV-013 alone at the top");
        },
        "every provider's Score is its Degree plus its Betweenness, each rescaled to 0..1": async (g) => {
            const rows = await g.session((s) => {
                const degree = s.results.get("degree");
                const betweenness = s.results.get("betweenness");
                return s.data
                    .nodes({ scope: "graph" })
                    .map((n) => [String(n.id), n.Score, degree.node(n.id)?.value, betweenness.node(n.id)?.value]);
            });
            // deriveScore's documented rule: each term min-max rescaled over the nodes, times its weight (1)
            const rescale = (values) => {
                const min = Math.min(...values);
                const max = Math.max(...values);
                return values.map((v) => (max === min ? 0 : (v - min) / (max - min)));
            };
            const d = rescale(rows.map((r) => r[2]));
            const b = rescale(rows.map((r) => r[3]));
            const wrong = rows
                .map((r, i) => ({ id: r[0], score: r[1], expected: d[i] + b[i] }))
                .filter((r) => !Number.isFinite(Number(r.score)) || Math.abs(Number(r.score) - r.expected) >= 1e-9)
                .map((r) => `${r.id}: ${r.score} for ${r.expected}`);
            assert.deepEqual(wrong.slice(0, 5), []);
        },
        "the shown providers are PRV-013 and its partners over ties of 5 or more patients": async (g) => {
            const shown = await g.session((s) => [...s.visibility.nodes].map(String).sort());
            const partners = Object.entries(SHARED)
                .filter(([pair, n]) => n >= 5 && pair.split(" ").includes("PRV-013"))
                .map(([pair]) => pair.split(" ").find((id) => id !== "PRV-013"));
            assert.deepEqual(shown, ["PRV-013", ...partners].sort());
        },
        "each type has its own color, and size never shrinks as the Score grows": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes({ scope: "graph" }).map((n) => {
                    const look = s.styles.explain({ node: n.id }).merged;
                    return {
                        type: n.type,
                        color: JSON.stringify(look["node.color"]),
                        size: look["node.size"],
                        score: Number(n.Score),
                    };
                }),
            );
            await oneLookPerValue(g, { kind: "node", column: "type", channel: "node.color", scope: "graph" }, 4);
            rows.sort((a, b) => a.score - b.score);
            for (let i = 1; i < rows.length; i++)
                assert.ok(rows[i].size >= rows[i - 1].size, `${rows[i - 1].score} then ${rows[i].score}`);
        },
        "each shown provider's record carries billing, Degree and Score": async (g) => {
            const rows = await g.session((s) => {
                const degree = s.results.get("degree");
                return s.data
                    .nodes({ scope: "visible" })
                    .map((n) =>
                        [n.billing, degree.node(n.id)?.value, n.Score].every((v) => Number.isFinite(Number(v))),
                    );
            });
            assert.ok(rows.length > 1 && rows.every(Boolean));
        },
    },

    pending: [
        {
            step: 9,
            action: "Score anomalous providers and substructures against peers",
            reason: "missing capability anomaly-detection: no anomaly or outlier scoring in Analyze",
        },
        {
            step: 10,
            action: "Search for referral loops and prescriber-pharmacy patterns",
            reason: "shared step search-for-a-pattern is pending (missing): only Every route exists",
        },
    ],
    knownBugs: [],
};
