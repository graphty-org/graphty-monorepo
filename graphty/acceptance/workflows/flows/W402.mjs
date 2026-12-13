/**
 * W402 Protein Sequence Similarity Network Threshold Loop: a sequence similarity network of 12
 * proteins in 3 families. The walk reads the alignment-score distribution on a new edge filter
 * card, raises its lower bound to 40 so the 2 weak between-family edges drop out, and reruns the
 * now out-of-date Connected components result, which then finds the 3 families.
 *
 * Where this differs from the plan: the plan prepares the components run, its colors and the
 * search for A1 after the walk; prepared state can only come before a walk, so they are prepared
 * first and the walk ends by rerunning the components result (the plan's own fallback). Its
 * deliverable reads the node color "by cluster then by SwissProt": the SwissProt binding comes
 * last and is the one in force.
 *
 * Data: fixtures/ssn.xgmml (12 proteins, 17 edges with alignment_score and pident), undirected.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-13.json, W402.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { runFor } from "../prepare-analysis.mjs";
import { filterDone, filterRange, filterStep, newFilter, rerunResult } from "../steps.mjs";
import { binding, groupsOf, layout, runValues, select } from "../fixtures/survey-flow-genetics-state.mjs";

export default {
    id: "W402",
    name: "Protein Sequence Similarity Network Threshold Loop",
    data: "fixtures/ssn.xgmml: 12 proteins in 3 families, 17 edges with alignment_score and pident",

    async prepare(p) {
        await p.openFile("ssn.xgmml");
        assert.deepEqual(await p.session((s) => s.data.count()), { nodes: 12, edges: 17 });
        await layout(p, "force", { seed: 1 });
        const components = await runFor(p, "components", "Connected components");
        await bindStyle(p, "node.color", { run: components });
        await bindStyle(p, "node.color", "SwissProt");
        await select(p, ["A1"]);
    },

    async walk(u) {
        await u.step("1. Read the edge count by alignment score before choosing a threshold", async () => {
            await newFilter(u, "edges", "All");
            await filterStep(u, "alignment_score", "Keep");
            const box = (end) =>
                u.page.getByRole("textbox", { name: `alignment_score ${end}, number`, exact: true }).last();
            await box("from").waitFor();
            // the card's from and to boxes start empty, showing the column's span as their
            // placeholders; the check below holds that span to graphty-element's own count
            const shown = async (end) => [await box(end).inputValue(), await box(end).getAttribute("placeholder")];
            assert.deepEqual(
                [await shown("from"), await shown("to")],
                [
                    ["", "27"],
                    ["", "88"],
                ],
            );
        });
        await u.step("2. Raise the alignment-score lower bound to 40 on that card", async () => {
            await filterRange(u, "alignment_score", { from: 40 });
            await filterDone(u);
        });
        await u.step("rerun the out-of-date Connected components result", () => rerunResult(u, "Connected components"));
        // the rerun leaves Data on its Calculated tab; the card lives in the source's Filters on Sources
        await u.step("read the threshold card in Filters", () =>
            u.page.getByRole("tab", { name: "Sources", exact: true }).click(),
        );
    },

    checks: {
        "the span the new card showed, 27 to 88, is the one graphty-element counts": async (g) => {
            // every edge, not only the 15 the card leaves shown: the app reads the working graph
            const h = await g.session((s) =>
                s.data.histogram({ kind: "edge", name: "alignment_score" }, { scope: "graph" }),
            );
            assert.deepEqual([h.min, h.max], [27, 88], JSON.stringify(h));
        },
        "the card in Filters reads 15 of 17 edges": async (g) =>
            assert.equal(
                await g.page
                    .getByRole("list", { name: "Filters" })
                    .getByRole("group", { name: /, 15 of 17 edges$/ })
                    .count(),
                1,
            ),
        "the 2 between-family edges drop out: 15 edges shown": async (g) => {
            const r = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => Number(e.alignment_score)));
            assert.equal(r.length, 15, JSON.stringify(r));
            assert.ok(r.every((v) => v >= 40));
        },
        "the rerun components result finds 3 clusters of 4, one per family": async (g) => {
            const r = await runValues(g, "components");
            assert.deepEqual([r.status, r.stale], ["succeeded", null]);
            const groups = await groupsOf(g, "components");
            assert.deepEqual(
                groups.map((m) => m.join(" ")),
                ["A1 A2 A3 A4", "B1 B2 B3 B4", "C1 C2 C3 C4"],
            );
        },
        "node color binds SwissProt, the last color the workflow chose, and A1 is selected": async (g) => {
            assert.match(JSON.stringify((await binding(g, "node.color"))?.by), /SwissProt/);
            assert.deepEqual(await g.session((s) => [...s.selection.nodes].map(String)), ["A1"]);
        },
    },

    pending: [],
    knownBugs: [],
};
