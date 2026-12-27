/**
 * W51 Term and Keyword Co-occurrence with Thesaurus Cleaning: a term co-occurrence map cleaned
 * before it is read: the upper-case "T05" merged into t05, rare terms and the noise
 * terms "study" and "analysis" filtered out, three spelling variants merged into their canonical
 * terms by an alias table, then Louvain clusters, a seeded layout, color by cluster and the term
 * "graph" found. The walk does this workflow's own steps: it profiles the largest cluster in the
 * inspector (the run made a style layer per cluster, so its row opens the "Group 1" layer) and
 * renames that layer to a theme, "Network methods", then reopens the layer's profile under its new
 * name from the style tree. The Louvain result's own list keeps calling the cluster by its rank,
 * "Group 1".
 *
 * Against the plan: its fix-a-data-issue step ("Merge case" on T05) has no issue to fix: graphty-element's
 * data issues leave id and edge-end columns alone (graphty-element/src/session/issues.ts,
 * isIdColumn), so "T05" comes in as a node of its own. The prepare merges it into t05 with
 * session.data.mergeNodes, the route the merge-matching-nodes shared step documents for two
 * spellings of one name.
 *
 * Also against the plan: a join only adds the alias table's "canonical" column to the variant terms; the
 * variants become one node with their canonical term through graphty-element's node merge
 * (session.data.mergeNodes, the merge-matching-nodes shared step), which this prepare calls for each
 * variant after the join.
 *
 * Fixtures: fixtures/terms.csv (id, label, occurrences: t01-t24, with "study", "analysis" and three
 * variant pairs), fixtures/term-pairs.csv (source, target, count: 50 pairs, one naming "T05") and
 * fixtures/term-aliases.csv (variant, canonical: t04 -> t03, t06 -> t05, t08 -> t07).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W51.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { legend } from "../steps.mjs";

// the data files beside the tests (a test may not import the runner, which imports it)
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const text = (name) => readFileSync(`${FIXTURES}${name}`, "utf8");
const THEME = "Network methods";

/**
 * Data place > Calculated, the Louvain result, then one of its groups by the start of its name.
 * @param u the user's hands
 * @param group the group's name ("Group 1")
 */
async function openGroup(u, group) {
    const inspector = u.page.getByRole("complementary", { name: "Inspector" });
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.page
        .getByRole("region", { name: "Data place" })
        .getByRole("button", { name: /^Louvain( |$)/ })
        .first()
        .click();
    await inspector.getByRole("tab", { name: "Values", exact: true }).click();
    await inspector.getByRole("button", { name: new RegExp(String.raw`^${group} \d`) }).click();
    await inspector.getByRole("tab", { name: "Values", exact: true }).click();
}

export default {
    id: "W51",
    name: "Term and Keyword Co-occurrence with Thesaurus Cleaning",
    data: "fixtures/terms.csv (24 terms), fixtures/term-pairs.csv (50 pairs) and fixtures/term-aliases.csv (3 variants)",

    async prepare(p) {
        await p.openFile("term-pairs.csv");
        await p.session(
            async (s, { nodes, edges, aliases }) => {
                const file = (body, name) => new File([body], name, { type: "text/csv" });
                // load-tables-with-column-roles: the term table (Key, Label) and the pairs (From, To, Weight)
                const draft = await s.data.prepare(
                    {
                        config: { nodeFile: file(nodes, "terms.csv"), edgeFile: file(edges, "term-pairs.csv") },
                        name: "terms.csv + term-pairs.csv",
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
                // fix-a-data-issue: graphty-element raises no Merge case issue for an edge end (its value fixes
                // skip id and end columns: graphty-element/src/session/issues.ts isIdColumn), so "T05" is a
                // node of its own; it is merged into t05, the merge-matching-nodes way
                for (const n of s.data.nodes()) {
                    const lower = String(n.id).toLowerCase();
                    if (lower !== n.id && s.data.node(lower)) await s.data.mergeNodes([lower, n.id], { into: lower });
                }
                // add-a-filter-card, twice: 5 or more occurrences, and not the noise terms
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "range", attribute: "data.occurrences", min: 5 },
                    name: "Min occurrences",
                });
                await s.visibility.addCondition({
                    effect: "exclude",
                    rule: { kind: "categories", attribute: "data.label", values: ["study", "analysis"] },
                    name: "Noise terms",
                });
                // join-columns-onto-nodes: the alias table's canonical term onto each variant, then each
                // variant merged into its canonical term
                // session.data.import ignores a join choice (issue #11096), so the join is
                // made as the app's join screen makes it: a draft onto the graph, loaded with the join
                await (
                    await s.data.prepare(
                        { config: { file: file(aliases, "term-aliases.csv") }, name: "term-aliases.csv" },
                        { onto: "graph" },
                    )
                ).load({
                    // both columns name terms, so without a shape the element reads the table as edges
                    join: { keys: [{ file: "variant", graph: "id" }], columns: ["canonical"], shape: "node-values" },
                });
                // the whole graph: the filter cards are on, and a reader without a scope reads what is shown
                for (const n of s.data.nodes({ scope: "graph" }).filter((x) => x.canonical && x.canonical !== x.id))
                    await s.data.mergeNodes([n.canonical, n.id], { into: n.canonical });
                // run-an-algorithm: Louvain, seeded, with the style the app's Run passes
                await s.runs.start(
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
                // apply-a-layout: force, ForceAtlas2, the app's starting seed
                await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
                await s.layout.settle();
                // bind-a-node-style-to-a-column: node color by the Louvain group
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const proposal = s.styles.proposeEncoding({ run: "louvain", field: "group", channel: "node.color" });
                if (!proposal.ok)
                    throw new Error(`no color binding for the Louvain groups: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
                await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
                // find-a-node: "graph", selected
                const found = s.find("graph").records.filter((r) => r.kind === "node" && r.name === "graph");
                await s.selection.apply({ nodes: found.map((r) => r.id) }, "replace", { cause: "user" });
            },
            { nodes: text("terms.csv"), edges: text("term-pairs.csv"), aliases: text("term-aliases.csv") },
        );
    },

    async walk(u) {
        await u.step("9. Profile clusters: the largest cluster, Group 1, in the inspector", () =>
            openGroup(u, "Group 1"),
        );
        await u.step(`10. Rename a cluster as a theme: Group 1, F2, ${THEME}, Enter`, async () => {
            await u.page
                .getByRole("toolbar", { name: "Places" })
                .getByRole("button", { name: "Graph", exact: true })
                .click();
            await u.page.getByRole("treeitem", { name: /^Group 1,/ }).click();
            await u.key("F2");
            await u.page.getByRole("textbox", { name: "Layer name" }).waitFor();
            await u.key("Control+a");
            await u.type(THEME);
            await u.key("Enter");
        });
        await u.step("show the legend (L)", () => legend(u));
        await u.step(`the renamed cluster's profile: ${THEME}, then Values`, async () => {
            await u.page.getByRole("treeitem", { name: new RegExp(`^${THEME},`) }).click();
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("tab", { name: "Values", exact: true })
                .click();
        });
    },

    checks: {
        "21 terms after the merges (24 less 3 variants, T05 in t05)": async (g) => {
            // the whole graph: the filter cards hide the rare and noise terms
            const ids = await g.session((s) => s.data.nodes({ scope: "graph" }).map((n) => n.id));
            assert.equal(ids.length, 21, JSON.stringify(ids));
            assert.ok(!ids.includes("T05") && !ids.includes("t04") && !ids.includes("t06") && !ids.includes("t08"));
        },
        "no shown term is a noise term, and every shown term has 5 or more occurrences and a cluster": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes({ scope: "visible" }).map((n) => ({
                    id: n.id,
                    label: n.label,
                    occurrences: n.occurrences,
                    group: s.results.get("louvain").node(n.id)?.group,
                })),
            );
            assert.ok(rows.length > 0);
            for (const r of rows) {
                assert.ok(!["study", "analysis"].includes(r.label), r.label);
                assert.ok(r.occurrences >= 5, JSON.stringify(r));
                assert.equal(typeof r.group, "number", JSON.stringify(r));
            }
        },
        "shown terms are drawn in one color per cluster": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes({ scope: "visible" }).map((n) => {
                    const c = s.styles.explain({ node: n.id }).merged["node.color"];
                    return { group: s.results.get("louvain").node(n.id)?.group, color: c?.hex ?? c ?? null };
                }),
            );
            assert.deepEqual(
                rows.filter((r) => r.color === null),
                [],
            );
            const byGroup = {};
            for (const r of rows) {
                byGroup[r.group] ??= new Set();
                byGroup[r.group].add(r.color);
            }
            for (const [group, set] of Object.entries(byGroup)) assert.equal(set.size, 1, `cluster ${group}`);
        },
        [`the largest cluster's layer is named ${THEME}, none Group 1, and the legend shows it`]: async (g) => {
            const names = await g.layers();
            assert.ok(names.includes(THEME), JSON.stringify(names));
            assert.ok(!names.includes("Group 1"), JSON.stringify(names));
            assert.match(await g.page.getByRole("region", { name: "Legend" }).innerText(), new RegExp(THEME));
        },
        [`the ${THEME} profile lists the cluster's members`]: async (g) => {
            const members = await g.session((s) => {
                const result = s.results.get("louvain");
                const largest = result.summary().groups[0].group;
                return s.data
                    .nodes()
                    .filter((n) => result.node(n.id)?.group === largest)
                    .map((n) => s.data.nodeName(n.id).name);
            });
            const shown = (
                await g.page
                    .getByRole("complementary", { name: "Inspector" })
                    .getByRole("group", { name: "Members" })
                    .getByRole("button")
                    .allInnerTexts()
            ).map((t) => t.replaceAll(/\s+/g, " ").trim());
            // the layer's Members lists the first 8, then "N more"
            const more = shown.find((t) => /^\d+ more$/.test(t));
            const named = shown.filter((t) => t !== more);
            assert.equal(named.length + (more ? Number.parseInt(more, 10) : 0), members.length, JSON.stringify(shown));
            for (const name of named)
                assert.ok(members.includes(name), `${name} is in the cluster: ${JSON.stringify(members)}`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Load Web of Science / Scopus export files (many batch files) and deduplicate",
            reason: "missing: no Web of Science or Scopus reader and no deduplication",
        },
        {
            step: 6,
            action: "Apply a thesaurus (label to replacement table) without re-importing",
            reason: "missing: no thesaurus (label to replacement table) applied without re-importing; the alias join stands in for it",
        },
    ],
    knownBugs: [],
};
