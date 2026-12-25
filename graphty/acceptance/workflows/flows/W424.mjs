/**
 * W424 Test a Causal DAG Against Data and Check Its Equivalence Class: the causal DAG of W423, whose
 * edges carry a reversible column standing in for the equivalence-class result. Prepared: a
 * "Reversible" edge layer drawing those edges without arrowheads, Layered left to right, and
 * Smoking selected. The walk reads the legend. DAGitty import, testing the implied conditional
 * independences and marking the failed ones are missing in the app; the reversible flags are fixture
 * data, not computed.
 *
 * Data: fixtures/causal-dag.gml (made by fixtures/make-research-network-files.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W424.
 */
import assert from "node:assert/strict";

import { legendNames, showLegend } from "../prepare-analysis.mjs";
import { applyLayout, fixIssues, look } from "../prepare-data.mjs";

export default {
    id: "W424",
    name: "Test a Causal DAG Against Data and Check Its Equivalence Class",
    data: "fixtures/causal-dag.gml (8 variables, 10 directed edges with a reversible column)",

    async prepare(p) {
        await p.openFile("causal-dag.gml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [8, 10]);
        // fix-a-data-issue: the names match; the reversible column's "true" and "false" text is the
        // one issue, read as yes and no
        assert.deepEqual(await fixIssues(p, { "could-be-yes-no": "read-yes-no" }), ["could-be-yes-no"]);
        assert.deepEqual(await p.session((s) => s.data.issues().map((i) => i.code)), []);
        await p.session(async (s) => {
            await s.styles.add({
                name: "Reversible",
                target: "edge",
                selector: { match: "expression", where: "data.reversible == 'true' || data.reversible == `true`" },
                set: { "edge.arrowHead": "none" },
            });
        });
        await applyLayout(p, "graphviz-dot", { options: { rankdir: "LR" } });
        await p.session((s) => s.selection.apply({ nodes: ["Smoking"] }, "replace", { cause: "user" }));
    },

    async walk(u) {
        await u.step("4. Read the Legend card for the deliverable", () => showLegend(u));
    },

    checks: {
        "exactly SES -> Diet and Smoking -> Tar are drawn without arrowheads": async (g) => {
            const edges = await g.session((s) => s.data.edges());
            const heads = await look(g, "edge", "edge.arrowHead");
            const none = edges
                .filter((e) => heads[e.id] === "none")
                .map((e) => `${e.source}->${e.target}`)
                .sort();
            assert.deepEqual(none, ["SES->Diet", "Smoking->Tar"], JSON.stringify(heads));
        },
        "the Reversible layer counts 2": async (g) =>
            assert.equal(
                await g.session(
                    (s) => s.styles.counts(s.styles.list().find((l) => l.name === "Reversible").id).matched,
                ),
                2,
            ),
        "the Legend card names the Reversible layer": (g) => legendNames(g, ["Reversible"]),
    },

    pending: [
        {
            step: 1,
            action: "Import DAGitty model code",
            reason: "missing (causal-model-formats): No DAGitty reader; test opens a GML file",
        },
        {
            step: 2,
            action: "Test each implied conditional independence",
            reason: "missing (implied-independence-testing): Not in the app or packages",
        },
        {
            step: 3,
            action: "Mark failed implications on the graph",
            reason: "missing (causal-path-analysis): Depends on the tests",
        },
    ],
    // the app's key leaves out a layer whose only paint is "none", even one scoped to 2 of 10 edges
    knownBugs: [{ check: "the Legend card names the Reversible layer", bug: 11566 }],
};
