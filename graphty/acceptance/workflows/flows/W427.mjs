/**
 * W427 Fit a Structural Equation Model and Publish Its Path Diagram: a fitted model as a path table
 * (two latents, five indicators, loadings, a regression and one covariance). Prepared: node shape by
 * type, each path labeled with its estimate, a "Not significant" layer dashing paths with sig = no, a
 * "Covariances" layer giving ~~ paths an arrow at the tail too, Layered left to right, the three
 * stress indicators placed and pinned, and a fit note. The walk reads the legend. lavaan import is
 * missing in the app.
 *
 * As the plan says, the binding's rule (one shape per category) is the check; the test does not pick
 * ellipses and rectangles in the binding popover.
 *
 * Data: fixtures/sem.graphty.json (sem-nodes.csv and sem-paths.csv loaded with their roles, built by
 * fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W427.
 */
import assert from "node:assert/strict";

import { legendNames, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, legendShows, look } from "../prepare-data.mjs";

const NOTE = "CFI 0.97, RMSEA 0.04";

export default {
    id: "W427",
    name: "Fit a Structural Equation Model and Publish Its Path Diagram",
    data: "fixtures/sem.graphty.json (7 variables, 7 paths with op, estimate, p, sig)",

    async prepare(p) {
        await p.openProject("sem.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [7, 7]);
        await bindStyle(p, "node.shape", "type");
        await bindStyle(p, "edge.label", "estimate");
        await p.session(async (s) => {
            await s.styles.add({
                name: "Not significant",
                target: "edge",
                selector: { match: "expression", where: "data.sig == 'no'" },
                set: { "edge.style": "dash" },
            });
            await s.styles.add({
                name: "Covariances",
                target: "edge",
                selector: { match: "expression", where: "data.op == '~~'" },
                set: { "edge.arrowTail": "normal" },
            });
        });
        await applyLayout(p, "graphviz-dot", { options: { rankdir: "LR" } });
        await p.session(async (s, text) => {
            // pin-a-node: the indicators placed in a column by hand, then pinned
            await s.positions.set([
                { id: "s1", x: -40, y: 20, z: 0 },
                { id: "s2", x: -40, y: 0, z: 0 },
                { id: "s3", x: -40, y: -20, z: 0 },
            ]);
            await s.positions.pin(["s1", "s2", "s3"]);
            await s.notes.add({ text, targets: [{ graph: true }] });
        }, NOTE);
    },

    async walk(u) {
        await u.step("2. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "latents and indicators are drawn as two shapes, one per type": async (g) => {
            const nodes = await g.session((s) => s.data.nodes());
            const shapes = await look(g, "node", "node.shape");
            const by = {};
            for (const n of nodes) {
                by[n.type] ??= new Set();
                by[n.type].add(shapes[n.id]);
            }
            assert.deepEqual(Object.keys(by).sort(), ["latent", "observed"]);
            for (const set of Object.values(by)) assert.equal(set.size, 1, JSON.stringify(shapes));
            assert.notEqual([...by.latent][0], [...by.observed][0]);
        },
        "each path's label is its estimate": async (g) => {
            const edges = await g.session((s) => s.data.edges());
            const labels = await look(g, "edge", "edge.label");
            for (const e of edges) assert.equal(String(labels[e.id]), String(e.estimate), `${e.source}-${e.target}`);
        },
        "the s1-s2 covariance has an arrow at both ends and is dashed": async (g) => {
            const covariance = await g.session((s) => {
                const e = s.data.edges().find((x) => String(x.source) === "s1" && String(x.target) === "s2");
                const m = s.styles.explain({ edge: e.id }).merged;
                // no layer writes a head here: a directed edge draws the default head, which the
                // element answers for this edge
                const head = m["edge.arrowHead"] ?? s.styles.defaultValue("edge.arrowHead", e.id);
                return { head, tail: m["edge.arrowTail"], style: m["edge.style"] };
            });
            assert.equal(covariance.tail, "normal");
            assert.ok(covariance.head && covariance.head !== "none", JSON.stringify(covariance));
            assert.equal(covariance.style, "dash");
        },
        "s1, s2 and s3 are pinned": async (g) =>
            assert.deepEqual(await g.session((s) => ["s1", "s2", "s3"].map((id) => s.positions.pinned.has(id))), [
                true,
                true,
                true,
            ]),
        "the fit note is there": async (g) =>
            assert.deepEqual(await g.session((s) => s.notes.list().map((n) => n.text)), [NOTE]),
        "the Legend card shows the shape by type and both edge layers": async (g) => {
            await legendShows(g, [["node.shape", "type"]]);
            await legendNames(g, ["Not significant", "Covariances"]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Import lavaan syntax with fitted estimates",
            reason: "missing (causal-model-formats): No lavaan reader; test opens a prepared edge table",
        },
    ],
    knownBugs: [],
};
