/**
 * W313 Journal Figure and Network Deposit: the figure's state for a volunteers network. Prepared: a
 * "Largest component" card, Connected components and Leiden, a seeded ForceAtlas2 layout, nodes
 * colored by Leiden group, edges widthed by shifts, and a note on the volunteer with the most hours.
 * The walk shows the legend and switches 'Hide overlapping labels' on in Graph settings; the checks
 * read the figure's state, the methods record of each run and the saved project. A matrix view is
 * missing in the app.
 *
 * Correction to the plan, from the source: the label settings are app state the app keeps in its
 * store and restores from sessionStorage in its own shape (graphty/src/workspace/state/store.ts), so
 * they cannot be seeded before the page loads; the walk switches the setting, as common.json's
 * set-graph-display-options allows.
 *
 * Data: design/ui/studio/tool/files/volunteers-shifts.graphml (24 nodes, 63 edges; node name, hours,
 * role; edge shifts).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-11.json, W313.
 */
import assert from "node:assert/strict";

import { legendNames, noteOn, runFor, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle } from "../prepare-data.mjs";

// the volunteer with the most hours, read in the prepare
let hub = null;

export default {
    id: "W313",
    name: "Journal Figure and Network Deposit",
    data: "design/ui/studio/tool/files/volunteers-shifts.graphml (24 nodes, 63 edges)",

    async prepare(p) {
        await p.openFile("volunteers-shifts.graphml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [24, 63]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Largest component",
                rule: { kind: "member", of: "largest-component" },
            });
        });
        await runFor(p, "components", "Connected components");
        const leiden = await runFor(p, "leiden", "Leiden");
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await bindStyle(p, "node.color", { run: leiden });
        await bindStyle(p, "edge.width", "shifts");
        hub = await p.session((s) => String([...s.data.nodes()].sort((a, b) => b.hours - a.hours)[0].id));
        await noteOn(p, "Coordinator hub", hub);
    },

    async walk(u) {
        await u.step("10. Show the legend", () => showLegend(u));
        await u.step("Graph settings: Hide overlapping labels on (the prepared display option)", async () => {
            await u.click("Graph settings");
            const hide = u.page.getByRole("switch", { name: "Hide overlapping labels" });
            if (!(await hide.isChecked())) await hide.click();
            await u.key("Escape");
        });
    },

    checks: {
        "the legend shows the Leiden groups and the shifts width, as graphty-element's legend lists them": async (
            g,
        ) => {
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({
                    channel: b.channel,
                    path: JSON.stringify(b.field?.path ?? null),
                    names: b.swatches.map((w) => String(w.name ?? w.value)),
                })),
            );
            const color = blocks.find((b) => b.channel === "node.color");
            assert.ok(color && color.names.length >= 2, JSON.stringify(blocks));
            assert.ok(
                blocks.some((b) => b.channel === "edge.width" && b.path.includes("shifts")),
                JSON.stringify(blocks),
            );
            await legendNames(g, [...color.names, "shifts"]);
        },
        "labels.declutter is on in the element's labels config": async (g) =>
            assert.equal(await g.element((e) => e.layoutBehavior?.labels?.declutter), true),
        "node colors follow the Leiden groups": async (g) => {
            const pairs = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "leiden");
                const path = s.results.path(run.id);
                return s.data
                    .nodes()
                    .map((n) => [
                        s.styles.valueAt({ node: n.id }, path),
                        s.styles.explain({ node: n.id }).merged["node.color"]?.hex,
                    ]);
            });
            const byGroup = new Map();
            for (const [group, color] of pairs) {
                if (group === undefined || group === null) continue;
                if (byGroup.has(group)) assert.equal(color, byGroup.get(group), `group ${group}`);
                byGroup.set(group, color);
            }
            assert.equal(new Set(byGroup.values()).size, byGroup.size, "each group has its own color");
        },
        "the widest edge has the most shifts": async (g) => {
            const rows = await g.session((s) =>
                s.data.edges().map((e) => [e.shifts, s.styles.explain({ edge: e.id }).merged["edge.width"]]),
            );
            const most = Math.max(...rows.map((r) => r[0]));
            const widest = Math.max(...rows.map((r) => r[1]));
            assert.ok(
                rows.filter((r) => r[1] === widest).every((r) => r[0] === most),
                JSON.stringify(rows),
            );
        },
        "the note is on the volunteer with the most hours": async (g) =>
            assert.ok(
                await g.session(
                    (s, id) =>
                        s.notes
                            .list()
                            .some((n) => n.text === "Coordinator hub" && JSON.stringify(n.targets).includes(`"${id}"`)),
                    hub,
                ),
            ),
        "each run's record names its algorithm and params (the methods paragraph)": async (g) => {
            const records = await g.session((s) =>
                s.runs.list().map((r) => ({ algorithm: r.record?.algorithm, params: r.record?.params !== undefined })),
            );
            for (const key of ["components", "leiden"])
                assert.ok(
                    records.some((r) => r.algorithm === key && r.params),
                    JSON.stringify(records),
                );
        },
        "the visible graph is the largest component": async (g) => {
            const { shown, largest } = await g.session((s) => ({
                shown: s.visibility.nodes.size,
                largest: s.data.statistics({ scope: "all" }).components.largestSize,
            }));
            assert.equal(shown, largest);
        },
        "the saved project holds the note, the card and both bindings": async (g) => {
            const { text, leidenPath } = await g.session(async (s) => {
                const run = s.runs.list().find((r) => r.algorithm === "leiden");
                return { text: (await s.project.save({ format: 1 })).text, leidenPath: s.results.path(run.id) };
            });
            for (const words of ["Coordinator hub", "Largest component"]) assert.ok(text.includes(words), words);
            const layers = JSON.parse(text).members.find((m) => m.kind === "graphty-style").layers;
            const everything = (target) => layers.find((l) => l.name === "Everything" && l.target === target);
            assert.deepEqual(
                everything("node").encode?.["node.color"]?.by,
                leidenPath,
                "node color by the Leiden result",
            );
            assert.match(JSON.stringify(everything("edge").encode?.["edge.width"] ?? null), /shifts/);
        },
    },

    pending: [
        {
            step: 13,
            action: "Matrix view panel for the figure",
            reason: "matrix-view (missing): no matrix view in the app",
        },
    ],
    knownBugs: [],
};
