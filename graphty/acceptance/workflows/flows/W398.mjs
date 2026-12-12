/**
 * W398 Admixture Graph in ADMIXTOOLS 2: a fitted admixture graph of 10 populations, drift edges
 * labeled with their drift, the two admixture edges dashed and labeled with their weight, laid
 * out top to bottom and then on a map at the sampled populations' sites. The walk clicks the
 * D -> X admixture edge to read its weight. Comparing candidate graphs side by side is missing.
 *
 * The hierarchical (Tree) layout is given its required start node, Root: the plan passes no
 * options, which the layout refuses (common.json, apply-a-layout).
 *
 * Data: fixtures/admix-edges.csv (From from, To to) with fixtures/admix-pops.csv (Key id).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W398.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { declareLocation, mapLayout } from "../prepare-analysis.mjs";
import { conditionLayer, edgePoint, layerCount, looks } from "../fixtures/process-map-state.mjs";
import {
    clickAt,
    edgeId,
    inspectorShows,
    layout,
    layoutNow,
    openTables,
} from "../fixtures/survey-flow-genetics-state.mjs";

let target = null;
let issues = null;

export default {
    id: "W398",
    name: "Admixture Graph in ADMIXTOOLS 2",
    data: "fixtures/admix-edges.csv (From from, To to) with fixtures/admix-pops.csv (Key id), directed: 10 populations, 10 edges",

    async prepare(p) {
        const counts = await openTables(p, {
            edges: "admix-edges.csv",
            edge: { source: "from", target: "to" },
            nodes: "admix-pops.csv",
            directed: true,
        });
        assert.deepEqual(counts, { nodes: 10, edges: 10 });
        issues = await p.session((s) => s.data.issues().map((i) => i.code));
        await layout(p, "hierarchical", { start: "Root" });
        await bindStyle(p, "edge.label", "drift");
        await conditionLayer(p, "Admixture", "edge", "data.type == 'admix'", { "edge.style": "dash" });
        await p.session(async (s) => {
            const layer = s.styles.list().find((l) => l.name === "Admixture");
            const b = s.styles.proposeEncoding({ column: { kind: "edge", name: "weight" }, channel: "edge.label" });
            if (!b.ok) throw new Error(`no label by weight: ${JSON.stringify(b)}`);
            await s.styles.update(layer.id, { encode: { "edge.label": b.binding } });
        });
        await declareLocation(p);
        await mapLayout(p);
        target = await edgePoint(p, [await edgeId(p, "D", "X")]);
        assert.ok(target, "the D -> X edge can be pointed at");
    },

    async walk(u) {
        await u.step("1. Click the D->X admixture edge and read its weight", async () => {
            await clickAt(u, target);
            await u.page.getByRole("complementary", { name: "Inspector" }).getByText("weight").first().waitFor();
        });
    },

    checks: {
        "the inspector shows D -> X's weight 0.7 and type admix": async (g) => {
            const r = await g.session(
                (s, id) => ({ selected: s.selection.edges.map(String), record: s.data.edge(id) }),
                target.id,
            );
            assert.deepEqual(r.selected, [target.id]);
            assert.deepEqual([Number(r.record.weight), r.record.type], [0.7, "admix"]);
            await inspectorShows(g, ["0.7", "admix"]);
        },
        "no data issue: the ancestral rows' empty coordinates are not one": async () => assert.deepEqual(issues, []),
        "10 directed edges; drift edges label their drift, admixture edges their weight": async (g) => {
            const r = await g.session((s) => ({
                directed: s.config.data.directed,
                edges: s.data.edges().map((e) => [String(e.id), `${e.source}>${e.target}`, e.type, e.drift, e.weight]),
            }));
            assert.equal(r.directed, true);
            assert.equal(r.edges.length, 10);
            const labels = await looks(g, "edge", "edge.label");
            for (const [id, pair, type, drift, weight] of r.edges)
                assert.equal(Number(labels[id]), Number(type === "admix" ? weight : drift), pair);
        },
        "the Admixture layer dashes the 2 admixture edges": async (g) => {
            assert.equal(await layerCount(g, "Admixture"), 2);
            const style = await looks(g, "edge", "edge.style");
            const admix = await g.session((s) =>
                s.data
                    .edges()
                    .filter((e) => e.type === "admix")
                    .map((e) => String(e.id)),
            );
            for (const id of admix) assert.equal(style[id], "dash", id);
        },
        "the map places the 5 sampled populations": async (g) => {
            assert.equal((await layoutNow(g)).id, "location-map");
            const placed = await g.session(
                (s) =>
                    s.data
                        .nodes()
                        .filter((n) => n.kind === "sampled")
                        .filter((n) => Number.isFinite(s.positions.get(n.id)?.x)).length,
            );
            assert.equal(placed, 5);
        },
    },

    pending: [
        {
            step: 2,
            action: "Show two candidate graphs with their fit scores side by side on one shared layout",
            reason: "comparison-view (missing): no side-by-side or overlaid comparison",
        },
    ],
    knownBugs: [],
};
