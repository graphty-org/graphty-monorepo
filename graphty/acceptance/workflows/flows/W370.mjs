/**
 * W370 Cross-Sectional Symptom Network to Published Figure: a regularized partial-correlation
 * network of 15 symptoms, made ready for a figure. Prepared: the item table and the long all-pairs
 * weight table loaded, the zero weights taken out, edge color diverging around 0 (positive and
 * negative differ in hue), negative edges dashed so the sign reads without color, edge width by
 * abs_weight against a fixed maximum of 0.42, node color by subscale, short labels and a seeded
 * force layout. Strength, expected influence and bridge centrality are missing.
 *
 * Data: fixtures/symptom-items.csv (s01..s15: label, item_text, subscale) and
 * fixtures/symptom-weights.csv (105 pairs: 60 zero, 35 positive 0.05..0.42, 10 negative
 * -0.05..-0.21; abs_weight is |weight|, since graphty-element bindings have no absolute-value scale).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W370.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { oneLookPerValue } from "../fixtures/prepared-state.mjs";
import { card, conditionLayer, loadWithRoles, looks, neverFalls, rowsOf } from "../fixtures/process-map-state.mjs";

const LABELS = Object.fromEntries(rowsOf("symptom-items.csv").map((r) => [r.id, r.label]));

export default {
    id: "W370",
    name: "Cross-Sectional Symptom Network to Published Figure",
    data: "fixtures/symptom-items.csv (Key id) and fixtures/symptom-weights.csv (From item_a, To item_b, Weight weight; 105 pairs), undirected",

    async prepare(p) {
        await p.openFile("symptom-weights.csv");
        await loadWithRoles(p, {
            nodes: "symptom-items.csv",
            edges: "symptom-weights.csv",
            node: { key: "id" },
            edge: { source: "item_a", target: "item_b", weight: "weight" },
            directed: false,
        });
        await card(p, "No zero weights", "edges", [
            { op: "except", rule: { kind: "range", attribute: "data.weight", min: 0, max: 0 } },
        ]);
        await bindStyle(p, "edge.color", "weight", { midpoint: 0 });
        await conditionLayer(p, "Negative", "edge", "data.weight < `0`", { "edge.style": "dash" });
        await bindStyle(p, "edge.width", "abs_weight", { domain: [0, 0.42] });
        await bindStyle(p, "node.color", "subscale");
        await bindStyle(p, "node.label", "label");
        await p.session(async (s) => {
            await s.layout.set("force", { engine: "spring", options: { seed: 1 } });
            await s.layout.settle();
        });
    },

    async walk() {},

    checks: {
        "45 edges are shown, a density of 45 / 105": async (g) => {
            const r = await g.session((s) => ({
                edges: s.data.edges({ scope: "visible" }).length,
                density: s.data.statistics({ scope: "visible" }).density,
            }));
            assert.equal(r.edges, 45);
            assert.ok(Math.abs(r.density - 45 / 105) < 1e-9, `density ${r.density}`);
        },
        "negative edges are dashed and positive ones are not": async (g) => {
            const style = await looks(g, "edge", "edge.style", "visible");
            const weight = await g.session((s) =>
                Object.fromEntries(s.data.edges({ scope: "visible" }).map((e) => [e.id, e.weight])),
            );
            for (const [id, w] of Object.entries(weight))
                if (w < 0) assert.equal(style[id], "dash", `${id} (${w})`);
                else assert.notEqual(style[id], "dash", `${id} (${w})`);
        },
        "a negative and a positive edge differ in hue": async (g) => {
            const color = await looks(g, "edge", "edge.color", "visible");
            const weight = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => [e.id, e.weight]));
            // the hue family is the strongest of red, green and blue (purple to green: blue against
            // green; blue to orange and red to blue: blue against red); a tie is neutral
            const hue = (hex) => {
                const rgb = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
                const top = Math.max(...rgb);
                if (rgb.filter((v) => v === top).length > 1) return "neutral";
                return ["red", "green", "blue"][rgb.indexOf(top)];
            };
            const neg = new Set(weight.filter(([, w]) => w < 0).map(([id]) => hue(color[id])));
            const pos = new Set(weight.filter(([, w]) => w > 0).map(([id]) => hue(color[id])));
            assert.equal(neg.size, 1, `negative hues ${[...neg]}`);
            assert.equal(pos.size, 1, `positive hues ${[...pos]}`);
            assert.notDeepEqual([...neg], [...pos]);
        },
        "width follows abs_weight against 0.42: a -0.21 edge is wider than a 0.05 edge": async (g) => {
            const width = await looks(g, "edge", "edge.width", "visible");
            const rows = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => [e.id, e.weight, e.abs_weight]),
            );
            neverFalls(
                rows.map(([id, , a]) => [a, width[id]]),
                "edge width by abs_weight",
            );
            const at = (w) => width[rows.find((r) => r[1] === w)[0]];
            assert.ok(at(-0.21) > at(0.05), `-0.21 is ${at(-0.21)}, 0.05 is ${at(0.05)}`);
            const binding = await g.session(
                (s) => s.styles.list().find((l) => l.name === "Everything" && l.target === "edge").encode["edge.width"],
            );
            assert.deepEqual(binding.domain, [0, 0.42]);
        },
        "each subscale has its own node color": async (g) =>
            oneLookPerValue(g, { kind: "node", column: "subscale", channel: "node.color" }, 3),
        "labels are the short labels": async (g) => assert.deepEqual(await looks(g, "node", "node.label"), LABELS),
        "the layout's seed is recorded as 1": async (g) =>
            assert.equal(await g.session((s) => s.layout.options?.seed), 1),
    },

    pending: [
        {
            step: 8,
            action: "Compute strength, expected influence and bridge centrality",
            reason: "signed-centrality missing: no weighted strength or expected influence",
        },
    ],
    knownBugs: [{ check: "a negative and a positive edge differ in hue", bug: 11483 }],
};
