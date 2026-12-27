/**
 * W233 Build a Class Network from a Survey: a teacher loads the class's nominations with the roster
 * as the node table, merges a misspelled nominee into the student, leaves out a visitor who is not
 * in the class, sizes students by how often they were nominated and colors them by group.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W233.
 * Fixtures: fixtures/class-nominations.csv (from, to; 80 rows: 76 between the 27 students, two to the
 * misspelling 'Jon Smiht' and two to 'Visitor') and fixtures/class-roster.csv (id, name, gender,
 * group; 27 rows, the id is the student's name). Named for the class because nominations.csv and
 * roster.csv belong to other tests. The teacher-reported version is not made: the comparison is not
 * prepared.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, legendShows, loadTables } from "../prepare-data.mjs";
import { hideRunLayers, runFor, showLegend, legendNames } from "../prepare-analysis.mjs";

export default {
    id: "W233",
    name: "Build a Class Network from a Survey",
    data: "fixtures/class-nominations.csv (80 directed rows) with fixtures/class-roster.csv (27 students) as its node table",

    async prepare(p) {
        await loadTables(p, {
            edges: "class-nominations.csv",
            nodes: "class-roster.csv",
            roles: { nodes: { key: "id", label: "name" }, edges: { source: "from", target: "to" } },
            directed: true,
        });
        // merge-matching-nodes, then fix-a-data-issue: Visitor, the one unknown end left, left out
        const left = await p.session(async (s) => {
            await s.data.mergeNodes(["Jon Smiht", "Jon Smith"], { into: "Jon Smith" });
            const open = s.data.issues().filter((i) => i.fixes.includes("leave-out"));
            const said = JSON.stringify(open.map((i) => i.params));
            for (const issue of open) await s.data.fix(issue, "leave-out");
            return said;
        });
        assert.match(left, /Visitor/, "the unknown end left after the merge is Visitor");
        assert.doesNotMatch(left, /Smiht/, "the misspelling was merged, not left out");
        const inDegree = await runFor(p, "degree", "Degree", { direction: "in" });
        // the Degree run's own color layer sits above the Everything layer and would paint over the
        // group colors, so the teacher switches it off; the size still reads the run's result
        await hideRunLayers(p, [inDegree]);
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await bindStyle(p, "node.color", "group");
        await bindStyle(p, "node.size", { run: inDegree, field: "value" });
    },

    async walk(u) {
        await u.step("2. Read the legend card the styling drew", () => showLegend(u, ["Color: group", "Size: Degree"]));
    },

    checks: {
        "the legend names the group colors and the in-degree size": async (g) => {
            await legendNames(g, ["Color: group", "Size: Degree"]);
            await legendShows(g, [
                ["node.color", "group"],
                ["node.size", "degree"],
            ]);
        },
        "the edge list is the 27 students, with no Jon Smiht and no Visitor": async (g) => {
            const ids = await g.session((s) => s.data.nodes().map((n) => String(n.id)));
            assert.equal(ids.length, 27, JSON.stringify(ids));
            assert.ok(!ids.includes("Jon Smiht") && !ids.includes("Visitor"), JSON.stringify(ids));
        },
        "two students in different groups get different colors": async (g) => {
            const colors = await g.session((s) => {
                const byGroup = {};
                for (const n of s.data.nodes()) byGroup[n.group] ??= n.id;
                return Object.values(byGroup).map((id) =>
                    JSON.stringify(s.styles.explain({ node: id }).merged["node.color"]),
                );
            });
            assert.ok(colors.length >= 2, "at least two groups");
            assert.notEqual(colors[0], colors[1]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Reshape the wide survey export into a long edge list and match names to the roster",
            reason: "survey-network-import is missing: no wide-to-edge reshaping or roster matching",
        },
        {
            step: 3,
            action: "Report reciprocity (mutual pairs over linked pairs)",
            reason: "no reciprocity statistic in graphty-element (GraphStatistics has no reciprocity field)",
        },
    ],
    knownBugs: [],
};
