/**
 * W168 Ecosystem Network Analysis of Flows: a flow network drawn as layers, links as wide as their
 * flow and compartments sized by their storage. The river gauges stand in for a flow model: km is
 * the flow and the gauges' depth_cm the storage. Node balance, boundary flows and the ecosystem
 * indices are missing in the app, so the test walks nothing and checks the prepared drawing.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W168.
 * Correction to the plan, from the source: gauges.csv added as a separate source (mode "merge"
 * alone) keeps its rows apart from the flow list's gauges, and session.data.import drops a join
 * choice (issue #11096), so no gauge would carry depth_cm; the app's join screen joins it onto the
 * nodes by id (prepare-data.mjs joinOntoNodes), which is the prepared step here. flows.csv names
 * G12, which gauges.csv lacks, and gauges.csv's G07 has no depth ("-"): the size check covers the
 * gauges with a number, after the "-" is made blank through its not-a-number data issue.
 */
import assert from "node:assert/strict";
import { fixIssues, joinOntoNodes } from "../prepare-data.mjs";

/**
 * Checks a look rises with a number: equal or larger as the number rises, and not all the same.
 * @param rows [{ by, look }]
 */
const rises = (rows) => {
    const sorted = rows.toSorted((a, b) => a.by - b.by);
    for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].look >= sorted[i - 1].look, JSON.stringify(sorted));
    assert.ok(sorted.at(-1).look > sorted[0].look, JSON.stringify(sorted));
};

export default {
    id: "W168",
    name: "Ecosystem Network Analysis of Flows",
    data: "design/ui/studio/tool/files/flows.csv (from,to,km; 15 rows) and gauges.csv (depth_cm as storage)",

    async prepare(p) {
        await p.openFile("flows.csv");
        // join-columns-onto-nodes: the gauge table joined onto the nodes by id, through a draft onto
        // the graph as the app's join screen does (session.data.import drops a join choice, issue #11096)
        await joinOntoNodes(p, "gauges.csv", "id", ["depth_cm"]);
        // fix-a-data-issue: G07's "-" depth makes the column text until it is made blank, and a text
        // column cannot size nodes
        const codes = await fixIssues(p, { "not-a-number": "make-blank" });
        assert.ok(codes.includes("not-a-number"), `the "-" depth is an open issue: ${JSON.stringify(codes)}`);
        await p.session(async (s) => {
            // bind-an-edge-style-to-a-column and bind-a-node-style-to-a-column
            const bindOn = async (target, channel, column) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const proposal = s.styles.proposeEncoding({ column: { kind: target, name: column }, channel });
                if (!proposal.ok) throw new Error(`no ${channel} by ${column}: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            };
            await bindOn("edge", "edge.width", "km");
            await bindOn("node", "node.size", "depth_cm");
            // apply-a-layout: Layered
            await s.layout.set("graphviz-dot");
            await s.layout.settle();
        });
    },

    // Every runnable step of this workflow is a shared step, proven in its own test.
    async walk() {},

    checks: {
        "flows are wider as km rises": async (g) =>
            rises(
                await g.session((s) =>
                    s.data.edges().map((e) => ({
                        by: e.km,
                        look: Number(s.styles.explain({ edge: e.id }).merged["edge.width"]),
                    })),
                ),
            ),
        "gauges are larger as depth_cm rises": async (g) =>
            rises(
                await g.session((s) =>
                    s.data
                        .nodes()
                        .filter((n) => typeof n.depth_cm === "number")
                        .map((n) => ({
                            by: n.depth_cm,
                            look: Number(s.styles.explain({ node: n.id }).merged["node.size"]),
                        })),
                ),
            ),
        "the layout is Layered": async (g) => assert.equal(await g.session((s) => s.layout.id), "graphviz-dot"),
    },

    pending: [
        {
            step: 1,
            action: "Check node balance (inputs equal outputs within a tolerance)",
            reason: "missing: capability boundary-flows; no boundary flows",
        },
        {
            step: 2,
            action: "Compute throughflow, cycling index, ascendency, mixed trophic impacts",
            reason: "missing: capability computed-attributes",
        },
    ],
    knownBugs: [],
};
