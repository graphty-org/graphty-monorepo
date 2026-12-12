/**
 * W11 Supply Chain Risk Assessment: a directed delivery network with site facts joined on, the
 * single-sourced sites kept, the sites upstream of two pantries marked, a map, the central
 * warehouse's removal simulated and an Exposure score that drives node color, and the legend. The
 * test prepares the state and walks the legend; AND/OR propagation, the per-region scenario batch
 * and collapsing a region are pending.
 *
 * Data: design/ui/studio/tool/files/deliveries.csv (13 sites P01 to P13, 19 rows; P03,P10 twice)
 * and design/ui/studio/tool/files/pantries.csv (P01 to P12, so P13 is unmatched).
 *
 * The plan's "upstream of P05 and upstream of P09" is the hops rule read against the edges'
 * direction ("in") from each pantry, both at once; on this file that is P01 alone, the warehouse
 * that supplies both.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W11.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { hideRunLayers, showLegend } from "../prepare-analysis.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's text, found as u.file finds it: fixtures/ first, then the design studio's files.
 * (The test cannot import the runner's own fileOf: the runner imports this file.)
 * @param name the file's name
 * @returns its text
 */
const textOf = (name) => {
    const own = join(here, "../fixtures", name);
    return readFileSync(existsSync(own) ? own : join(here, "../../../../design/ui/studio/tool/files", name), "utf8");
};

/**
 * The nodes upstream of both P05 and P09. A "hops" leaf is valid only as a step of a "union" rule
 * (graphty-element docs/guide/selection-steps.md): one branch over the whole graph (the
 * 'Single-sourced' card hides P01) keeps what reaches P05 and then what reaches P09.
 */
const SHARED_UPSTREAM = {
    kind: "union",
    side: "nodes",
    within: "graph",
    branches: [
        {
            start: "all",
            steps: [
                { op: "keep", rule: { kind: "hops", direction: "in", of: { nodes: ["P05"] } } },
                { op: "keep", rule: { kind: "hops", direction: "in", of: { nodes: ["P09"] } } },
            ],
        },
    ],
};

export default {
    id: "W11",
    name: "Supply Chain Risk Assessment",
    data: "deliveries.csv (from,to,trips; 13 sites, 19 directed rows) and pantries.csv (id,site,zip,opened,lat,lon,families,volunteer_run; P01 to P12)",

    async prepare(p) {
        await p.openFile("deliveries.csv");
        await p.session(
            async (s, [deliveries, pantries]) => {
                // load-tables-with-column-roles: repeated rows summed, so P03's two rows to P10 are one edge
                await s.config.set({ data: { knownFields: { repeatedEdges: "sum" } } });
                const table = new File([deliveries], "deliveries.csv", { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file: table }, name: table.name }, { guess: "values" });
                await draft.load({ mapping: { source: "from", target: "to", weight: "trips" }, mode: "replace" });
                // set-graph-direction
                await s.config.set({ data: { directed: true } });
                // join-columns-onto-nodes, with lat and lon declared as the location
                const file = new File([pantries], "pantries.csv", { type: "text/csv" });
                // joined through a draft onto the graph: session.data.import drops a join choice
                // (issue #11096)
                const joined = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
                await joined.load({
                    join: {
                        keys: [{ file: "id", graph: "id" }],
                        columns: ["site", "zip", "lat", "lon", "families"],
                    },
                });
                await s.data.setRole({ kind: "node", name: "lat" }, "latitude");
                await s.data.setRole({ kind: "node", name: "lon" }, "longitude");
            },
            [textOf("deliveries.csv"), textOf("pantries.csv")],
        );
        await p.session(async (s, upstream) => {
            const degree = await s.runs.start(
                "degree",
                { direction: "in" },
                {
                    style: {
                        name: "Degree",
                        groups: "layers",
                        groupPalettes: s.catalog
                            .palettes()
                            .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                            .map((palette) => palette.id),
                    },
                },
            );
            // The removal and the Exposure score come before the 'Single-sourced' card, unlike the
            // plan's order: a run reads only the visible graph, and the card hides P01 (nobody
            // delivers to it), so a removal run after the card would remove nothing.
            // simulate-removing-nodes: the central warehouse
            await s.selection.apply({ nodes: ["P01"] }, "replace", { cause: "user" });
            const removal = await s.runs.start("removal-impact", { nodes: ["P01"] });
            // combine-results-into-a-score, then node color by it on the Everything node layer.
            // A score combines numeric columns, and the removal result's per-node field "in" is
            // yes or no, so it is first read as 1 (cut off) or 0 in a computed column.
            await s.data.derive("Cut off without P01", `${s.results.term(removal.runId, "in")} && \`1\` || \`0\``);
            await s.data.deriveScore(
                "Exposure",
                [
                    { path: s.results.path(degree.runId, "value"), weight: 1 },
                    { path: "data.Cut off without P01", weight: 1 },
                ],
                { kind: "node" },
            );
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "node", name: "Exposure" },
                channel: "node.color",
            });
            if (!proposal.ok) throw new Error(`no color binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "degree", min: 1, max: 1, direction: "in" },
                name: "Single-sourced",
            });
            await s.styles.add({
                name: "Shared upstream",
                target: "node",
                selector: { match: "rule", where: upstream },
                set: { "node.color": "#CC79A7" },
            });
            // a map layout places each site at its coordinates: there is no simulation to settle
            await s.layout.set("location-map", { options: { seed: 1, mapScale: 6, flatNodeScale: 2 } });
        }, SHARED_UPSTREAM);
        // The Degree and Removal impact runs each add a color layer above the Everything layer, so
        // the color by Exposure would be painted over: the reader switches the runs' layers off.
        await hideRunLayers(p, await p.session((s) => s.runs.list().map((r) => r.id)));
    },

    async walk(u) {
        await u.step("13. Show the legend", () => showLegend(u, ["Exposure"]));
    },

    // The app turns graphty-element's workingGraph on, so data.nodes() with no scope lists only what
    // the filter cards keep; a check about every node reads the whole graph.
    checks: {
        "the Legend region is shown with the Exposure entry": async (g) => {
            const legend = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await legend.isVisible());
            assert.match(await legend.innerText(), /Exposure/);
        },
        "the graph is directed; P01 to P12 carry lat and lon and P13 does not": async (g) => {
            const facts = await g.session((s) => ({
                directed: s.config.data.directed,
                located: s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => typeof n.lat === "number" && typeof n.lon === "number")
                    .map((n) => n.id)
                    .sort(),
            }));
            assert.equal(facts.directed, true);
            assert.deepEqual(
                facts.located,
                Array.from({ length: 12 }, (_, i) => `P${String(i + 1).padStart(2, "0")}`),
            );
        },
        "the 'Single-sourced' card keeps exactly P02, P03, P04, P05, P10 and P13": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => n.id)
                        .sort(),
                ),
                ["P02", "P03", "P04", "P05", "P10", "P13"],
            ),
        "the 'Shared upstream' layer holds the sites upstream of both P05 and P09: P01": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "graph" })
                        .filter((n) =>
                            s.styles.explain({ node: n.id }).contributions.some((c) => c.name === "Shared upstream"),
                        )
                        .map((n) => n.id),
                ),
                ["P01"],
            ),
        "the layout is the location map": async (g) =>
            assert.equal(await g.session((s) => s.layout.id), "location-map"),
        "removing P01 reports the sites it cuts off": async (g) => {
            const impact = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
                const result = s.results.get(run.id);
                return {
                    status: run.status,
                    graph: result.graph,
                    cutOff: s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => result.node(n.id)?.in === true)
                        .map((n) => n.id)
                        .sort(),
                };
            });
            assert.equal(impact.status, "succeeded");
            // without P01 the undirected graph falls into P02-P06-P11, P03-P09-P10 and the six
            // sites around P05; the first two are cut off from the largest piece: 6 of 12 survivors
            assert.equal(impact.graph.removedNodes, 1);
            assert.equal(impact.graph.cutOffShare, 0.5);
            assert.deepEqual(impact.cutOff, ["P02", "P03", "P06", "P09", "P10", "P11"]);
        },
        "Exposure is on every node and drives node color": async (g) => {
            const rows = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .map((n) => [n.Exposure, JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"])]),
            );
            assert.ok(
                rows.every(([exposure]) => typeof exposure === "number"),
                JSON.stringify(rows),
            );
            rows.sort((a, b) => a[0] - b[0]);
            assert.notEqual(
                rows[0][1],
                rows.at(-1)[1],
                "the lowest and highest Exposure are drawn in different colors",
            );
        },
    },

    pending: [
        {
            step: 8,
            action: "Propagate failure with AND across required inputs and OR across alternates",
            reason: "capability dependency-propagation is missing in the app: only structural removal impact exists",
        },
        {
            step: 9,
            action: "Run a removal scenario for every region in one batch",
            reason: "capability scenario-sweep is missing in the app: removal runs one selection at a time",
        },
        {
            step: 10,
            action: "Collapse a region's sites into one node",
            reason: "pending shared step collapse-a-group: assistant only; only through the AI assistant (needs a cloud provider key)",
        },
    ],
    knownBugs: [],
};
