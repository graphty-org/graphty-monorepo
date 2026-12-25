/**
 * W178 Temporal Change and Brokerage Across Historical Periods: ties with start and end years, the
 * first period (1600-1650) in the time window, Betweenness on it, a simulated removal of the two
 * brokers H03 and H07, and uncertain ties dashed. Recomputing after each ordered removal and a
 * filmstrip of periods are missing in the app, so the test walks nothing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W178.
 * Corrections to the plan, from the source: the time window never hides anything
 * (graphty-element/src/session/visibility/VisibilityApi.ts), so the period's ties are the shown
 * edges not outside the window; "Open a file" reads a CSV edge list as directed until the reader
 * says otherwise, so the prepare sets it undirected.
 */
import assert from "node:assert/strict";

const FIRST = ["H01-H02", "H02-H03", "H03-H04", "H03-H05", "H05-H06", "H06-H07", "H06-H09", "H07-H08"];

export default {
    id: "W178",
    name: "Temporal Change and Brokerage Across Historical Periods",
    data: "fixtures/ties-periods.csv (16 ties with start and end years over H01-H10, 3 uncertain)",

    async prepare(p) {
        await p.openFile("ties-periods.csv");
        await p.session(async (s) => {
            await s.config.set({ data: { directed: false } });
            // declare-a-field-role (time, start and end years) and move-the-timeline-window: the first period
            await s.time.setField({ edges: { start: "data.start", end: "data.end", unit: "year" } }, { asDates: true });
            await s.time.window({ from: "1600-01-01", to: "1650-01-01" });
            // run-an-algorithm: Betweenness, after the window, with the style the app's Run passes
            await s.runs.start(
                "betweenness",
                {},
                {
                    style: {
                        name: "Betweenness",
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
            // select-nodes-on-the-canvas, then simulate-removing-nodes
            await s.selection.apply({ nodes: ["H03", "H07"] }, "replace", { cause: "user" });
            await s.runs.start("removal-impact", { nodes: ["H03", "H07"] });
            // add-a-style-layer-with-a-condition: uncertain ties dashed
            await s.styles.add({
                name: "Uncertain",
                target: "edge",
                selector: {
                    match: "rule",
                    where: { kind: "categories", attribute: "data.uncertain", values: ["yes"] },
                },
                set: { "edge.style": "dash" },
            });
        });
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "the shown ties in the window are exactly the 8 first-period ones": async (g) => {
            const shown = await g.session(async (s) => {
                const outside = await s.scope.resolve({
                    define: { kind: "rule", where: { kind: "state", state: "outsideWindow" }, reading: "clipped" },
                });
                return s.data
                    .edges({ scope: "visible" })
                    .filter((e) => !outside.edges.has(e.id))
                    .map((e) => [String(e.source), String(e.target)].sort().join("-"))
                    .sort();
            });
            assert.deepEqual(shown, FIRST);
        },
        "Betweenness ran on the window": async (g) => {
            const scope = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "betweenness");
                return {
                    status: run.status,
                    edges: run.record.scope.edges,
                    window: run.record.scope.live?.visible?.window ?? null,
                };
            });
            assert.equal(scope.status, "succeeded");
            assert.ok(scope.window !== null, JSON.stringify(scope));
            assert.equal(scope.edges, 8, JSON.stringify(scope));
        },
        "removing H03 and H07 cuts H01, H02, H04 and H08 off": async (g) => {
            const impact = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
                const result = s.results.get(run.id);
                return {
                    cutOff: s.data
                        .nodes()
                        .filter((n) => result.node(n.id)?.in === true)
                        .map((n) => String(n.id))
                        .sort(),
                    before: result.graph.componentsBefore,
                    after: result.graph.componentsAfter,
                };
            });
            assert.deepEqual(impact.cutOff, ["H01", "H02", "H04", "H08"]);
            // H10 has no tie in the window: when it stays shown it adds one piece to both counts
            const extra = impact.before - 1;
            assert.ok(extra === 0 || extra === 1, JSON.stringify(impact));
            assert.equal(impact.after, 4 + extra, JSON.stringify(impact));
        },
        "exactly the uncertain ties H03-H04, H06-H07 and H03-H08 are dashed": async (g) => {
            const rows = await g.session((s) =>
                s.data.edges().map((e) => ({
                    pair: [String(e.source), String(e.target)].sort().join("-"),
                    style: s.styles.explain({ edge: e.id }).merged["edge.style"] ?? "solid",
                })),
            );
            assert.deepEqual(
                rows
                    .filter((r) => r.style === "dash")
                    .map((r) => r.pair)
                    .sort(),
                ["H03-H04", "H03-H08", "H06-H07"],
            );
            assert.ok(
                rows.every((r) => r.style === "dash" || r.style === "solid"),
                JSON.stringify(rows),
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Recompute betweenness after each ordered removal",
            reason: "pending: missing (shared step run-a-removal-sweep)",
        },
        {
            step: 2,
            action: "Filmstrip of periods",
            reason: "pending: missing (shared step compare-networks-side-by-side)",
        },
    ],
    // A run over the visible graph reads the whole visible graph, not the edges inside the time
    // window (graphty-element issue #11098), so Betweenness and the removal impact count all 16 ties.
    knownBugs: [
        { check: "Betweenness ran on the window", bug: 11098 },
        { check: "removing H03 and H07 cuts H01, H02, H04 and H08 off", bug: 11098 },
    ],
};
