/**
 * W89 Search, Expand and Path-Find in a Consortium Leak Graph: officers, entities, intermediaries
 * and addresses from a leak, with relationship edges. A journalist searches a name, checks a list
 * of names against the graph, expands a hit to its second degree, finds the path between two names
 * and notes the reporting behind a hop.
 *
 * Where the plan differs from the run: the plan runs with the source-steps experiment, which stages
 * the names table in the Sources list. The acceptance runner opens the app with the experiments of
 * the whole run, none here, so the names table is added the default way: Data place > Add source >
 * File... opens the join screen, whose Join tab matches it to the nodes' name and counts the rows.
 * That step is walked last, so the join screen is still open for its check to read.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W89.
 */
import assert from "node:assert/strict";

import { notesOn, routeOf } from "../prepare.mjs";

import { loadTables } from "../prepare-data.mjs";
import { filterToNeighbors, find, noteOnNode, pathTo, place, useFilter } from "../steps.mjs";

const NOTE = "nominee service; confirmed by registry extract";

export default {
    id: "W89",
    name: "Search, Expand and Path-Find in a Consortium Leak Graph",
    data: "fixtures/leak-nodes.csv (60 nodes), fixtures/leak-edges.csv and fixtures/names-to-check.csv (5 names)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "leak-nodes.csv",
            edges: "leak-edges.csv",
            roles: {
                nodes: { key: "id", label: "name" },
                edges: { source: { column: "source" }, target: { column: "target" }, kind: "rel" },
            },
            directed: false,
        });
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [60, 62]);
    },

    async walk(u) {
        await u.step("1. Search one name", async () => {
            await place(u, "Graph");
            await u.page.getByRole("combobox", { name: "Find" }).click();
            await u.type("Loera");
            await u.page
                .getByRole("listbox", { name: "Find results" })
                .getByRole("option", { name: "Joaquin Guzman Loera", exact: true })
                .waitFor();
            await u.key("Escape");
        });
        await u.step("4. Expand a hit to its second degree", async () => {
            await find(u, "Head of State A");
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("button", { name: /^Degree/ })
                .click();
            await u.page.getByRole("spinbutton", { name: "Hops" }).click();
            await u.key("Control+a");
            await u.type("2");
            await u.key("Tab");
            // the list grows to the 5 nodes within two hops before the filter takes it
            await u.page.getByRole("group", { name: "Head of State A and 5 connections" }).waitFor();
            await filterToNeighbors(u);
            // Head of State A, E5 and N04, and I2, N05 and N03 a hop further
            await u.page.getByRole("button", { name: /^Filter: 6 of 60 nodes/ }).waitFor();
        });
        await u.step("5. Find the path between two names", async () => {
            await place(u, "Data");
            await useFilter(u, null, false);
            await find(u, "Head of State A");
            await pathTo(u, "Coral Nine Corp");
        });
        await u.step("7. Note the reporting behind a hop", async () => {
            await find(u, "Harbor Nominees SA");
            await noteOnNode(u, NOTE);
        });
        await u.step("3. Batch-check a list of names against the graph", async () => {
            await place(u, "Data");
            await u.click("Add source");
            await u.upload(u.page.getByRole("menuitem", { name: "File..." }), "names-to-check.csv");
            const join = u.page.getByRole("region", { name: "Join names-to-check.csv" });
            await join.getByRole("tab", { name: "Join", exact: true }).click();
            await join.getByRole("combobox", { name: "Match graph value" }).click();
            await u.page
                .getByRole("listbox", { name: "Graph value" })
                .getByRole("option", { name: "name", exact: true })
                .click();
            await join.getByRole("button", { name: "Match options" }).click();
            await u.page
                .getByRole("dialog", { name: "Match options" })
                .getByText("Ignore case", { exact: true })
                .click();
            await u.click("Close Match options");
        });
    },

    checks: {
        "the join screen counts 2 names matched and 3 not in the graph": async (g) => {
            const counts = g.page
                .getByRole("region", { name: "Join names-to-check.csv" })
                .getByRole("list", { name: "Matches" });
            assert.ok(
                await counts
                    .getByRole("listitem")
                    .filter({ hasText: /(^|\D)2 matched/ })
                    .isVisible(),
                await counts.innerText(),
            );
            assert.ok(
                await counts
                    .getByRole("listitem")
                    .filter({ hasText: /\b3\b.*not in/ })
                    .isVisible(),
                await counts.innerText(),
            );
        },
        "the path is the planted chain: Head of State A, E5, I2, C9": async (g) =>
            assert.deepEqual(await routeOf(g), ["P1", "E5", "I2", "C9"]),
        "the note is attached to I2": async (g) => {
            assert.deepEqual(await notesOn(g, "I2"), [NOTE]);
        },
    },

    pending: [
        {
            step: 2,
            action: "Fuzzy and transliteration matching ('Joaquin Loera' surfaces 'Joaquin Guzman Loera')",
            reason: "search (partial: no fuzzy or variant matching); batch-name-matching",
        },
        {
            step: 6,
            action: "Restrict the path to relationship types with a hop limit",
            reason: "shortest-path (partial: the Path form has no edge-type restriction or hop limit)",
        },
        {
            step: 8,
            action: "Judge whether a link is current from its inactivation date",
            reason: "temporal-validity (no as-of reading of edge validity beyond a time window on nodes)",
        },
    ],
    knownBugs: [
        {
            check: "the join screen counts 2 names matched and 3 not in the graph",
            bug: 11090,
        },
    ],
};
