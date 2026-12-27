/**
 * W165 Comparing Networks Across Sites, Seasons and Treatments: one site in one season of a
 * plant-pollinator web, in two rows, drawn with a saved style file. The web is a project fixture
 * (fixtures/build-brain-ecology-projects.mjs, pollination-web.graphty.json); the style file
 * fixtures/pollination.style.json is written by the same builder. Side-by-side panels and link
 * turnover are missing in the app (one graph at a time).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W165.
 * Correction to the plan, from the source: the time window never hides anything
 * (graphty-element/src/session/visibility/VisibilityApi.ts), so the season's edges are the shown
 * edges not outside the window.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The shown edges inside the time window, as "plant-animal", sorted.
 * @param g the readers
 * @returns the pairs
 */
const shownInWindow = (g) =>
    g.session(async (s) => {
        const outside = await s.scope.resolve({
            define: { kind: "rule", where: { kind: "state", state: "outsideWindow" }, reading: "clipped" },
        });
        return s.data
            .edges({ scope: "visible" })
            .filter((e) => !outside.edges.has(e.id))
            .map((e) => `${e.source}-${e.target}`)
            .sort();
    });

export default {
    id: "W165",
    name: "Comparing Networks Across Sites, Seasons and Treatments",
    data: "fixtures/pollination-web.graphty.json (built by fixtures/build-brain-ecology-projects.mjs) and fixtures/pollination.style.json",

    async prepare(p) {
        await p.openProject("pollination-web.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [9, 12],
            "the fixture is what its builder makes",
        );
        await p.session(
            async (s, style) => {
                // add-a-filter-card
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "categories", attribute: "data.site", values: ["S2"] },
                    name: "Site S2",
                });
                // declare-a-field-role (time) and move-the-timeline-window: May 2026
                await s.time.setField({ edges: { start: "data.date" } }, { asDates: true });
                await s.time.window({ from: "2026-05-01", to: "2026-05-31T23:59:59" });
                // apply-a-layout: Two columns by level
                await s.layout.set("bipartite", { options: { groupBy: "data.level" } });
                await s.layout.settle();
                // export-and-reuse-styles: the saved style file applied
                await s.styles.applyTemplate(JSON.parse(style));
            },
            readFileSync(join(here, "../fixtures/pollination.style.json"), "utf8"),
        );
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "the shown visits are site S2's in May 2026": async (g) =>
            assert.deepEqual(await shownInWindow(g), ["P1-A3", "P2-A4", "P3-A5", "P4-A3"]),
        "the style file's layers are in place: bees one color, flies another": async (g) => {
            const by = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes())
                    out[n.group] = (out[n.group] ?? new Set()).add(
                        JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]),
                    );
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            assert.equal(by.bee.length, 1, JSON.stringify(by));
            assert.equal(by.fly.length, 1, JSON.stringify(by));
            assert.notEqual(by.bee[0], by.fly[0]);
        },
        "plants sit in one row and animals in another": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes().map((n) => ({ level: n.level, at: s.positions.get(n.id) })),
            );
            const line = (axis) => {
                const of = (level) => new Set(rows.filter((r) => r.level === level).map((r) => r.at[axis].toFixed(3)));
                const plant = of("plant");
                const animal = of("animal");
                return plant.size === 1 && animal.size === 1 && [...plant][0] !== [...animal][0];
            };
            assert.ok(line("y") || line("x"), JSON.stringify(rows));
        },
    },

    pending: [
        {
            step: 1,
            action: "Show sites side by side with shared ordering",
            reason: "pending: missing (shared step compare-networks-side-by-side): one graph at a time",
        },
        {
            step: 2,
            action: "Partition link turnover into species turnover and rewiring",
            reason: "pending: missing (shared step compare-networks-side-by-side)",
        },
    ],
    knownBugs: [],
};
