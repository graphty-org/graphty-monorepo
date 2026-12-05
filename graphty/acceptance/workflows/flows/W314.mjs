/**
 * W314 Court Exhibit from a Working Chart: a case chart narrowed to the links backed by an exhibit.
 * Prepared: the entity and link tables loaded (directed), the wire transfers file added onto the
 * chart's entities, a "Trial evidence" card keeping the links with an exhibit, the nodes the wires
 * file supplied selected, a Tree layout, nodes colored by type in a gray palette, a note on the bank
 * account and an "Exhibit A" camera. The walk shows the legend.
 *
 * Correction to the plan: it adds the wires file as a staged source and joins it with the
 * source-steps experiment (whose join workspace is not walked here). The test reads the same file
 * onto the chart through a join load (session.data.prepare onto the graph, its source and target
 * matched to the entities' id), which leaves the wires on the chart's entities as the checks assume,
 * with no experiment.
 *
 * Data: fixtures/case-entities.csv (6 entities), fixtures/case-links.csv (6 links, 4 with an exhibit)
 * and fixtures/case-wires.csv (2 wires, 1 with an exhibit).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W314.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { legendNames, noteOn, showLegend } from "../prepare-analysis.mjs";
import { bindStyle, fixturePath, loadTables } from "../prepare-data.mjs";

// why the Tree refused the chart in the prepare, or null when it laid it out (Node side)
let treeRefused = null;

export default {
    id: "W314",
    name: "Court Exhibit from a Working Chart",
    data: "fixtures/case-entities.csv and fixtures/case-links.csv, then fixtures/case-wires.csv joined onto the entities, directed",

    async prepare(p) {
        await loadTables(p, {
            nodes: "case-entities.csv",
            edges: "case-links.csv",
            roles: { nodes: { key: "id", label: "name" }, edges: { source: "source", target: "target" } },
            directed: true,
        });
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [6, 6]);
        await p.session(
            async (s, text) => {
                const file = new File([text], "case-wires.csv", { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
                await draft.load({
                    join: {
                        shape: "edges",
                        keys: [
                            { file: "source", graph: "id" },
                            { file: "target", graph: "id" },
                        ],
                    },
                });
            },
            readFileSync(fixturePath("case-wires.csv"), "utf8"),
        );
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [6, 8]);
        await p.session(async (s) => {
            // The entities carry an exhibit column too, so a bare text leaf on data.exhibit would also
            // hide the entities with no exhibit (e03, e05) and the links at them. The card keeps links,
            // as the app's Filters card on Edges writes it: an edge union, which leaves the nodes alone.
            await s.visibility.addCondition({
                effect: "keep",
                name: "Trial evidence",
                rule: {
                    kind: "union",
                    side: "edges",
                    within: "graph",
                    branches: [
                        {
                            start: "all",
                            steps: [
                                {
                                    op: "keep",
                                    rule: { kind: "text", reads: "data.exhibit", mode: "regex", text: ".+" },
                                },
                            ],
                        },
                    ],
                },
            });
            // select-by-source: the nodes case-wires.csv supplied
            const key = s.data.sources().find((x) => x.name === "case-wires.csv").key;
            await s.selection.apply(
                {
                    scope: {
                        define: {
                            kind: "rule",
                            where: { kind: "source", sources: [key], side: "nodes" },
                            reading: "clipped",
                        },
                    },
                },
                "replace",
                { cause: "user" },
            );
        });
        // Tree grows from a start node, as the app's Tree starts from the node chosen; J. Doe (e02) is
        // the chart's root: it is linked to and links on, and nothing links to it. The card leaves R. Roe
        // (e03) with no shown link, and the Tree refuses a node its start does not reach (#11482), so
        // the refusal is noted here for a check to read instead of ending the prepare.
        treeRefused = await p.session(async (s) => {
            try {
                await s.layout.set("hierarchical", { options: { seed: 1, start: "e02" } });
                await s.layout.settle();
                return null;
            } catch (err) {
                return String(err?.message ?? err);
            }
        });
        // The palette catalog holds no gray categorical palette (graphty-element/src/catalog/palettes.ts),
        // so the grays are the binding's own colors per value, as the binding popover sets them.
        await bindStyle(p, "node.color", {
            column: "type",
            values: { company: "#333333", person: "#777777", account: "#BBBBBB" },
        });
        await noteOn(p, "Account opened 2019 (EX-3)", "e04");
        await p.session(async (s) => {
            await s.views.save([{ name: "Exhibit A" }]);
        });
    },

    async walk(u) {
        await u.step("9. Show the legend", () => showLegend(u));
    },

    checks: {
        "the legend shows three node entries: company, person, account": async (g) => {
            const values = await g.session((s) =>
                (s.styles.legend().find((b) => b.channel === "node.color")?.swatches ?? [])
                    .map((w) => String(w.value))
                    .sort(),
            );
            assert.deepEqual(values, ["account", "company", "person"]);
            await legendNames(g, values);
        },
        "the schedule (Scope 'Shown') holds the 5 exhibit-backed links": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .edges()
                    .filter((e) => s.visibility.edges.has(e.id))
                    .map((e) => e.exhibit)
                    .sort(),
            );
            assert.deepEqual(shown, ["EX-3", "EX-5", "EX-6", "EX-7", "EX-8"]);
        },
        "the selection by source holds e03, e04 and e05, and both files are sources": async (g) => {
            const facts = await g.session((s) => ({
                selected: s.selection.nodes.map(String).sort(),
                sources: s.data
                    .sources()
                    .map((x) => x.name)
                    .sort(),
            }));
            assert.deepEqual(facts.selected, ["e03", "e04", "e05"]);
            assert.ok(
                facts.sources.includes("case-wires.csv") && facts.sources.length === 2,
                JSON.stringify(facts.sources),
            );
        },
        "the note on e04 and the 'Exhibit A' view exist": async (g) =>
            assert.deepEqual(
                await g.session((s) => [
                    s.notes
                        .list()
                        .some(
                            (n) => n.text === "Account opened 2019 (EX-3)" && JSON.stringify(n.targets).includes("e04"),
                        ),
                    s.views.has("Exhibit A"),
                ]),
                [true, true],
            ),
        "the layout is Tree, over the chart the card shows": async (g) => {
            assert.equal(treeRefused, null, "the Tree laid out the shown chart");
            assert.equal(await g.session((s) => s.layout.id), "hierarchical");
        },
    },

    pending: [],
    knownBugs: [
        {
            // the card leaves e03 with no shown link, and the Tree refuses a node its start does not reach
            check: "the layout is Tree, over the chart the card shows",
            bug: 11482,
        },
    ],
};
