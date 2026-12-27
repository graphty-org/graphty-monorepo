/**
 * W111 SOC Alert Triage with an EDR Process Tree: an analyst draws an alert's process tree, reads
 * each process's command line, colors by severity, traces the alert's lineage from the root, fades
 * what is off it and steps through the seconds around the alert. The processes and the tree are a
 * project fixture (fixtures/build-table-projects.mjs); every step is a shared step, prepared
 * through graphty-element.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W111.
 * Corrections to the plan, from the source: the time window never hides anything
 * (graphty-element/src/session/visibility/VisibilityApi.ts), so the window check reads each event's
 * span (session.time.spanOf) against the window in force; a check never changes the prepared state.
 * The Tree is laid out as the app's Tree form passes it, with the default align "vertical"; the
 * plan reads it top-down, so each parent is checked to be drawn above its child on the screen
 * (graphty-element's nodeScreenPosition, where a smaller y is higher). graphty-element's Tree
 * draws its layers as columns by default and grows upward with align "horizontal", so no option
 * draws it top-down: that check is marked with the known bug.
 */
import assert from "node:assert/strict";

/**
 * Where nodes are drawn on the screen, by id: a smaller y is higher on the screen.
 * @param g the readers
 * @param ids the node ids
 * @returns each node's screen y
 */
const screenY = (g, ids) =>
    g.element((e, ids) => Object.fromEntries(ids.map((id) => [id, e.nodeScreenPosition(id)?.y])), ids);

const LINEAGE = ["p7", "p1", "p2", "p3", "p4", "p5"];

export default {
    id: "W111",
    name: "SOC Alert Triage with an EDR Process Tree",
    data: "fixtures/w111-tree.graphty.json (w111-tree.csv and w111-processes.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w111-tree.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [7, 6],
            "the fixture is 7 processes and 6 parent-child events",
        );
        await p.session(async (s) => {
            await s.selection.apply({ nodes: ["p7"] }, "replace", { cause: "user" });
            await s.layout.set("hierarchical", { options: { start: "p7", align: "vertical" } });
            await s.layout.settle();
            await s.selection.apply({ nodes: ["p5"] }, "replace", { cause: "user" });
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const encode = { ...own.encode };
            for (const [channel, column] of [
                ["node.tooltip", "cmdline"],
                ["node.color", "severity"],
            ]) {
                const proposal = s.styles.proposeEncoding({ column: { kind: "node", name: column }, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                encode[channel] = proposal.binding;
            }
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => !(c in encode)));
            await s.styles.update(own.id, { set, encode });
            const lineage = await s.runs.start(
                "shortest-path",
                { source: "p7", target: "p5", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await s.styles.add({
                name: "Off the lineage",
                target: "node",
                selector: { match: "expression", where: `!(${s.results.path(lineage.runId, "onPath")} == \`true\`)` },
                set: { "node.opacity": 0.2 },
            });
            await s.selection.apply({ neighborsOf: ["p4"], depth: 1 }, "replace", { cause: "user" });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "categories", attribute: "data.category", values: ["process"] },
                name: "Process events",
            });
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
            await s.time.window({ from: "2026-11-01T08:59:00", to: "2026-11-01T09:00:10" });
        });
    },

    // every step of this workflow is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "the Tree draws each parent above its child, p7 to p5": async (g) => {
            const y = await screenY(g, LINEAGE);
            for (let i = 1; i < LINEAGE.length; i++)
                assert.ok(
                    y[LINEAGE[i - 1]] < y[LINEAGE[i]],
                    `${LINEAGE[i - 1]} above ${LINEAGE[i]}: ${JSON.stringify(y)}`,
                );
        },
        "the lineage run gives p7, p1, p2, p3, p4, p5": async (g) => {
            const path = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const r = s.results.get(run.id);
                return s.data
                    .nodes()
                    .filter((n) => r.node(n.id)?.onPath)
                    .sort((a, b) => r.node(a.id).order - r.node(b.id).order)
                    .map((n) => String(n.id));
            });
            assert.deepEqual(path, LINEAGE);
        },
        "'Off the lineage' paints p6 only": async (g) => {
            const held = await g.session(async (s) => {
                const layer = s.styles.list().find((l) => l.name === "Off the lineage");
                const r = await s.scope.resolve({ where: layer.selector.where });
                return [...r.nodes].map(String);
            });
            assert.deepEqual(held, ["p6"]);
        },
        // p2, p4 and p5 are all on the lineage, whose run layer paints them one highlight color
        // above the Everything layer: read the color the reader's own layers give, the severity binding's
        "the high-severity p4 and p5 share a color that the low-severity p2 does not": async (g) => {
            const c = await g.session((s) => {
                const byRun = new Set(
                    s.styles
                        .list()
                        .filter((l) => l.source?.by === "run")
                        .map((l) => l.id),
                );
                return ["p4", "p5", "p2"].map((id) => {
                    const own = s.styles
                        .explain({ node: id })
                        .contributions.filter((x) => !byRun.has(x.layerId) && x.values["node.color"] !== undefined);
                    return JSON.stringify(own.at(-1)?.values["node.color"] ?? null);
                });
            });
            assert.notEqual(c[0], "null");
            assert.equal(c[0], c[1]);
            assert.notEqual(c[0], c[2]);
        },
        // the window's "outsideWindow" state holds only what every filter keeps but the window
        // does not (graphty-element's VisibilityApi), and 'Process events' already hides the
        // network event p4->p6, so the window is read against each event's own span instead
        "the window ending 09:00:10 leaves out p4->p6 (09:00:12) and holds p4->p5 (09:00:09)": async (g) => {
            const facts = await g.session(async (s) => {
                const outside = await s.scope.resolve({
                    define: { kind: "rule", where: { kind: "state", state: "outsideWindow" }, reading: "clipped" },
                });
                const at = (x) => (typeof x === "number" ? x : s.time.parse(x));
                const span = (a, b) => {
                    const e = s.data
                        .edges({ scope: "graph" })
                        .find((x) => String(x.source) === a && String(x.target) === b);
                    return s.time.spanOf({ edges: [e.id] });
                };
                const w = s.time.current;
                return {
                    // every process event, 08:59:00 to 09:00:09, is inside the window
                    outside: [...outside.edges].map((id) => s.data.edge(id)).map((e) => `${e.source}->${e.target}`),
                    window: w && { from: at(w.from), to: at(w.to) },
                    p45: span("p4", "p5"),
                    p46: span("p4", "p6"),
                };
            });
            const { outside, window: w, p45, p46 } = facts;
            assert.deepEqual(outside, [], JSON.stringify(facts));
            assert.ok(w && p45 && p46, JSON.stringify(facts));
            assert.ok(p45.from >= w.from && p45.from < w.to, JSON.stringify(facts));
            assert.ok(p46.from >= w.to, JSON.stringify(facts));
        },
        // p4's neighbors are p3, p5 and p6, but the 'Process events' card, added after the selection,
        // hides the network process p6, and while the app's Shown nodes only (graphty-element's
        // workingGraph) is on a filter drops what it hides from the selection
        // (graphty-element/src/session/GraphSession.ts, dropsHiddenSelection)
        "the selection is p4 and its shown neighbors p3 and p5, and the hidden p6 left it": async (g) =>
            assert.deepEqual(
                await g.session((s) => ({
                    selected: s.selection.nodes.map(String).sort(),
                    p6Shown: s.visibility.isVisible("p6"),
                })),
                { selected: ["p3", "p4", "p5"], p6Shown: false },
            ),
    },

    pending: [],
    knownBugs: [{ check: "the Tree draws each parent above its child, p7 to p5", bug: 11402 }],
};
