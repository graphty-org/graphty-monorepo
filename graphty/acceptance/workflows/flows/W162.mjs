/**
 * W162 Dynamic Brain Connectivity with Multilayer Communities: the within-hemisphere connections of
 * a brain network in three daily windows, the first window in the time window, Louvain on it and
 * nodes colored by its groups. Multilayer modularity, flexibility and allegiance, and the
 * node-by-window heatmap are missing in the app, so the test walks nothing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W162.
 * Corrections to the plan, from the source: the time window never hides anything
 * (graphty-element/src/session/visibility/VisibilityApi.ts), so the window's edges are the shown
 * edges not outside it, and a run never reads the window (owner rule 2026-11-12, same file): the
 * app's Run has no scope of its own, so a reader runs Louvain on window 1 by keeping window 1's
 * edges with a filter card first; "Open a file" reads a CSV edge list as directed until the reader says
 * otherwise, so the prepare sets it undirected.
 */
import assert from "node:assert/strict";

export default {
    id: "W162",
    name: "Dynamic Brain Connectivity with Multilayer Communities",
    data: "fixtures/brain-windows.csv (the 30 within-hemisphere edges of brain-edges.csv in three windows, 90 rows, 12 regions)",

    async prepare(p) {
        await p.openFile("brain-windows.csv");
        await p.session(async (s) => {
            await s.config.set({ data: { directed: false } });
            // declare-a-field-role (time) and move-the-timeline-window: window 1
            await s.time.setField({ edges: { start: "data.window_start" } }, { asDates: true });
            await s.time.window({ from: "2026-01-01", to: "2026-01-01T23:59:59" });
            // add-a-filter-card: keep window 1's edges, so the run reads them alone
            await s.visibility.addCondition({
                effect: "keep",
                name: "Window 1",
                rule: {
                    kind: "range",
                    attribute: "data.window_start",
                    as: "time",
                    min: Date.parse("2026-01-01T00:00:00Z"),
                    max: Date.parse("2026-01-01T23:59:59Z"),
                },
            });
            // run-an-algorithm: Louvain, after the window, with the style the app's Run passes
            const run = await s.runs.start(
                "louvain",
                {},
                {
                    style: {
                        name: "Louvain",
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
            // bind-a-node-style-to-a-column: color by the Louvain group
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const color = s.styles.proposeEncoding({ run: run.runId, field: "group", channel: "node.color" });
            if (!color.ok) throw new Error(`no color by the Louvain group: ${JSON.stringify(color)}`);
            await s.styles.update(own.id, {
                set: Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color")),
                encode: { ...own.encode, "node.color": color.binding },
            });
        });
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "the window holds the 30 edges of window 1": async (g) => {
            const days = await g.session(async (s) => {
                const outside = await s.scope.resolve({
                    define: { kind: "rule", where: { kind: "state", state: "outsideWindow" }, reading: "clipped" },
                });
                return s.data
                    .edges({ scope: "visible" })
                    .filter((e) => !outside.edges.has(e.id))
                    .map((e) => String(e.window_start).slice(0, 10));
            });
            assert.equal(days.length, 30, JSON.stringify(days));
            assert.ok(
                days.every((d) => d === "2026-01-01"),
                JSON.stringify(days),
            );
        },
        "Louvain covers all 12 regions and ran on the window": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const result = s.results.get(run.id);
                return {
                    missing: s.data.nodes().filter((n) => result.node(n.id)?.group === undefined).length,
                    window: run.record.scope.live?.visible?.window ?? null,
                    edges: run.record.scope.edges,
                };
            });
            assert.equal(facts.missing, 0);
            // the window in force is window 1 (the filter card alone now makes the 30 visible edges)
            assert.ok(facts.window !== null, JSON.stringify(facts));
            assert.equal(facts.window.attribute, "data.window_start", JSON.stringify(facts));
            assert.equal(facts.window.from, Date.parse("2026-01-01T00:00:00Z"), JSON.stringify(facts));
            assert.equal(facts.window.to, Date.parse("2026-01-01T23:59:59Z"), JSON.stringify(facts));
            assert.equal(facts.edges, 30, JSON.stringify(facts));
        },
        "regions of one group share a color, and groups differ": async (g) => {
            const by = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const result = s.results.get(run.id);
                const out = {};
                for (const n of s.data.nodes())
                    out[result.node(n.id).group] = (out[result.node(n.id).group] ?? new Set()).add(
                        JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]),
                    );
                return Object.values(out).map((c) => [...c]);
            });
            assert.ok(by.length > 1, JSON.stringify(by));
            for (const colors of by) assert.equal(colors.length, 1, JSON.stringify(by));
            assert.equal(new Set(by.map((c) => c[0])).size, by.length);
        },
    },

    pending: [
        {
            step: 1,
            action: "Maximize multilayer modularity with inter-window coupling omega",
            reason: "missing: capability community-detection; no multilayer modularity",
        },
        {
            step: 2,
            action: "Compute flexibility and module allegiance per node",
            reason: "missing: capability computed-attributes",
        },
        {
            step: 3,
            action: "Show a node-by-window community heatmap or allegiance matrix",
            reason: "pending: missing (shared step show-an-adjacency-matrix): no matrix view",
        },
    ],
    knownBugs: [],
};
