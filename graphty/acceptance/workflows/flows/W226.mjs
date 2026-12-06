/**
 * W226 Input-Output and Trade Network Exposure: an economist loads one year of sector-to-sector
 * flows with the sector table, ranks sectors by PageRank, finds communities, scores exposure, keeps
 * the backbone of the largest flows, sizes edges by value, colors sectors, fixes their positions
 * across years and compares the next year before and after. The square matrix import and Leontief
 * exposure are missing; the score is a stand-in.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W226.
 * The Join workspace's Before / After switch exists only under the source-steps experiment, so the
 * prepare opens the app with it on (the app reads experiments from its address, ?features=).
 * Fixtures: fixtures/io-2020.csv (120 directed rows between 20 sector-country nodes, 20 of them
 * self-loops), fixtures/io-2021.csv (the same rows, 10 values 50 higher) and fixtures/io-nodes.csv
 * (sector, country, x, y). The backbone cutoff, 87, is the 80th percentile of the 2020 values; 26
 * rows reach it. The second year is staged and joined by graphty-element's first suggested match,
 * and the draft is left open for the walk. The load is the base open itself, not a project fixture.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { applyLayout, bindStyle, csvRows, filterCard, fixturePath, legendShows, loadTables } from "../prepare-data.mjs";
import {
    flipBeforeAfter,
    openCompareDraft,
    resultValues,
    runFor,
    score,
    showLegend,
    legendNames,
} from "../prepare-analysis.mjs";

/**
 * Open the app with the source-steps experiment on, beside any the run was given: the app reads its
 * experiments from the address once, as it loads, so this comes before the base open.
 * @param p the prepared state's helpers
 */
async function withSourceSteps(p) {
    const url = new URL(p.page.url());
    const on = new Set((url.searchParams.get("features") ?? "").split(",").filter(Boolean)).add("source-steps");
    url.searchParams.set("features", [...on].join(","));
    await p.page.goto(url.href);
}
const CUTOFF = 87;
// the flows whose value differs between the two years (seller and buyer), with the 2021 value
const CHANGED = (() => {
    const first = new Map(csvRows("io-2020.csv").map((r) => [`${r.seller} ${r.buyer}`, Number(r.value)]));
    return csvRows("io-2021.csv")
        .map((r) => ({ pair: `${r.seller} ${r.buyer}`, value: Number(r.value) }))
        .filter(({ pair, value }) => first.get(pair) !== value);
})();
const ABOVE = 26;
/**
 * For checks: the side of the open draft drawn now, the edges the graph holds on that side, and the
 * draft's edge totals before and after the commit.
 * @param g the readers
 * @returns the side, the drawn edges, and the totals before and after
 */
const drawnSide = (g) =>
    g.session((s) => {
        const draft = s.data.currentDraft();
        const totals = draft?.preview();
        return {
            side: draft?.side,
            drawn: s.data.edges({ scope: "graph" }).map((e) => ({ ...e })),
            before: totals?.before.edges,
            after: totals?.after.edges,
        };
    });

export default {
    id: "W226",
    name: "Input-Output and Trade Network Exposure",
    data: "fixtures/io-2020.csv (120 directed rows) with fixtures/io-nodes.csv (20 nodes); fixtures/io-2021.csv as the second year",

    async prepare(p) {
        await withSourceSteps(p);
        await loadTables(p, {
            edges: "io-2020.csv",
            nodes: "io-nodes.csv",
            roles: {
                nodes: { key: "id" },
                edges: { source: "seller", target: "buyer", weight: "value", time: "year" },
            },
            directed: true,
        });
        const pagerank = await runFor(p, "pagerank", "PageRank");
        await runFor(p, "louvain", "Louvain");
        const degree = await runFor(p, "degree", "Degree");
        await score(p, "Exposure proxy", [pagerank, degree]);
        await filterCard(p, {
            name: "Backbone",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "range", attribute: "data.value", min: CUTOFF } }],
        });
        await bindStyle(p, "edge.width", "value");
        await bindStyle(p, "node.color", "sector");
        await p.session(async (s) => {
            await s.data.setRole({ kind: "node", name: "x" }, "x");
            await s.data.setRole({ kind: "node", name: "y" }, "y");
        });
        await applyLayout(p, "fixed");
        await p.session((s) => s.time.setField({ edges: { start: "data.year" } }, { asDates: false }));
        await openCompareDraft(p, {
            file: "io-2021.csv",
            text: readFileSync(fixturePath("io-2021.csv"), "utf8"),
        });
    },

    async walk(u) {
        await u.step("3. Read the legend card the styling drew", () => showLegend(u));
        await u.step("4. Compare two years (second year joined) before and after", () => flipBeforeAfter(u));
    },

    checks: {
        "the legend names the sector colors and the value width": async (g) => {
            await legendNames(g, ["Color: sector", "Edge width: value"]);
            await legendShows(g, [
                ["node.color", "sector"],
                ["edge.width", "value"],
            ]);
        },
        "the After side shows the 10 changed flows at their 2021 values": async (g) => {
            const st = await drawnSide(g);
            assert.equal(st.side, "after");
            assert.equal(CHANGED.length, 10);
            const shown = CHANGED.map(({ pair }) =>
                st.drawn
                    .filter((e) => `${e.source} ${e.target}` === pair && Number(e.year) === 2021)
                    .map((e) => Number(e.value)),
            );
            assert.deepEqual(
                shown,
                CHANGED.map(({ value }) => [value]),
            );
        },
        "every node carries PageRank, Degree, a Louvain group and the Exposure proxy": async (g) => {
            for (const key of ["pagerank", "degree", "louvain"]) {
                const values = await resultValues(g, key);
                assert.deepEqual(
                    Object.entries(values).filter(([, v]) => v === undefined || v === null),
                    [],
                    key,
                );
            }
            const missing = await g.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => typeof n["Exposure proxy"] !== "number")
                    .map((n) => n.id),
            );
            assert.deepEqual(missing, []);
        },
        "the backbone shows exactly the flows at or above the cutoff, and the overview still counts 120": async (g) => {
            const st = await g.session((s) => ({
                shown: s.data.edges({ scope: "visible" }).map((e) => e.value),
                all: s.data.statistics({ scope: "all" }).edgeCount,
            }));
            assert.equal(st.shown.length, ABOVE);
            assert.ok(st.shown.every((v) => v >= CUTOFF));
            assert.equal(st.all, 120);
        },
        "positions are fixed at the table's x and y": async (g) => {
            const at = await g.session((s) => ({
                id: s.layout.id,
                off: s.data
                    .nodes()
                    .filter((n) => {
                        const pos = s.positions.get(n.id);
                        return !pos || Math.abs(pos.x - n.x) > 1e-6 || Math.abs(pos.y - n.y) > 1e-6;
                    })
                    .map((n) => n.id),
            }));
            assert.equal(at.id, "fixed");
            assert.deepEqual(at.off, []);
        },
    },

    pending: [
        {
            step: 1,
            action: "Open a square input-output matrix directly",
            reason: "import-an-adjacency-matrix is missing: no matrix reader (a Pajek *Matrix section works; a bare CSV matrix is not read)",
        },
        {
            step: 2,
            action: "Compute Leontief direct and total exposure per node",
            reason: "input-output-exposure is missing: no Leontief or exposure analysis",
        },
    ],
    knownBugs: [
        {
            step: "4. Compare two years (second year joined) before and after",
            bug: 11458,
        },
    ],
};
