/**
 * W2038 Court-by-Time Citation Map of a Case Search Result: 40 decisions placed by year across and
 * by court level down (the X and Y roles, kept positions), sized by how often they are cited, their
 * citations colored by treatment and filtered to the negative ones (distinguished, overruled), with
 * decision C12 selected. All of that is prepared through graphty-element; the walk shows the legend
 * for the figure. Taking a result list from a host page, handing the clicked case back to it, and an
 * edge tooltip with the citing sentence are pending.
 *
 * Data: fixtures/court-decisions.csv and fixtures/court-citations.csv (from
 * fixtures/make-law-genealogy-evidence-files.mjs), built into fixtures/court-map.graphty.json by
 * fixtures/build-law-genealogy-evidence-projects.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W2038.
 */
import assert from "node:assert/strict";

import { legendNames } from "../prepare-analysis.mjs";
import { bindStyle, csvRows, legendShows, look } from "../prepare-data.mjs";
import { legend } from "../steps.mjs";

const DECISIONS = csvRows("court-decisions.csv");

export default {
    id: "W2038",
    name: "Court-by-Time Citation Map of a Case Search Result",
    data: "fixtures/court-map.graphty.json: 40 decisions (year, court, level, citations) and 70 citations (treatment, sentence)",

    async prepare(p) {
        await p.openProject("court-map.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [40, 70],
        );
        // declare-a-field-role X year and Y level, then apply-a-layout: kept positions
        await p.session(async (s) => {
            await s.data.setRole({ kind: "node", name: "year" }, "x");
            await s.data.setRole({ kind: "node", name: "level" }, "y");
            await s.layout.set("fixed");
            await s.layout.settle();
        });
        await bindStyle(p, "node.size", "citations");
        await bindStyle(p, "edge.color", "treatment");
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Negative treatments",
                rule: { kind: "categories", attribute: "data.treatment", values: ["overruled", "distinguished"] },
            });
            await s.selection.apply({ nodes: ["C12"] }, "replace", { cause: "user" });
        });
    },

    async walk(u) {
        await u.step("4. Show the legend for the figure", () => legend(u));
    },

    checks: {
        "the key card names the treatments and the citation size scale": async (g) => {
            await legendShows(g, [
                ["node.size", "citations"],
                ["edge.color", "treatment"],
            ]);
            // The plan lists followed too, but the filter hides every followed citation, and a categorical
            // block keeps only the categories among what is shown (graphty-element
            // src/session/styles/legend.ts, LegendSources.shown), so the key card names the two left.
            await legendNames(g, ["distinguished", "overruled"]);
            const text = await g.page.getByRole("region", { name: "Legend" }).innerText();
            assert.doesNotMatch(text, /\bfollowed\b/, text);
        },
        "x grows with the year and the decisions of one level share one y": async (g) => {
            // A keep condition on an edge value keeps the matching edges and the nodes at their ends
            // (graphty-element docs/guide/filter-conditions.md, "Edge values"), so the 13 decisions no
            // negative citation touches are hidden and unplaced; the 27 shown ones are laid out.
            const at = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, s.positions.get(n.id)])),
            );
            const shown = DECISIONS.filter((d) => at[d.id] !== undefined);
            assert.equal(shown.length, 27, JSON.stringify(Object.keys(at)));
            const byYear = [...shown].sort((a, b) => a.year - b.year);
            for (let i = 1; i < byYear.length; i++) {
                const [a, b] = [byYear[i - 1], byYear[i]];
                if (a.year < b.year)
                    assert.ok(at[a.id].x < at[b.id].x, `${a.id} (${a.year}) left of ${b.id} (${b.year})`);
                else assert.equal(at[a.id].x, at[b.id].x, `${a.id} and ${b.id} share a year`);
            }
            const yOf = {};
            for (const d of shown) {
                yOf[d.level] ??= at[d.id].y;
                assert.equal(at[d.id].y, yOf[d.level], `${d.id} on level ${d.level}'s line`);
            }
            assert.equal(new Set(Object.values(yOf)).size, 3, "three levels, three lines");
        },
        "edge color follows treatment, one color for each of the three": async (g) => {
            // Every citation, the followed ones the filter hides included.
            const colors = await look(g, "edge", "edge.color", "graph");
            const treatments = await g.session((s) => s.data.edges({ scope: "graph" }).map((e) => [e.id, e.treatment]));
            const by = {};
            for (const [id, t] of treatments) {
                by[t] ??= new Set();
                by[t].add(colors[id]);
            }
            assert.deepEqual(Object.keys(by).sort(), ["distinguished", "followed", "overruled"]);
            for (const set of Object.values(by)) assert.equal(set.size, 1);
            assert.equal(new Set(Object.values(by).map((set) => [...set][0])).size, 3);
        },
        "the 20 negative citations are shown (12 distinguished and 8 overruled)": async (g) =>
            assert.equal(await g.session((s) => s.data.edges({ scope: "visible" }).length), 20),
        "C12 is selected": async (g) => assert.deepEqual(await g.session((s) => [...s.selection.nodes]), ["C12"]),
    },

    pending: [
        {
            step: 1,
            action: "Open the map from a host page's result list",
            reason: "element-only: follow-a-host-active-item (the app takes no result list from a host page)",
        },
        {
            step: 2,
            action: "Hover a citation line to read the citing sentence",
            reason: "edge tooltips exist only behind the file-styles experiment (add-a-tooltip, edge variant) and the app shows no hovered-edge readout",
        },
        {
            step: 3,
            action: "Hand the clicked case back to the top of the host's result list",
            reason: "element-only: follow-a-host-active-item (no host output)",
        },
    ],
    knownBugs: [],
};
