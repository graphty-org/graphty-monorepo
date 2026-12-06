/**
 * W228 Venture Syndication Network Over Rolling Windows: a researcher studies which venture firms
 * invest together, five years at a time. The firm-to-firm syndicate ties are loaded with their round
 * dates, exit rates joined, the window set to 2010-2014, Degree, Eigenvector and Betweenness run and
 * combined, isolated firms hidden and firms sized by Degree. The walk sets the timeline to rerun the
 * measures when the window moves and steps it forward a year. Directed lead-to-member edges are
 * missing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W228.
 * Differences from the plan: the plan builds the syndicate graph inside the app (a two-pass project
 * fixture: the 'Sequoia Capital' merge with the source-steps experiment off, then the shared-company
 * projection with it on). The projection is proven by the project-shared-value-edges shared test, so
 * here its result is the data: fixtures/syndicate-ties.csv is one tie per pair of firms that
 * invested in the same company (firm_a, firm_b, company, round_date; 'Sequoia Capital' read as
 * Sequoia), derived from fixtures/syndicate-rounds.csv (90 rounds): every pair of firms in one
 * company's rounds is a tie, dated with that company's round. The lead
 * arrowheads are not prepared, since the directed lead edges they would draw are pending. The window
 * steps by a year (the step is set; the default "auto" is picked from the data).
 * Firm17 makes the most rounds; its degree is 2 in 2010-2014 and 4 in 2011-2015 (worked out from the
 * file, as are the second window's degrees below).
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, filterCard, joinOntoNodes, loadTables } from "../prepare-data.mjs";
import { resultValues, runFor, score } from "../prepare-analysis.mjs";

const TOP = "Firm17";
// each firm's degree among the ties dated 2011-01-01 to 2015-12-31
const SECOND_WINDOW = {
    Firm01: 4,
    Firm02: 7,
    Firm03: 3,
    Firm04: 2,
    Firm05: 7,
    Firm06: 3,
    Firm07: 1,
    Firm08: 7,
    Firm09: 7,
    Firm10: 10,
    Firm11: 4,
    Firm12: 9,
    Firm13: 3,
    Firm14: 8,
    Firm15: 2,
    Firm16: 4,
    Firm17: 4,
    Firm19: 1,
    Sequoia: 6,
};
// the top firm's values in the first window, read at the end of the prepare
const first = { degree: null, eigenvector: null };

export default {
    id: "W228",
    name: "Venture Syndication Network Over Rolling Windows",
    data: "fixtures/syndicate-ties.csv (124 firm-to-firm ties, derived from fixtures/syndicate-rounds.csv) and fixtures/firm-exits.csv",

    async prepare(p) {
        await loadTables(p, {
            edges: "syndicate-ties.csv",
            roles: { edges: { source: "firm_a", target: "firm_b", time: "round_date" } },
            directed: false,
        });
        await p.session(async (s) => {
            await s.time.setField({ edges: { start: "data.round_date" } }, { asDates: true });
            await s.time.setSettings({ step: "year", mode: "sliding" });
            await s.time.window({ from: "2010-01-01", to: "2014-12-31" });
        });
        const degree = await runFor(p, "degree", "Degree");
        const eigenvector = await runFor(p, "eigenvector", "Eigenvector");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        await score(p, "Centrality score", [degree, eigenvector, betweenness]);
        await joinOntoNodes(p, "firm-exits.csv", "id", ["exit_rate"]);
        await filterCard(p, {
            name: "Tied in window",
            side: "nodes",
            steps: [{ op: "except", rule: { kind: "isolated" } }],
        });
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await bindStyle(p, "node.size", { run: degree, field: "value" });
        Object.assign(
            first,
            await p.session(
                (s, o) => ({
                    degree: s.styles.valueAt({ node: o.top }, s.results.path(o.degree)),
                    eigenvector: s.styles.valueAt({ node: o.top }, s.results.path(o.eigenvector)),
                }),
                { top: TOP, degree, eigenvector },
            ),
        );
    },

    async walk(u) {
        await u.step("2. Rerun centrality as the window moves", async () => {
            await u.key("t");
            const dock = u.page.getByRole("region", { name: "Timeline" });
            await dock.waitFor();
            await u.click(dock.getByRole("button", { name: /^Timeline settings/ }));
            await u.page
                .getByRole("radiogroup", { name: "When window moves" })
                .getByText("Rerun", { exact: true })
                .click();
            await u.key("Escape");
            await u.click(dock.getByRole("button", { name: "Step forward", exact: true }));
        });
    },

    checks: {
        "the timeline reruns results when the window moves": async (g) =>
            assert.equal(await g.session((s) => s.time.settings.results), "rerun"),
        "the window is the second five-year window, 2011 to 2015": async (g) => {
            const now = await g.session((s) => ({ from: s.time.current.from, to: s.time.current.to }));
            const year = (t) => new Date(typeof t === "number" ? t : Date.parse(t)).getUTCFullYear();
            assert.deepEqual([year(now.from), year(now.to)], [2011, 2015], JSON.stringify(now));
        },
        "the top firm's Degree and Eigenvector changed with the window, and no run is stale": async (g) => {
            const degree = await resultValues(g, "degree");
            const eigenvector = await resultValues(g, "eigenvector");
            assert.notEqual(degree[TOP], first.degree, `degree ${degree[TOP]}`);
            assert.notEqual(eigenvector[TOP], first.eigenvector, `eigenvector ${eigenvector[TOP]}`);
            const stale = await g.session((s) =>
                s.runs
                    .list()
                    .filter((r) => r.stale)
                    .map((r) => r.algorithm),
            );
            assert.deepEqual(stale, []);
        },
        "only the firms tied in the window show, each with the measures": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => ({ id: String(n.id), score: n["Centrality score"], exit: n.exit_rate })),
            );
            // a firm with no tie in the window is hidden: exactly the firms tied in 2011-2015 show
            assert.deepEqual(shown.map((firm) => firm.id).sort(), Object.keys(SECOND_WINDOW).sort());
            for (const firm of shown) {
                assert.equal(typeof firm.score, "number", `${firm.id} Centrality score`);
                assert.equal(typeof firm.exit, "number", `${firm.id} exit_rate`);
            }
        },
        "each firm tied in the window carries its second-window degree": async (g) => {
            const degree = await resultValues(g, "degree");
            for (const [id, expected] of Object.entries(SECOND_WINDOW))
                assert.equal(degree[id], expected, `${id} degree`);
        },
    },

    pending: [
        {
            step: 1,
            action: "Build directed lead-to-member edges per round",
            reason: "role-directed-projection is missing: no directed projection by a lead rule",
        },
    ],
    // graphty-element issue 11098: a rerun reads the whole graph, never the events inside the window
    knownBugs: [
        { check: "the top firm's Degree and Eigenvector changed with the window, and no run is stale", bug: 11098 },
        { check: "each firm tied in the window carries its second-window degree", bug: 11098 },
        // graphty-element: time is designated on edges only, so time.window keeps nodes at the ends of
        // edges inside the window (nodes: "ends"), yet after the step to 2011-2015 Firm18, whose ties
        // are dated 2010 and 2016, still shows
        {
            check: "only the firms tied in the window show, each with the measures",
            bug: 11553,
        },
    ],
};
