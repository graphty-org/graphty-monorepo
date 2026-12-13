/**
 * W332 Build an Entity Graph from Notes with an LLM, Review It, Write Links Back: an entity graph an
 * LLM extracted from notes, each relation carrying its source note, method and confidence.
 * Prepared: the relation table loaded (subject to object, relation as the edges' kind), the two
 * spellings of AI merged, a "Relations to review" card keeping uses, part_of and cites, a
 * "Machine-made" layer dashing the llm relations and edge opacity by confidence. The walk clicks the
 * middle of a machine-made relation and reads its source note, method and confidence in the
 * inspector. Running the extraction and accepting or rejecting each relation are missing.
 *
 * The plan joins fixtures/synonyms.csv as an alias table; that join is the source-steps experiment,
 * so the merge is session.data.mergeNodes on its one row, which gives the same graph.
 *
 * Data: fixtures/entities-relations.csv (90 relations over 60 entities; 70 llm, 20 manual; AI has 4
 * relations and "artificial intelligence" 3, to 7 different entities).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W332.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import {
    card,
    conditionLayer,
    edgePoint,
    layerCount,
    loadWithRoles,
    looks,
    neverFalls,
} from "../fixtures/process-map-state.mjs";

const KEPT = ["uses", "part_of", "cites"];
let target = null;

export default {
    id: "W332",
    name: "Build an Entity Graph from Notes with an LLM, Review It, Write Links Back",
    data: "fixtures/entities-relations.csv (From subject, To object, Kind relation; 90 relations over 60 entities), directed; fixtures/synonyms.csv",

    async prepare(p) {
        await p.openFile("entities-relations.csv");
        await loadWithRoles(p, {
            edges: "entities-relations.csv",
            edge: { source: "subject", target: "object", kind: "relation" },
            directed: true,
        });
        // merge-matching-nodes: synonyms.csv's row, artificial intelligence is AI
        await p.session((s) => s.data.mergeNodes(["AI", "artificial intelligence"], { into: "AI" }));
        await card(p, "Relations to review", "edges", [
            { op: "keep", rule: { kind: "categories", attribute: "data.relation", values: KEPT } },
        ]);
        await conditionLayer(p, "Machine-made", "edge", "data.method == 'llm'", { "edge.style": "dash" });
        await bindStyle(p, "edge.opacity", "confidence");
        const llm = await p.session((s) =>
            s.data
                .edges({ scope: "visible" })
                .filter((e) => e.method === "llm")
                .map((e) => e.id),
        );
        target = await edgePoint(p, llm);
        assert.ok(target, "a machine-made relation's middle can be pointed at");
    },

    async walk(u) {
        await u.step("8. Open one machine-made relation to read its source note, method and confidence", async () => {
            await u.page.mouse.move(target.x, target.y);
            await u.page.mouse.down();
            await u.page.mouse.up();
            await u.page.getByRole("complementary", { name: "Inspector" }).getByText("source_note").first().waitFor();
        });
    },

    checks: {
        "the relation is selected and the inspector lists its source note, method and confidence": async (g) => {
            const r = await g.session(
                (s, id) => ({ selected: s.selection.edges.map(String), record: s.data.edge(id) }),
                target.id,
            );
            assert.deepEqual(r.selected, [target.id]);
            assert.equal(r.record.method, "llm");
            const panel = g.page.getByRole("complementary", { name: "Inspector" });
            for (const column of ["source_note", "method", "confidence"]) {
                const text = await panel.getByRole("group", { name: column, exact: true }).innerText();
                assert.ok(text.includes(String(r.record[column])), `${column}: ${text}`);
            }
        },
        "59 entities: the merged AI keeps all 7 relations": async (g) => {
            const r = await g.session((s) => ({
                // the whole graph: the Relations to review card hides some of AI's relations
                nodes: s.data.nodes({ scope: "graph" }).length,
                ai: s.data.edges({ scope: "graph" }).filter((e) => e.source === "AI" || e.target === "AI").length,
                other: s.data.nodes({ scope: "graph" }).some((n) => n.id === "artificial intelligence"),
            }));
            assert.deepEqual(r, { nodes: 59, ai: 7, other: false });
        },
        "every shown relation is one to review and carries its source note, method and confidence": async (g) => {
            const shownEdges = await g.session((s) => s.data.edges({ scope: "visible" }));
            assert.ok(shownEdges.length > 0);
            for (const e of shownEdges) {
                assert.ok(KEPT.includes(e.relation), `${e.id}: ${e.relation}`);
                for (const c of ["source_note", "method", "confidence"])
                    assert.ok(e[c] !== undefined && e[c] !== "", `${e.id} ${c}`);
            }
        },
        "Machine-made paints exactly the shown llm relations": async (g) => {
            const wrong = await g.session((s) => {
                const layer = s.styles.list().find((l) => l.name === "Machine-made" && l.target === "edge");
                return s.data
                    .edges({ scope: "visible" })
                    .filter(
                        (e) =>
                            (e.method === "llm") !==
                            s.styles.explain({ edge: e.id }).contributions.some((c) => c.layerId === layer.id),
                    )
                    .map((e) => `${e.id} ${e.method}`);
            });
            assert.deepEqual(wrong, []);
            assert.ok((await layerCount(g, "Machine-made", "visible")) > 0);
        },
        "edge opacity never falls as confidence rises": async (g) => {
            const opacity = await looks(g, "edge", "edge.opacity");
            const rows = await g.session((s) => s.data.edges().map((e) => [e.id, e.confidence]));
            neverFalls(
                rows.map(([id, c]) => [c, opacity[id]]),
                "edge opacity by confidence",
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Run LLM extraction over the notes to produce entities and relations",
            reason: "algorithm-progress missing: the app reads no note vault (note-format-import missing) and runs no extraction; only the loaded result is testable",
        },
        {
            step: 9,
            action: "Accept or reject each extracted relation",
            reason: "edge-evidence-review missing: no accept/reject state or review queue for edges in the app or graphty-element",
        },
    ],
    knownBugs: [],
};
