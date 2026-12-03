/**
 * W65 Monitoring Cluster Growth Over Time: this month's genetic pairs and the diagnosis dates of 50
 * sequences, Louvain run and its three largest groups named Cluster A, B and C. An analyst replaces
 * the pairs with next month's file, reruns the communities, and counts Cluster A's recent members.
 *
 * Where the plan differs from the app: the plan loads the node table and the pairs together as one
 * source. Replace with file takes a whole source, and next month's pairs file has no node table, so
 * replacing that source would drop every diagnosis date. The test loads the pairs (the base open)
 * and joins the node table onto them as its own source, adding n47 to n50, the four sequences no
 * pair reaches yet, so Replace with file swaps only the pairs.
 * The plant: Cluster A is 8 sequences, 4 diagnosed since 2026-06-01; next month joins n47 to n50
 * (all recent) to it, so it holds 12, 8 of them recent.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W65.
 */
import assert from "node:assert/strict";

import { timeField } from "../prepare.mjs";
import { fixturePath, runAlgorithm } from "../prepare-data.mjs";
import { filterDone, filterStep, layerAction, newFilter, replaceSource, rerunResult } from "../steps.mjs";
import { readFileSync } from "node:fs";

const OLD_A = ["n01", "n02", "n03", "n04", "n05", "n06", "n07", "n08"];
const NEW = ["n47", "n48", "n49", "n50"];

// Cluster A's color as prepare left it, for the check that the replace and rerun keep it
const before = { color: undefined };

/**
 * The color the layer named Cluster A sets.
 * @param s the session
 * @returns the color, as JSON
 */
const clusterAColor = (s) => JSON.stringify(s.styles.list().find((l) => l.name === "Cluster A")?.set?.["node.color"]);

export default {
    id: "W65",
    name: "Monitoring Cluster Growth Over Time",
    data: "fixtures/growth-nodes.csv (50 sequences, diagnosis_date), fixtures/growth-pairs.csv and fixtures/growth-pairs-v2.csv",

    async prepare(p) {
        await p.openFile("growth-pairs.csv");
        await p.session(
            async (s, text) => {
                await s.config.set({ data: { directed: false } });
                await s.data.import(
                    { config: { file: new File([text], "growth-nodes.csv") }, name: "growth-nodes.csv" },
                    {
                        mode: "merge",
                        join: {
                            shape: "node-values",
                            keys: [{ file: "id", graph: "id" }],
                            columns: ["diagnosis_date"],
                            unmatchedRows: "add",
                        },
                    },
                );
            },
            readFileSync(fixturePath("growth-nodes.csv"), "utf8"),
        );
        await timeField(p, "diagnosis_date");
        const run = await runAlgorithm(p, "louvain", "Louvain");
        // rename-a-style-layer: the group holding n01 is Cluster A, n09's is B, n15's is C
        await p.session(
            async (s, o) => {
                const groups = s.styles.list().filter((l) => l.source?.runId === o.run && /^Group \d+$/.test(l.name));
                for (const [member, name] of [
                    ["n01", "Cluster A"],
                    ["n09", "Cluster B"],
                    ["n15", "Cluster C"],
                ]) {
                    const holds = new Set(s.styles.explain({ node: member }).contributions.map((c) => c.layerId));
                    const layer = groups.find((l) => holds.has(l.id));
                    await s.styles.renameRow(layer.row ?? layer.id, name);
                }
            },
            { run },
        );
        assert.equal(await p.session((s) => s.data.nodes({ scope: "graph" }).length), 50);
        before.color = await p.session(clusterAColor);
        assert.ok(before.color, "Cluster A paints a color");
    },

    async walk(u) {
        await u.step("1. Replace this month's data with next month's file and rerun the community run", async () => {
            await replaceSource(u, "growth-pairs-v2.csv");
            await rerunResult(u, "Louvain");
        });
        await u.step("4. Count a cluster's new members in the last 6 months with the timeline", async () => {
            await newFilter(u, "nodes", "No", "growth-pairs-v2.csv");
            await filterStep(u, "diagnosis_date");
            await u.page.getByRole("combobox", { name: "diagnosis_date: how to match" }).click();
            await u.page.getByRole("option", { name: "After", exact: true }).click();
            await u.page.getByRole("combobox", { name: "diagnosis_date after, a date or a year" }).click();
            await u.type("2026-05-31");
            await u.key("Enter");
            await filterDone(u);
            await layerAction(u, "Cluster A", "Select what it paints", "Louvain");
            await u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("tab", { name: "Values", exact: true })
                .click();
        });
    },

    checks: {
        "Cluster A keeps its name and paints the old 8 members and the 4 new ones": async (g) => {
            const painted = await g.session((s) => {
                const layer = s.styles.list().find((l) => l.name === "Cluster A");
                return s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => s.styles.explain({ node: n.id }).contributions.some((c) => c.layerId === layer.id))
                    .map((n) => n.id)
                    .sort();
            });
            assert.deepEqual(painted, [...OLD_A, ...NEW].sort());
        },
        "Cluster A keeps its color": async (g) => assert.equal(await g.session(clusterAColor), before.color),
        "the replaced pairs keep the diagnosis dates joined onto the nodes": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => !n.diagnosis_date)
                        .map((n) => n.id),
                ),
                [],
            ),
        "the date-filtered selection of Cluster A counts 8": async (g) => {
            assert.equal(await g.session((s) => s.selection.nodes.length), 8);
            const summary = g.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Nodes", exact: true });
            assert.match(await summary.innerText(), /(^|\D)8$/);
        },
    },

    pending: [
        {
            step: 2,
            action: "Load the previous run's cluster assignment from another file by a key",
            reason: "cluster-identity-across-runs (no import of a previous assignment)",
        },
        {
            step: 3,
            action: "Show which clusters merged, split, appeared or dissolved",
            reason: "cluster-identity-across-runs (the element records merges and splits; the app does not show them)",
        },
        {
            step: 5,
            action: "Rank clusters by growth relative to size and flag those over a program threshold",
            reason: "cluster-identity-across-runs (no new-members count or growth ranking)",
        },
        {
            step: 6,
            action: "Run the county-level space-time detector alongside",
            reason: "temporal-analysis (no mean and standard deviation alert per area)",
        },
    ],
    knownBugs: [
        {
            check: "the replaced pairs keep the diagnosis dates joined onto the nodes",
            bug: 11091,
        },
        { check: "the date-filtered selection of Cluster A counts 8", bug: 11091 },
    ],
};
