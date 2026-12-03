/**
 * W53 Merging Web of Science and Scopus with bibliometrix: two keyword co-occurrence lists, one per
 * database, merged into one corpus of 21 keywords (15 each, 9 in both), then clustered, laid out and
 * colored by cluster.
 *
 * Against the plan: its one walked step, reading what the merge changed on the join workspace's
 * Before / After switch, needs the source-steps experiment, which the runner turns on for a whole
 * run, not for one test, so that step is pending (as the compare-before-and-after shared step is).
 * The merge itself is then prepared through graphty-element (the second file imported into the open
 * project with mode "merge"), so the deliverable check still reads the merged corpus. Before it, the
 * prepare reads what the second file would add, from a draft of it onto the graph (its join report,
 * read before anything is committed): 6 new keywords. The report's "merged 9" is the source-steps
 * join workspace's count and stays with the pending step.
 *
 * Fixtures: fixtures/wos-keywords.csv and fixtures/scopus-keywords.csv (source, target, count): 30
 * keyword pairs each among 15 keywords; 9 keywords and 10 pairs are in both.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W53.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { legend } from "../steps.mjs";

// the data files beside the tests (a test may not import the runner, which imports it)
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const text = (name) => readFileSync(`${FIXTURES}${name}`, "utf8");

// what the second file's draft reported, before the merge was committed
let report = null;

export default {
    id: "W53",
    name: "Merging Web of Science and Scopus with bibliometrix",
    data: "fixtures/wos-keywords.csv and fixtures/scopus-keywords.csv (30 keyword pairs each; merged, 21 keywords)",

    async prepare(p) {
        await p.openFile("wos-keywords.csv");
        report = await p.session(
            async (s, { wos, scopus }) => {
                const file = (body, name) => new File([body], name, { type: "text/csv" });
                // load-tables-with-column-roles: From, To and Weight
                const draft = await s.data.prepare(
                    { config: { file: file(wos, "wos-keywords.csv") }, name: "wos-keywords.csv" },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: { rowsAre: "edges", source: "source", target: "target", weight: "count" },
                    mode: "replace",
                });
                // what the merge would change, read from a draft onto the graph before anything is committed
                const draftOnto = await s.data.prepare(
                    { config: { file: file(scopus, "scopus-keywords.csv") }, name: "scopus-keywords.csv" },
                    { onto: "graph" },
                );
                const before = s.data.nodes().length;
                const joined = draftOnto.joinReport({
                    shape: "edges",
                    keys: [
                        { file: "source", graph: "id" },
                        { file: "target", graph: "id" },
                    ],
                });
                draftOnto.dispose();
                // the merge, as a second source added to the open project
                await s.data.import(
                    { config: { file: file(scopus, "scopus-keywords.csv") }, name: "scopus-keywords.csv" },
                    { mode: "merge" },
                );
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
                // bind-a-node-style-to-a-column: node color by the Louvain group
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const proposal = s.styles.proposeEncoding({ run: louvain.id, field: "group", channel: "node.color" });
                if (!proposal.ok)
                    throw new Error(`no color binding for the Louvain groups: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
                await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
                return { before, newNodes: joined.newNodes };
            },
            { wos: text("wos-keywords.csv"), scopus: text("scopus-keywords.csv") },
        );
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "before the merge, the second file's draft reports 6 new keywords onto the first file's 15": async () =>
            assert.deepEqual(report, { before: 15, newNodes: 6 }),
        "the merged corpus has 21 keywords": async (g) => assert.equal((await g.nodes()).length, 21),
        "every keyword has a Louvain group, drawn in one color per group": async (g) => {
            const rows = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "louvain");
                return s.data.nodes().map((n) => {
                    const c = s.styles.explain({ node: n.id }).merged["node.color"];
                    return { id: n.id, group: s.results.get(run.id).node(n.id)?.group, color: c?.hex ?? c ?? null };
                });
            });
            assert.deepEqual(
                rows.filter((r) => typeof r.group !== "number" || r.color === null).map((r) => r.id),
                [],
            );
            const byGroup = {};
            for (const r of rows) {
                byGroup[r.group] ??= new Set();
                byGroup[r.group].add(r.color);
            }
            for (const [group, set] of Object.entries(byGroup)) assert.equal(set.size, 1, `group ${group}`);
        },
        "the legend lists the clusters": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            assert.match(await region.innerText(), /Group 1/);
        },
    },

    pending: [
        {
            step: 4,
            action: "Read what the merge changed: the join workspace's Before / After (B) on the merge draft",
            reason: "the app does this only in the join workspace of the source-steps experiment (?features=source-steps), and the runner turns an experiment on for a whole run (--features), not for one test",
        },
        {
            step: 1,
            action: "Load Web of Science / Scopus export files (many batch files) and deduplicate",
            reason: "missing: no Web of Science or Scopus reader and no deduplication",
        },
        {
            step: 5,
            action: "Apply a thesaurus to unify keyword variants",
            reason: "missing: no thesaurus to unify keyword variants",
        },
        {
            step: 7,
            action: "Thematic map: clusters placed by centrality and density (motor/niche/basic/emerging)",
            reason: "missing: no thematic map (per-cluster centrality and density, motor/niche/basic/emerging quadrants)",
        },
    ],
    knownBugs: [],
};
