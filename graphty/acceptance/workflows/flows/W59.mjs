/**
 * W59 Patent Landscape Report: a co-assignment network of patent assignees cleaned and mapped: the
 * padded "Bosch " merged into "Bosch", two name variants merged into their canonical names by an
 * alias table, a card keeping the pairs with two or more shared patents, Degree and Louvain, a seeded
 * layout, size by Degree, color by group, edge width by count, a note on the largest applicant, the
 * legend and a filter to that applicant's neighborhood (the ego network figure). Every runnable step
 * is a shared step, so the prepare builds it and the walk shows the legend.
 *
 * Against the plan: its fix-a-data-issue step ("Trim" on the padded name) has no issue to fix: graphty-element's
 * data issues leave id and edge-end columns alone (graphty-element/src/session/issues.ts,
 * isIdColumn), so "Bosch " comes in as a node of its own. The prepare merges it into "Bosch" with
 * session.data.mergeNodes, the route the merge-matching-nodes shared step documents for two
 * spellings of one name.
 *
 * Also against the plan: a join only adds the alias table's "canonical" column to the variant names; the
 * variants become one node with their canonical name through graphty-element's node merge
 * (session.data.mergeNodes, the merge-matching-nodes shared step), called for each variant. The plan
 * gives the alias table 2 rows but counts "the merged variant" as one; here both rows are real
 * variants (IBM Corp -> International Business Machines, Google Inc -> Google LLC), so 20 names
 * become 18.
 *
 * Fixtures: fixtures/assignee-pairs.csv (source, target, count: 40 pairs among 20 names, with "Bosch "
 * written once with a trailing space) and fixtures/assignee-aliases.csv (variant, canonical).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W59.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { legend } from "../steps.mjs";

// the data files beside the tests (a test may not import the runner, which imports it)
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const text = (name) => readFileSync(`${FIXTURES}${name}`, "utf8");
const NOTE = "Largest applicant";

// the highest-Degree assignee, recorded by the prepare
let top = null;

export default {
    id: "W59",
    name: "Patent Landscape Report",
    data: "fixtures/assignee-pairs.csv (40 co-assignment pairs among 20 names) and fixtures/assignee-aliases.csv (2 variants)",

    async prepare(p) {
        await p.openFile("assignee-pairs.csv");
        top = await p.session(
            async (s, { pairs, aliases, note }) => {
                const file = (body, name) => new File([body], name, { type: "text/csv" });
                // load-tables-with-column-roles: From, To and Weight
                const draft = await s.data.prepare(
                    { config: { file: file(pairs, "assignee-pairs.csv") }, name: "assignee-pairs.csv" },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: { rowsAre: "edges", source: "source", target: "target", weight: "count" },
                    mode: "replace",
                });
                // fix-a-data-issue: graphty-element raises no Trim issue for a padded edge end (its value
                // fixes skip id and end columns: graphty-element/src/session/issues.ts isIdColumn), so the
                // padded name is a node of its own; it is merged into the trimmed one, the
                // merge-matching-nodes way
                for (const n of s.data.nodes()) {
                    const clean = String(n.id).trim();
                    if (clean !== n.id && s.data.node(clean)) await s.data.mergeNodes([clean, n.id], { into: clean });
                }
                // join-columns-onto-nodes: each variant's canonical name, then the variants merged into them
                // session.data.import ignores a join choice (issue #11096), so the join is
                // made as the app's join screen makes it: a draft onto the graph, loaded with the join
                await (
                    await s.data.prepare(
                        { config: { file: file(aliases, "assignee-aliases.csv") }, name: "assignee-aliases.csv" },
                        { onto: "graph" },
                    )
                ).load({
                    // both columns name nodes, so the suggestion reads the table as edges; it is values
                    join: { shape: "node-values", keys: [{ file: "variant", graph: "id" }], columns: ["canonical"] },
                });
                for (const n of s.data.nodes().filter((x) => x.canonical && x.canonical !== x.id))
                    await s.data.mergeNodes([n.canonical, n.id], { into: n.canonical });
                // add-a-filter-card: two or more shared patents
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "edges", where: "data.count >= `2`" },
                    name: "Count 2+",
                });
                // run-an-algorithm: Degree and Louvain (seeded), with the style the app's Run passes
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
                const louvain = s.runs.start("louvain", {}, { seed: 1, style: style("Louvain") });
                await louvain;
                // apply-a-layout: force, ForceAtlas2, the app's starting seed
                await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
                await s.layout.settle();
                // bind-a-node-style-to-a-column and bind-an-edge-style-to-a-column
                for (const [target, spec] of [
                    ["node", { run: degree.id, field: "value", channel: "node.size" }],
                    ["node", { run: louvain.id, field: "group", channel: "node.color" }],
                    ["edge", { column: { kind: "edge", name: "count" }, channel: "edge.width" }],
                ]) {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const proposal = s.styles.proposeEncoding(spec);
                    if (!proposal.ok) throw new Error(`no ${spec.channel} binding: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== spec.channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [spec.channel]: proposal.binding } });
                }
                // add-a-note on the highest-Degree assignee, then filter-to-a-neighborhood around it
                const largest = s.results.get(degree.id).top("value", 1).entries[0].id;
                s.notes.add({ text: note, tags: [], targets: [{ node: largest }] });
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "neighborhood", seeds: [largest], depth: 1 },
                });
                return largest;
            },
            { pairs: text("assignee-pairs.csv"), aliases: text("assignee-aliases.csv"), note: NOTE },
        );
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "18 assignees: the variants merged, and no name keeps a trailing space": async (g) => {
            // the whole graph: the neighborhood card shows only part of it
            const ids = await g.session((s) => s.data.nodes({ scope: "graph" }).map((n) => n.id));
            assert.equal(ids.length, 18, JSON.stringify(ids));
            assert.ok(!ids.includes("IBM Corp") && !ids.includes("Google Inc"), JSON.stringify(ids));
            assert.deepEqual(
                ids.filter((id) => id !== id.trim()),
                [],
            );
        },
        "Degree and Louvain results exist, size grows with Degree and color is one per group": async (g) => {
            const rows = await g.session((s) => {
                const run = (a) => s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === a).id;
                const [degree, louvain] = [run("degree"), run("louvain")];
                return s.data.nodes({ scope: "visible" }).map((n) => {
                    const merged = s.styles.explain({ node: n.id }).merged;
                    const c = merged["node.color"];
                    return {
                        id: n.id,
                        degree: s.results.get(degree).node(n.id)?.value,
                        group: s.results.get(louvain).node(n.id)?.group,
                        size: merged["node.size"] ?? null,
                        color: c?.hex ?? c ?? null,
                    };
                });
            });
            assert.deepEqual(
                rows.filter(
                    (r) =>
                        typeof r.degree !== "number" ||
                        typeof r.group !== "number" ||
                        r.size === null ||
                        r.color === null,
                ),
                [],
            );
            const sorted = [...rows].sort((a, b) => a.degree - b.degree);
            for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].size >= sorted[i - 1].size, sorted[i].id);
            const byGroup = {};
            for (const r of rows) {
                byGroup[r.group] ??= new Set();
                byGroup[r.group].add(r.color);
            }
            for (const [group, set] of Object.entries(byGroup)) assert.equal(set.size, 1, `group ${group}`);
        },
        "edge width grows with count": async (g) => {
            const [widths, edges] = [await g.edgeLook("edge.width"), await g.edges()];
            assert.deepEqual(
                Object.keys(widths).filter((id) => widths[id] === null),
                [],
            );
            const sorted = [...edges].sort((a, b) => a.count - b.count);
            for (let i = 1; i < sorted.length; i++)
                assert.ok(widths[sorted[i].id] >= widths[sorted[i - 1].id], sorted[i].id);
        },
        "the note is on the largest applicant": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.notes.list().map((n) => ({ text: n.text, nodes: n.targets.map((t) => t.node) })),
                ),
                [{ text: NOTE, nodes: [top] }],
            ),
        "with the neighborhood filter on, the largest applicant and its neighbors are shown": async (g) => {
            const facts = await g.session((s, id) => {
                // a neighborhood card reads the whole graph's edges, not only the shown ones
                const near = new Set([id]);
                for (const e of s.data.edges({ scope: "graph" })) {
                    if (e.source === id) near.add(e.target);
                    if (e.target === id) near.add(e.source);
                }
                return {
                    shown: s.data
                        .nodes({ scope: "visible" })
                        .map((n) => n.id)
                        .sort(),
                    near: [...near].sort(),
                };
            }, top);
            assert.deepEqual(facts.shown, facts.near);
        },
    },

    pending: [
        {
            step: 1,
            action: "Load patent family records (Lens/Derwent CSV, RIS)",
            reason: "missing: no Lens, Derwent or RIS patent reader",
        },
        {
            step: 6,
            action: "Assignee thesaurus",
            reason: "missing: no assignee thesaurus; the alias join stands in for it",
        },
    ],
    knownBugs: [],
};
