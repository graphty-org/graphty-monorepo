/**
 * W54 Institutional Collaboration Report: a co-authorship network of organizations cleaned and
 * measured for a report: the padded "Stanford University " merged into "Stanford University", name variants
 * merged into their canonical names by an alias table, a card keeping repeat partners, then Degree,
 * Betweenness and Louvain, a seeded layout, size by Degree, color by group, edge width by count, a
 * note on the top partner and the legend. Every runnable step is a shared step, so the prepare
 * builds it and the walk shows the legend; the report itself is proven by the export-a-report step.
 *
 * Against the plan: its fix-a-data-issue step ("Trim" on the padded name) has no issue to fix: graphty-element's
 * data issues leave id and edge-end columns alone (graphty-element/src/session/issues.ts,
 * isIdColumn), so "Stanford University " comes in as a node of its own. The prepare merges it into "Stanford University" with
 * session.data.mergeNodes, the route the merge-matching-nodes shared step documents for two
 * spellings of one name.
 *
 * Also against the plan: a join only adds the alias table's "canonical" column to the variant names; the
 * variants become one node with their canonical name through graphty-element's node merge
 * (session.data.mergeNodes, the merge-matching-nodes shared step), called for each variant.
 *
 * Fixtures: fixtures/org-pairs.csv (source, target, count: 40 pairs among 18 names, with the variants
 * MIT / Massachusetts Institute of Technology, UC Berkeley / University of California, Berkeley and
 * ETH / ETH Zurich, and one target "Stanford University " with a trailing space) and
 * fixtures/org-aliases.csv (variant, canonical: the 3 variants).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W54.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { legend } from "../steps.mjs";

// the data files beside the tests (a test may not import the runner, which imports it)
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const text = (name) => readFileSync(`${FIXTURES}${name}`, "utf8");
const NOTE = "Key partner: renew the agreement";

/**
 * Runs in the page: each shown organization's results and drawn look.
 * @param s the session
 * @returns one row per shown node
 */
function shown(s) {
    const run = (algorithm) => s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === algorithm).id;
    const [degree, betweenness, louvain] = ["degree", "betweenness", "louvain"].map((a) => run(a));
    return s.data.nodes({ scope: "visible" }).map((n) => {
        const merged = s.styles.explain({ node: n.id }).merged;
        const c = merged["node.color"];
        return {
            id: n.id,
            degree: s.results.get(degree).node(n.id)?.value,
            betweenness: s.results.get(betweenness).node(n.id)?.value,
            group: s.results.get(louvain).node(n.id)?.group,
            size: merged["node.size"] ?? null,
            color: c?.hex ?? c ?? null,
        };
    });
}

export default {
    id: "W54",
    name: "Institutional Collaboration Report",
    data: "fixtures/org-pairs.csv (40 co-authorship pairs among 18 names) and fixtures/org-aliases.csv (3 variants)",

    async prepare(p) {
        await p.openFile("org-pairs.csv");
        await p.session(
            async (s, { pairs, aliases, note }) => {
                const file = (body, name) => new File([body], name, { type: "text/csv" });
                // load-tables-with-column-roles: From, To and Weight
                const draft = await s.data.prepare(
                    { config: { file: file(pairs, "org-pairs.csv") }, name: "org-pairs.csv" },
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
                        { config: { file: file(aliases, "org-aliases.csv") }, name: "org-aliases.csv" },
                        { onto: "graph" },
                    )
                ).load({
                    // both columns name nodes, so the suggestion reads the table as edges; it is values
                    join: { shape: "node-values", keys: [{ file: "variant", graph: "id" }], columns: ["canonical"] },
                });
                for (const n of s.data.nodes().filter((x) => x.canonical && x.canonical !== x.id))
                    await s.data.mergeNodes([n.canonical, n.id], { into: n.canonical });
                // add-a-filter-card: repeat partners
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "edges", where: "data.count >= `2`" },
                    name: "Repeat partners",
                });
                // run-an-algorithm: Degree, Betweenness and Louvain (seeded), with the style the app's Run passes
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
                await s.runs.start("betweenness", {}, { style: style("Betweenness") });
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
                // add-a-note on the highest-Degree organization (ranking, not top: top(1) is empty
                // when two organizations tie for the most partners, as it never splits a tie)
                const top = s.results.get(degree.id).ranking("value", 1)[0].id;
                s.notes.add({ text: note, tags: [], targets: [{ node: top }] });
            },
            { pairs: text("org-pairs.csv"), aliases: text("org-aliases.csv"), note: NOTE },
        );
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "15 organizations: the variants merged, and no name keeps a trailing space": async (g) => {
            const ids = await g.session((s) => s.data.nodes({ scope: "graph" }).map((n) => n.id));
            assert.equal(ids.length, 15, JSON.stringify(ids));
            for (const gone of ["MIT", "UC Berkeley", "ETH", "Stanford University "])
                assert.ok(!ids.includes(gone), gone);
            assert.ok(ids.includes("Stanford University"));
        },
        "every shown tie has a count of 2 or more": async (g) => {
            const counts = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.count));
            assert.ok(counts.length > 0);
            assert.deepEqual(
                counts.filter((c) => c < 2),
                [],
            );
        },
        "every shown organization has Degree, Betweenness and a Louvain group": async (g) => {
            const rows = await g.session(shown);
            assert.deepEqual(
                rows.filter(
                    (r) =>
                        typeof r.degree !== "number" ||
                        typeof r.betweenness !== "number" ||
                        typeof r.group !== "number",
                ),
                [],
            );
        },
        "size grows with Degree and color is one per group": async (g) => {
            const rows = await g.session(shown);
            assert.deepEqual(
                rows.filter((r) => r.size === null || r.color === null).map((r) => r.id),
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
        "the key-partner note is on the highest-Degree organization": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "degree");
                const result = s.results.get(run.id);
                const notes = s.notes.list().map((n) => ({ text: n.text, nodes: n.targets.map((t) => t.node) }));
                return {
                    most: result.ranking("value", 1)[0].value,
                    noted: notes[0]?.nodes.map((id) => result.node(id)?.value),
                    notes: notes.map((n) => ({ text: n.text, count: n.nodes.length })),
                };
            });
            // a tie for the most partners leaves the choice open; any one of the tied is right
            assert.deepEqual(facts.notes, [{ text: NOTE, count: 1 }]);
            assert.deepEqual(facts.noted, [facts.most]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Load Web of Science / Scopus export files (many batch files) and deduplicate",
            reason: "missing: no Web of Science or Scopus reader and no deduplication",
        },
        {
            step: 5,
            action: "Clean organization names with a thesaurus",
            reason: "missing: no thesaurus for organization names; the alias join stands in for it",
        },
    ],
    knownBugs: [],
};
