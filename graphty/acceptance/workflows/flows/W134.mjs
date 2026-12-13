/**
 * W134 Review Ontology Structure and the Inferred Hierarchy: an ontology editor opens an OBO file,
 * finds a class with two parents, keeps it and its ancestors, hides part_of to read is_a alone and
 * draws the two relations differently. The walk puts the class at the center with rings by
 * distance, through the Layout control. Opening OWL or Turtle, comparing asserted with inferred
 * parents and collapsing subtrees are pending.
 *
 * The data is fixtures/ontology-v2.obo (written by fixtures/generate-investigation-data.mjs), a
 * 60-term hierarchy, as the plan chose over the Gene Ontology slim sample. The plan's
 * deliverable also checks the Layered drawing before the walk; the walk's Rings around a node
 * replaces that drawing, so the prepare records which edges the Layered drawing put a child above
 * its parent, and a check reads that record; the other checks read the rings.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W134.
 */
import assert from "node:assert/strict";

import { canvasTool } from "../steps.mjs";
import { bind, hopsRule, oneLookPerValue } from "../fixtures/prepared-state.mjs";

/** Facts read during the prepare, before the walk's layout replaced them. */
const before = {};

export default {
    id: "W134",
    name: "Review Ontology Structure and the Inferred Hierarchy",
    data: "fixtures/ontology-v2.obo (60 terms, is_a and part_of)",

    async prepare(p) {
        await p.openFile("ontology-v2.obo");
        before.parentsBelow = await p.session(
            async (s, a) => {
                // apply-a-layout: Layered, rank direction bottom to top
                await s.layout.set("graphviz-dot", { options: { rankdir: "BT" } });
                await s.layout.settle();
                // an OBO edge runs from the child to its parent: Layered BT puts the parent above
                const parentsBelow = s.data
                    .edges()
                    .filter((e) => s.positions.get(e.target).y <= s.positions.get(e.source).y)
                    .map((e) => `${e.source} ${e.relation} ${e.target}`);
                // find-a-node: the class with two parents
                await s.selection.apply({ nodes: ["T:0042"] }, "replace", { cause: "user" });
                // filter-to-a-neighborhood: it and its ancestors, along the edges' direction
                await s.visibility.addCondition({
                    effect: "keep",
                    name: "T:0042 and its ancestors",
                    rule: a.ancestors,
                });
                // add-a-filter-card: is_a only
                await s.visibility.addCondition({
                    effect: "keep",
                    name: "is_a only",
                    rule: { kind: "edges", where: "data.relation == 'is_a'" },
                });
                return parentsBelow;
            },
            { ancestors: hopsRule({ nodes: ["T:0042"] }, "out", 10) },
        );
        await bind(p, { channel: "edge.style", column: "relation" });
        // the whole graph: absent a scope, nodes() reads the working graph, which the filters cut
        assert.equal(await p.session((s) => s.data.nodes({ scope: "graph" }).length), 60, "the ontology's 60 terms");
    },

    async walk(u) {
        await u.step("7. Center the found class with rings by distance", async () => {
            await u.click(canvasTool(u, "Layout"));
            await u.page.getByText("Rings around a node", { exact: true }).click();
            await u.page.getByRole("button", { name: "Apply", exact: true }).click();
        });
    },

    checks: {
        "before the walk, the Layered BT drawing put every parent above each of its children": async () =>
            assert.deepEqual(before.parentsBelow, []),
        "the drawing is rings around T:0042, farther for every further hop": async (g) => {
            const r = await g.session((s) => {
                const hops = new Map([["T:0042", 0]]);
                let frontier = ["T:0042"];
                while (frontier.length > 0) {
                    const next = [];
                    for (const e of s.data.edges())
                        for (const [a, b] of [
                            [String(e.source), String(e.target)],
                            [String(e.target), String(e.source)],
                        ])
                            if (frontier.includes(a) && !hops.has(b)) {
                                hops.set(b, hops.get(a) + 1);
                                next.push(b);
                            }
                    frontier = next;
                }
                const center = s.positions.get("T:0042");
                return {
                    id: s.layout.id,
                    root: s.layout.options.root,
                    rings: [...s.visibility.nodes]
                        .filter((id) => String(id) !== "T:0042")
                        .map((id) => {
                            const q = s.positions.get(id);
                            return {
                                hops: hops.get(String(id)),
                                d: Math.hypot(q.x - center.x, q.y - center.y, q.z - center.z),
                            };
                        }),
                };
            });
            assert.deepEqual({ id: r.id, root: String(r.root) }, { id: "radial", root: "T:0042" });
            for (const a of r.rings) {
                assert.ok(a.d > 0, "every other node is off the center");
                for (const b of r.rings)
                    if (a.hops < b.hops) assert.ok(a.d <= b.d + 1e-6, `${a.hops} hops at ${a.d}, ${b.hops} at ${b.d}`);
            }
        },
        "the shown classes are T:0042 and its ancestors": async (g) => {
            const { shown, ancestors } = await g.session((s) => {
                const up = new Set(["T:0042"]);
                let frontier = ["T:0042"];
                while (frontier.length > 0) {
                    frontier = s.data
                        .edges({ scope: "graph" })
                        .filter((e) => frontier.includes(String(e.source)) && !up.has(String(e.target)))
                        .map((e) => String(e.target));
                    for (const id of frontier) up.add(id);
                }
                return { shown: [...s.visibility.nodes].map(String).sort(), ancestors: [...up].sort() };
            });
            assert.ok(ancestors.includes("T:0001"), "the root is an ancestor");
            assert.deepEqual(shown, ancestors);
        },
        "the is_a only card hides every part_of edge": async (g) => {
            const partOfShown = await g.session(
                (s) =>
                    s.data
                        .edges({ scope: "graph" })
                        .filter((e) => e.relation === "part_of" && s.visibility.isVisible(e.id)).length,
            );
            assert.equal(partOfShown, 0);
        },
        "is_a and part_of edges are drawn with different patterns": (g) =>
            oneLookPerValue(g, { kind: "edge", column: "relation", channel: "edge.style", scope: "graph" }, 2),
    },

    pending: [
        {
            step: 2,
            action: "Open an OWL ontology in Turtle, OWL Functional or RDF/XML",
            reason: "missing capability rdf-import: RDF files cannot be opened; only a live SPARQL endpoint",
        },
        {
            step: 10,
            action: "Compare the asserted and inferred hierarchies and mark moved classes",
            reason: "shared step diff-two-graph-versions is pending (element only): graphty-element has a compare join the app never reaches",
        },
        {
            step: 11,
            action: "Collapse and expand subtrees of a large module",
            reason: "shared step collapse-a-group is pending (assistant only): only the AI Assistant reaches group collapse",
        },
    ],
    knownBugs: [],
};
