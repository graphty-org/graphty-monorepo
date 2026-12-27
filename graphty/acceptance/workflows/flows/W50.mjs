/**
 * W50 VOSviewer Bibliometric Review from Web of Science: a keyword co-occurrence map built from a
 * keyword table and a prepared co-occurrence list: the unknown keyword k99 added by the data fix,
 * rare keywords filtered out, Louvain clusters, a seeded layout, color by cluster, size by
 * occurrences, edge width by co-occurrence count, k12 found, and the legend. Every runnable step is a
 * shared step, so the prepare builds it and the walk shows the legend; the year overlay (step 11) is
 * the plan's closing check, which switches the cluster layers off (they paint above the Everything
 * layer) and rebinds node color to the average year. Web of Science readers,
 * normalization choices and VOSviewer export are pending.
 *
 * Against the plan: the plan finds k01, but in keywords.csv k01 is one of the six rare keywords (3
 * occurrences) the filter hides, and find searches what is shown (graphty-element's FindOptions.scope
 * defaults to "visible"); the test finds k12, the most frequent keyword, instead.
 *
 * Fixtures: fixtures/keywords.csv (id, label, occurrences 2-40 with six under 5, avg_year 2015-2023:
 * k01-k20) and fixtures/cooccurrence.csv (source, target, count 1-12: 45 pairs, two naming k99, which
 * is not in keywords.csv).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W50.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { legend } from "../steps.mjs";

// the data files beside the tests (a test may not import the runner, which imports it)
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const text = (name) => readFileSync(`${FIXTURES}${name}`, "utf8");

/**
 * Runs in the page: each shown keyword's occurrences, cluster, and drawn color and size.
 * @param s the session
 * @returns one row per shown node
 */
function shown(s) {
    const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "louvain");
    return s.data.nodes({ scope: "visible" }).map((n) => {
        const merged = s.styles.explain({ node: n.id }).merged;
        const c = merged["node.color"];
        return {
            id: n.id,
            occurrences: n.occurrences,
            avgYear: n.avg_year,
            group: s.results.get(run.id).node(n.id)?.group,
            color: c && typeof c === "object" && "hex" in c ? c.hex : (c ?? null),
            size: merged["node.size"] ?? null,
        };
    });
}

export default {
    id: "W50",
    name: "VOSviewer Bibliometric Review from Web of Science",
    data: "fixtures/keywords.csv (20 keywords) and fixtures/cooccurrence.csv (45 co-occurrence pairs, two naming k99)",

    async prepare(p) {
        await p.openFile("cooccurrence.csv");
        await p.session(
            async (s, { nodes, edges }) => {
                const file = (body, name) => new File([body], name, { type: "text/csv" });
                // load-tables-with-column-roles: the keyword table (Key, Label) and the pairs (From, To, Weight)
                const draft = await s.data.prepare(
                    {
                        config: { nodeFile: file(nodes, "keywords.csv"), edgeFile: file(edges, "cooccurrence.csv") },
                        name: "keywords.csv + cooccurrence.csv",
                    },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: {
                        tables: {
                            nodes: { rowsAre: "nodes", key: "id", label: "label" },
                            edges: { rowsAre: "edges", source: "source", target: "target", weight: "count" },
                        },
                    },
                    directed: false,
                    mode: "replace",
                });
                // fix-a-data-issue: the unknown end k99 is an "unknown-end" issue whose current choice is
                // already Add nodes (graphty-element/src/session/issues.ts: it offers only Leave out
                // to change it), so choosing Add nodes keeps it as loaded
                const unknown = s.data.issues().find((issue) => issue.code === "unknown-end");
                if (unknown?.current !== "add-nodes")
                    throw new Error(`expected k99 as an unknown end, added: ${JSON.stringify(s.data.issues())}`);
                // add-a-filter-card: keywords of 5 or more occurrences
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "range", attribute: "data.occurrences", min: 5 },
                    name: "Min occurrences",
                });
                // run-an-algorithm: Louvain, seeded, with the style the app's Run passes
                const louvain = s.runs.start(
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
                            groupPalettes: s.catalog
                                .palettes()
                                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                                .map((palette) => palette.id),
                        },
                    },
                );
                await louvain;
                // apply-a-layout: force, ForceAtlas2, the app's starting seed
                await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
                await s.layout.settle();
                // bind-a-node-style-to-a-column and bind-an-edge-style-to-a-column
                for (const [target, spec] of [
                    ["node", { run: louvain.id, field: "group", channel: "node.color" }],
                    ["node", { column: { kind: "node", name: "occurrences" }, channel: "node.size" }],
                    ["edge", { column: { kind: "edge", name: "count" }, channel: "edge.width" }],
                ]) {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const proposal = s.styles.proposeEncoding(spec);
                    if (!proposal.ok) throw new Error(`no ${spec.channel} binding: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== spec.channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [spec.channel]: proposal.binding } });
                }
                // find-a-node: k12 (k01 is rare, so the filter hides it), selected
                const hit = s.find("k12");
                const found = hit.records.filter((r) => r.kind === "node" && r.id === "k12").map((r) => r.id);
                if (found.length !== 1) throw new Error(`find did not list k12: ${JSON.stringify(hit.records)}`);
                await s.selection.apply({ nodes: found }, "replace", { cause: "user" });
            },
            { nodes: text("keywords.csv"), edges: text("cooccurrence.csv") },
        );
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "k99 was added, and only keywords of 5 or more occurrences are shown": async (g) => {
            const { all, visible } = await g.session((s) => ({
                all: s.data.nodes({ scope: "graph" }).map((n) => n.id),
                visible: s.data.nodes({ scope: "visible" }).map((n) => ({ id: n.id, occurrences: n.occurrences })),
            }));
            assert.ok(all.includes("k99"), "k99 is a node");
            assert.equal(all.length, 21);
            assert.equal(visible.length, 14, JSON.stringify(visible));
            for (const v of visible) assert.ok(v.occurrences >= 5, JSON.stringify(v));
        },
        "every shown keyword has a cluster, drawn in one color per cluster": async (g) => {
            const rows = await g.session(shown);
            assert.deepEqual(
                rows.filter((r) => typeof r.group !== "number" || r.color === null).map((r) => r.id),
                [],
            );
            const byGroup = {};
            for (const r of rows) {
                byGroup[r.group] ??= new Set();
                byGroup[r.group].add(r.color);
            }
            for (const [group, set] of Object.entries(byGroup)) assert.equal(set.size, 1, `cluster ${group}`);
        },
        "keyword size grows with occurrences": async (g) => {
            const rows = (await g.session(shown)).sort((a, b) => a.occurrences - b.occurrences);
            assert.deepEqual(
                rows.filter((r) => r.size === null).map((r) => r.id),
                [],
            );
            for (let i = 1; i < rows.length; i++) assert.ok(rows[i].size >= rows[i - 1].size, rows[i].id);
        },
        "edge width grows with the co-occurrence count": async (g) => {
            const [widths, edges] = [await g.edgeLook("edge.width"), await g.edges()];
            assert.deepEqual(
                Object.keys(widths).filter((id) => widths[id] === null),
                [],
            );
            const sorted = [...edges].sort((a, b) => a.count - b.count);
            for (let i = 1; i < sorted.length; i++)
                assert.ok(widths[sorted[i].id] >= widths[sorted[i - 1].id], sorted[i].id);
        },
        "k12 is selected": async (g) => assert.deepEqual(await g.session((s) => [...s.selection.nodes]), ["k12"]),
        "the legend lists the clusters": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            assert.match(await region.innerText(), /Group 1/);
        },
        "the year overlay: node color rebound to the average year is a ramp ordered by year": async (g) => {
            const rows = await g.session(async (s) => {
                // the clusters' own layers paint above the Everything layer: the overlay switches them off
                for (const layer of s.styles.list())
                    if (layer.enabled && String(layer.selector?.where?.attribute).endsWith(".group"))
                        await s.styles.update(layer.id, { enabled: false });
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                if (own.encode?.["node.color"]?.by !== "data.avg_year") {
                    const proposal = s.styles.proposeEncoding({
                        column: { kind: "node", name: "avg_year" },
                        channel: "node.color",
                    });
                    await s.styles.update(own.id, { encode: { ...own.encode, "node.color": proposal.binding } });
                }
                const binding = s.styles.list().find((l) => l.name === "Everything" && l.target === "node").encode[
                    "node.color"
                ];
                return {
                    scale: binding.scale ?? null,
                    by: binding.by,
                    colors: s.data
                        .nodes()
                        .filter((n) => typeof n.avg_year === "number")
                        .map((n) => [n.avg_year, s.styles.explain({ node: n.id }).merged["node.color"]?.hex ?? null]),
                };
            });
            assert.equal(rows.by, "data.avg_year");
            assert.notEqual(rows.scale, "ordinal", "a continuous scale, not categories");
            assert.deepEqual(
                rows.colors.filter(([, c]) => c === null),
                [],
                "every keyword has a color",
            );
            // a ramp: keywords of the same year share a color, and different years mostly differ
            const byYear = new Map();
            for (const [year, c] of rows.colors) byYear.set(year, (byYear.get(year) ?? new Set()).add(c));
            for (const [year, set] of byYear) assert.equal(set.size, 1, `year ${year}: ${[...set]}`);
            const distinct = new Set(rows.colors.map(([, c]) => c));
            assert.ok(distinct.size >= byYear.size - 2, `${distinct.size} colors for ${byYear.size} years`);
            // ordered by year: the colors' relative luminance only rises, or only falls, along the years
            const luminance = (hex) => {
                const [r, g2, b] = [1, 3, 5].map((i) => {
                    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
                    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
                });
                return 0.2126 * r + 0.7152 * g2 + 0.0722 * b;
            };
            const ramp = [...byYear].sort((x, y) => x[0] - y[0]).map(([, set]) => luminance([...set][0]));
            const rising = ramp.every((v, i) => i === 0 || v >= ramp[i - 1]);
            const falling = ramp.every((v, i) => i === 0 || v <= ramp[i - 1]);
            assert.ok(rising || falling, `luminance by year: ${JSON.stringify(ramp)}`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Load Web of Science / Scopus export files (many batch files) and deduplicate",
            reason: "missing: no Web of Science or Scopus reader and no deduplication; the Data page takes at most two files",
        },
        {
            step: 6,
            action: "Choose a normalization (association strength, fractional counting)",
            reason: "missing: no normalization choice (association strength, fractional counting); raw counts only",
        },
        {
            step: 18,
            action: "Export a VOSviewer map/network file or an embed",
            reason: "missing: no VOSviewer map or network file export and no embed",
        },
    ],
    knownBugs: [],
};
