/**
 * W105 Cryptocurrency Tracing from a Seed Address to a Cash-Out Exchange: an investigator starts
 * from one seed address, loads its transfers from a ledger server, follows the mixer onward,
 * labels the known exchanges and services, folds the transfers per pair, merges a wallet's change
 * address, keeps the material hops, stops the trace at services, finds the shortest and every
 * route to the exchange and lays them out left to right, then loads a capped batch of dust outputs
 * and refreshes the first query. The base open is a one-node seed file (fixtures/w105-seed.graphml);
 * the ledger server is the stand-in Neo4j server (fixtures/mock-neo4j.mjs, page.route in the
 * prepare); everything else is prepared through graphty-element. The time-ordered path, the
 * transaction-as-node view, collapsing a mixer, allocation-rule and value-flow tracing and an audit
 * log are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W105.
 * Corrections to the plan, from the source:
 *  - the stand-in server answers the Neo4j Query API that graphty-element's neo4j source speaks, at
 *    http://ledger.test, and one hop per expansion request, so the depth-5 expansion of mix1 is made
 *    as one-hop expansions out from mix1 and each address it reached in turn;
 *  - h2b is not downstream of mix1 (it only sends to ex1), so it enters the graph through the folded
 *    transfers table, whose unknown ends are added, and is merged into h2 from there;
 *  - the labels name the addresses already in the graph by id, so they are joined on as node values;
 *  - the fold also keeps each pair's earliest time, so the 'Material hops' time range reads it.
 * The Tree's align names how its layers stand (layout/src/indexed/multipartite.ts): "vertical" layers
 * are columns, laid left to right from the start node, so the plan's left-to-right Tree is
 * align "vertical" (its "horizontal" stacks the layers as rows).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { serveNeo4j } from "../fixtures/mock-neo4j.mjs";

const ENDPOINT = "http://ledger.test";
const QUERY_SEED = "MATCH p = (s {name: 'seed1'})-[t*1..2]->() WHERE all(r IN t WHERE r.amount >= 0.01) RETURN p";
const QUERY_DUST = "MATCH p = (h {name: 'h1'})-[t]->(d:Dust) RETURN p";
const PATH = ["seed1", "h1", "mix1", "mix2", "h2", "ex1"];

/**
 * The ledger server's graph, with or without the transfer the second answer to the seed query adds.
 * @param later whether seed1->h4 has happened
 * @returns the server graph
 */
function ledger(later) {
    const kinds = {
        seed1: "seed",
        h1: "hop",
        h2: "hop",
        h2b: "hop",
        h3: "hop",
        h4: "hop",
        x1: "hop",
        x2: "hop",
        ex1: "exchange",
        ex2: "exchange",
        svc1: "service",
        mix1: "mixer",
        mix2: "mixer",
    };
    const nodes = [
        ...Object.entries(kinds).map(([id, kind]) => ({ id, labels: ["Address"], properties: { name: id, kind } })),
        ...Array.from({ length: 40 }, (_, i) => ({
            id: `d${i + 1}`,
            labels: ["Address", "Dust"],
            properties: { name: `d${i + 1}`, kind: "dust" },
        })),
    ];
    const t = [
        ["t1", "seed1", "h1", 10, "2026-01-01"],
        ["t2", "seed1", "h1", 5, "2026-01-01"],
        ["t3", "seed1", "h3", 2, "2026-01-05"],
        ["t4", "h1", "mix1", 14, "2026-01-02"],
        ["t5", "mix1", "mix2", 14, "2026-01-02"],
        ["t6", "mix2", "h2", 13.9, "2026-01-03"],
        ["t7", "h2", "ex1", 13.5, "2026-01-04"],
        ["t8", "h2", "svc1", 0.4, "2026-01-04"],
        ["t9", "h2b", "ex1", 0.5, "2026-01-04"],
        ["t10", "h3", "ex2", 2, "2026-01-06"],
        ["t11", "svc1", "x1", 0.3, "2026-01-05"],
        ["t12", "x1", "x2", 0.3, "2026-01-05"],
        ...Array.from({ length: 40 }, (_, i) => [`td${i + 1}`, "h1", `d${i + 1}`, 0.001, "2026-01-02"]),
        ...(later ? [["t13", "seed1", "h4", 3, "2026-01-08"]] : []),
    ];
    return {
        nodes,
        relationships: t.map(([id, from, to, amount, time]) => ({
            id,
            type: "TRANSFER",
            from,
            to,
            properties: { amount, time },
        })),
    };
}

export default {
    id: "W105",
    name: "Cryptocurrency Tracing from a Seed Address to a Cash-Out Exchange",
    data: "fixtures/w105-seed.graphml (seed1), a stand-in ledger server, w105-labels.csv and w105-transfers.csv",

    async prepare(p) {
        await p.openFile("w105-seed.graphml");
        assert.deepEqual(
            await p.session((s) => s.data.nodes().map((n) => String(n.id))),
            ["seed1"],
            "the seed file is seed1 alone",
        );
        const server = await serveNeo4j(p.page, {
            endpoint: ENDPOINT,
            graph: ledger(false),
            queries: {
                // (a) seed1's outgoing transfers of amount 0.01 or more, to 2 hops
                [QUERY_SEED]: (graph) => {
                    const big = graph.relationships.filter((r) => r.properties.amount >= 0.01);
                    const out = big.filter((r) => r.from === "seed1").map((r) => [r.from, r.id, r.to]);
                    const two = out.flatMap((path) =>
                        big.filter((r) => r.from === path[2]).map((r) => [...path, r.id, r.to]),
                    );
                    return [...out, ...two];
                },
                // (c) h1's dust outputs
                [QUERY_DUST]: (graph) =>
                    graph.relationships
                        .filter((r) => r.from === "h1" && r.to.startsWith("d"))
                        .map((r) => [r.from, r.id, r.to]),
            },
        });
        const files = Object.fromEntries(
            ["w105-labels.csv", "w105-transfers.csv"].map((n) => [n, readFileSync(p.u.file(n), "utf8")]),
        );
        await p.session(
            async (s, { endpoint, seedQuery, files }) => {
                await s.config.set({ data: { directed: true } });
                await s.data.import(
                    { source: "neo4j", config: { query: seedQuery, database: "neo4j" }, name: "Ledger" },
                    { mode: "merge", endpoint },
                );
                // expand-a-node-from-a-network-source: mix1 out, one hop at a time
                for (const id of ["mix1", "mix2", "h2", "svc1", "x1"])
                    await s.data.expand([id], { depth: 1, direction: "out" });
                const file = (name) => new File([files[name]], name, { type: "text/csv" });
                // a join is read onto the graph and loaded with its choices (graphty-element's
                // session.data.import drops a join choice: issue #11096)
                const join = async (name, choices) => {
                    const draft = await s.data.prepare({ config: { file: file(name) }, name }, { onto: "graph" });
                    await draft.load({ join: choices });
                };
                await join("w105-labels.csv", { keys: [{ file: "address", graph: "id" }], shape: "node-values" });
                await join("w105-transfers.csv", {
                    shape: "edges",
                    keys: [
                        { file: "from", graph: "id" },
                        { file: "to", graph: "id" },
                    ],
                    aggregate: { amount: ["sum", "count"], time: "min" },
                    names: { "amount (sum)": "amount", "amount (count)": "count" },
                });
                await s.data.mergeNodes(["h2", "h2b"], { into: "h2" });
                const hit = s.find("seed1").records.find((r) => r.kind === "node" && r.id === "seed1");
                await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
                await s.selection.apply({ nodes: ["seed1"] }, "replace", { cause: "user" });
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: {
                        kind: "all",
                        of: [
                            { kind: "range", attribute: "data.amount", min: 0.01 },
                            {
                                kind: "range",
                                attribute: "data.time",
                                as: "time",
                                min: s.time.parse("2026-01-01"),
                                max: s.time.parse("2026-01-06"),
                            },
                        ],
                    },
                    name: "Material hops",
                });
                await s.visibility.addCondition({
                    effect: "exclude",
                    // a "hops" leaf is valid only as a step of a "union" leaf: what the services
                    // reach downstream, except the services themselves
                    rule: {
                        kind: "union",
                        side: "nodes",
                        within: "graph",
                        branches: [
                            {
                                start: "none",
                                steps: [
                                    {
                                        op: "add",
                                        rule: {
                                            kind: "hops",
                                            of: { where: "data.kind == 'service'" },
                                            direction: "out",
                                        },
                                    },
                                    { op: "except", rule: { kind: "expression", where: "data.kind == 'service'" } },
                                ],
                            },
                        ],
                    },
                    name: "Stop at services",
                });
                await s.runs.start(
                    "shortest-path",
                    { source: "seed1", target: "ex1", direction: "out" },
                    { style: { name: "Shortest path" } },
                );
                await s.selection.apply({ nodes: ["seed1", "ex1"] }, "replace");
                await s.runs.start(
                    "all-paths",
                    { source: "seed1", target: "ex1", direction: "out", maxLength: 6 },
                    { style: { name: "Every route" } },
                );
                await s.layout.set("hierarchical", { options: { start: "seed1", align: "vertical" } });
                await s.layout.settle();
                const bind = async (target, entries) => {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const encode = { ...own.encode };
                    for (const [channel, column] of entries) {
                        const proposal = s.styles.proposeEncoding({ column: { kind: target, name: column }, channel });
                        if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                        encode[channel] = proposal.binding;
                    }
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => !(c in encode)));
                    await s.styles.update(own.id, { set, encode });
                };
                await bind("node", [["node.color", "kind"]]);
                await bind("edge", [["edge.width", "amount"]]);
                await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
                await s.time.window({ from: "2026-01-01", to: "2026-01-05" });
                await bind("node", [["node.tooltip", "label"]]);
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
                            groupPalettes: s.catalog
                                .palettes()
                                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                                .map((palette) => palette.id),
                        },
                    },
                );
                await s.views.save([{ name: "Trace" }]);
                s.notes.add({ text: "Attribution: ex1 = ExchangeOne (vendor-A)", targets: [{ node: "ex1" }] });
                s.notes.add({ text: "Trace seed1 -> ex1 through mix1 and mix2", targets: [{ node: "seed1" }] });
                const ledgerSource = s.data.sources().find((x) => x.name === "Ledger");
                await s.selection.apply(
                    {
                        scope: {
                            define: {
                                kind: "rule",
                                where: { kind: "source", sources: [ledgerSource.key], side: "nodes" },
                                reading: "clipped",
                            },
                        },
                    },
                    "replace",
                    { cause: "user" },
                );
            },
            { endpoint: ENDPOINT, seedQuery: QUERY_SEED, files },
        );
        // load-from-a-network-source again: h1's dust outputs, capped at 10
        await p.session(
            async (s, { endpoint, dustQuery }) => {
                await s.data.import(
                    { source: "neo4j", config: { query: dustQuery, database: "neo4j" }, name: "Dust" },
                    { mode: "merge", endpoint, limits: { maxNodes: 10, onLimit: "stop" } },
                );
            },
            { endpoint: ENDPOINT, dustQuery: QUERY_DUST },
        );
        // refresh-a-network-source: the server's second answer to the seed query adds seed1->h4
        server.use(ledger(true));
        await p.session(async (s) => {
            await s.data.refresh(s.data.sources().find((x) => x.name === "Ledger").key);
        });
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "the Shortest path run gives seed1, h1, mix1, mix2, h2, ex1": async (g) => {
            const path = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const r = s.results.get(run.id);
                return s.data
                    .nodes()
                    .filter((n) => r.node(n.id)?.onPath)
                    .sort((a, b) => r.node(a.id).order - r.node(b.id).order)
                    .map((n) => String(n.id));
            });
            assert.deepEqual(path, PATH);
        },
        "Every route lists that route": async (g) => {
            const routes = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "all-paths");
                return s.results.get(run.id).graph.paths.map((p) => p.nodes.map(String).join(">"));
            });
            assert.ok(routes.includes(PATH.join(">")), JSON.stringify(routes));
        },
        "'Stop at services' hides x1 and x2 and keeps svc1 and ex2": async (g) => {
            const shown = await g.session((s) =>
                Object.fromEntries(["x1", "x2", "svc1", "ex2"].map((id) => [id, s.visibility.isVisible(id)])),
            );
            assert.deepEqual(shown, { x1: false, x2: false, svc1: true, ex2: true });
        },
        "h2b is merged into h2": async (g) =>
            assert.equal(await g.session((s) => s.data.node("h2b") !== undefined), false),
        "ex1 is labeled ExchangeOne from vendor-A": async (g) => {
            const ex1 = await g.session((s) => {
                const n = s.data.node("ex1");
                return [n?.label, n?.source];
            });
            assert.deepEqual(ex1, ["ExchangeOne", "vendor-A"]);
        },
        "the folded seed1->h1 flow from w105-transfers.csv sums 15 over 2 transfers": async (g) => {
            const flow = await g.session((s) => {
                const key = s.data.sources().find((x) => x.name === "w105-transfers.csv").key;
                const e = s.data
                    .edges()
                    .find(
                        (x) =>
                            String(x.source) === "seed1" &&
                            String(x.target) === "h1" &&
                            s.data.sourcesOf(x.id, { kind: "edge" }).includes(key),
                    );
                return { amount: e?.amount, count: e?.count };
            });
            assert.deepEqual(flow, { amount: 15, count: 2 });
        },
        "the Tree places the route left to right": async (g) => {
            const x = await g.session((s, ids) => ids.map((id) => s.positions.get(id)?.x), PATH);
            for (let i = 1; i < x.length; i++)
                assert.ok(x[i - 1] < x[i], `${PATH[i - 1]} left of ${PATH[i]}: ${JSON.stringify(x)}`);
        },
        "the attribution and trace notes are kept and 'Trace' is saved": async (g) => {
            const facts = await g.session((s) => ({
                notes: s.notes
                    .list()
                    .map((n) => n.text)
                    .sort(),
                view: s.views.has("Trace"),
            }));
            assert.deepEqual(facts, {
                notes: ["Attribution: ex1 = ExchangeOne (vendor-A)", "Trace seed1 -> ex1 through mix1 and mix2"],
                view: true,
            });
        },
        "the dust load stopped at its cap, with at most 10 dust addresses": async (g) => {
            // 'Material hops' hides the 0.001 dust transfers, so the dust is counted in the whole graph
            const dust = await g.session((s) => ({
                nodes: s.data.nodes({ scope: "graph" }).filter((n) => /^d\d+$/.test(String(n.id))).length,
                more: s.data.sources().find((x) => x.name === "Dust")?.features?.more,
            }));
            assert.ok(dust.nodes > 0 && dust.nodes <= 10, JSON.stringify(dust));
            assert.equal(dust.more, true, "more dust is available");
        },
        "after the Refresh, h4 and seed1->h4 exist": async (g) => {
            const facts = await g.session((s) => ({
                h4: s.data.node("h4") !== undefined,
                // the 'Material hops' card keeps edges dated 2026-01-01 to 2026-01-06, and seed1->h4 is
                // dated 2026-01-08: it exists in the graph while that card hides it
                edge: s.data
                    .edges({ scope: "graph" })
                    .some((e) => String(e.source) === "seed1" && String(e.target) === "h4"),
            }));
            assert.deepEqual(facts, { h4: true, edge: true });
        },
    },

    pending: [
        {
            step: 8,
            action: "Find a time-ordered path",
            reason: "shared step find-a-time-respecting-path is pending (assistant only): graphty-element's path takes a time order, but the Path form hides it; only the Assistant reaches it. Prepare it from that shared step once it lands.",
        },
        {
            step: 9,
            action: "Read the transaction as a node with inputs and outputs",
            reason: "AI Assistant only (reified-edge-view): reachable only through the AI Assistant, which needs a cloud provider key; no form or menu does it",
        },
        {
            step: 12,
            action: "Collapse a mixer into one hop",
            reason: "shared step collapse-a-group is pending (assistant only): Only the AI Assistant reaches group collapse (graphty-element's collapse); no form or menu does. The node menu's Collapse undoes a server Expand, not a grouping. Prepare it from that shared step once it lands.",
        },
        {
            step: 14,
            action: "Trace value through accounts with an allocation rule",
            reason: "missing capability flow-allocation-tracing: no app or package feature: FIFO / haircut / poison allocation",
        },
        {
            step: 15,
            action: "Trace value hop by hop",
            reason: "missing capability value-flow-tracing: no app or package feature: value flow trace from a seed",
        },
        {
            step: 29,
            action: "Keep an audit log of searches and exports",
            reason: "missing capability offline-audit-log: no app or package feature: audit log of searches and exports",
        },
    ],
    knownBugs: [],
};
