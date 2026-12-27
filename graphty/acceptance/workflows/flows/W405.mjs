/**
 * W405 Coded Segments to a Code Co-occurrence Network, with AI-Assisted Coding: eight codes and
 * their co-occurrence counts for participant groups A and B (and A minus B), laid out once with
 * ForceAtlas2, Louvain on the whole graph, edges as wide as their count, codes sized by segments and
 * colored by family, and two filter cards, "Group A" (on) and "Group B" (off), each keeping that
 * group's edges with a count of at least 3. The walk compares the two groups on one layout by
 * switching the cards in Data place > Filters, then switches back. Coding segments (with or without
 * AI), c-coefficient normalization and reading an edge's quotations are missing in the app.
 *
 * Data: fixtures/codes.graphty.json (codes-nodes.csv and codes-edges.csv loaded with their roles,
 * built by fixtures/build-research-network-projects.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W405.
 */
import assert from "node:assert/strict";

import { hideRunLayers, runFor } from "../prepare-analysis.mjs";
import { applyLayout, bindStyle, csvRows, look, rises } from "../prepare-data.mjs";
import { canvasTool, filterCard, place, useFilter } from "../steps.mjs";

// the fixture's edges of one group with a count of at least 3, as "a-b"
const ROWS = csvRows("codes-edges.csv");
const groupEdges = (group) =>
    ROWS.filter((r) => r.group === group && r.count >= 3)
        .map((r) => `${r.code_a}-${r.code_b}`)
        .sort();

// every node's position at the end of the prepare, to hold the walk's switches against
let before = null;

/**
 * For checks: the shown edges as "a-b:group", sorted.
 * @param g the readers
 * @returns the edges
 */
const shownEdges = (g) =>
    g.session((s) => {
        const shown = s.visibility.edges;
        return s.data
            .edges()
            .filter((e) => shown.has(e.id))
            .map((e) => `${e.source}-${e.target}:${e.group}`)
            .sort();
    });

export default {
    id: "W405",
    name: "Coded Segments to a Code Co-occurrence Network, with AI-Assisted Coding",
    data: "fixtures/codes.graphty.json (8 codes, 30 co-occurrence edges for group A, group B and A minus B)",

    async prepare(p) {
        await p.openProject("codes.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 30]);
        // "one layout" for both groups: the app's Layout settings > "Shown nodes only" (on by default,
        // graphty-element's layout.visibleOnly) lays the shown graph out again on every filter switch,
        // so the reader turns it off first. Done here, before the layout and the cards, because
        // turning it off with a card on lays the whole graph out again and would move every code.
        const { u } = p;
        await u.click(canvasTool(u, "Layout"));
        const popover = u.page.getByRole("dialog", { name: "Layout" });
        await u.click(popover.getByRole("button", { name: "Layout settings", exact: true }));
        const settings = u.page.getByRole("dialog", { name: "Layout settings" });
        const shownOnly = settings.getByRole("checkbox", { name: "Shown nodes only", exact: true });
        if (await shownOnly.isChecked()) await u.click(shownOnly);
        await settings.getByRole("checkbox", { name: "Shown nodes only", exact: true, checked: false }).waitFor();
        await u.key("Escape");
        await settings.waitFor({ state: "hidden" });
        if (await popover.isVisible()) await u.key("Escape");
        await popover.waitFor({ state: "hidden" });
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        const louvain = await runFor(p, "louvain", "Louvain");
        // the reader switches the Louvain groups off in the Style tree, so the family colors show
        // (the run's color layer sits above the Everything layer and would paint over them)
        await hideRunLayers(p, [louvain]);
        await bindStyle(p, "edge.width", "count");
        await bindStyle(p, "node.size", "segments");
        await bindStyle(p, "node.color", "family");
        await p.session(async (s) => {
            const card = (group) => ({
                kind: "all",
                of: [
                    { kind: "categories", attribute: "data.group", values: [group] },
                    { kind: "range", attribute: "data.count", min: 3 },
                ],
            });
            await s.visibility.addCondition({ effect: "keep", name: "Group A", rule: card("A") });
            await s.visibility.addCondition({ effect: "keep", name: "Group B", rule: card("B") });
            const id = s.visibility.conditions.find((c) => c.name === "Group B").id;
            await s.visibility.updateCondition(id, { on: false });
        });
        // fix-a-data-issue: the one issue is the repeated pairs, one edge per group between the same
        // two codes, which the comparison needs, so they stay as they are (Keep, the current choice)
        const repeats = ROWS.length - new Set(ROWS.map((r) => `${r.code_a}-${r.code_b}`)).size;
        assert.deepEqual(await p.session((s) => s.data.issues().map((i) => [i.code, i.count, i.current])), [
            ["repeated-edge", repeats, "keep"],
        ]);
        before = await p.session((s) => Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])));
    },

    async walk(u) {
        await u.step(
            "4. Compare the two participant groups on one layout: switch Group A off and Group B on",
            async () => {
                await place(u, "Data");
                await useFilter(u, "Group A", false);
                await useFilter(u, "Group B", true);
                // with Group B shown, none of Group A's 8 edges is drawn and all 9 of Group B's are:
                // the cards' count chips say so ("8 of 30, 0 shown"; a chip says what is shown only
                // while some of it is hidden). A card whose rule the filter editor cannot read is
                // named by its title alone (issue #11481), so the counts are read from its text.
                await filterCard(u, "Group A")
                    .filter({ hasText: /(?<!\d)8 of 30, 0 shown/ })
                    .waitFor();
                await filterCard(u, "Group B")
                    .filter({ hasText: /(?<!\d)9 of 30(?!,)/ })
                    .waitFor();
            },
        );
        await u.step("5. Switch back to group A", async () => {
            await useFilter(u, "Group B", false);
            await useFilter(u, "Group A", true);
        });
    },

    checks: {
        "with Group A shown, exactly its 8 edges with a count of at least 3 are drawn": async (g) => {
            const want = groupEdges("A").map((e) => `${e}:A`);
            assert.equal(want.length, 8);
            assert.deepEqual(await shownEdges(g), want);
        },
        "the Group B card matches its 9 edges with a count of at least 3": async (g) => {
            const counts = await g.session((s) => {
                const card = s.visibility.conditions.find((c) => c.name === "Group B");
                return s.visibility.conditionCounts().find((c) => c.id === card.id)?.edges?.matched;
            });
            assert.equal(groupEdges("B").length, 9);
            assert.equal(counts, 9);
        },
        "every code keeps its place through both switches": async (g) => {
            const now = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])),
            );
            for (const [id, at] of Object.entries(before))
                for (const axis of ["x", "y", "z"])
                    assert.ok(Math.abs((now[id]?.[axis] ?? 0) - (at?.[axis] ?? 0)) < 1e-6, `${id}.${axis} moved`);
        },
        "edges are never thinner for a larger count": async (g) => {
            const edges = await g.session((s) => s.data.edges());
            rises(edges, await look(g, "edge", "edge.width"), (e) => e.count, "edge width by count");
        },
        "codes are never smaller for more segments": async (g) => {
            const nodes = await g.session((s) => s.data.nodes());
            rises(nodes, await look(g, "node", "node.size"), (n) => n.segments, "node size by segments");
        },
        "codes are colored by family: one color per family, two in all": async (g) => {
            const nodes = await g.session((s) => s.data.nodes());
            const colors = await look(g, "node", "node.color");
            const by = {};
            for (const n of nodes) {
                by[n.family] ??= new Set();
                by[n.family].add(colors[n.id]);
            }
            assert.deepEqual(Object.keys(by).sort(), ["barriers", "supports"]);
            for (const set of Object.values(by)) assert.equal(set.size, 1, JSON.stringify(colors));
            assert.notEqual([...by.barriers][0], [...by.supports][0]);
        },
        "every code carries a Louvain group": async (g) => {
            const groups = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const result = s.results.get(run.id);
                return s.data.nodes().map((n) => result.node(n.id)?.group);
            });
            assert.ok(
                groups.every((v) => v !== undefined && v !== null),
                JSON.stringify(groups),
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Code segments, optionally with AI suggestions approved one by one",
            reason: "missing (coder-provenance): The app has no coding tool; segments arrive already coded",
        },
        {
            step: 2,
            action: "Normalize edges by the c-coefficient",
            reason: "missing (co-occurrence-weighting): Join counts only; no normalization choice",
        },
        {
            step: 3,
            action: "Click an edge to read its quotations",
            reason: "missing (details-on-demand): No drill from an edge to the records behind it",
        },
    ],
    knownBugs: [],
};
