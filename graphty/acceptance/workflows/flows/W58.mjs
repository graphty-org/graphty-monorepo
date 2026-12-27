/**
 * W58 Code-first Classification and Community Maps at Scale: a citation network of 10,000 papers
 * and 30,000 citations opened from a plain edge list, partitioned by Leiden at two resolutions,
 * measured by Degree, cut to the 300 most cited by a Top N card, measured by Betweenness on those
 * 300, laid out and colored by the first Leiden partition. The loading card is observed while the
 * base open reads the file (a walk cannot make the base open, so the prepare watches for the card as
 * the file is read and the checks read what it showed); the walk shows the legend. The embeddable
 * map is pending.
 *
 * Fixture: fixtures/citations-10k.csv (source, target, year): 30,000 citations, each to an older
 * paper, years 1990-2024, generated with seed 1, among papers numbered p00000-p09999. 98 of those
 * numbers neither cite nor are cited, and an edge list has no row for a paper with no edge, so the
 * graph is 9,902 papers. Betweenness runs after the Top 300 card, on the papers it shows, to keep the
 * run cheap; the workflow runs it on the whole graph.
 *
 * The Top 300 card keeps whole tie groups only and leaves out the tie group its cut falls in
 * (graphty-element's default "top" ties, TopTies "fewer" in graphty-element/src/catalog/types.ts,
 * which the app's card keeps), so it shows the papers ranked above the Degree value tied at place
 * 300: fewer than 300.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W58.
 */
import assert from "node:assert/strict";

import { legend } from "../steps.mjs";

// the loading card's text as the base open showed it, and the two Leiden runs
let made = null;

export default {
    id: "W58",
    name: "Code-first Classification and Community Maps at Scale",
    data: "fixtures/citations-10k.csv: 9,902 papers and 30,000 directed citations",

    async prepare(p) {
        // step 2, observed during the base open: the canvas's loading card
        const card = p.page.getByRole("region", { name: /^Reading / });
        const seen = card.waitFor().then(async () => ({
            text: await card.innerText(),
            progress: await card.getByLabel("Progress").count(),
        }));
        await p.openFile("citations-10k.csv");
        const loading = await seen;
        const runs = await p.session(async (s) => {
            await s.config.set({ data: { directed: true } });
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
            // run-an-algorithm: Leiden at resolutions 1 and 0.5, seeded, then Degree
            const fine = s.runs.start("leiden", { resolution: 1, randomSeed: 1 }, { style: style("Leiden") });
            await fine;
            const coarse = s.runs.start("leiden", { resolution: 0.5, randomSeed: 1 }, { style: style("Leiden") });
            await coarse;
            const degree = s.runs.start("degree", {}, { style: style("Degree") });
            await degree;
            // add-a-filter-card: the 300 highest Degree
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "threshold", path: s.results.path(degree.id), top: 300 },
                name: "Top 300",
            });
            // run-an-algorithm: Betweenness on the 300 shown
            const betweenness = s.runs.start("betweenness", {}, { style: style("Betweenness") });
            await betweenness;
            // apply-a-layout: force, ForceAtlas2, the app's starting seed
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
            // bind-a-node-style-to-a-column: node color by the first Leiden partition
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({ run: fine.id, field: "group", channel: "node.color" });
            if (!proposal.ok) throw new Error(`no color binding for the Leiden groups: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            // the reader colors by the first partition: the other runs' own layers, which paint over
            // it, are turned off (the hideRunLayers way)
            const others = new Set([coarse.id, degree.id, betweenness.id]);
            for (const layer of s.styles.list())
                if (layer.source?.by === "run" && others.has(layer.source.runId))
                    await s.styles.update(layer.id, { enabled: false });
            return { fine: fine.id, coarse: coarse.id, degree: degree.id };
        });
        made = { loading, ...runs };
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "2. while the file was read, a Reading card showed a progress bar and the nodes and edges so far": async () => {
            assert.match(made.loading.text, /Reading [\s\S]*\d[\d,]* nodes, \d[\d,]* edges\.\.\./, made.loading.text);
            assert.equal(made.loading.progress, 1, "the card has a progress bar");
        },
        "3. the graph is 9,902 papers and 30,000 citations, with no too-large card": async (g) => {
            // the whole graph: with the Top 300 card on, the default (working graph) scope is what is shown
            const size = await g.session((s) => ({
                nodes: s.data.nodes({ scope: "graph" }).length,
                edges: s.data.edges({ scope: "graph" }).length,
            }));
            assert.deepEqual(size, { nodes: 9902, edges: 30000 });
            assert.equal(await g.page.getByText(/too large/i).count(), 0);
        },
        "the two Leiden runs give every node a group, with different group counts": async (g) => {
            const facts = await g.session(
                (s, ids) =>
                    [ids.fine, ids.coarse].map((id) => {
                        const result = s.results.get(id);
                        return {
                            groups: result.summary().groupCount,
                            missing: s.data
                                .nodes({ scope: "graph" })
                                .filter((n) => typeof result.node(n.id)?.group !== "number").length,
                            params: s.runs.get(id).record.params,
                        };
                    }),
                made,
            );
            assert.deepEqual(
                facts.map((f) => f.missing),
                [0, 0],
            );
            assert.notEqual(facts[0].groups, facts[1].groups);
            assert.deepEqual(
                facts.map((f) => [f.params.resolution, f.params.randomSeed]),
                [
                    [1, 1],
                    [0.5, 1],
                ],
            );
        },
        "with Top 300 on, exactly the papers ranked above the Degree tie at place 300 are shown, each with a Betweenness value":
            async (g) => {
                const facts = await g.session((s, id) => {
                    const degree = s.results.get(id);
                    const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "betweenness");
                    const all = s.data
                        .nodes({ scope: "graph" })
                        .map((n) => ({ id: n.id, value: degree.node(n.id).value }));
                    const ranked = all.map((n) => n.value).sort((a, b) => b - a);
                    // the value at place 300, and whether its tie group runs past the cut
                    const [cut, straddles] = [ranked[299], ranked[300] === ranked[299]];
                    const shown = s.data.nodes({ scope: "visible" });
                    return {
                        shown: shown.map((n) => n.id).sort(),
                        expected: all
                            .filter((n) => (straddles ? n.value > cut : n.value >= cut))
                            .map((n) => n.id)
                            .sort(),
                        betweenness: shown.map((n) => s.results.get(run.id).node(n.id)?.value),
                    };
                }, made.degree);
                assert.ok(facts.shown.length > 0 && facts.shown.length <= 300, String(facts.shown.length));
                assert.deepEqual(facts.shown, facts.expected);
                assert.deepEqual(
                    facts.betweenness.filter((v) => typeof v !== "number"),
                    [],
                );
            },
        "the shown papers are drawn in one color per Leiden group": async (g) => {
            const rows = await g.session(
                (s, id) =>
                    s.data.nodes({ scope: "visible" }).map((n) => {
                        const c = s.styles.explain({ node: n.id }).merged["node.color"];
                        return { group: s.results.get(id).node(n.id).group, color: c?.hex ?? c ?? null };
                    }),
                made.fine,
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
            for (const [group, set] of Object.entries(byGroup)) assert.equal(set.size, 1, `group ${group}`);
        },
    },

    pending: [
        {
            step: 17,
            action: "Publish an embeddable interactive map",
            reason: "missing: no embeddable interactive map export",
        },
    ],
    knownBugs: [],
};
