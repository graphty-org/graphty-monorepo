/**
 * W227 Interbank Exposure Network and Contagion: a supervisor loads the June interbank exposures
 * with the bank table, ranks banks by Degree and PageRank, imagines the bank with the largest
 * exposure gone, sizes banks by PageRank and edges by gross exposure, keeps the larger half of the
 * exposures, fixes bank positions and compares the December report before and after. The default
 * cascade, DebtRank and collapsing banks by country (assistant only) are missing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W227.
 * The Join workspace's Before / After switch exists only under the source-steps experiment, so the
 * prepare opens the app with it on (the app reads experiments from its address, ?features=).
 * Differences from the plan, by the source: graphty-element raises no data issue for case variants
 * of a node id (the case check skips the id column; common.json, fix-a-data-issue), and
 * session.data.mergeNodes is refused under source-steps, so 'BANK OF FOO PLC' stays its own node;
 * nothing the deliverable reads depends on it. B flips the preview only in the Join workspace, so the
 * replace draft is opened there (Join +), not over the canvas.
 * Fixtures: fixtures/interbank-exposures-2024-06.csv and fixtures/interbank-exposures-2024-12.csv
 * (21 rows each) and fixtures/interbank-banks.csv (15 banks with x, y). In June the 15 banks with
 * exposures form one component of density 0.1; Bank I lends the largest exposure (476) and is Bank
 * M's only tie, so losing it cuts Bank M off; the median gross exposure is 263. The load is the
 * base open itself, not a project fixture.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
    applyLayout,
    bindStyle,
    csvRows,
    filterCard,
    fixturePath,
    joinOntoNodes,
    loadTables,
} from "../prepare-data.mjs";
import {
    cutOff,
    flipBeforeAfter,
    openCompareDraft,
    removalImpact,
    resultValues,
    runFor,
    showLegend,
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
// the December report's lender > borrower pairs, as the After side should draw them
const DECEMBER = csvRows("interbank-exposures-2024-12.csv")
    .map((r) => `${r.lender} > ${r.borrower}`)
    .sort();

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

/** What the prepare read of the June network before the December draft opened. */
const read = { values: null, june: null, cut: null };

export default {
    id: "W227",
    name: "Interbank Exposure Network and Contagion",
    data: "fixtures/interbank-exposures-2024-06.csv (21 rows), fixtures/interbank-banks.csv; fixtures/interbank-exposures-2024-12.csv as the later report",

    async prepare(p) {
        await withSourceSteps(p);
        await loadTables(p, {
            edges: "interbank-exposures-2024-06.csv",
            roles: { edges: { source: "lender", target: "borrower", weight: "gross", time: "report_date" } },
            directed: true,
        });
        await joinOntoNodes(p, "interbank-banks.csv", "id", ["country", "rwa", "x", "y"]);
        await runFor(p, "degree", "Degree");
        const pagerank = await runFor(p, "pagerank", "PageRank");
        // the run values, the June statistics and the cut-off banks are read before the December
        // draft opens: on its After side the graph read is December's, where Bank F is new and
        // carries no June result
        read.values = {};
        for (const key of ["degree", "pagerank"]) read.values[key] = await resultValues(p, key);
        await removalImpact(p, { nodes: ["Bank I"] });
        read.cut = await cutOff(p);
        read.june = await p.session((s) => {
            const all = s.data.statistics({ scope: "all" });
            return { density: all.density, components: all.components.count };
        });
        await bindStyle(p, "node.size", { run: pagerank, field: "value" });
        await bindStyle(p, "edge.width", "gross");
        await filterCard(p, {
            name: "Largest exposures",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "range", attribute: "data.gross", min: 263 } }],
        });
        await p.session(async (s) => {
            await s.data.setRole({ kind: "node", name: "x" }, "x");
            await s.data.setRole({ kind: "node", name: "y" }, "y");
        });
        await applyLayout(p, "fixed");
        await p.session((s) => s.time.setField({ edges: { start: "data.report_date" } }, { asDates: true }));
        await openCompareDraft(p, {
            file: "interbank-exposures-2024-12.csv",
            text: readFileSync(fixturePath("interbank-exposures-2024-12.csv"), "utf8"),
            replace: true,
            // lender and borrower are not header names graphty-element reads as edge ends (the June
            // load names them as roles too), so the replace names them, as the Join screen's ends do
            import: { edges: { from: { column: "lender" }, to: { column: "borrower" } } },
        });
    },

    async walk(u) {
        await u.step("2. Read the legend card the styling drew", () =>
            // the legend card is a canvas overlay, and the Join workspace the next step opens covers
            // the canvas, so the card's entries are read here, while it is on screen
            showLegend(u, ["Size: PageRank", "Edge width: gross"]),
        );
        await u.step("4. Compare two report dates before and after", () => flipBeforeAfter(u));
    },

    checks: {
        "the legend keys the PageRank size and the gross width": async (g) => {
            const blocks = await g.session((s) => s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b)}`));
            assert.ok(
                blocks.some((b) => b.startsWith("node.size") && /pagerank/i.test(b)),
                JSON.stringify(blocks),
            );
            assert.ok(
                blocks.some((b) => b.startsWith("edge.width") && b.includes("gross")),
                JSON.stringify(blocks),
            );
        },
        "the After side draws the December report's 21 exposures, not June's": async (g) => {
            const st = await drawnSide(g);
            assert.equal(st.side, "after");
            const pairs = st.drawn.map((e) => `${e.source} > ${e.target}`).sort();
            assert.deepEqual(pairs, DECEMBER);
        },
        "every bank carries Degree and PageRank": () => {
            for (const [key, values] of Object.entries(read.values)) {
                assert.equal(Object.keys(values).length, 15, key);
                assert.deepEqual(
                    Object.entries(values).filter(([, v]) => typeof v !== "number"),
                    [],
                    key,
                );
            }
        },
        "the June network is one component of density 0.1": () => {
            assert.ok(Math.abs(read.june.density - 0.1) < 1e-9, `density ${read.june.density}`);
            assert.equal(read.june.components, 1);
        },
        "losing Bank I cuts Bank M off": () => assert.deepEqual(read.cut, ["Bank M"]),
    },

    pending: [
        {
            step: 1,
            action: "Run a threshold default cascade or DebtRank",
            reason: "simulate-a-cascade is missing everywhere",
        },
        {
            step: 3,
            action: "Ask the AI Assistant to collapse banks by country",
            reason: "the AI Assistant needs a cloud provider key and sends data to that provider; acceptance tests run with no key",
        },
    ],
    knownBugs: [],
};
