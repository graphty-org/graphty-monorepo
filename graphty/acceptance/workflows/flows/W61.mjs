/**
 * W61 Monthly HIV Molecular Cluster Detection: pairwise genetic distances between 40 sequences, the
 * persons table joined onto them, each person's sequences merged into one node, and a Threshold
 * card at 1.5% with the components run. An analyst tightens the threshold to 0.5%, reruns the
 * components, counts a cluster's recent diagnoses and writes its de-identified line list.
 *
 * Where the plan differs from the app and the fixture:
 * - The plan's distances run 0.001 to 0.015, which would put every sequence in a 1.5% cluster. The
 *   17 sequences in no cluster are joined by pairs farther than 0.015 (0.02 to 0.03), so they are in
 *   the graph (40 nodes) but in no cluster at either threshold.
 * - The Singletons card ("Except Isolated") does not hide them: graphty-element's Isolated rule
 *   reads the whole graph, and they have edges the Threshold card hides. So the Overview reads 38
 *   nodes showing, not 16, and the clusters are read from the components run (groups of more
 *   than one node).
 * - The plan ignores a data issue on seq40 (no person row). graphty-element raises no issue for a
 *   node a join left without values; the only issue is viral_suppression reading as yes or no,
 *   which the workflow leaves alone.
 * - The source-steps experiment is not on (the runner opens the app without experiments), so the
 *   persons table is joined as the join screen joins it, and the two persons' sequences are merged
 *   with session.data.mergeNodes, which that experiment refuses.
 * - The merged cluster is the components' first group, so its layer is "Group 1".
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W61.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { timeField } from "../prepare.mjs";
import { filterCard as addCard, fixIssues, joinOntoNodes, loadTables, runAlgorithm } from "../prepare-data.mjs";
import {
    editRangeCard,
    filterDone,
    filterStep,
    graphValues,
    layerAction,
    newFilter,
    place,
    rerunResult,
} from "../steps.mjs";

// where the walk saves the line list the browser downloads, for the checks to read
const LINE_LIST = join(tmpdir(), "graphty-acceptance-W61-line-list.csv");

export default {
    id: "W61",
    name: "Monthly HIV Molecular Cluster Detection",
    data: "fixtures/hiv-pairs.csv (seq01 to seq40, distance) and fixtures/hiv-persons.csv (one row per sequence, seq40 absent)",

    async prepare(p) {
        await loadTables(p, {
            edges: "hiv-pairs.csv",
            roles: { edges: { source: { column: "source" }, target: { column: "target" }, weight: "distance" } },
            directed: false,
        });
        await joinOntoNodes(p, "hiv-persons.csv", "sequence_id", [
            "person_id",
            "diagnosis_date",
            "county",
            "transmission_category",
            "viral_suppression",
        ]);
        await p.session(async (s) => {
            await s.data.mergeNodes(["seq01", "seq02"]);
            await s.data.mergeNodes(["seq03", "seq04"]);
        });
        const issues = await fixIssues(p, {});
        await timeField(p, "diagnosis_date");
        await addCard(p, {
            name: "Threshold",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "range", attribute: "data.distance", max: 0.015 } }],
        });
        await addCard(p, { name: "Singletons", side: "nodes", steps: [{ op: "except", rule: { kind: "isolated" } }] });
        await runAlgorithm(p, "components", "Connected components");
        assert.deepEqual(issues, ["could-be-yes-no"]);
        assert.equal(
            await p.session((s) => s.data.nodes({ scope: "graph" }).length),
            38,
            "40 sequences, 2 persons merged",
        );
    },

    async walk(u) {
        await u.step(
            "2. Tighten the threshold from 1.5% to 0.5% on the prepared Threshold card and read the cluster count",
            async () => {
                await editRangeCard(u, "Threshold", "distance", { to: 0.005 });
                await u.page.getByRole("button", { name: /^Filter: 38 of 38 nodes, 14 of 39 edges/ }).waitFor();
                await place(u, "Graph");
                await graphValues(u);
                await u.page
                    .getByRole("complementary", { name: "Inspector" })
                    .getByRole("group", { name: /^Nodes showing/ })
                    .waitFor();
            },
        );
        await u.step("3. Rerun Connected components on the 0.5% network", () => rerunResult(u, "Connected components"));
        await u.step("4. Count a cluster's members diagnosed in the last 12 months", async () => {
            await newFilter(u, "nodes");
            await filterStep(u, "diagnosis_date");
            await u.page.getByRole("combobox", { name: "diagnosis_date: how to match" }).click();
            await u.page.getByRole("option", { name: "After", exact: true }).click();
            await u.page.getByRole("combobox", { name: "diagnosis_date after, a date or a year" }).click();
            await u.type("2025-11-30");
            await u.key("Enter");
            await filterDone(u);
            // the merged cluster is the components' first group (seq01, seq03, seq05, seq06)
            await layerAction(u, "Group 1", "Select what it paints", "Connected components");
            const inspector = u.page.getByRole("complementary", { name: "Inspector" });
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            await inspector
                .getByRole("group", { name: "Nodes", exact: true })
                .filter({ hasText: /(^|\D)3$/ })
                .waitFor();
        });
        await u.step("6. Write the de-identified line list of the priority cluster", async () => {
            await u.click("Main menu");
            await u.page.getByRole("menuitem", { name: "Export...", exact: true }).click();
            const dialog = u.page.getByRole("dialog", { name: "Export" });
            await dialog.getByRole("combobox", { name: "Scope" }).click();
            await u.page
                .getByRole("listbox", { name: "Scope" })
                .getByRole("option", { name: /^Selection/ })
                .click();
            await dialog.getByRole("button", { name: /^\d+ of \d+$/ }).click();
            for (const column of ["person_id", "county"])
                await u.page.getByRole("menuitemcheckbox", { name: column, exact: true }).click();
            await u.page.getByRole("menuitemcheckbox", { name: "county", exact: true }).press("Escape");
            const download = u.page.waitForEvent("download");
            await dialog.getByRole("button", { name: "Export", exact: true }).click();
            await (await download).saveAs(LINE_LIST);
        });
    },

    checks: {
        "every visible edge is within the 0.5% threshold": async (g) => {
            // the date card hides nodes too, so the threshold's clusters are counted from the rerun below
            const far = await g.session(
                (s) => s.data.edges({ scope: "visible" }).filter((e) => e.distance > 0.005).length,
            );
            assert.equal(far, 0);
        },
        "the rerun components hold 4 groups of 4, 5, 4 and 3 nodes": async (g) => {
            const sizes = await g.session((s) => {
                const run = s.runs.list().find((x) => x.algorithm === "components");
                return s.results
                    .get(run.id)
                    .graph.sizes.map((x) => x.size)
                    .filter((n) => n > 1);
            });
            assert.deepEqual(
                sizes.toSorted((a, b) => b - a),
                [5, 4, 4, 3],
            );
        },
        "the Graph place lists one Group layer per rerun component: the 4 clusters and 22 single sequences": async (
            g,
        ) => {
            // groups: "layers" paints every group, a single unlinked sequence included
            // (graphty-element/src/session/runs/types.ts, RunStyle.groups)
            const facts = await g.session((s) => {
                const run = s.runs.list().find((x) => x.algorithm === "components");
                return {
                    groups: s.results.get(run.id).graph.sizes.length,
                    layers: s.styles
                        .list()
                        .filter((l) => l.source?.runId === run.id && /^Group \d+$/.test(l.name))
                        .map((l) => l.name),
                };
            });
            assert.equal(facts.groups, 26, "4 clusters of 16 sequences and 22 single sequences");
            assert.equal(facts.layers.length, facts.groups, JSON.stringify(facts.layers));
            const tree = g.page.getByRole("treeitem", { name: /^Group \d+\b/ });
            assert.equal(await tree.count(), facts.groups);
        },
        "the cluster's in-window selection is the 3 planted nodes": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.selection.nodes].sort()), ["seq01", "seq03", "seq05"]),
        "the line list has the 3 rows, keeps diagnosis_date and viral_suppression, and drops person_id and county":
            () => {
                const lineList = readFileSync(LINE_LIST, "utf8");
                const [header, ...rows] = lineList.trim().split(/\r?\n/);
                const columns = new Set(header.split(","));
                assert.equal(rows.length, 3, lineList);
                assert.ok(columns.has("diagnosis_date") && columns.has("viral_suppression"), header);
                assert.ok(!columns.has("person_id") && !columns.has("county"), header);
            },
        "the project saves with the Threshold card and the components run": async (g) => {
            const text = await g.session(async (s) => JSON.stringify(await s.project.save({ format: 1 })));
            assert.match(text, /Threshold/);
            assert.match(text, /components/);
        },
    },

    pending: [
        {
            step: 1,
            action: "Compute TN93 distances from aligned FASTA inside the app",
            reason: "distance-threshold-network (no FASTA reader or in-app pairwise distance)",
        },
        {
            step: 5,
            action: "Flag priority clusters automatically (5 or more diagnoses in 12 months)",
            reason: "cluster-identity-across-runs (no new-members-per-cluster count, no rule-based flag)",
        },
        {
            step: 7,
            action: "Write one node file and one edge file per cluster in one action",
            reason: "export-by-cluster (missing)",
        },
        {
            step: 8,
            action: "Hide identifiers on screen for the review meeting without changing the project",
            reason: "de-identified-display (no display-only de-identified mode)",
        },
    ],
    knownBugs: [],
};
