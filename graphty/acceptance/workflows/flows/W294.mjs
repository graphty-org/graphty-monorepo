/**
 * W294 Multi-Value Cells and Two-Mode Tables to a Bipartite Network and Its Projection: a table of
 * projects whose people column lists several names becomes a two-mode network (projects and people),
 * one name written two ways is merged, and the people are projected onto each other, weighted by the
 * projects they share. Every runnable step is shared; loading a dynamic hypergraph table is pending.
 * Data: fixtures/projects.csv (6 projects; people ";"-separated over 7 names, "Lee, A." and "A. Lee"
 * being one person).
 *
 * Merging the two spellings is pending: graphty-element refuses mergeNodes under the source-steps
 * experiment the split needs (graphty-element/src/session/data.ts), so the checks count the two
 * spellings as the two nodes they are.
 *
 * The split and the projection are graphty-element's source steps (s.data.extract, a draft's link),
 * which the app offers only with the source-steps experiment, so this test prepares them only in a
 * run with `--features source-steps`; in a run without it they are reported pending and the test
 * checks only the table it opened.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W294.
 */
import assert from "node:assert/strict";

import { bind } from "../fixtures/prepared-state.mjs";

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

const PEOPLE = ["Ana Ruiz", "Bo Chen", "Cy Dorn", "Di Fox", "Ed Gray"];
// the projects each person is on; "Lee, A." and "A. Lee" stay two nodes (the merge is pending)
const ON = {
    "Ana Ruiz": ["P1", "P5"],
    "Bo Chen": ["P1", "P2", "P5"],
    "Cy Dorn": ["P2", "P3", "P6"],
    "Di Fox": ["P3", "P4"],
    "Ed Gray": ["P4", "P5", "P6"],
    "Lee, A.": ["P1"],
    "A. Lee": ["P3"],
};

const twoMode = {
    "6 projects and 7 people, one node per name the table writes": async (g) => {
        const nodes = await g.session((s) =>
            s.data.nodes().map((n) => ({ id: String(n.id), type: s.data.typeOf("node", n.id) })),
        );
        const projects = nodes.filter((n) => /^P\d$/.test(n.id));
        const people = nodes.filter((n) => !/^P\d$/.test(n.id));
        assert.equal(projects.length, 6, JSON.stringify(nodes));
        assert.equal(people.length, 7, JSON.stringify(people));
        for (const name of PEOPLE)
            assert.ok(
                people.some((n) => n.id === name),
                name,
            );
        assert.deepEqual(
            people
                .filter((n) => /Lee/.test(n.id))
                .map((n) => n.id)
                .sort(),
            ["A. Lee", "Lee, A."],
        );
    },
    "the projection joins two people exactly when they share a project, weighted by how many": async (g) => {
        const shared = await g.session((s) =>
            s.data
                .edges()
                .filter((e) => !/^P\d$/.test(String(e.source)) && !/^P\d$/.test(String(e.target)))
                .map((e) => [String(e.source), String(e.target), e.shared]),
        );
        const expected = {};
        const names = Object.keys(ON);
        for (const [i, a] of names.entries())
            for (const b of names.slice(i + 1)) {
                const both = ON[a].filter((x) => ON[b].includes(x)).length;
                if (both > 0) expected[[a, b].sort().join("|")] = both;
            }
        const got = Object.fromEntries(shared.map(([a, b, n]) => [[a, b].sort().join("|"), n]));
        assert.deepEqual(got, expected);
    },
};

export default {
    id: "W294",
    name: "Multi-Value Cells and Two-Mode Tables to a Bipartite Network and Its Projection",
    data: "fixtures/projects.csv (project, people ;-separated)",

    async prepare(p) {
        // open-a-csv-file
        await p.openFile("projects.csv");
        if (!SOURCE_STEPS) return;
        await p.session(async (s) => {
            const key = s.data.sources()[0].key;
            // split-a-multi-value-column: one person node per name, tied to its project row, carrying the project
            await s.data.extract(key, {
                column: "people",
                split: ";",
                type: "person",
                from: "row",
                columns: ["project"],
            });
            // project-shared-value-edges: people sharing a project, with the count in "shared"
            const draft = s.data.draft();
            draft.link({ source: key, nodes: "person", columns: ["project"] });
            await draft.commit();
        });
        // apply-a-layout: two columns by node type (bipartite takes groupBy)
        await p.session(async (s) => {
            const type = s.data.attributes().find((a) => a.kind === "node" && /type|kind/.test(a.name))?.path ?? "type";
            await s.layout.set("bipartite", { options: { groupBy: type } });
            await s.layout.settle();
        });
        await bind(p, { channel: "node.color", column: "type" });
    },

    async walk() {},

    checks: SOURCE_STEPS
        ? twoMode
        : {
              "the table opens as its 6 project rows": async (g) =>
                  assert.equal(await g.session((s) => s.data.nodes().length), 6),
          },

    pending: [
        {
            step: 1,
            action: "Load a dynamic hypergraph table",
            reason: "capability dynamic-hypergraph-table-import (missing): no hyperedge model",
        },
        ...(SOURCE_STEPS
            ? [
                  {
                      step: "prepared merge-matching-nodes",
                      action: "Merge the two spellings of one person, Lee, A. and A. Lee",
                      reason: "graphty-element refuses mergeNodes under the source-steps experiment, which the split needs: merging two nodes by hand there 'comes later' (graphty-element/src/session/data.ts mergeNodes, refuseUnderSteps)",
                  },
              ]
            : [
                  {
                      step: "prepared split, merge and projection",
                      action: "Split the people column, merge the two spellings of Lee, project people onto each other",
                      reason: "the split and the projection are source steps the app offers only with the source-steps experiment: run with --features source-steps",
                  },
              ]),
    ],
    knownBugs: [],
};
