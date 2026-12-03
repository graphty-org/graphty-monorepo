/**
 * W368 Fact Extraction and Chronologies with a People-Fact-Issue Graph: a fact table (one row per
 * fact with its date, issue, citation, effect and the people it names) made into a people-fact
 * graph: the people column split on ';' into one person node per name, linked to each fact naming
 * them. A card keeps the Termination facts (and the person nodes, which carry no issue value) and
 * facts are colored by effect. The walk opens the Timeline (T) and selects Dana Holt's facts: Find
 * "Dana Holt", Enter, then Neighborhood (G). Running fact extraction over documents is missing.
 *
 * Data: fixtures/facts.csv (f001..f120 across 2024, 15 people; Dana Holt is on f001, f002 and f003,
 * Termination, and f004, Wages).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W368.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { findNode, neighborhood, place } from "../steps.mjs";
import { card, loadWithRoles } from "../fixtures/process-map-state.mjs";

export default {
    id: "W368",
    name: "Fact Extraction and Chronologies with a People-Fact-Issue Graph",
    data: "fixtures/facts.csv (120 facts; Key id, Time date; people split on ';')",

    async prepare(p) {
        await p.openFile("facts.csv");
        await loadWithRoles(p, { nodes: "facts.csv", node: { key: "id" } });
        await p.session(async (s) => {
            // declare-a-field-role, Time on nodes: date, read as dates
            await s.time.setField({ nodes: { start: "data.date" } }, { asDates: true });
            // split-a-multi-value-column: one person node per name, one edge per fact and person
            await s.data.extract(s.data.sources()[0].key, { column: "people", split: ";" });
        });
        // add-a-filter-card: the Termination facts, the person nodes (no issue value) kept
        await card(p, "Termination", "nodes", [
            {
                op: "keep",
                rule: { kind: "categories", attribute: "data.issue", values: ["Termination"], missing: "include" },
            },
        ]);
        await bindStyle(p, "node.color", "effect");
        const r = await p.session((s) => ({
            facts: s.data.nodes().filter((n) => n.citation !== undefined).length,
            nodes: s.data.nodes().length,
        }));
        assert.deepEqual(r, { facts: 120, nodes: 135 }, "120 facts and 15 people");
    },

    async walk(u) {
        await u.step("3. Open the timeline on the fact dates", async () => {
            const dock = u.page.getByRole("region", { name: "Timeline" });
            if (await dock.isVisible()) return;
            await place(u, "Graph");
            await u.key("/");
            await u.key("Escape");
            await u.key("t");
            await dock.waitFor();
        });
        await u.step("5. Select a person and see their facts on the timeline", async () => {
            await findNode(u, "Dana Holt");
            await neighborhood(u, "Dana Holt");
        });
    },

    checks: {
        "the facts' time is their date": async (g) =>
            assert.equal(await g.session((s) => s.time.field?.nodes?.start), "data.date"),
        "Dana Holt is shown, and the Termination card hides her Wages fact": async (g) => {
            const r = await g.session((s) => {
                const id = s.data
                    .nodes()
                    .find((n) => n.citation === undefined && JSON.stringify(n).includes("Dana Holt"))?.id;
                return { shown: s.visibility.nodes.has(id), f004: s.visibility.nodes.has("f004") };
            });
            assert.deepEqual(r, { shown: true, f004: false });
        },
        "the selection is Dana Holt and her Termination facts, each with a citation": async (g) => {
            const r = await g.session((s) => {
                const id = s.data
                    .nodes()
                    .find((n) => n.citation === undefined && JSON.stringify(n).includes("Dana Holt"))?.id;
                return {
                    person: s.selection.nodes.includes(id),
                    facts: s.selection.nodes
                        .filter((n) => n !== id)
                        .map((n) => [String(n), s.data.node(n)?.citation ?? null])
                        .sort(),
                };
            });
            assert.ok(r.person, "Dana Holt is selected");
            assert.deepEqual(
                r.facts.map(([f]) => f),
                ["f001", "f002", "f003"],
            );
            assert.ok(
                r.facts.every(([, c]) => typeof c === "string" && c.length > 0),
                JSON.stringify(r.facts),
            );
        },
        "her facts are colored by effect: harmful in one color, helpful in another": async (g) => {
            const r = await g.session((s) =>
                ["f001", "f002", "f003", "f004"].map((id) => [
                    s.data.node(id).effect,
                    JSON.stringify(s.styles.explain({ node: id }).merged["node.color"]),
                ]),
            );
            assert.deepEqual(
                r.map(([effect]) => effect),
                ["harmful", "harmful", "harmful", "helpful"],
            );
            assert.equal(new Set(r.slice(0, 3).map(([, color]) => color)).size, 1, JSON.stringify(r));
            assert.notEqual(r[0][1], r[3][1], JSON.stringify(r));
        },
        "the timeline marks only her Termination facts' dates as selected": async (g) => {
            const rows = await g.page
                .getByRole("region", { name: "Timeline" })
                .getByRole("table")
                .getByRole("rowheader")
                .allInnerTexts();
            const selected = rows
                .map((row) => [row, Number(/, (\d+) selected$/.exec(row)?.[1] ?? 0)])
                .filter(([, n]) => n > 0);
            assert.equal(
                selected.reduce((sum, [, n]) => sum + n, 0),
                3,
                `three selected facts on the timeline: ${JSON.stringify(rows)}`,
            );
            for (const month of ["Jan", "Feb", "Mar"])
                assert.ok(
                    selected.some(([row]) => row.includes(month)),
                    `${month} 2024 is marked: ${JSON.stringify(selected)}`,
                );
        },
    },

    pending: [
        {
            step: 1,
            action: "Run fact extraction over documents",
            reason: "data-import missing: no extraction; facts are prepared outside",
        },
    ],
    knownBugs: [],
};
