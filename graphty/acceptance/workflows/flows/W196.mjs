/**
 * W196 Theory of Change by Backwards Mapping: a theory of change (interventions, outcomes and a
 * goal joined by causal and assumption arrows) checked for a pathway to the goal and for an outcome
 * with no path to it. The node table, the tree layout, the rationale note, the colors and patterns,
 * the "No path to goal" layer, the pathway and the One pathway card are prepared through
 * graphty-element; the walk shows the legend. Drawing on the canvas, the accountability ceiling and
 * structured indicators are missing in the app.
 *
 * Differences from the plan, found in the source:
 *  - Pasting is a way in, not state: the arrows are opened with "Open a file" and the node table is
 *    joined onto them by id, adding Networking (which has no arrow) as a node.
 *  - "No directed path to Wellbeing" is graphty-element's "Upstream of" rule (hops, direction in, from
 *    Wellbeing) taken out of every node, as a union step; "nodes on the Shortest path route" is a text
 *    rule on the run's onPath value.
 *  - The Shortest path run's highlight layers are turned off after it ran: they paint over the kind
 *    colors on every node the One pathway card keeps.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W196.
 */
import assert from "node:assert/strict";

import { toggleLegend } from "../steps.mjs";
import { fileText, legendMatches } from "../prepare-data.mjs";

/**
 * Whether the drawing puts each group of nodes on its own row: some axis on which every node of a
 * group shares one coordinate, the groups in order along it, one even step apart (the Tree spaces its
 * rows evenly).
 * @param positions node id to { x, y, z }
 * @param rows the groups, nearest the start first
 * @returns the axis, or null
 */
function rowAxis(positions, rows) {
    return (
        ["x", "y", "z"].find((axis) => {
            const at = rows.map((row) => row.map((id) => positions[id][axis]));
            const flat = at.every((values) => values.every((v) => Math.abs(v - values[0]) < 1e-3));
            const levels = at.map((values) => values[0]);
            const step = levels[1] - levels[0];
            const even = levels.every((v, i) => i === 0 || Math.abs(v - levels[i - 1] - step) < 1e-3 * Math.abs(step));
            return flat && step !== 0 && even;
        }) ?? null
    );
}

export default {
    id: "W196",
    name: "Theory of Change by Backwards Mapping",
    data: "fixtures/toc-links.csv (9 arrows) with fixtures/toc-nodes.csv (10 outcomes and interventions) joined onto its nodes",

    async prepare(p) {
        await p.openFile("toc-links.csv");
        await p.session(async (s, nodes) => {
            const bind = async (target, channel, spec) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const proposal = s.styles.proposeEncoding({ ...spec, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            };
            await s.config.set({ data: { directed: true } });
            const file = new File([nodes], "toc-nodes.csv", { type: "text/csv" });
            await (
                await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
            ).load({
                join: {
                    // node-values, as the join screen passes it (graphty-element's own guess may read
                    // the table another way, W187 saw it read as edges)
                    shape: "node-values",
                    keys: [{ file: "id", graph: "id" }],
                    columns: ["kind", "level"],
                    unmatchedRows: "add",
                },
            });
            // the Tree from Training over the whole map, Networking (no arrow) unreached: graphty-element
            // refuses a graph with a node its start does not reach (issue 11482), so the refusal is
            // kept for a check instead of ending the prepare
            globalThis.treeErrors = [];
            try {
                await s.layout.set("hierarchical", { options: { start: "Training" } });
                await s.layout.settle();
            } catch (error) {
                globalThis.treeErrors.push(String(error?.message ?? error));
            }
            const edge = s.data.edges().find((e) => e.source === "Skills" && e.target === "Job offers");
            s.notes.add({
                text: "Assumes employers recruit from the program",
                tags: ["rationale"],
                targets: [{ edge: edge.id }],
            });
            await bind("node", "node.color", { column: { kind: "node", name: "kind" } });
            await bind("edge", "edge.style", { column: { kind: "edge", name: "link" } });
            await s.styles.add({
                name: "No path to goal",
                target: "node",
                selector: {
                    match: "rule",
                    // a hops leaf is valid only as a step of a union: every node, except those upstream
                    // of Wellbeing (Wellbeing itself is hop 0 of it)
                    where: {
                        kind: "union",
                        side: "nodes",
                        within: "graph",
                        branches: [
                            {
                                start: "all",
                                steps: [
                                    {
                                        op: "except",
                                        rule: { kind: "hops", direction: "in", of: { nodes: ["Wellbeing"] } },
                                    },
                                ],
                            },
                        ],
                    },
                },
                set: { "node.color": "#FF0000" },
            });
            const path = await s.runs.start(
                "shortest-path",
                { source: "Training", target: "Wellbeing", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            // the kind colors the deliverable asks for: the route's highlight layers, above the
            // Everything layer, paint over every node the One pathway card keeps, so they are turned
            // off (W187 does the same); the run's result, which the card reads, stays
            for (const layer of s.styles.list())
                if (layer.source?.by === "run" && layer.enabled !== false)
                    await s.styles.update(layer.id, { enabled: false });
            await s.visibility.addCondition({
                name: "One pathway",
                effect: "keep",
                rule: { kind: "text", reads: s.results.path(path.runId, "onPath"), mode: "exact", text: "true" },
            });
        }, fileText("toc-nodes.csv"));
    },

    async walk(u) {
        await u.step("14. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown, listing the kinds": async (g) => {
            await legendMatches(g);
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.color" && b.path.includes("kind")),
                JSON.stringify(blocks),
            );
            const text = await region.innerText();
            for (const value of ["intervention", "outcome", "goal"])
                assert.ok(text.includes(value), `the legend lists ${value}`);
        },
        "the pathway is Training - Skills - Job offers - Employment - Income - Wellbeing, and only it is shown": async (
            g,
        ) => {
            const shown = await g.session((s) => [...s.visibility.nodes].sort());
            assert.deepEqual(shown, ["Employment", "Income", "Job offers", "Skills", "Training", "Wellbeing"]);
        },
        "the No path to goal layer holds Networking alone, hidden by the One pathway card": async (g) => {
            const counts = await g.session((s) => {
                const layer = s.styles.list().find((l) => l.name === "No path to goal");
                return [s.styles.counts(layer.id, { scope: "graph" }).matched, s.styles.counts(layer.id).matched];
            });
            assert.deepEqual(counts, [1, 0]);
        },
        "three kinds, three colors": async (g) => {
            const byKind = await g.session((s) => {
                const out = {};
                // Networking is painted red by the No path to goal layer, checked on its own above
                for (const n of s.data.nodes({ scope: "graph" }).filter((x) => x.id !== "Networking")) {
                    out[n.kind] ??= new Set();
                    out[n.kind].add(JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            assert.deepEqual(Object.keys(byKind).sort(), ["goal", "intervention", "outcome"]);
            assert.equal(new Set(Object.values(byKind).flat()).size, 3, JSON.stringify(byKind));
        },
        "the two assumption arrows have a different pattern from the causal ones": async (g) => {
            const byLink = await g.session((s) => {
                const out = {};
                for (const e of s.data.edges({ scope: "graph" })) {
                    out[e.link] ??= new Set();
                    out[e.link].add(JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.style"]));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            assert.equal(byLink.causal.length, 1);
            assert.equal(byLink.assumption.length, 1);
            assert.notEqual(byLink.causal[0], byLink.assumption[0]);
        },
        "the rationale note is on the Skills -> Job offers arrow": async (g) => {
            // the note is listed under that edge's session id: a note saves an edge by its ends, and
            // on a graph whose pairs were latched unordered (the file opened before it was declared
            // directed) the saved ends are in id order, so they are not read back as from and to
            const notes = await g.session((s) => {
                const edge = s.data
                    .edges({ scope: "graph" })
                    .find((e) => e.source === "Skills" && e.target === "Job offers");
                const brief = (n) => ({ text: n.text, tags: n.tags });
                return {
                    all: s.notes.list().length,
                    on: s.notes.list({ target: { edge: edge.id } }).map((n) => brief(n)),
                };
            });
            assert.deepEqual(notes, {
                all: 1,
                on: [{ text: "Assumes employers recruit from the program", tags: ["rationale"] }],
            });
        },
        "the Tree layout from Training takes the whole map with no error (Networking left unreached)": async (g) =>
            assert.deepEqual(await g.session(() => globalThis.treeErrors), []),
        "the Tree layout puts each shown node of the pathway on the row of its hop distance from Training": async (
            g,
        ) => {
            // Shown nodes only (on by default) lays the pathway the One pathway card shows out again, so
            // the drawing holds the six shown nodes; the hidden ones keep an earlier layout's places
            const rows = [["Training"], ["Skills"], ["Job offers"], ["Employment"], ["Income"], ["Wellbeing"]];
            const positions = await g.session(
                (s, ids) => Object.fromEntries(ids.map((id) => [id, s.positions.get(id)])),
                rows.flat(),
            );
            assert.equal(await g.session((s) => s.layout.id), "hierarchical");
            assert.ok(rowAxis(positions, rows), `rows by hop distance: ${JSON.stringify(positions)}`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Add outcomes on an empty canvas by clicking and connect them by dragging",
            reason: "missing capability: no drawing of nodes and edges by hand on the canvas",
        },
        {
            step: 5,
            action: "Draw the accountability ceiling as a dashed line across the diagram",
            reason: "missing capability: no annotation line across the drawing",
        },
        {
            step: 7,
            action: "Give each outcome below the ceiling a structured indicator (who, how many, how much, by when)",
            reason: "missing capability: no structured indicator records",
        },
    ],
    knownBugs: [
        {
            check: "the Tree layout from Training takes the whole map with no error (Networking left unreached)",
            bug: 11482,
        },
        {
            check: "the Tree layout puts each shown node of the pathway on the row of its hop distance from Training",
            bug: 11482,
        },
    ],
};
