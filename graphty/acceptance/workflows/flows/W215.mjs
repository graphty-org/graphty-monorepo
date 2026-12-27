/**
 * W215 Time-to-Recover and Time-to-Survive Supply Stress Test: a supply planner loads sites, parts
 * and products with their recovery and inventory days, adds the unknown part a flow names, scores
 * exposure from Degree and Betweenness, flags the nodes whose inventory runs out before they
 * recover, imagines the busiest site gone and draws the network on a map sized by exposure. Time to
 * survive and the per-node removal sweep are missing, so the index is a stand-in that proves the
 * plumbing, not the method.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W215.
 * Fixtures: fixtures/supply-flows.csv (45 directed rows: site to part to product, one row to the
 * unknown PX9) and fixtures/supply-nodes.csv (30 rows; S03, S09, P05, P08, P11, G03 and G06 have
 * fewer inventory days than recovery days). S01 feeds the most products, and alone feeds P01 and
 * P02, which alone make G01 and G02. The Tree layout's root is S03 (the plan names none, and a
 * layout moves only what the filter shows). The load is the base open itself, not a project fixture.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, filterCard, loadTables } from "../prepare-data.mjs";
import {
    cutOff,
    declareLocation,
    fixEveryIssue,
    mapLayout,
    removalImpact,
    runFor,
    score,
    showLegend,
    legendNames,
} from "../prepare-analysis.mjs";

const FLAGGED = ["G03", "G06", "P05", "P08", "P11", "S03", "S09"];

// the Tree layout's refusal, if it refused, read in the prepare (issue #11482)
let treeError = null;

export default {
    id: "W215",
    name: "Time-to-Recover and Time-to-Survive Supply Stress Test",
    data: "fixtures/supply-flows.csv (45 directed rows) with fixtures/supply-nodes.csv (30 nodes) as its node table",

    async prepare(p) {
        await loadTables(p, {
            edges: "supply-flows.csv",
            nodes: "supply-nodes.csv",
            roles: { nodes: { key: "id" }, edges: { source: "from", target: "to", weight: "qty_per_unit" } },
            directed: true,
        });
        const fixed = await fixEveryIssue(p);
        assert.equal(fixed.length, 1, `the unknown end PX9: ${fixed.join("; ")}`);
        const degree = await runFor(p, "degree", "Degree");
        const betweenness = await runFor(p, "betweenness", "Betweenness");
        await score(p, "Exposure index", [degree, betweenness]);
        // S01 is imagined gone before the filter, not after it as the plan lists them: S01 is not
        // flagged, so once the filter hides it a reader cannot select it, and graphty-element runs
        // over what is shown and refuses a node outside that ("outside the run's scope")
        await removalImpact(p, { nodes: ["S01"] });
        await filterCard(p, {
            name: "TTS below TTR",
            side: "nodes",
            steps: [{ op: "keep", rule: { kind: "expression", where: "data.inventory_days < data.ttr_days" } }],
        });
        // a layout moves only what is shown, so the Tree's root is a shown site: S03, a flagged one
        // Known defect (issue #11482): the Tree layout refuses a graph with a node its start does not
        // reach, and once the filter hides the rest, S03 reaches only P08 and P11 (S09 feeds P08 and
        // G03, G06 and P05 have no shown edge). The refusal is kept for its check below, so the rest
        // of the prepare still runs.
        treeError = await applyLayout(p, "hierarchical", { options: { start: "S03" } }).then(
            () => null,
            (err) => {
                if (!/did(n't| not) include all nodes/.test(err.message)) throw err;
                return err.message.split("\n")[0];
            },
        );
        await declareLocation(p);
        await mapLayout(p);
        await bindStyle(p, "node.size", "Exposure index");
    },

    async walk(u) {
        await u.step("3. Read the legend card the styling drew", () => showLegend(u));
    },

    checks: {
        "the legend names the Exposure index size": async (g) => {
            await legendNames(g, ["Size: Exposure index"]);
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible());
            const blocks = await g.session((s) => s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b)}`));
            assert.ok(
                blocks.some((b) => b.startsWith("node.size") && b.includes("Exposure index")),
                JSON.stringify(blocks),
            );
        },
        "every node carries an Exposure index": async (g) => {
            const missing = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => typeof n["Exposure index"] !== "number")
                    .map((n) => n.id),
            );
            assert.deepEqual(missing, []);
        },
        "the flag list is exactly the nodes whose inventory runs out before they recover": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => String(n.id))
                        .sort(),
                ),
                FLAGGED,
            ),
        "removing S01 cuts off the products only it makes, G01 and G02": async (g) => {
            const off = await cutOff(g);
            assert.ok(off.includes("G01") && off.includes("G02"), JSON.stringify(off));
            assert.deepEqual(off, ["G01", "G02", "P01", "P02"]);
        },
        "the Tree layout from S03 draws the shown network with no error": () => assert.equal(treeError, null),
        "the network is drawn on the map": async (g) =>
            assert.equal(await g.session((s) => s.layout.id), "location-map"),
    },

    pending: [
        {
            step: 1,
            action: "Compute time to survive per node from inventory and downstream demand",
            reason: "propagate-a-dependency-failure is missing everywhere",
        },
        {
            step: 2,
            action: "Disrupt every node in turn for its TTR and store impact as a node column",
            reason: "run-a-removal-sweep is missing: only single Simulate removing exists; no sweep or sequence",
        },
    ],
    knownBugs: [{ check: "the Tree layout from S03 draws the shown network with no error", bug: 11482 }],
};
