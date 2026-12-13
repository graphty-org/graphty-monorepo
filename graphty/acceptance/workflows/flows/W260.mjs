/**
 * W260 Comorbidity and Disease Trajectory Networks: directed pairs of ICD-10 codes with relative
 * risk and phi (fixtures/comorbidity-pairs.csv), the repeated pair merged, self-pairs hidden,
 * chapters joined on (fixtures/icd-codes.csv), a display threshold, Markov clustering and styling.
 * The walk redraws the trajectories left to right.
 *
 * Against the plan: the Layout dialog's "Layered" is graphty-element's layout "graphviz-dot" (its
 * "hierarchical" is the Tree layout), so the check reads graphviz-dot with rank direction LR; the
 * dialog's Rank direction lists its values (TB, LR, BT, RL), so the walk picks LR.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W260.
 */
import assert from "node:assert/strict";

import {
    applyLayout,
    bindStyle,
    filterCard,
    fixIssues,
    hideSelfLoops,
    joinOntoNodes,
    look,
    rises,
    runAlgorithm,
} from "../prepare-data.mjs";
import { hideRunLayers } from "../prepare-analysis.mjs";
import { layeredLayout } from "../steps.mjs";

export default {
    id: "W260",
    name: "Comorbidity and Disease Trajectory Networks",
    data: "fixtures/comorbidity-pairs.csv (70 rows over 30 codes: 25 pass rr > 20 and phi > 0.06, one self-pair, one repeated pair) and fixtures/icd-codes.csv",

    async prepare(p) {
        await p.openFile("comorbidity-pairs.csv");
        await fixIssues(p, { "repeated-edge": "merge" });
        await hideSelfLoops(p, "No self-pairs");
        await joinOntoNodes(p, "icd-codes.csv", "id", ["chapter", "prevalence", "three_char"]);
        await filterCard(p, {
            name: "Display threshold",
            side: "edges",
            steps: [
                { op: "keep", rule: { kind: "range", attribute: "data.rr", min: 20 } },
                { op: "keep", rule: { kind: "range", attribute: "data.phi", min: 0.06 } },
            ],
        });
        // the run's group colors sit above the Everything layer: off, so the chapter colors show
        await hideRunLayers(p, [await runAlgorithm(p, "markov-clustering", "Markov clustering")]);
        await bindStyle(p, "node.color", "chapter");
        await bindStyle(p, "node.size", "prevalence");
        await bindStyle(p, "edge.width", "n");
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
    },

    async walk(u) {
        await u.step("11. Draw trajectories left to right", () => layeredLayout(u, "LR"));
    },

    checks: {
        "the layout is layered left to right: every shown pair's earlier code sits left of the later": async (g) => {
            const { id, ends } = await g.session((s) => ({
                id: s.layout.id,
                ends: s.data
                    .edges({ scope: "visible" })
                    .map((e) => [s.positions.get(e.source).x, s.positions.get(e.target).x]),
            }));
            assert.equal(id, "graphviz-dot");
            assert.equal(await g.session((s) => s.layout.options?.rankdir), "LR");
            for (const [a, b] of ends) assert.ok(a < b, `source x ${a} is left of target x ${b}`);
        },
        "25 of 69 pairs are shown, the self-pair kept in the graph but hidden": async (g) => {
            const { all, shown, loops } = await g.session((s) => ({
                all: s.data.edges({ scope: "graph" }).length,
                shown: s.data.edges({ scope: "visible" }).length,
                loops: s.data.edges({ scope: "graph" }).filter((e) => e.source === e.target).length,
            }));
            assert.deepEqual({ all, shown, loops }, { all: 69, shown: 25, loops: 1 });
        },
        "a Markov clustering result is on every node": async (g) =>
            assert.ok(
                await g.session((s) => {
                    const result = s.results.get(s.runs.list().find((r) => r.algorithm === "markov-clustering").id);
                    return s.data.nodes().every((n) => result?.node(n.id) !== undefined);
                }),
            ),
        "node color has 3 values; size follows prevalence; width follows n": async (g) => {
            assert.equal(new Set(Object.values(await look(g, "node", "node.color"))).size, 3);
            rises(
                await g.session((s) => s.data.nodes()),
                await look(g, "node", "node.size"),
                (n) => n.prevalence,
                "node size",
            );
            rises(
                await g.session((s) => s.data.edges()),
                await look(g, "edge", "edge.width"),
                (e) => e.n,
                "edge width",
            );
        },
    },

    pending: [
        {
            step: 3,
            action: "Suppress small counts",
            reason: "missing: capability small-count-suppression: no minimum-count rule",
        },
        {
            step: 13,
            action: "Collapse a cluster",
            reason: "collapse-a-group (pending: assistant only): Only the AI Assistant reaches group collapse (graphty-element's collapse); no form or menu does. The node menu's Collapse undoes a server Expand, not a grouping.",
        },
    ],
    knownBugs: [],
};
