/**
 * W259 Omics Interpretation in a Curated Causal Network: a signed causal knowledge base of 30 genes
 * (fixtures/causal-kb.graphml) with case-control results joined on (fixtures/case-control.csv),
 * colored by fold change, inhibitions drawn with a tee, laid out top to bottom. The walk selects
 * regulator K01's downstream genes, keeps the significant ones and saves the view.
 *
 * Against the plan: the plan names the layout "hierarchical" with the Layered (Graphviz) engine;
 * in graphty-element "hierarchical" is the Tree layout, and the Layout dialog's "Layered" is the
 * layout "graphviz-dot" with a rank direction, which the test applies.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W259.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, joinOntoNodes, look, shownIds, styleLayer } from "../prepare-data.mjs";
import {
    filterDone,
    filterRange,
    filterStep,
    findNode,
    follow,
    neighborhood,
    newFilter,
    relativeStep,
    saveCamera,
    setHops,
} from "../steps.mjs";

// K01's downstream genes in the fixture (all within 3 hops)
const DOWNSTREAM = new Set(["K02", "K03", "K04", "K05", "K06", "K07", "K08", "K09", "K10", "K11", "K12", "K13"]);

export default {
    id: "W259",
    name: "Omics Interpretation in a Curated Causal Network",
    data: "fixtures/causal-kb.graphml (30 genes, signed directed edges, 8 negative) and fixtures/case-control.csv (25 genes, one repeated row, one blank row)",

    async prepare(p) {
        await p.openFile("causal-kb.graphml");
        // add-a-second-source, fix-a-data-issue and join-columns-onto-nodes: the table joined on gene;
        // a join keeps the first of a repeated key and leaves the blank key's row out
        await joinOntoNodes(p, "case-control.csv", "gene", ["fc", "p"]);
        await bindStyle(p, "node.color", "fc", { midpoint: 0 });
        await styleLayer(p, {
            name: "Inhibits",
            target: "edge",
            selector: { match: "expression", where: "sign == `-1`" },
            set: { "edge.arrowHead": "tee" },
        });
        await applyLayout(p, "graphviz-dot", { options: { rankdir: "TB" } });
    },

    async walk(u) {
        await u.step("6. Select regulator K01 and its downstream targets", async () => {
            await findNode(u, "K01");
            await neighborhood(u, "K01");
            await setHops(u, 3);
            await follow(u, "Out");
        });
        await u.step("9. Keep only significant genes among them", async () => {
            // a card of every source: with the joined table the first "Add filter" in the sources
            // list is case-control.csv's own, whose card sees only its 25 genes
            await newFilter(u, "nodes", "All", null);
            await relativeStep(u, "Downstream of");
            await filterStep(u, "p", "Keep");
            await filterRange(u, "p", { to: 0.05 });
            await filterDone(u);
        });
        await u.step("16. Save the mechanism view", () => saveCamera(u, "K01 mechanism"));
    },

    checks: {
        "the selection is K01 and its 12 downstream genes": async (g) => {
            // The filter of step 9 drops what it hides from the selection (graphty-element
            // src/session/visibility/VisibilityApi.ts, "When selected elements leave"), so the
            // selection step 6 made is read where step 9 kept it: the Downstream step's reference,
            // the selected nodes written down when the step was made.
            const { reference, selected } = await g.session((s) => {
                const found = [];
                const walk = (x) => {
                    if (x === null || typeof x !== "object") return;
                    if (x.kind === "hops" && x.direction === "out" && Array.isArray(x.of?.nodes))
                        found.push(x.of.nodes);
                    for (const v of Object.values(x)) walk(v);
                };
                for (const c of s.visibility.conditions) walk(c.rule);
                return {
                    reference: found.map((ids) => ids.map(String).sort()),
                    selected: [...s.selection.nodes].map(String).sort(),
                };
            });
            const want = ["K01", ...DOWNSTREAM].sort();
            assert.deepEqual(reference, [want], "the Downstream step's reference is the selection");
            const shown = new Set(await shownIds(g));
            assert.deepEqual(
                selected,
                want.filter((id) => shown.has(id)),
                "the selection less what the filter hides",
            );
        },
        "the shown genes are K01's downstream genes with p at most 0.05": async (g) => {
            const shown = await shownIds(g);
            const want = (await g.session((s) => s.data.nodes({ scope: "graph" }).filter((n) => n.p <= 0.05)))
                .map((n) => String(n.id))
                .filter((id) => DOWNSTREAM.has(id))
                .sort();
            assert.ok(want.length > 0);
            const extra = shown.filter((id) => !want.includes(id));
            assert.ok(
                extra.length === 0 || (extra.length === 1 && extra[0] === "K01"),
                `only the significant downstream genes: ${shown}`,
            );
            for (const id of want) assert.ok(shown.includes(id), `${id} is shown`);
        },
        "the camera K01 mechanism is saved": async (g) =>
            assert.ok(await g.session((s) => s.views.has("K01 mechanism"))),
        "node color follows fc on the 25 joined genes; the other 5 keep the default": async (g) => {
            const [nodes, colors] = [
                await g.session((s) => s.data.nodes({ scope: "graph" })),
                await look(g, "node", "node.color", "graph"),
            ];
            const joined = nodes.filter((n) => typeof n.fc === "number");
            assert.equal(joined.length, 25);
            const rest = nodes.filter((n) => typeof n.fc !== "number").map((n) => colors[n.id]);
            assert.equal(new Set(rest).size, 1);
            assert.ok(!joined.some((n) => colors[n.id] === rest[0]));
        },
        "the 8 negative edges end in a tee": async (g) => {
            const [edges, heads] = [
                await g.session((s) => s.data.edges({ scope: "graph" })),
                await look(g, "edge", "edge.arrowHead", "graph"),
            ];
            const tees = edges.filter((e) => heads[e.id] === "tee");
            assert.equal(tees.length, 8);
            assert.ok(tees.every((e) => e.sign === -1));
        },
        "the layout is Layered (Graphviz)": async (g) =>
            assert.equal(await g.session((s) => s.layout.id), "graphviz-dot"),
    },

    pending: [
        {
            step: 5,
            action: "Upstream regulator inference (z-score)",
            reason: "missing: capability signed-edges: no activation z-score analysis",
        },
        {
            step: 13,
            action: "Simulate inhibiting a node (MAP)",
            reason: "missing: capability signed-edges: no activity prediction",
        },
    ],
    knownBugs: [],
};
