/**
 * W191 New-Hire Integration and Retention Tracking: four weeks of collaboration pairs among 12
 * staff, read for how a new hire, Ben Okafor (p02), is tied in during his first week. The date as
 * time, the first week's window, Ben's one-step neighborhood with Ben himself left out and
 * Connected components on what is left are prepared through graphty-element; the checks read them.
 * Per-ego measures, tenure, cohort curves, the side-by-side comparison, the aggregation guard and ego
 * diversity are missing in the app, so this workflow has no step of its own to walk.
 *
 * Differences from the plan, found in the source: a time window never narrows what is visible or what
 * a run reads (graphty-element/src/session/visibility/VisibilityApi.ts, setWindow), so the week is
 * checked through session.time (the window and the count inside it), and Connected components runs on
 * every pair among the nodes the two cards keep. Over these five people that is still p01-p03 only, so
 * the plan's four groups hold.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W191.
 */
import assert from "node:assert/strict";
import { fileText } from "../prepare-data.mjs";

export default {
    id: "W191",
    name: "New-Hire Integration and Retention Tracking",
    data: "fixtures/collab-log.csv (20 dated collaboration pairs) with fixtures/staff.csv joined onto its nodes",

    async prepare(p) {
        await p.openFile("collab-log.csv");
        await p.session(async (s, staff) => {
            const palettes = s.catalog
                .palettes()
                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                .map((palette) => palette.id);
            const file = new File([staff], "staff.csv", { type: "text/csv" });
            await (
                await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
            ).load({
                // node-values, as the join screen passes it: with id and manager both naming people,
                // graphty-element's own guess for the staff list is a table of edges
                join: { shape: "node-values", keys: [{ file: "id", graph: "id" }], columns: ["name", "team", "hired"] },
            });
            // declare-a-field-role: the edge date as time; move-the-timeline-window: the first week
            await s.time.setField({ edges: { start: "data.date" } }, { asDates: true });
            await s.time.window({ from: "2026-09-07", to: "2026-09-14" });
            // filter-to-a-neighborhood around p02, then add-a-filter-card leaving p02 out
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "neighborhood", seeds: ["p02"], depth: 1 },
            });
            await s.visibility.addCondition({
                name: "Ego left out",
                effect: "exclude",
                rule: { kind: "text", reads: "id", mode: "exact", text: "p02" },
            });
            await s.runs.start(
                "components",
                {},
                {
                    style: {
                        name: "Connected components",
                        groups: "layers",
                        groupName: ({ rank, taken }) => {
                            let n = rank;
                            while (taken.includes(`Group ${n}`)) n += 1;
                            return `Group ${n}`;
                        },
                        groupPalettes: palettes,
                    },
                },
            );
        }, fileText("staff.csv"));
    },

    // Every step this workflow has of its own is pending (below).
    async walk() {},

    checks: {
        "the window is the first week, and what is shown inside it is the week's pairs among them": async (g) => {
            const facts = await g.session((s) => ({
                window: s.time.committed && [s.time.committed.from, s.time.committed.to],
                inside: s.time.inside?.edges,
                weekOne: s.data
                    .edges()
                    .filter((e) => s.visibility.edges.has(e.id) && e.date >= "2026-09-07" && e.date < "2026-09-14")
                    .map((e) => [e.source, e.target]),
            }));
            assert.deepEqual(facts.window, [Date.parse("2026-09-07T00:00:00Z"), Date.parse("2026-09-14T00:00:00Z")]);
            assert.deepEqual(
                facts.weekOne,
                [["p01", "p03"]],
                "of the week's six pairs only p01-p03 is among those shown",
            );
            assert.equal(facts.inside, facts.weekOne.length);
        },
        "the neighborhood of p02 reads the whole log: p01, p03, p06, p07 and p09, with p02 left out": async (g) => {
            const { shown, reached } = await g.session(async (s) => {
                const shownNow = [...s.visibility.nodes].sort();
                // a neighborhood walk stays inside what is shown, and "Ego left out" hides p02, its
                // seed: read the walk with that card off, then put the card back
                const card = s.visibility.conditions.find((c) => c.name === "Ego left out");
                await s.visibility.updateCondition(card.id, { on: false });
                const members = [...(await s.selection.members({ neighborsOf: ["p02"], depth: 1 })).nodes];
                await s.visibility.updateCondition(card.id, { on: true });
                return { shown: shownNow, reached: members.filter((id) => id !== "p02").sort() };
            });
            assert.deepEqual(reached, ["p01", "p03", "p06", "p07", "p09"]);
            assert.deepEqual(shown, reached);
        },
        "Connected components finds {p01, p03}, {p06}, {p07} and {p09}": async (g) => {
            const groups = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "components");
                const result = s.results.get(run.id);
                const by = {};
                for (const id of s.visibility.nodes) {
                    const key = result.node(id)?.group;
                    by[key] ??= [];
                    by[key].push(id);
                }
                return Object.values(by)
                    .map((ids) => ids.sort().join(","))
                    .sort();
            });
            assert.deepEqual(groups, ["p01,p03", "p06", "p07", "p09"]);
        },
        "the staff list is on the nodes: p02 is Ben Okafor, hired 2026-09-07": async (g) =>
            assert.deepEqual(await g.session((s) => [s.data.node("p02")?.name, String(s.data.node("p02")?.hired)]), [
                "Ben Okafor",
                "2026-09-07",
            ]),
    },

    pending: [
        {
            step: 8,
            action: "Compute size, intensity and structural diversity per ego per week",
            reason: "missing capability: no per-ego measure table",
        },
        {
            step: 9,
            action: "Compute weeks since hire for each person",
            reason: "missing capability: no formula column",
        },
        {
            step: 10,
            action: "Chart cohort curves over 24 weeks against the tenured benchmark",
            reason: "missing capability: no time-series chart",
        },
        {
            step: 11,
            action: "Compare the new-hire cohort with the tenured group side by side",
            reason: "missing capability: no side-by-side comparison",
        },
        {
            step: 15,
            action: "Keep every output at cohort level",
            reason: "missing capability: no aggregation guard",
        },
        { step: 16, action: "Compute ego diversity measures", reason: "missing capability: no ego diversity measures" },
    ],
    knownBugs: [],
};
