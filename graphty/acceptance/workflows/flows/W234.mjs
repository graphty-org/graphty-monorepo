/**
 * W234 Semester Network Project - Collect, Analyze, Present: a student's public dataset (Les
 * Miserables) with Degree, Louvain and Connected components run, colored by Louvain group, sized by
 * Degree and annotated on Valjean. The walk reads the legend; the checks read the methods record,
 * the figure and the columns a data export writes.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W234.
 * lesmis-chapters.csv (the character x chapter projection) is not made: the plan does not prepare
 * the projection, so nothing opens it.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import {
    firstTwoGroupColors,
    hideRunLayers,
    legendNames,
    noteOn,
    resultValues,
    runFor,
    showLegend,
} from "../prepare-analysis.mjs";

export default {
    id: "W234",
    name: "Semester Network Project - Collect, Analyze, Present",
    data: "Sample 'Les Miserables' (77 nodes, 254 edges)",

    async prepare(p) {
        await p.openSample("Les Miserables");
        const degree = await runFor(p, "degree", "Degree");
        await runFor(p, "louvain", "Louvain");
        const components = await runFor(p, "components", "Connected components");
        // node color: the Louvain run's own folder of Group layers. Connected components ran last, so
        // its color layer (one component: every node one color) sits above Louvain's and paints over
        // it; the student switches it off
        await hideRunLayers(p, [components]);
        await bindStyle(p, "node.size", { run: degree, field: "value" });
        await noteOn(p, "Valjean bridges every group", "Valjean");
    },

    async walk(u) {
        await u.step("1. Read the legend card the styling drew", () => showLegend(u, ["Size: Degree", "Group 1"]));
    },

    checks: {
        "the legend names the Louvain groups and the Degree size": async (g) => {
            await legendNames(g, ["Size: Degree"]);
            const blocks = await g.session((s) => s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b)}`));
            assert.ok(
                blocks.some((b) => b.startsWith("node.size") && /degree/i.test(b)),
                JSON.stringify(blocks),
            );
            await legendNames(g, ["Group 1"]);
        },
        "the methods record lists Degree, Louvain and Connected components": async (g) => {
            const runs = await g.session((s) =>
                s.runs.list().map((r) => ({ algorithm: r.algorithm, status: r.status, recorded: Boolean(r.record) })),
            );
            for (const key of ["degree", "louvain", "components"])
                assert.ok(
                    runs.some((r) => r.algorithm === key && r.status === "succeeded" && r.recorded),
                    `${key} in ${JSON.stringify(runs)}`,
                );
        },
        "Valjean is drawn larger than a degree-1 node": async (g) => {
            const size = await g.session((s) => ({
                valjean: s.styles.explain({ node: "Valjean" }).merged["node.size"],
                napoleon: s.styles.explain({ node: "Napoleon" }).merged["node.size"],
            }));
            assert.ok(size.valjean > size.napoleon, JSON.stringify(size));
        },
        "nodes in the two largest Louvain groups get different colors": async (g) => {
            const [one, two] = await firstTwoGroupColors(g, "louvain");
            assert.notEqual(one.color, two.color, `${one.id} and ${two.id}`);
        },
        "one note, on Valjean": async (g) => {
            const notes = await g.session((s) => s.notes.list().map((n) => ({ text: n.text, targets: n.targets })));
            assert.deepEqual(notes, [{ text: "Valjean bridges every group", targets: [{ node: "Valjean" }] }]);
        },
        "every node carries Degree, a Louvain group and a component": async (g) => {
            for (const key of ["degree", "louvain", "components"]) {
                const values = await resultValues(g, key);
                const missing = Object.entries(values).filter(([, v]) => v === undefined || v === null);
                assert.deepEqual(missing, [], `${key} on every node`);
            }
        },
    },

    pending: [
        {
            step: 2,
            action: "Show an adjacency matrix",
            reason: "show-an-adjacency-matrix is missing: no matrix view in the app or graphty-element",
        },
        {
            step: 3,
            action: "Share a private read-only link with the grader",
            reason: "share-a-link is missing in the app",
        },
    ],
    knownBugs: [],
};
