/**
 * W120 Following the Money Through Parallel Transactions: an investigator folds transfers into one
 * flow per account pair, keeps the material ones, finds the shortest and every route from the source
 * to the destination and lays them out left to right. The accounts and the transfers, folded per
 * pair, are a project fixture (fixtures/build-table-projects.mjs); every runnable step is a shared
 * step, prepared through graphty-element. Time-ordered paths, the transaction-as-node view and the
 * round-trip loop search are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W120.
 * The Tree's align names how its layers stand (layout/src/indexed/multipartite.ts): "vertical" layers
 * are columns, laid left to right from the start node, so the plan's left-to-right Tree is
 * align "vertical" (its "horizontal" stacks the layers as rows). The plan's "S1 left of M3 left of D1"
 * missed the round-trip D1->S1 flow: hops are counted along edges either way, so D1 is one hop from S1.
 */
import assert from "node:assert/strict";

import { hideRunLayers } from "../prepare-analysis.mjs";

const ROUTES = [
    ["S1", "M1", "M3", "D1"],
    ["S1", "M2", "M3", "D1"],
];

export default {
    id: "W120",
    name: "Following the Money Through Parallel Transactions",
    data: "fixtures/w120-money.graphty.json (w120-accounts.csv and w120-transfers.csv folded per pair, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w120-money.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [5, 7],
            "the fixture is 5 accounts and 7 flows, S1->M1's two transfers folded into one",
        );
        await p.session(async (s) => {
            const bind = async (target, channel, column) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const proposal = s.styles.proposeEncoding({ column: { kind: target, name: column }, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            };
            await bind("edge", "edge.width", "amount");
            await bind("node", "node.color", "type");
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "range", attribute: "data.amount", min: 1000 },
                name: "Material transfers",
            });
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
            await s.time.window({ from: "2026-03-01", to: "2026-03-10" });
            await s.runs.start(
                "shortest-path",
                { source: "S1", target: "D1", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await s.selection.apply({ nodes: ["S1", "D1"] }, "replace");
            await s.runs.start(
                "all-paths",
                { source: "S1", target: "D1", direction: "out", maxLength: 4 },
                { style: { name: "Every route" } },
            );
            await s.layout.set("hierarchical", { options: { start: "S1", align: "vertical" } });
            await s.layout.settle();
            s.notes.add({ text: "Layering path through M1 and M3", targets: [{ node: "M3" }] });
        });
        // The path runs' layers paint every edge on a route three times the default width
        // (graphty-element/src/session/styles/derive.ts, SUGGESTED_MARK_STYLE), over the amount
        // binding: the reader switches them off to compare the flows' widths, as the Style tree does.
        await hideRunLayers(p, await p.session((s) => s.runs.list().map((r) => r.id)));
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "the folded S1->M1 flow counts 2 transfers summing 7,000": async (g) => {
            const flow = await g.session((s) => {
                const e = s.data.edges().find((x) => String(x.source) === "S1" && String(x.target) === "M1");
                return { count: e?.count, amount: e?.amount };
            });
            assert.deepEqual(flow, { count: 2, amount: 7000 });
        },
        "'Material transfers' hides M2->D1, so the shortest path takes three hops through M3": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const r = s.results.get(run.id);
                return {
                    shown: s.data.edges({ scope: "visible" }).map((e) => `${e.source}->${e.target}`),
                    path: s.data
                        .nodes()
                        .filter((n) => r.node(n.id)?.onPath)
                        .sort((a, b) => r.node(a.id).order - r.node(b.id).order)
                        .map((n) => String(n.id)),
                };
            });
            assert.ok(!facts.shown.includes("M2->D1"), JSON.stringify(facts.shown));
            assert.ok(
                ROUTES.some((route) => JSON.stringify(route) === JSON.stringify(facts.path)),
                JSON.stringify(facts.path),
            );
        },
        "Every route lists both three-hop routes": async (g) => {
            const routes = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "all-paths");
                return s.results.get(run.id).graph.paths.map((p) => p.nodes.map(String).join(">"));
            });
            assert.deepEqual(routes.sort(), ROUTES.map((r) => r.join(">")).sort());
        },
        "S1->M1 is drawn wider than M2->M3": async (g) => {
            const width = await g.session((s) => {
                const of = (a, b) => {
                    const e = s.data.edges().find((x) => String(x.source) === a && String(x.target) === b);
                    return s.styles.explain({ edge: e.id }).merged["edge.width"];
                };
                return [of("S1", "M1"), of("M2", "M3")];
            });
            assert.ok(width[0] > width[1], JSON.stringify(width));
        },
        // The Tree layers nodes by hops from S1 with edges taken either way (layout/src/indexed/bfs.ts),
        // so the round trip D1->S1 puts D1 one hop from S1, in M1 and M2's column, with M3 two hops out.
        "the Tree puts S1 left of the column of M1, M2 and D1, and that column left of M3": async (g) => {
            const x = await g.session((s) => ["S1", "M1", "M2", "D1", "M3"].map((id) => s.positions.get(id)?.x));
            const [s1, m1, m2, d1, m3] = x;
            const same = (a, b) => Math.abs(a - b) < 1e-6;
            assert.ok(s1 < m1 && same(m1, m2) && same(m1, d1) && m1 < m3, JSON.stringify(x));
        },
        "the layering note is on M3": async (g) => {
            const note = await g.session((s) =>
                s.notes.list().find((n) => n.text === "Layering path through M1 and M3"),
            );
            assert.deepEqual(note?.targets, [{ node: "M3" }]);
        },
        "the amount histogram counts every flow and spans the lowest to the highest amount": async (g) => {
            const facts = await g.session((s) => {
                const h = s.data.histogram({ kind: "edge", name: "amount" });
                const amounts = s.data
                    .edges()
                    .map((e) => e.amount)
                    .filter((v) => typeof v === "number");
                return {
                    got: [h.bins.reduce((n, b) => n + b.count, 0), h.min, h.max],
                    want: [amounts.length, Math.min(...amounts), Math.max(...amounts)],
                };
            });
            assert.deepEqual(facts.got, facts.want);
        },
    },

    pending: [
        {
            step: 13,
            action: "Time-ordered paths",
            reason: "shared step find-a-time-respecting-path is pending (assistant only): graphty-element's path takes a time order, but the Path form hides it; only the Assistant reaches it. Prepare it from that shared step once it lands.",
        },
        {
            step: 14,
            action: "Transaction as node view",
            reason: "AI Assistant only (reified-edge-view): reachable only through the AI Assistant, which needs a cloud provider key; no form or menu does it",
        },
        {
            step: 15,
            action: "Round-trip loop search",
            reason: "shared step search-for-a-pattern is pending (missing): Only Every route exists. Prepare it from that shared step once it lands.",
        },
    ],
    knownBugs: [],
};
