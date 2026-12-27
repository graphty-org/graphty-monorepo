/**
 * W209 Coordinated Behavior Network Detection: seven accounts linked when they shared the same
 * item, kept where two accounts shared at least two items, grouped (connected components, then
 * Louvain and eigenvector on what is left once singletons are hidden), colored by component and
 * widened by the shared count. All of it is prepared through graphty-element. The walk switches the
 * threshold card off, reads the shared-count distribution on a new edge layer's condition card,
 * switches the card on again and shows the legend. The time-window co-action rule, TF-IDF
 * weighting, membership change by cutoff and the shared items behind an edge are missing in the app.
 *
 * Differences from the plan, found in the source: "Open a file" on the one-column account table reads
 * it as edges with no ends and draws no graph (issue #11090), so another file is the base open and
 * the account table is loaded over it with its role set (each row a node, keyed by id); the shares
 * are joined onto the accounts as a link join (shape "link", linked by item, its derived "shared"
 * count column named "weight"), without staging them: staging needs the source-steps experiment
 * and adds nothing to the projection.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W209.
 */
import assert from "node:assert/strict";

import { hideRunLayers } from "../prepare-analysis.mjs";
import { cardHistogram, fileText, legendMatches } from "../prepare-data.mjs";
import { cardShows, edgeCondition, filterCard, newLayer, toggleLegend } from "../steps.mjs";

/**
 * The At least 2 shared card's switch in the Data place's Filters, clicked and seen to move.
 * @param u the user's hands
 * @param on whether the click switches the card on
 */
async function thresholdSwitch(u, on) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    // a resting card's box is named "Use" (graphty/src/workspace/data-place/Filters.tsx), inside the
    // card's group, which carries the card's name
    const card = filterCard(u, "At least 2 shared");
    await u.click(card.getByRole("checkbox", { name: "Use", exact: true, checked: !on }));
    await card.getByRole("checkbox", { name: "Use", exact: true, checked: on }).waitFor();
}

// graphty-element's histogram of the shared count over all 7 projected ties, read at the end of the
// prepare: with the threshold card off, the condition card must draw these bars
let histogram = null;

export default {
    id: "W209",
    name: "Coordinated Behavior Network Detection",
    data: "fixtures/accounts.csv (7 accounts) with fixtures/shares.csv linked onto them by shared item",

    async prepare(p) {
        // the base open: "Open a file" on accounts.csv draws no graph (issue #11090)
        await p.openFile("actor-ties.csv");
        await p.session(
            async (s, { accounts, shares }) => {
                const palettes = s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id);
                const style = (name) => ({
                    name,
                    groups: "layers",
                    groupName: ({ rank, taken }) => {
                        let n = rank;
                        while (taken.includes(`Group ${n}`)) n += 1;
                        return `Group ${n}`;
                    },
                    groupPalettes: palettes,
                });
                const bind = async (target, channel, spec) => {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const proposal = s.styles.proposeEncoding({ ...spec, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
                };
                // load-tables-with-column-roles: each row of the account table is a node, keyed by id
                const rows = new File([accounts], "accounts.csv", { type: "text/csv" });
                const table = await s.data.prepare({ config: { file: rows }, name: rows.name }, { guess: "values" });
                await table.load({
                    mapping: { tables: { rows: { rowsAre: "nodes", key: "id" } } },
                    directed: false,
                    mode: "replace",
                });
                await s.config.set({ data: { directed: false } });
                // project-shared-value-edges: accounts linked by the items they shared
                const file = new File([shares], "shares.csv", { type: "text/csv" });
                const link = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
                await link.load({
                    join: {
                        keys: [{ file: "account", graph: "id" }],
                        shape: "link",
                        link: { columns: ["item"], as: "edges", minShared: 1 },
                        // a link edge's count column is derived as "shared"; the reader names it weight
                        names: { shared: "weight" },
                    },
                });
                // a keep condition on an edge column keeps by default only the nodes at the ends of
                // the edges it keeps (graphty-element's visibility/conditions.ts), which would hide a6
                // and a7 before the components run; the threshold prunes ties, not accounts, so it
                // keeps every node ("all") and the singletons are left for "No singletons" to hide
                await s.visibility.addCondition({
                    name: "At least 2 shared",
                    effect: "keep",
                    rule: { kind: "range", attribute: "data.weight", min: 2, nodes: "all" },
                });
                const components = await s.runs.start("components", {}, { style: style("Connected components") });
                await s.visibility.addCondition({
                    name: "No singletons",
                    effect: "exclude",
                    rule: { kind: "degree", min: 0, max: 0 },
                });
                await s.runs.start("louvain", {}, { seed: 1, style: style("Louvain") });
                await s.runs.start("eigenvector", {}, { style: style("Eigenvector") });
                // a community run publishes each node's group as "group" (graphty-element's catalog)
                await bind("node", "node.color", { run: components.runId, field: "group" });
                await bind("edge", "edge.width", { column: { kind: "edge", name: "weight" } });
            },
            { accounts: fileText("accounts.csv"), shares: fileText("shares.csv") },
        );
        // The runs' layers sit above the Everything layer and color every node they group, so the
        // color by component would be painted over: the reader switches the runs' layers off.
        await hideRunLayers(p, await p.session((s) => s.runs.list().map((r) => r.id)));
        histogram = await cardHistogram(p, "data.weight", "graph");
    },

    async walk(u) {
        await u.step("5. Read the edge weight histogram", async () => {
            await thresholdSwitch(u, false);
            await u.page
                .getByRole("toolbar", { name: "Places" })
                .getByRole("button", { name: "Graph", exact: true })
                .click();
            await newLayer(u);
            await edgeCondition(u, "weight");
            await cardShows(
                u,
                "weight",
                histogram.bins.map((bin) => bin.count),
            );
            // Escape closes only the innermost open thing (the value picker the condition left focus
            // in), so the editor, a modal over the Places toolbar, stays open: its Cancel closes it
            const editor = u.page.getByRole("dialog", { name: /^Layer 1 \/ Which edges/ });
            await editor.getByRole("button", { name: "Cancel", exact: true }).click();
            await editor.waitFor({ state: "detached" });
            await thresholdSwitch(u, true);
        });
        await u.step("16. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown with node color by component and edge width by shared count": async (g) => {
            await legendMatches(g);
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({
                    channel: b.channel,
                    path: JSON.stringify(b.field?.path ?? null),
                    facts: b.facts.map((f) => f.code),
                })),
            );
            assert.ok(
                blocks.some(
                    (b) =>
                        b.channel === "node.color" &&
                        b.path.includes("components") &&
                        !b.facts.includes("legend.painted-over"),
                ),
                JSON.stringify(blocks),
            );
            assert.ok(
                blocks.some((b) => b.channel === "edge.width" && b.path.includes("weight")),
                JSON.stringify(blocks),
            );
        },
        "the projection: 7 accounts and 7 edges, four sharing 2 items and a6's three sharing 1": async (g) => {
            const edges = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .map((e) => `${[e.source, e.target].sort().join("-")}:${Number(e.weight)}`)
                    .sort(),
            );
            assert.deepEqual(edges, ["a1-a2:2", "a1-a3:2", "a1-a6:1", "a2-a3:2", "a2-a6:1", "a3-a6:1", "a4-a5:2"]);
            assert.equal(await g.session((s) => s.data.nodes({ scope: "graph" }).length), 7);
        },
        "the card's histogram (its bars waited for in the walk, card off) is all 7 ties: 4 sharing 2 items and 3 sharing 1":
            () => {
                const count = (from, to) =>
                    histogram.bins.filter((b) => b.from <= from && b.to >= to).reduce((n, b) => n + b.count, 0);
                assert.equal(
                    histogram.bins.reduce((n, b) => n + b.count, 0),
                    7,
                    JSON.stringify(histogram),
                );
                assert.equal(count(1, 1), 3, JSON.stringify(histogram));
                assert.equal(count(2, 2), 4, JSON.stringify(histogram));
            },
        "the card is on again after the walk": async (g) =>
            assert.equal(
                await g.session((s) => s.visibility.conditions.find((c) => c.name === "At least 2 shared")?.on),
                true,
            ),
        "Connected components found {a1, a2, a3}, {a4, a5}, {a6} and {a7}": async (g) => {
            const groups = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "components");
                const result = s.results.get(run.id);
                const by = {};
                for (const n of s.data.nodes({ scope: "graph" })) {
                    const key = result.node(n.id)?.group;
                    by[key] ??= [];
                    by[key].push(n.id);
                }
                return Object.values(by)
                    .map((ids) => ids.sort().join(","))
                    .sort();
            });
            assert.deepEqual(groups, ["a1,a2,a3", "a4,a5", "a6", "a7"]);
        },
        "No singletons reads degree over the whole graph: it hides a7 but not a6": async (g) =>
            assert.deepEqual(await g.session((s) => [s.visibility.isVisible("a7"), s.visibility.isVisible("a6")]), [
                false,
                true,
            ]),
        "the components run's record names the threshold card in its scope": async (g) => {
            const record = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "components");
                return JSON.stringify(s.runs.get(run.id).record);
            });
            assert.match(record, /At least 2 shared|data\.weight/);
        },
    },

    pending: [
        {
            step: 2,
            action: "Count only shared actions inside a time window in seconds",
            reason: "missing capability: no time-window co-action rule",
        },
        {
            step: 3,
            action: "Weight shared items by TF-IDF so viral items count less",
            reason: "missing capability: no TF-IDF weighting",
        },
        {
            step: 8,
            action: "Watch group membership change as the cutoff moves",
            reason: "missing capability: no membership-by-cutoff view",
        },
        {
            step: 19,
            action: "Trace an edge to the criterion and shared items that created it",
            reason: "missing capability: no records behind an edge",
        },
    ],
    knownBugs: [],
};
