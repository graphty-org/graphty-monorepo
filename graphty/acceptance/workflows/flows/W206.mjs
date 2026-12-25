/**
 * W206 Nonprofit Board, Partner and Grant Network from a CRM Export: six people from a CRM export
 * linked when they share an organization (a bank, a museum, a college, a fund, the nonprofit itself),
 * with Degree, the path from Omar Haddad to Lin Wu, the simulated loss of Tom Ellis and color by
 * status. All of it is prepared through graphty-element; the walk shows the legend.
 *
 * Differences from the plan, found in the source:
 *  - The people table is loaded as node rows keyed by person (session.data.prepare, then load with
 *    the table's roles), which is what load-tables-with-column-roles does.
 *  - The shared-organization edges are made by joining affiliations.csv onto the people as a link
 *    join (shape "link", linked by organization), without staging it: staging needs the source-steps
 *    experiment and adds nothing to the projection. The padded ' Rosa Kim' row is matched by the
 *    join's ignoreSpaces, which is what the plan's trim fix of the padded-space issue amounts to.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W206.
 */
import assert from "node:assert/strict";

import { hideRunLayers } from "../prepare-analysis.mjs";
import { fileText, legendMatches } from "../prepare-data.mjs";
import { toggleLegend } from "../steps.mjs";

export default {
    id: "W206",
    name: "Nonprofit Board, Partner and Grant Network from a CRM Export",
    data: "fixtures/prospects.csv (6 people) with fixtures/affiliations.csv linked onto them by shared organization",

    async prepare(p) {
        await p.openFile("prospects.csv");
        await p.session(
            async (s, { people, affiliations }) => {
                // load-tables-with-column-roles: each row is a node, keyed by person
                const rows = new File([people], "prospects.csv", { type: "text/csv" });
                const table = await s.data.prepare({ config: { file: rows }, name: rows.name }, { guess: "values" });
                await table.load({
                    mapping: { tables: { rows: { rowsAre: "nodes", key: "person" } } },
                    directed: false,
                    mode: "replace",
                });
                // project-shared-value-edges: people linked by the organizations they share
                const file = new File([affiliations], "affiliations.csv", { type: "text/csv" });
                const link = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
                await link.load({
                    join: {
                        keys: [{ file: "person", graph: "id" }],
                        shape: "link",
                        link: { columns: ["organization"], as: "edges", minShared: 1 },
                        ignoreSpaces: true,
                    },
                });
                const palettes = s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id);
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
                            groupPalettes: palettes,
                        },
                    },
                );
                await s.runs.start(
                    "shortest-path",
                    { source: "Omar Haddad", target: "Lin Wu", direction: "all" },
                    { style: { name: "Shortest path" } },
                );
                await s.selection.apply({ nodes: ["Tom Ellis"] }, "replace", { cause: "user" });
                await s.runs.start("removal-impact", { nodes: ["Tom Ellis"] });
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const proposal = s.styles.proposeEncoding({
                    column: { kind: "node", name: "status" },
                    channel: "node.color",
                });
                if (!proposal.ok) throw new Error(`no color by status: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
                await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            },
            {
                people: fileText("prospects.csv"),
                affiliations: fileText("affiliations.csv"),
            },
        );
        // The runs' layers sit above the Everything layer: Degree colors every node and the path its
        // three, so the color by status would be painted over. The reader switches them off.
        await hideRunLayers(p, await p.session((s) => s.runs.list().map((r) => r.id)));
    },

    async walk(u) {
        await u.step("14. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown, listing the statuses": async (g) => {
            await legendMatches(g);
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.color" && b.path.includes("status")),
                JSON.stringify(blocks),
            );
            const text = await region.innerText();
            for (const value of ["prospect", "board member", "donor"])
                assert.ok(text.includes(value), `the legend lists ${value}`);
        },
        "6 people linked by 8 shared-organization edges; Rosa Kim and Nadia Farr share two": async (g) => {
            const facts = await g.session((s) => {
                const pairs = s.data.edges().map((e) => ({ ends: [e.source, e.target].sort().join(" - "), e }));
                const shared = (e) => Number(e.weight ?? e.shared ?? e.count);
                return {
                    nodes: s.data.nodes().length,
                    edges: pairs.length,
                    rosaNadia: pairs.filter((x) => x.ends === "Nadia Farr - Rosa Kim").map((x) => shared(x.e)),
                    others: pairs.filter((x) => x.ends !== "Nadia Farr - Rosa Kim").map((x) => shared(x.e)),
                };
            });
            assert.equal(facts.nodes, 6);
            assert.equal(facts.edges, 8);
            assert.deepEqual(facts.rosaNadia, [2], "City Museum and Lakeside College");
            assert.ok(
                facts.others.every((w) => w === 1),
                JSON.stringify(facts.others),
            );
        },
        "the path from Omar Haddad to Lin Wu is two steps": async (g) =>
            assert.equal(
                await g.session((s) => {
                    const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                    return s.results.get(run.id).graph.hops;
                }),
                2,
            ),
        "removing Tom Ellis, simulated, changes nothing in the graph": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
                return {
                    status: run?.status,
                    graph: run && s.results.get(run.id)?.graph,
                    nodes: s.data.nodes().length,
                    edges: s.data.edges().length,
                };
            });
            assert.equal(facts.status, "succeeded");
            assert.equal(facts.graph.removedNodes, 1);
            assert.equal(facts.graph.componentsAfter, 1, "the other five stay connected");
            assert.deepEqual([facts.nodes, facts.edges], [6, 8]);
        },
        "the people are drawn in 3 colors, one per status": async (g) => {
            const byStatus = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes()) {
                    out[n.status] ??= new Set();
                    out[n.status].add(JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            assert.deepEqual(Object.keys(byStatus).sort(), ["board member", "donor", "prospect"]);
            for (const colors of Object.values(byStatus)) assert.equal(colors.length, 1);
            assert.equal(new Set(Object.values(byStatus).map((c) => c[0])).size, 3);
        },
    },

    pending: [],
    knownBugs: [],
};
