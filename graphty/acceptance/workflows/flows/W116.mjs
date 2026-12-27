/**
 * W116 Hand-Building an Attack Flow from a Threat Report: an analyst lays a report's attack steps
 * out as a flow from the first action down, notes the lure and colors each step by how sure the
 * report is. The actions and links are a project fixture (fixtures/build-table-projects.mjs), the
 * workflow's own fallback for drawing them by hand; the rest is prepared through graphty-element.
 * Drawing the flow by hand and importing Attack Flow STIX are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W116.
 * The Tree is laid out as the app's Tree form passes it, with the default align "vertical". The
 * plan reads it top-down, but "vertical" makes each layer a column, layer k left of layer k + 1
 * (layout/src/indexed/multipartite.ts; a1, a2, op1 and a5 alone in their layers share one screen y), so each parent is
 * checked to be drawn left of its child on the screen (graphty-element's nodeScreenPosition).
 */
import assert from "node:assert/strict";

/**
 * Where nodes are drawn on the screen, by id: a smaller x is further left on the screen.
 * @param g the readers
 * @param ids the node ids
 * @returns each node's screen x
 */
const screenX = (g, ids) =>
    g.element((e, ids) => Object.fromEntries(ids.map((id) => [id, e.nodeScreenPosition(id)?.x])), ids);

export default {
    id: "W116",
    name: "Hand-Building an Attack Flow from a Threat Report",
    data: "fixtures/w116-flow.graphty.json (w116-actions.csv and w116-links.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w116-flow.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [6, 6],
            "the fixture is 5 actions and an AND operator with 6 links",
        );
        await p.session(async (s) => {
            // fix-a-data-issue: whatever op1's empty cells raise is set aside (Ignore)
            for (const issue of s.data.issues()) await s.data.ignoreIssue(issue);
            s.notes.add({ text: "Initial access through a lure themed as an invoice", targets: [{ node: "a1" }] });
            await s.layout.set("hierarchical", { options: { start: "a1", align: "vertical" } });
            await s.layout.settle();
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "node", name: "confidence" },
                channel: "node.color",
            });
            if (!proposal.ok) throw new Error(`no node.color binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
        });
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "the whole flow is 6 nodes and 6 edges, with no issue left open": async (g) =>
            assert.deepEqual(
                await g.session((s) => [s.data.nodes().length, s.data.edges().length, s.data.issues().length]),
                [6, 6, 0],
            ),
        "the Tree draws a1 left of a2, a2 left of a3 and a4, a3 and a4 left of op1, and op1 left of a5": async (g) => {
            const x = await screenX(g, ["a1", "a2", "a3", "a4", "op1", "a5"]);
            assert.ok(
                x.a1 < x.a2 && x.a2 < x.a3 && x.a2 < x.a4 && x.a3 < x.op1 && x.a4 < x.op1 && x.op1 < x.a5,
                JSON.stringify(x),
            );
        },
        "high, medium and low confidence get three colors": async (g) => {
            const c = await g.session((s) =>
                ["a1", "a3", "a4"].map((id) => JSON.stringify(s.styles.explain({ node: id }).merged["node.color"])),
            );
            assert.equal(new Set(c).size, 3, JSON.stringify(c));
        },
        "the lure note is on a1": async (g) => {
            const note = await g.session((s) =>
                s.notes.list().find((n) => n.text === "Initial access through a lure themed as an invoice"),
            );
            assert.deepEqual(note?.targets, [{ node: "a1" }]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Create action nodes and edges by hand",
            reason: "AI Assistant only (typed-graph-editing): reachable only through the AI Assistant, which needs a cloud provider key; no form or menu does it",
        },
        {
            step: 4,
            action: "Import Attack Flow STIX",
            reason: "missing capability security-format-import: no app or package feature: STIX reader",
        },
    ],
    knownBugs: [],
};
