/**
 * W62 Choosing a Genetic Distance Threshold: pairwise genetic distances (up to 0.03) between 60
 * sequences of subtypes B and C, with a Threshold card keeping every pair and a Subtype B card left
 * off. An epidemiologist steps the threshold through 0.005, 0.01 and 0.015, stresses the choice by
 * subtype, and records the chosen threshold by naming the card.
 *
 * Where the plan differs from the fixture: the plan plants 6 components with the largest of 12 at
 * 0.01. With 9 components of at most 7 at 0.005 and 60 sequences in all, three merges of at most 12
 * reach only 57 sequences, so the fixture plants 6 components with the largest of 14 at 0.01 (9/7,
 * 6/14, 4/20 and 1/60 at the four thresholds). Under the Subtype B card the 40 B sequences make 4
 * components (14, 14, 7 and 5), the same count as all 60 at 0.015; the walk reads the 40 nodes the
 * card leaves, and switches the card off again once the stress test is done.
 * The Overview shows no component count while a filter is on, so components are read through the
 * API; the walk reads each threshold's edge count from the filter chip the user sees.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W62.
 */
import assert from "node:assert/strict";

import { weightMeaning } from "../prepare.mjs";
import { filterCard as addCard, loadTables } from "../prepare-data.mjs";
import { editRangeCard, filterCard, graphValues, place, useFilter } from "../steps.mjs";

/**
 * The visible graph's components, as graphty-element counts them.
 * @param g the readers
 * @returns its node count, component count and largest component
 */
const visibleComponents = (g) =>
    g.session((s) => {
        const st = s.data.statistics({ scope: "visible" });
        return { nodes: st.nodeCount, count: st.components.count, largest: st.components.largestSize };
    });

export default {
    id: "W62",
    name: "Choosing a Genetic Distance Threshold",
    data: "fixtures/threshold-nodes.csv (s01 to s60, subtype) and fixtures/threshold-pairs.csv (source, target, distance)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "threshold-nodes.csv",
            edges: "threshold-pairs.csv",
            roles: {
                nodes: { key: "id" },
                edges: { source: { column: "source" }, target: { column: "target" }, weight: "distance" },
            },
            directed: false,
        });
        await weightMeaning(p, "distance");
        await addCard(p, {
            name: "Threshold",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "range", attribute: "data.distance", max: 0.03 } }],
        });
        const subtype = await addCard(p, {
            name: "Subtype B",
            side: "nodes",
            steps: [{ op: "keep", rule: { kind: "categories", attribute: "data.subtype", values: ["B"] } }],
        });
        await p.session(async (s, id) => {
            await s.visibility.updateCondition(id, { on: false });
        }, subtype);
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [60, 59],
        );
    },

    async walk(u) {
        await u.step(
            "2. Profile candidate thresholds by stepping the Threshold card's Max through 0.005, 0.01 and 0.015 and reading the overview at each",
            async () => {
                for (const [max, edges] of [
                    [0.005, 51],
                    [0.01, 54],
                    [0.015, 56],
                ]) {
                    await editRangeCard(u, "Threshold", "distance", { to: max });
                    await u.page
                        .getByRole("button", { name: new RegExp(`^Filter: 60 of 60 nodes, ${edges} of 59 edges`) })
                        .waitFor();
                    await place(u, "Graph");
                    await graphValues(u);
                    await u.page
                        .getByRole("complementary", { name: "Inspector" })
                        .getByRole("group", { name: /^Edges showing/ })
                        .filter({ hasText: `${edges}` })
                        .waitFor();
                }
            },
        );
        await u.step("4. Stress the choice by subtype: turn on the prepared Subtype B card at 0.015", async () => {
            await place(u, "Data");
            await useFilter(u, "Subtype B", true);
            await place(u, "Graph");
            await graphValues(u);
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: /^Nodes showing/ })
                .filter({ hasText: "40" })
                .waitFor();
        });
        await u.step("6. Record the chosen threshold by naming the filter card", async () => {
            await place(u, "Data");
            await filterCard(u, "Threshold")
                .getByRole("button", { name: /^More for / })
                .click();
            await u.page.getByRole("menuitem", { name: /^Rename/ }).click();
            await u.key("Control+a");
            await u.type("Threshold 1.5%");
            await u.key("Enter");
            // the subtype stress test done, its card goes off again before the threshold is kept
            await useFilter(u, "Subtype B", false);
        });
    },

    checks: {
        "the card carrying the rule is named 'Threshold 1.5%' and keeps distance up to 0.015": async (g) => {
            const rule = await g.session((s) => {
                const card = s.visibility.conditions.find((c) => c.name === "Threshold 1.5%");
                return card ? JSON.stringify(card.rule) : null;
            });
            assert.ok(rule, "a card named Threshold 1.5%");
            assert.match(rule, /"attribute":"data\.distance","max":0\.015/);
        },
        "at 0.015 every edge is within the threshold and the whole graph makes 4 components, the largest 20": async (
            g,
        ) => {
            assert.deepEqual(await visibleComponents(g), { nodes: 60, count: 4, largest: 20 });
            assert.ok(
                (await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.distance))).every(
                    (d) => d <= 0.015,
                ),
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Compute pairwise distances from aligned sequences with a generous maximum",
            reason: "distance-threshold-network (no FASTA reader or in-app distance)",
        },
        {
            step: 3,
            action: "Record a per-threshold statistics table and score candidates (largest-to-second ratio, flattening cluster count)",
            reason: "distance-threshold-network (no per-threshold table or scorer); component-analysis (second-largest component not shown)",
        },
        {
            step: 5,
            action: "Prune each node to its nearest neighbor and remove transitive triangle edges",
            reason: "nearest-neighbor-pruning (no per-node strongest-link pruning)",
        },
    ],
    knownBugs: [],
};
