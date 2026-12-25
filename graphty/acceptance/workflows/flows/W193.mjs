/**
 * W193 Spans and Layers and Scenario Modeling on the Reporting Hierarchy: an organization's reporting
 * lines (who reports to whom) with the staff list, drawn as a tree from the director, with each
 * manager's span (out-degree), each position's layer (Steps away from the director), color by span
 * and a card for managers whose span is off the target. All of it is prepared through
 * graphty-element; the walk shows the legend. Scenario copies with reparenting and their comparison
 * are missing in the app.
 *
 * Differences from the plan, found in the source: "Open a file" on org-positions.csv adds p13, named
 * only as a report of p09, at once and raises no unknown-end issue, so the plan's add-nodes fix has
 * nothing to fix; the staff list is joined onto the nodes by id.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W193.
 */
import assert from "node:assert/strict";

import { toggleLegend } from "../steps.mjs";
import { fileText } from "../prepare-data.mjs";

const LEADERS = ["p01", "p04", "p06", "p09"];
const OTHERS = ["p02", "p03", "p05", "p07", "p08", "p10", "p11", "p13"];

/**
 * Whether the drawing puts each group of nodes on its own row: some axis on which every node of a
 * group shares one coordinate, the groups in order along it.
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
            const sign = Math.sign(levels[1] - levels[0]);
            return flat && sign !== 0 && levels.every((v, i) => i === 0 || Math.sign(v - levels[i - 1]) === sign);
        }) ?? null
    );
}

export default {
    id: "W193",
    name: "Spans and Layers and Scenario Modeling on the Reporting Hierarchy",
    data: "fixtures/org-positions.csv (12 reporting lines) with fixtures/staff.csv joined onto its nodes",

    async prepare(p) {
        await p.openFile("org-positions.csv");
        await p.session(async (s, staff) => {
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
            await s.config.set({ data: { directed: true } });
            const file = new File([staff], "staff.csv", { type: "text/csv" });
            await (
                await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
            ).load({
                // node-values, as the join screen passes it: with id and manager both naming people,
                // graphty-element's own guess for the staff list is a table of edges
                join: { shape: "node-values", keys: [{ file: "id", graph: "id" }], unmatchedRows: "add" },
            });
            await s.layout.set("hierarchical", { options: { start: "p12" } });
            await s.layout.settle();
            const degree = await s.runs.start("degree", { direction: "out" }, { style: style("Degree") });
            await s.runs.start("bfs", { source: "p12" }, { style: style("Steps away") });
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({ run: degree.runId, field: "value", channel: "node.color" });
            if (!proposal.ok) throw new Error(`no color by span: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            // color by span shows only with the runs' own color layers, above the Everything layer,
            // turned off (W316 does the same)
            for (const layer of s.styles.list())
                if (layer.source?.by === "run" && layer.enabled !== false)
                    await s.styles.update(layer.id, { enabled: false });
            await s.visibility.addCondition({
                name: "Off span target",
                effect: "keep",
                rule: { kind: "range", attribute: s.results.path(degree.runId), min: 1, max: 2 },
            });
        }, fileText("staff.csv"));
    },

    async walk(u) {
        await u.step("10. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown with node color by span": async (g) => {
            // color by span is a ramp, which the card draws as a bar under its "Color: <row>" title
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            assert.ok(
                await region
                    .getByRole("group", { name: /^Color: / })
                    .first()
                    .isVisible(),
                await region.innerText(),
            );
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({
                    channel: b.channel,
                    path: JSON.stringify(b.field?.path ?? null),
                    facts: b.facts.map((f) => f.code),
                })),
            );
            assert.ok(
                blocks.some(
                    (b) =>
                        b.channel === "node.color" &&
                        b.path.includes("degree") &&
                        !b.facts.includes("legend.painted-over"),
                ),
                JSON.stringify(blocks),
            );
        },
        "direct reports: p12 4, p09 3, p01 and p06 2, p04 1, everyone else 0": async (g) => {
            const spans = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const result = s.results.get(run.id);
                // the Off span target card shows only three nodes: read every node
                return Object.fromEntries(
                    s.data.nodes({ scope: "graph" }).map((n) => [n.id, result.node(n.id)?.value]),
                );
            });
            assert.deepEqual(spans, {
                p12: 4,
                p01: 2,
                p04: 1,
                p06: 2,
                p09: 3,
                p02: 0,
                p03: 0,
                p05: 0,
                p07: 0,
                p08: 0,
                p10: 0,
                p11: 0,
                p13: 0,
            });
        },
        "Steps away from p12: the four leaders on layer 1, the eight others (p13 too) on layer 2": async (g) => {
            const levels = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "bfs");
                const result = s.results.get(run.id);
                return Object.fromEntries(
                    s.data.nodes({ scope: "graph" }).map((n) => [n.id, result.node(n.id)?.level]),
                );
            });
            assert.equal(levels.p12, 0);
            for (const id of LEADERS) assert.equal(levels[id], 1, id);
            for (const id of OTHERS) assert.equal(levels[id], 2, id);
        },
        "the Off span target card keeps exactly p01, p04 and p06": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.visibility.nodes].sort()), ["p01", "p04", "p06"]),
        "the Tree layout from p12 puts each position on the row of its layer": async (g) => {
            // the layout lays out what the filters show, and the Off span target card hides p12, the
            // tree's start: read the tree with that card off, as it was drawn before the card
            const positions = await g.session(async (s) => {
                const card = s.visibility.conditions.find((c) => c.name === "Off span target");
                await s.visibility.updateCondition(card.id, { on: false });
                await s.layout.settle();
                const at = Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)]));
                await s.visibility.updateCondition(card.id, { on: true });
                await s.layout.settle();
                return at;
            });
            assert.ok(rowAxis(positions, [["p12"], LEADERS, OTHERS]), `rows by layer: ${JSON.stringify(positions)}`);
        },
    },

    pending: [
        {
            step: 12,
            action: "Copy the baseline into a scenario and move positions to new parents",
            reason: "missing capability: no scenario copies",
        },
        {
            step: 13,
            action: "Compare a scenario with the baseline",
            reason: "missing capability: no scenario comparison",
        },
    ],
    knownBugs: [],
};
