/**
 * W385 Observed Versus Expected Flows: flows between 12 places colored by their residual (trips
 * minus a model's expected flow) on a diverging scale around 0, with only the large residuals
 * shown. The walk clicks the P01 -> P02 flow to read observed, expected and residual, shows the
 * legend, then reads the residual's distribution on a new edge filter card before choosing the
 * cut: the walk waits for the card's range boxes to offer -2 and 2 (their placeholders: the boxes
 * stay empty until a bound is typed), then Cancel takes the unneeded card away. It must: while the
 * filter workspace is open the drawing is named "Preview: ...", and the readers find the workspace
 * drawing by its name "Graph drawing".
 * Fitting a gravity or radiation model is missing: the expected flows come from the fixture.
 *
 * Data: fixtures/od-flows.csv (From from, To to, Weight trips, expected, residual) with the
 * design studio's pantries.csv (Key id), directed; P13 left out, the repeated P03 -> P10 row merged.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W385.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { declareLocation, mapLayout } from "../prepare-analysis.mjs";
import { filterStep, newFilter } from "../steps.mjs";
import { card, edgePoint } from "../fixtures/process-map-state.mjs";
import {
    binding,
    clickAt,
    edgeId,
    inspectorShows,
    legendByKey,
    legendKind,
    legendLists,
    openFlows,
} from "../fixtures/survey-flow-genetics-state.mjs";

let target = null;

export default {
    id: "W385",
    name: "Observed Versus Expected Flows",
    data: "fixtures/od-flows.csv (From from, To to, Weight trips) with design/ui/studio/tool/files/pantries.csv (Key id), directed, unknown ends left out: 12 places, 17 flows after the repeated row is merged",

    async prepare(p) {
        await openFlows(p);
        await declareLocation(p);
        await mapLayout(p);
        await bindStyle(p, "edge.color", "residual", { midpoint: 0 });
        await card(p, "Large residuals", "edges", [
            { op: "except", rule: { kind: "range", attribute: "data.residual", min: -0.999, max: 0.999 } },
        ]);
        target = await edgePoint(p, [await edgeId(p, "P01", "P02")]);
        assert.ok(target, "the P01 -> P02 flow can be pointed at");
    },

    async walk(u) {
        await u.step("3. Click the P01->P02 flow and read observed, expected and residual", async () => {
            await clickAt(u, target);
            await u.page.getByRole("complementary", { name: "Inspector" }).getByText("expected").first().waitFor();
        });
        await u.step("4. Show the legend (L)", () => legendByKey(u));
        await u.step("2. Read the residual distribution before choosing the cut", async () => {
            await newFilter(u, "edges", "All");
            await filterStep(u, "residual");
            for (const [end, value] of [
                ["from", "-2"],
                ["to", "2"],
            ])
                await u.page
                    .getByRole("textbox", { name: `residual ${end}, number`, exact: true })
                    .and(u.page.getByPlaceholder(value, { exact: true }))
                    .last()
                    .waitFor();
            await u.click(
                u.page
                    .getByRole("dialog", { name: /^Filters \/ residual/ })
                    .getByRole("button", { name: "Cancel", exact: true }),
            );
            await u.page.getByRole("img", { name: "Graph drawing" }).waitFor();
        });
    },

    checks: {
        "graphty-element counts the residual from -2 to 2, the span the card offered": async (g) => {
            const h = await g.session((s) => s.data.histogram({ kind: "edge", name: "residual" }));
            assert.deepEqual([h.min, h.max], [-2, 2], JSON.stringify(h));
        },
        "the inspector shows P01 -> P02's trips 14, expected 16 and residual -2": async (g) => {
            const r = await g.session(
                (s, id) => ({ selected: s.selection.edges.map(String), record: s.data.edge(id) }),
                target.id,
            );
            assert.deepEqual(r.selected, [target.id]);
            assert.deepEqual([r.record.trips, r.record.expected, r.record.residual].map(Number), [14, 16, -2]);
            await inspectorShows(g, ["14", "16", "-2"]);
        },
        "the Legend lists the diverging residual scale": async (g) => {
            await legendLists(g, [], [["edge.color", "residual"]]);
            assert.equal(await legendKind(g, "edge.color"), "diverging");
            assert.equal((await binding(g, "edge.color"))?.midpoint, 0);
        },
        "only flows with a residual of 2 either way are shown": async (g) => {
            const r = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => Math.abs(Number(e.residual))),
            );
            assert.ok(r.length > 0 && r.every((v) => v === 2), JSON.stringify(r));
        },
    },

    pending: [
        {
            step: 1,
            action: "Fit a gravity or radiation model and compute expected flow and residual per pair",
            reason: "spatial-interaction-models (missing): capability spatial-interaction-models is missing in the app",
        },
    ],
    knownBugs: [],
};
