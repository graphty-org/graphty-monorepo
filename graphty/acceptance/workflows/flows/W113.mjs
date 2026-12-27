/**
 * W113 Network Flow Graph Hunting and Reachability Maps: a hunter folds connection logs into one
 * flow per address pair, keeps the repeated connections, finds the scanner's fan-out and the
 * beacon, and keeps TCP only. The connections, folded per pair, and the hosts are a project fixture
 * (fixtures/build-table-projects.mjs); every runnable step is a shared step, prepared through
 * graphty-element. Zeek import, aggregating millions of rows and grouping by subnet are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W113.
 * Corrections to the plan, from the source:
 *  - Degree runs before 'Repeated connections', not after it as the plan lists them: a run covers
 *    only what the cards show, and after that card the scanner's single connections are hidden, so
 *    the plan's own deliverable (the Degree result gives the scanner out-degree 20) needs it first;
 *  - the large-load step needs a second base open in a second page, which the runner does not give
 *    a workflow test, so it is pending (see its reason);
 *  - each filter card is checked by what its own rule holds, since both are on together.
 */
import assert from "node:assert/strict";

// the fixture's addresses: test data, not a host this test reaches
// eslint-disable-next-line sonarjs/no-hardcoded-ip -- test data
const SCANNER = "10.0.0.66";
// eslint-disable-next-line sonarjs/no-hardcoded-ip -- test data
const BEACON = "10.0.0.7";
const REPEATED = { kind: "range", attribute: "data.count", min: 3 };
const TCP = { kind: "categories", attribute: "data.proto", values: ["tcp"] };

/**
 * The edges a rule holds, as "from->to".
 * @param g the readers
 * @param where the rule
 * @returns the names, sorted
 */
const held = (g, where) =>
    g.session(async (s, where) => {
        const r = await s.scope.resolve({ define: { kind: "rule", where, reading: "clipped" } });
        return [...r.edges]
            .map((id) => s.data.edge(id))
            .map((e) => `${e.source}->${e.target}`)
            .sort();
    }, where);

export default {
    id: "W113",
    name: "Network Flow Graph Hunting and Reachability Maps",
    data: "fixtures/w113-conn.graphty.json (w113-conn.csv folded per pair and w113-hosts.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w113-conn.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [25, 22],
            "the fixture is 25 hosts and 22 flows: the scanner's 20, the beacon's and the DNS pair's",
        );
        await p.session(
            async (s, { repeated, tcp, beacon }) => {
                await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
                await s.time.window({ from: "2026-11-03T02:00", to: "2026-11-03T03:00" });
                await s.runs.start(
                    "degree",
                    { direction: "out" },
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
                await s.visibility.addCondition({ effect: "keep", rule: repeated, name: "Repeated connections" });
                await s.visibility.addCondition({ effect: "keep", rule: tcp, name: "TCP only" });
                await s.layout.set("force", { options: { seed: 1 } });
                await s.layout.settle();
                const bind = async (target, channel, column) => {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const proposal = s.styles.proposeEncoding({ column: { kind: target, name: column }, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
                };
                await bind("node", "node.color", "role");
                await bind("edge", "edge.width", "bytes");
                await s.selection.apply({ nodes: [beacon] }, "replace", { cause: "user" });
            },
            { repeated: REPEATED, tcp: TCP, beacon: BEACON },
        );
    },

    // every runnable step is a shared step, and the large-load step is pending: nothing is walked
    async walk() {},

    checks: {
        "the beacon's folded flow counts 5 connections and 4,500 bytes": async (g) => {
            const flow = await g.session((s, beacon) => {
                const e = s.data
                    .edges()
                    .find((x) => String(x.source) === beacon && String(x.target) === "198.51.100.50");
                return { count: e?.count, bytes: e?.bytes };
            }, BEACON);
            assert.deepEqual(flow, { count: 5, bytes: 4500 });
        },
        "the Degree result gives the scanner 10.0.0.66, and no other host, out-degree 20": async (g) => {
            const fan = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const result = s.results.get(run.id);
                // the scanner's single connections are hidden by 'Repeated connections', and the
                // scanner with them: read the whole graph, as the run did
                return s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => result.node(n.id)?.outDegree === 20)
                    .map((n) => String(n.id));
            });
            assert.deepEqual(fan, [SCANNER]);
        },
        "'Repeated connections' holds the beacon and DNS flows, none of the scanner's": async (g) =>
            assert.deepEqual(await held(g, REPEATED), ["10.0.0.7->198.51.100.50", "10.0.0.8->10.0.0.9"]),
        "'TCP only' leaves out the udp DNS pair, and with both cards on the beacon alone shows": async (g) => {
            const tcp = await held(g, TCP);
            assert.ok(!tcp.includes("10.0.0.8->10.0.0.9"), JSON.stringify(tcp));
            const shown = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => `${e.source}->${e.target}`),
            );
            assert.deepEqual(shown, ["10.0.0.7->198.51.100.50"]);
        },
        // Degree's group layers paint the nodes above the Everything layer: read the color the
        // reader's own layers give, which is the role binding's
        "source and destination hosts get different colors": async (g) => {
            const c = await g.session(
                (s, ids) => {
                    const byRun = new Set(
                        s.styles
                            .list()
                            .filter((l) => l.source?.by === "run")
                            .map((l) => l.id),
                    );
                    return ids.map((id) => {
                        const own = s.styles
                            .explain({ node: id })
                            .contributions.filter((x) => !byRun.has(x.layerId) && x.values["node.color"] !== undefined);
                        return JSON.stringify(own.at(-1)?.values["node.color"] ?? null);
                    });
                },
                [BEACON, "198.51.100.50"],
            );
            assert.notEqual(c[0], "null");
            assert.notEqual(c[0], c[1]);
        },
        "10.0.0.7 is selected": async (g) =>
            assert.deepEqual(await g.session((s) => s.selection.nodes.map(String)), [BEACON]),
    },

    pending: [
        {
            step: 1,
            action: "Read Zeek logs natively",
            reason: "missing capability security-format-import: no app or package feature: Zeek reader",
        },
        {
            step: 2,
            action: "Aggregate millions of rows into a graph",
            reason: "missing capability large-source-aggregation: no app or package feature: source aggregation",
        },
        {
            step: 5,
            action: "Watch a large load progress",
            reason: "the runner gives a workflow test one page and one base open, and this step needs a second: staff-50k.graphml opened in a second page while its Reading card's counts rise. A walk may not open a page (the runner's guard), and opening the file in this page would replace the project the checks read. No other test watches those counts rise for this file yet",
        },
        {
            step: 14,
            action: "Group addresses by subnet",
            reason: "shared step collapse-a-group is pending (assistant only): Only the AI Assistant reaches group collapse (graphty-element's collapse); no form or menu does. The node menu's Collapse undoes a server Expand, not a grouping. Prepare it from that shared step once it lands.",
        },
    ],
    knownBugs: [],
};
