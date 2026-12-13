/**
 * W384 Functional Regions from a Commuting Matrix: the flows between 12 places grouped into
 * regions by Louvain and Leiden, on a map. The walk opens the Louvain result in the inspector and
 * reads its group sizes, to name each region from its members. Comparing two partitions and
 * drawing regions as filled areas are missing.
 *
 * Data: fixtures/od-flows.csv (From from, To to, Weight trips) with the design studio's
 * pantries.csv (Key id), directed; P13 left out, the repeated P03 -> P10 row merged.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W384.
 */
import assert from "node:assert/strict";

import { declareLocation, mapLayout, runFor } from "../prepare-analysis.mjs";
import { openResult } from "../steps.mjs";
import { groupsOf, layoutNow, openFlows, runValues, unplaced } from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W384",
    name: "Functional Regions from a Commuting Matrix",
    data: "fixtures/od-flows.csv (From from, To to, Weight trips) with design/ui/studio/tool/files/pantries.csv (Key id), directed, unknown ends left out: 12 places, 17 flows after the repeated row is merged",

    async prepare(p) {
        await openFlows(p);
        await declareLocation(p);
        await mapLayout(p);
        await runFor(p, "louvain", "Louvain");
        await runFor(p, "leiden", "Leiden", { randomSeed: 1 });
    },

    async walk(u) {
        await u.step(
            "1. Read the Louvain result's group sizes and members in the inspector to name each region",
            async () => {
                await openResult(u, "Louvain");
                await u.page
                    .getByRole("complementary", { name: "Inspector" })
                    .getByRole("heading", { name: "Sizes", level: 3 })
                    .waitFor();
            },
        );
    },

    checks: {
        "the inspector lists every Louvain group with its size, equal to the run's groups and summing to 12": async (
            g,
        ) => {
            const inspector = g.page.getByRole("complementary", { name: "Inspector" });
            assert.equal(await inspector.getByRole("heading", { name: "Louvain", level: 2 }).count(), 1);
            const shown = (
                await inspector.getByRole("group", { name: "Sizes" }).getByTestId("data-row-value").allInnerTexts()
            )
                .map(Number)
                .sort((a, b) => a - b);
            const sizes = (await groupsOf(g, "louvain")).map((m) => m.length).sort((a, b) => a - b);
            assert.deepEqual(shown, sizes, "the sizes the inspector lists are the run's group sizes");
            assert.equal(
                shown.reduce((n, k) => n + k, 0),
                12,
            );
        },
        "both community runs finished": async (g) => {
            assert.equal((await runValues(g, "louvain")).status, "succeeded");
            assert.equal((await runValues(g, "leiden")).status, "succeeded");
        },
        "the map placed all 12 places": async (g) => {
            assert.equal((await layoutNow(g)).id, "location-map");
            assert.deepEqual(await unplaced(g), []);
        },
    },

    pending: [
        {
            step: 2,
            action: "Compare two partitions (methods or resolutions) and their quality",
            reason: "comparison-view (missing): no comparison of two community runs",
        },
        {
            step: 3,
            action: "Draw each region as a filled area on the map",
            reason: "regionalization (missing): no filled regions on the map",
        },
    ],
    knownBugs: [],
};
