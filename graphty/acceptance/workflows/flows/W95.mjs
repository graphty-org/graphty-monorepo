/**
 * W95 Cryptocurrency Flow Tracing to the Exchange: an investigator folds a seed address's transfers
 * into one flow per address pair, keeps the material BTC flows, labels the known exchange and
 * service addresses, traces the shortest path from the seed to the exchange and lays it out left to
 * right. The transfers, folded per pair, are a project fixture (fixtures/build-table-projects.mjs);
 * the rest is prepared through graphty-element. Looking an address up in an outside explorer is
 * pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W95.
 * Corrections to the plan, from the source: the label table names the addresses already in the
 * graph by id, so it is joined onto them as node values (the join screen's values join) rather than
 * merged as a second list; the fold writes the pair's row count as the column "count".
 * The Tree's align names how its layers stand (layout/src/indexed/multipartite.ts): "vertical" layers
 * are columns, laid left to right from the start node, so the plan's left-to-right Tree is
 * align "vertical" (its "horizontal" stacks the layers as rows).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const PATH = ["seed1", "h1", "h2", "ex1"];

export default {
    id: "W95",
    name: "Cryptocurrency Flow Tracing to the Exchange",
    data: "fixtures/w95-transfers.graphty.json (w95-transfers.csv folded per pair, built by fixtures/build-table-projects.mjs), w95-labels.csv",

    async prepare(p) {
        await p.openProject("w95-transfers.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [9, 7],
            "the fixture is 9 addresses and 7 flows, the two seed1->h1 transfers folded into one",
        );
        // a fixture built when the fold counted the "from" column has the counts as node ids in place of
        // seed1 and seed2 (bug issue #11093): rebuild it with
        // FIXTURES=w95-transfers.graphty.json node graphty/acceptance/workflows/fixtures/build-table-projects.mjs
        assert.deepEqual(
            await p.session((s) =>
                s.data
                    .nodes()
                    .map((n) => String(n.id))
                    .sort(),
            ),
            ["dust1", "ex1", "ex2", "h1", "h2", "h3", "seed1", "seed2", "svc1"],
            "the fixture names the 9 addresses",
        );
        const labels = readFileSync(p.u.file("w95-labels.csv"), "utf8");
        await p.session(async (s, labels) => {
            await s.visibility.addCondition({
                effect: "keep",
                rule: {
                    kind: "all",
                    of: [
                        { kind: "range", attribute: "data.amount", min: 1 },
                        { kind: "categories", attribute: "data.token", values: ["BTC"] },
                    ],
                },
                name: "BTC over 1",
            });
            await s.selection.apply({ neighborsOf: ["seed1"], depth: 3 }, "replace", { cause: "user" });
            const file = new File([labels], "w95-labels.csv", { type: "text/csv" });
            const draft = await s.data.prepare({ config: { file }, name: "w95-labels.csv" }, { onto: "graph" });
            await draft.load({ join: { keys: [{ file: "address", graph: "id" }], shape: "node-values" } });
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "node", name: "kind" },
                channel: "node.color",
            });
            if (!proposal.ok) throw new Error(`no node.color binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            await s.runs.start(
                "shortest-path",
                { source: "seed1", target: "ex1", direction: "out" },
                { style: { name: "Shortest path" } },
            );
            await s.layout.set("hierarchical", { options: { start: "seed1", align: "vertical" } });
            await s.layout.settle();
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
            await s.time.window({ from: "2026-01-01", to: "2026-01-04" });
            // declare-a-field-role: the label table's validity dates are times
            for (const column of ["valid_from", "valid_to"])
                await s.data.declare({ kind: "node", name: column }, { measurement: "time" });
            s.notes.add({ text: "Expert-confirmed path seed1 -> ex1", targets: [{ node: "seed1" }, { node: "ex1" }] });
        }, labels);
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "the Shortest path run gives seed1, h1, h2, ex1, with its 'Shortest path' layer": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "shortest-path");
                const r = s.results.get(run.id);
                return {
                    path: s.data
                        .nodes()
                        .filter((n) => r.node(n.id)?.onPath)
                        .sort((a, b) => r.node(a.id).order - r.node(b.id).order)
                        .map((n) => String(n.id)),
                    layer: s.styles.list().some((l) => l.name === "Shortest path"),
                };
            });
            assert.deepEqual(facts, { path: PATH, layer: true });
        },
        "the folded seed1->h1 flow carries amount 15 from 2 transfers": async (g) => {
            const flow = await g.session((s) => {
                const e = s.data.edges().find((x) => String(x.source) === "seed1" && String(x.target) === "h1");
                return { amount: e.amount, count: e.count };
            });
            assert.deepEqual(flow, { amount: 15, count: 2 });
        },
        "the dust transfer h1->dust1 is hidden by 'BTC over 1'": async (g) => {
            const shown = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => `${e.source}->${e.target}`),
            );
            assert.ok(!shown.includes("h1->dust1"), JSON.stringify(shown));
        },
        "ex1 and ex2 are vendor-A exchanges in one color, apart from an unlabeled hop": async (g) => {
            const facts = await g.session((s) => {
                // the color the kind binding on Everything gives: ex1 is on the path, so the Shortest
                // path layer above it paints ex1 the path's own color, which is not what this reads
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const look = (id) =>
                    JSON.stringify(
                        s.styles.explain({ node: id }).contributions.find((c) => c.layerId === own.id)?.values[
                            "node.color"
                        ],
                    );
                const node = (id) => s.data.node(id);
                return {
                    labels: ["ex1", "ex2"].map((id) => [node(id)?.kind, node(id)?.source]),
                    colors: [look("ex1"), look("ex2"), look("h1")],
                };
            });
            assert.deepEqual(facts.labels, [
                ["exchange", "vendor-A"],
                ["exchange", "vendor-A"],
            ]);
            // h1 has no kind, and a binding paints nothing for a missing value, so only ex1 and ex2 must
            // have a color from it (graphty-element/src/session/styles/encoding.ts)
            assert.ok(
                facts.colors.slice(0, 2).every(Boolean),
                `Everything paints ex1 and ex2 a color: ${JSON.stringify(facts.colors)}`,
            );
            assert.equal(facts.colors[0], facts.colors[1]);
            assert.notEqual(facts.colors[0], facts.colors[2]);
        },
        "the Tree places seed1, h1, h2 and ex1 left to right": async (g) => {
            const x = await g.session((s, ids) => ids.map((id) => s.positions.get(id)?.x), PATH);
            for (let i = 1; i < x.length; i++)
                assert.ok(x[i - 1] < x[i], `${PATH[i - 1]} left of ${PATH[i]}: ${JSON.stringify(x)}`);
        },
        "the path note names seed1 and ex1": async (g) => {
            const note = await g.session((s) =>
                s.notes.list().find((n) => n.text === "Expert-confirmed path seed1 -> ex1"),
            );
            assert.deepEqual(note?.targets.map((t) => t.node).sort(), ["ex1", "seed1"]);
        },
    },

    pending: [
        {
            step: 5,
            action: "Look up an address in an outside explorer",
            reason: "missing capability external-lookup-expansion: no app or package feature: lookup against blockchain explorers",
        },
    ],
    knownBugs: [],
};
