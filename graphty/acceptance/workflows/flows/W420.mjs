/**
 * W420 Query-and-Expand Exploration of a Knowledge Graph in VR (Graph2VR): a typed knowledge graph
 * around Aspirin (2 treats, 2 inhibits and 30 similar_to neighbors). Prepared: Aspirin found and
 * selected, a card keeping Aspirin and the proteins with only the inhibits edges (the stand-in for
 * expanding by one predicate), Aspirin pinned, then the Tree laid out. Every step of this workflow
 * is pending or shared, so the walk is empty: SPARQL and N-Triples import, the expansion cap of 25,
 * the visual pattern query and VR are missing or need WebXR.
 *
 * Data: fixtures/kg.graphml (made by fixtures/make-research-network-files.mjs).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, W420.
 */
import assert from "node:assert/strict";

// where Aspirin was pinned, read before the Tree layout
let pinnedAt = null;

export default {
    id: "W420",
    name: "Query-and-Expand Exploration of a Knowledge Graph in VR (Graph2VR)",
    data: "fixtures/kg.graphml (35 nodes, 34 edges around Aspirin)",

    async prepare(p) {
        await p.openFile("kg.graphml");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [35, 34]);
        pinnedAt = await p.session(async (s) => {
            const hit = s.find("Aspirin").records.filter((r) => r.kind === "node");
            await s.selection.apply({ nodes: hit.map((r) => r.id) }, "replace", { cause: "user" });
            await s.visibility.addCondition({
                effect: "keep",
                name: "Aspirin inhibits",
                rule: {
                    kind: "all",
                    of: [
                        {
                            kind: "any",
                            of: [
                                { kind: "text", reads: "id", mode: "exact", text: "Aspirin" },
                                { kind: "categories", attribute: "data.type", values: ["protein"] },
                            ],
                        },
                        { kind: "edges", where: "data.predicate == 'inhibits'" },
                    ],
                },
            });
            await s.positions.pin(["Aspirin"]);
            const at = s.positions.get("Aspirin");
            // the Tree grows from Aspirin (its rows are hops from the start node it needs)
            await s.layout.set("hierarchical", { options: { start: "Aspirin" } });
            await s.layout.settle();
            return at;
        });
    },

    async walk() {
        // every step of this workflow is pending or a shared step prepared above
    },

    checks: {
        "the grown neighborhood is Aspirin, COX1 and COX2 with the two inhibits edges": async (g) =>
            assert.deepEqual(
                await g.session((s) => ({
                    nodes: [...s.visibility.nodes].map(String).sort(),
                    edges: s.data
                        .edges()
                        .filter((e) => s.visibility.edges.has(e.id))
                        .map((e) => `${e.source} ${e.predicate} ${e.target}`)
                        .sort(),
                })),
                {
                    nodes: ["Aspirin", "COX1", "COX2"],
                    edges: ["Aspirin inhibits COX1", "Aspirin inhibits COX2"],
                },
            ),
        "Aspirin is pinned and the Tree layout left it where it was": async (g) => {
            const facts = await g.session((s) => ({
                pinned: s.positions.pinned.has("Aspirin"),
                at: s.positions.get("Aspirin"),
            }));
            assert.ok(facts.pinned);
            for (const axis of ["x", "y", "z"])
                assert.ok(Math.abs((facts.at?.[axis] ?? 0) - (pinnedAt?.[axis] ?? 0)) < 1e-6, `Aspirin.${axis} moved`);
        },
        "the Tree layout is drawn": async (g) => assert.equal(await g.session((s) => s.layout.id), "hierarchical"),
    },

    pending: [
        {
            step: 1,
            action: "Connect to a SPARQL endpoint or load an N-Triples file",
            reason: "missing (data-import): No RDF import; server sources are Neo4j-style; the test opens a prepared GraphML",
        },
        {
            step: 2,
            action: "Cap the expansion at 25 neighbors",
            reason: "missing: Filter to neighbors takes Hops and Follow but no cap; the cap exists only for expanding from a connected network source",
        },
        {
            step: 3,
            action: "Build a pattern query visually",
            reason: "search-for-a-pattern (pending: missing): Only Every route exists.",
        },
        {
            step: 4,
            action: "Enter VR with legible labels",
            reason: "enter-vr-or-ar (pending: no WebXR in the test browser): WebXR has no device in headless Chromium; the command is disabled there ('Not available').",
        },
    ],
    knownBugs: [],
};
