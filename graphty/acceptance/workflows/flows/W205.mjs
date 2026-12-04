/**
 * W205 Actor, Stakeholder or Power Map from a Shared Spreadsheet: eight actors and ten sourced
 * relationships around a housing decision, read for who brokers between whom. The actor table,
 * five measures, Ana Ruiz's two-step neighborhood, her path to the Mayor and the colors by type and
 * relation are prepared through graphty-element; the walk shows the legend. One-workbook import,
 * list-valued tags and the influence-alignment grid are missing in the app.
 *
 * Differences from the plan, found in the source: "Open a file" on actor-ties.csv adds Planning
 * office, named only by a relationship, as a node at once and raises no unknown-end issue, so the
 * plan's add-nodes fix has nothing to fix; the actor table is joined onto the nodes by id.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W205.
 */
import assert from "node:assert/strict";

import { hideRunLayers } from "../prepare-analysis.mjs";
import { fileText, legendMatches } from "../prepare-data.mjs";
import { toggleLegend } from "../steps.mjs";

export default {
    id: "W205",
    name: "Actor, Stakeholder or Power Map from a Shared Spreadsheet",
    data: "fixtures/actor-ties.csv (10 relationships) with fixtures/actors.csv (8 actors) joined onto its nodes",

    async prepare(p) {
        await p.openFile("actor-ties.csv");
        await p.session(async (s, actors) => {
            const palettes = s.catalog
                .palettes()
                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                .map((palette) => palette.id);
            const style = (name) => ({
                name,
                groups: "layers",
                groupName: ({ rank, taken }) => {
                    let n = rank;
                    while (taken.includes(`Group ${n}`)) n += 1;
                    return `Group ${n}`;
                },
                groupPalettes: palettes,
            });
            const bind = async (target, channel, spec) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const proposal = s.styles.proposeEncoding({ ...spec, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            };
            await s.config.set({ data: { directed: false } });
            const file = new File([actors], "actors.csv", { type: "text/csv" });
            await (
                await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
            ).load({ join: { keys: [{ file: "id", graph: "id" }], unmatchedRows: "add" } });
            for (const [key, name] of [
                ["degree", "Degree"],
                ["closeness", "Closeness"],
                ["betweenness", "Betweenness"],
                ["eigenvector", "Eigenvector"],
            ])
                await s.runs.start(key, {}, { style: style(name) });
            await s.runs.start("louvain", {}, { seed: 1, style: style("Louvain") });
            // filter-to-a-neighborhood: two steps around Ana Ruiz; find-a-path inside it
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "neighborhood", seeds: ["Ana Ruiz"], depth: 2 },
            });
            await s.runs.start(
                "shortest-path",
                { source: "Ana Ruiz", target: "Mayor", direction: "all" },
                { style: { name: "Shortest path" } },
            );
            await bind("node", "node.color", { column: { kind: "node", name: "type" } });
            await bind("edge", "edge.color", { column: { kind: "edge", name: "relation" } });
        }, fileText("actors.csv"));
        // The runs' layers sit above the Everything layer: Louvain's groups color every node and the
        // path its nodes and edges, so the colors by type and relation would be painted over. The
        // reader switches the runs' layers off to read the actor map.
        await hideRunLayers(p, await p.session((s) => s.runs.list().map((r) => r.id)));
    },

    async walk(u) {
        await u.step("20. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown, listing the actor types": async (g) => {
            await legendMatches(g);
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.color" && b.path.includes("type")),
                JSON.stringify(blocks),
            );
            assert.ok(
                blocks.some((b) => b.channel === "edge.color" && b.path.includes("relation")),
                JSON.stringify(blocks),
            );
            const text = await region.innerText();
            for (const value of ["person", "organization"])
                assert.ok(text.includes(value), `the legend lists ${value}`);
        },
        "9 actors (Planning office added) and 10 relationships": async (g) =>
            assert.deepEqual(
                await g.session((s) => [
                    s.data.nodes({ scope: "graph" }).length,
                    s.data.edges({ scope: "graph" }).length,
                    !!s.data.node("Planning office"),
                ]),
                [9, 10, true],
            ),
        "the highest betweenness is the Mayor, then the Chamber": async (g) => {
            const top = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "betweenness");
                return s.results
                    .get(run.id)
                    .ranking("value", 2)
                    .map((e) => e.id);
            });
            assert.deepEqual(top, ["Mayor", "Chamber"]);
        },
        "the five measures finished": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    ["degree", "closeness", "betweenness", "eigenvector", "louvain"].map(
                        (key) => s.runs.list().find((r) => r.algorithm === key)?.status,
                    ),
                ),
                ["succeeded", "succeeded", "succeeded", "succeeded", "succeeded"],
            ),
        "the path from Ana Ruiz to the Mayor goes through the Press": async (g) => {
            const on = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const result = s.results.get(run.id);
                return s.data
                    .nodes()
                    .filter((n) => result.node(n.id)?.onPath === true)
                    .map((n) => n.id)
                    .sort();
            });
            assert.deepEqual(on, ["Ana Ruiz", "Mayor", "Press"]);
        },
        "the filter shows what Ana Ruiz reaches in two steps": async (g) => {
            const { shown, reached } = await g.session(async (s) => ({
                shown: [...s.visibility.nodes].sort(),
                reached: [...(await s.selection.members({ neighborsOf: ["Ana Ruiz"], depth: 2 })).nodes].sort(),
            }));
            assert.deepEqual(shown, reached);
        },
        "every relationship keeps its source URL": async (g) =>
            assert.deepEqual(
                await g.session(
                    (s) =>
                        s.data
                            .edges({ scope: "graph" })
                            .filter((e) => !String(e.source_url ?? "").startsWith("https://")).length,
                ),
                0,
            ),
    },

    pending: [
        {
            step: 3,
            action: "Open both sheets from one xlsx workbook",
            reason: "missing capability: no spreadsheet workbook import",
        },
        {
            step: 6,
            action: "Split pipe-separated tags and match a node whose list contains a value",
            reason: "missing capability: no list-valued columns",
        },
        {
            step: 17,
            action: "Plot influence against alignment on a two-axis grid",
            reason: "missing capability: no quadrant chart",
        },
    ],
    knownBugs: [],
};
