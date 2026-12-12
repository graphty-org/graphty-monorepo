/**
 * W107 Gang and Trafficking Networks from Social Media, Ads and Provider Returns: an analyst links
 * ads that share a phone number or a handle, merges two ads known to be one person, finds the rings
 * and the accounts that tie them together. The ad-identifier table is a project fixture
 * (fixtures/build-table-projects.mjs); every step is a shared step, prepared through graphty-element.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W107.
 * Corrections to the plan, from the source: the alias pair names two nodes of the one loaded source,
 * so it is merged with session.data.mergeNodes; the plan selects by source after the find, which
 * replaces the find's selection, so the find is checked through session.find and the selection
 * through the source.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ADS = ["ad1", "ad2", "ad3", "ad4", "ad5", "ad6"];

export default {
    id: "W107",
    name: "Gang and Trafficking Networks from Social Media, Ads and Provider Returns",
    data: "fixtures/w107-links.graphty.json (w107-links.csv, built by fixtures/build-table-projects.mjs), w107-aliases.csv",

    async prepare(p) {
        await p.openProject("w107-links.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [11, 10],
            "the fixture is 7 ads and 4 identifiers with 10 rows, one repeated",
        );
        const repeats = await p.session((s) =>
            s.data
                .issues()
                .filter((issue) => issue.code === "repeated-edge")
                .map((issue) => issue.count),
        );
        assert.deepEqual(repeats, [1], "before the fix, one repeated-edge issue counts the one repeated row");
        const links = readFileSync(p.u.file("w107-links.csv"), "utf8");
        await p.session(async (s, links) => {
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
            // fix-a-data-issue: the repeated ad1,555-2001 row, Merge rows (fix code "merge")
            for (const issue of s.data.issues()) if (issue.code === "repeated-edge") await s.data.fix(issue, "merge");
            const file = new File([links], "w107-links.csv", { type: "text/csv" });
            const draft = await s.data.prepare({ config: { file }, name: "w107-links.csv" }, { onto: "graph" });
            await draft.load({
                join: {
                    keys: [{ file: "account", graph: "id" }],
                    shape: "link",
                    link: { columns: ["identifier"], kind: "shares" },
                },
            });
            // merge-matching-nodes: ad7 is ad1 (w107-aliases.csv)
            await s.data.mergeNodes(["ad1", "ad7"], { into: "ad1" });
            const runs = {};
            for (const [key, name] of [
                ["components", "Connected components"],
                ["louvain", "Louvain"],
                ["eigenvector", "Eigenvector"],
                ["betweenness", "Betweenness"],
                ["degree", "Degree"],
            ])
                runs[key] = await s.runs.start(key, {}, { style: style(name) });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "threshold", path: s.results.path(runs.betweenness), top: 3 },
                name: "Key accounts",
            });
            const hit = s.find("ad3").records.find((r) => r.kind === "node");
            await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
            const source = s.data.sources().find((x) => x.name === "w107-links.csv" && x.kind !== "join");
            await s.selection.apply(
                {
                    scope: {
                        define: {
                            kind: "rule",
                            where: { kind: "source", sources: [source.key], side: "nodes" },
                            reading: "clipped",
                        },
                    },
                },
                "replace",
                { cause: "user" },
            );
        }, links);
    },

    // every step of this workflow is a shared step: nothing is walked here
    async walk() {},

    checks: {
        // merging ad7 into ad1 later makes a second ad1-@girlA edge, a repeated edge of its own, so
        // the fix is read as the ad1-555-2001 pair being one edge and that merge's pair the only repeat
        "Merge rows leaves the repeated ad1,555-2001 row as one edge": async (g) => {
            const facts = await g.session(async (s) => {
                const pairOf = (e) => [e.source, e.target].map(String).sort().join();
                const repeated = await s.scope.resolve({
                    define: { kind: "rule", where: { kind: "repeated-edge" }, reading: "listed" },
                });
                return {
                    pair: s.data.edges({ scope: "graph" }).filter((e) => pairOf(e) === "555-2001,ad1").length,
                    repeated: [...repeated.edges].map((id) => pairOf(s.data.edge(id))),
                };
            });
            assert.equal(facts.pair, 1, JSON.stringify(facts));
            // the only repeat left is the one the ad7 merge makes
            assert.deepEqual([...new Set(facts.repeated)], ["@girlA,ad1"], JSON.stringify(facts));
        },
        "ad7 is merged into ad1, which now holds @girlA": async (g) => {
            const facts = await g.session((s) => ({
                ad7: s.data.node("ad7") !== undefined,
                girl: s.data
                    .edges({ scope: "graph" })
                    .some((e) => [e.source, e.target].map(String).sort().join() === "@girlA,ad1"),
            }));
            assert.deepEqual(facts, { ad7: false, girl: true });
        },
        "Connected components puts ad1 to ad4 together and ad5 with ad6 apart": async (g) => {
            const c = await g.session((s, ads) => {
                const r = s.results.get(s.runs.list().find((run) => run.algorithm === "components").id);
                return Object.fromEntries(ads.map((id) => [id, r.node(id)?.group]));
            }, ADS);
            assert.ok(c.ad1 === c.ad2 && c.ad2 === c.ad3 && c.ad3 === c.ad4, JSON.stringify(c));
            assert.equal(c.ad5, c.ad6);
            assert.notEqual(c.ad5, c.ad1);
        },
        "among the ads Betweenness ranks ad3 highest": async (g) => {
            const top = await g.session((s, ads) => {
                const r = s.results.get(s.runs.list().find((run) => run.algorithm === "betweenness").id);
                return ads.map((id) => [id, r.node(id)?.value ?? -1]).sort((a, b) => b[1] - a[1])[0][0];
            }, ADS);
            assert.equal(top, "ad3");
        },
        // a top-3 keep takes a group of tied values whole and only when it fits inside 3
        // (graphty-element's "fewer" tie policy), so the shown nodes are at most three, ad3 among
        // them, and every one outranks every hidden node: no tie is split by the cut
        "'Key accounts' shows the highest-Betweenness nodes, at most three, splitting no tie": async (g) => {
            const { shown, hidden } = await g.session((s) => {
                const r = s.results.get(s.runs.list().find((run) => run.algorithm === "betweenness").id);
                const visible = new Set(s.data.nodes({ scope: "visible" }).map((n) => String(n.id)));
                const scored = s.data.nodes({ scope: "graph" }).map((n) => [String(n.id), r.node(n.id)?.value ?? -1]);
                return {
                    shown: scored.filter(([id]) => visible.has(id)),
                    hidden: scored.filter(([id]) => !visible.has(id)),
                };
            });
            const facts = JSON.stringify({ shown, hidden });
            assert.ok(shown.length > 0 && shown.length <= 3, facts);
            assert.ok(
                shown.some(([id]) => id === "ad3"),
                facts,
            );
            const lowestShown = Math.min(...shown.map(([, v]) => v));
            assert.ok(
                hidden.every(([, v]) => v < lowestShown),
                facts,
            );
            // and the cut is as late as the tie rule allows: the best hidden tie group would not fit
            const nextBest = Math.max(...hidden.map(([, v]) => v));
            assert.ok(shown.length + hidden.filter(([, v]) => v === nextBest).length > 3, facts);
        },
        "the find for ad3 names ad3, and the selection is what w107-links.csv supplied": async (g) => {
            const facts = await g.session((s) => ({
                found: s
                    .find("ad3")
                    .records.filter((r) => r.kind === "node")
                    .map((r) => String(r.id)),
                selected: s.selection.nodes.length,
            }));
            assert.deepEqual(facts.found, ["ad3"]);
            assert.ok(facts.selected > 0, "the source's nodes are selected");
        },
    },

    pending: [],
    knownBugs: [],
};
