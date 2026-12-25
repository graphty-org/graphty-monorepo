/**
 * W167 Drawing and Analyzing a Food Web by Trophic Level: a food web cleaned of its repeated link
 * and its unknown consumer, drawn bottom to top with basal species lowest, sized by body mass,
 * with in and out degree per species and the herbivores kept at the end. The web is a project
 * fixture (fixtures/build-brain-ecology-projects.mjs, foodweb.graphty.json). Trophic level itself is
 * missing in the app; Layered (Graphviz dot, rank direction bottom to top) ranks by longest path
 * instead, so the check is only that basal species are lowest.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W167.
 */
import assert from "node:assert/strict";

const SPECIES = Array.from({ length: 12 }, (_, i) => `S${String(i + 1).padStart(2, "0")}`);

export default {
    id: "W167",
    name: "Drawing and Analyzing a Food Web by Trophic Level",
    data: "fixtures/foodweb.graphty.json (foodweb-links.csv and foodweb-species.csv, built by fixtures/build-brain-ecology-projects.mjs)",

    async prepare(p) {
        await p.openProject("foodweb.graphty.json");
        const opened = await p.session(
            (s, species) => ({
                species: species.filter((id) => s.data.node(id)?.group !== undefined).length,
                issues: s.data
                    .issues()
                    .map((i) => i.code)
                    .sort(),
            }),
            SPECIES,
        );
        assert.deepEqual(
            opened,
            { species: 12, issues: ["repeated-edge", "unknown-end"] },
            "the fixture is what its builder makes: 12 species, a repeated link and an unknown consumer",
        );
        await p.session(async (s) => {
            // fix-a-data-issue: the repeated link merged, the unknown consumer left out
            const fixFor = { "repeated-edge": "merge", "unknown-end": "leave-out" };
            for (const issue of s.data.issues()) await s.data.fix(issue, fixFor[issue.code]);
            // apply-a-layout: Layered, bottom to top
            await s.layout.set("graphviz-dot", { options: { rankdir: "BT" } });
            await s.layout.settle();
            // bind-a-node-style-to-a-column: size by body mass
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const size = s.styles.proposeEncoding({
                column: { kind: "node", name: "body_mass" },
                channel: "node.size",
            });
            if (!size.ok) throw new Error(`no size by body_mass: ${JSON.stringify(size)}`);
            await s.styles.update(own.id, {
                set: Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.size")),
                encode: { ...own.encode, "node.size": size.binding },
            });
            // run-an-algorithm: Degree, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
            await s.runs.start(
                "degree",
                {},
                {
                    style: {
                        name: "Degree",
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
            // add-a-filter-card, last, so the run and the layout used the whole web
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "categories", attribute: "data.group", values: ["herbivore"] },
                name: "Herbivores",
            });
        });
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    // The Herbivores card hides every other species, so the checks on the whole web read the graph
    // scope; the last check reads what the card shows.
    checks: {
        "no issue is open, and 12 species with 18 links remain": async (g) =>
            assert.deepEqual(
                await g.session((s) => ({
                    issues: s.data.issues().length,
                    species: s.data
                        .nodes({ scope: "graph" })
                        .map((n) => String(n.id))
                        .sort(),
                    links: s.data.edges({ scope: "graph" }).length,
                })),
                { issues: 0, species: SPECIES, links: 18 },
            ),
        "the basal species S01-S03 are drawn below every consumer": async (g) => {
            // Shown nodes only lays out what the Herbivores card shows: the web is read with it off
            const y = await g.session(async (s) => {
                const card = s.visibility.conditions.find((c) => c.name === "Herbivores");
                await s.visibility.updateCondition(card.id, { on: false });
                await s.layout.settle();
                const at = Object.fromEntries(s.data.nodes().map((n) => [String(n.id), s.positions.get(n.id).y]));
                await s.visibility.updateCondition(card.id, { on: true });
                await s.layout.settle();
                return at;
            });
            const basal = ["S01", "S02", "S03"].map((id) => y[id]);
            const consumers = SPECIES.slice(3).map((id) => y[id]);
            assert.ok(Math.max(...basal) < Math.min(...consumers), JSON.stringify(y));
        },
        "species are larger as their body mass rises": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes({ scope: "graph" }).map((n) => ({
                    mass: n.body_mass,
                    size: Number(s.styles.explain({ node: n.id }).merged["node.size"]),
                })),
            );
            const sorted = rows.toSorted((a, b) => a.mass - b.mass);
            for (let i = 1; i < sorted.length; i++)
                assert.ok(sorted[i].size >= sorted[i - 1].size, JSON.stringify(sorted));
            assert.ok(sorted.at(-1).size > sorted[0].size);
        },
        "Degree gives every species its in and out degree": async (g) => {
            const rows = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const result = s.results.get(run.id);
                return s.data.nodes({ scope: "graph" }).map((n) => ({ id: String(n.id), ...result.node(n.id) }));
            });
            const s01 = rows.find((r) => r.id === "S01");
            const s12 = rows.find((r) => r.id === "S12");
            assert.deepEqual(
                [s01.inDegree, s01.outDegree, s12.inDegree, s12.outDegree],
                [0, 3, 3, 0],
                JSON.stringify(rows),
            );
        },
        "the density is the connectance, 18 of 132 ordered pairs": async (g) => {
            const density = await g.session((s) => s.data.statistics({ scope: "all" }).density);
            assert.ok(Math.abs(density - 18 / 132) < 1e-9, `density ${density}`);
        },
        "the shown species are the herbivores S04-S08": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => String(n.id))
                        .sort(),
                ),
                ["S04", "S05", "S06", "S07", "S08"],
            ),
    },

    pending: [
        {
            step: 1,
            action: "Compute trophic level",
            reason: "missing: capability trophic-level-layout; no trophic level algorithm",
        },
    ],
    knownBugs: [],
};
