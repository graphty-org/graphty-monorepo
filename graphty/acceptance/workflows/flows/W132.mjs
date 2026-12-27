/**
 * W132 Schema-Guided LLM Extraction into Neo4j: an engineer loads the lexical graph an extraction
 * pipeline wrote into Neo4j (documents, chunks, entities), colors entities by label so the
 * off-schema labels show, follows an entity to the chunk it came from and refreshes after entity
 * resolution. The walk shows the label legend. Listing off-schema types against a declared schema
 * and the resolver's merge list are pending.
 *
 * No database runs: fixtures/mock-neo4j.mjs answers the Neo4j Query API in the prepare
 * (page.route), first from fixtures/mock-neo4j-lexical.json and, for the refresh, from
 * fixtures/mock-neo4j-lexical-resolved.json. The load is the call the server form's Load makes. The
 * base open is "Open a file" with a small studio file (the app opens network data only into a
 * project); the network load replaces it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W132.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { canvasTool } from "../steps.mjs";
import { serveNeo4j } from "../fixtures/mock-neo4j.mjs";
import { bind, fileOf, loadNeo4j } from "../fixtures/prepared-state.mjs";

const ENDPOINT = "https://lexical.example:7473";
const QUERY = "MATCH (n)-[r]->(m) RETURN n, r, m";
const LEXICAL = JSON.parse(readFileSync(fileOf("mock-neo4j-lexical.json"), "utf8"));
const RESOLVED = JSON.parse(readFileSync(fileOf("mock-neo4j-lexical-resolved.json"), "utf8"));
const LABELS = ["Location", "Organization", "Person", "Persn", "Thing"];

/**
 * The answer's rows, one relationship each: an entity's chunk first, then each chunk's document,
 * then the rest, so the first 1,000 rows reach every node.
 * @param graph the server graph
 * @returns the paths
 */
function rows(graph) {
    const order = { FROM_CHUNK: 0, FROM_DOCUMENT: 1 };
    return [...graph.relationships]
        .sort((a, b) => (order[a.type] ?? 2) - (order[b.type] ?? 2))
        .map((r) => [r.from, r.id, r.to]);
}

/** What the refresh reported. */
let refreshed = null;

export default {
    id: "W132",
    name: "Schema-Guided LLM Extraction into Neo4j",
    data: "Stand-in Neo4j server (fixtures/mock-neo4j-lexical.json): 1,000 nodes, then the resolved answer for the refresh",

    async prepare(p) {
        const server = await serveNeo4j(p.page, { endpoint: ENDPOINT, graph: LEXICAL, queries: { [QUERY]: rows } });
        await p.openFile("neighbors.csv");
        await loadNeo4j(p, { endpoint: ENDPOINT, query: QUERY, limit: 1000, name: "Neo4j lexical.example" });
        assert.equal(await p.session((s) => s.data.nodes().length), 1000, "the start query draws all 1,000 nodes");
        await bind(p, { channel: "node.color", column: "label" });
        await p.session(async (s, labels) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Entities",
                rule: { kind: "categories", attribute: "data.label", values: labels },
            });
            await s.selection.apply({ nodes: ["ENT-0001"] }, "replace", { cause: "user" });
            await s.data.expand(["ENT-0001"], {
                depth: 1,
                direction: "out",
                relationshipTypes: ["FROM_CHUNK"],
                limit: 5,
            });
        }, LABELS);
        // refresh-a-network-source: the server now answers the resolved graph
        server.use(RESOLVED);
        refreshed = await p.session(async (s) => {
            const load = s.data.loads().at(-1);
            return structuredClone(await s.data.refresh(load.key));
        });
    },

    async walk(u) {
        await u.step("3. Show the legend of labels", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "the legend lists every label, Persn and Thing included": async (g) => {
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible(), "the Legend region is visible");
            const values = await g.session((s) =>
                s.styles
                    .legend()
                    .find((b) => b.channel === "node.color" && b.kind === "categorical")
                    .swatches.map((w) => String(w.value)),
            );
            for (const label of LABELS) assert.ok(values.includes(label), `${label} in ${JSON.stringify(values)}`);
        },
        // the plan says Persn 12, but its fixture builder gives ENT-0001 (Ada Novak) the label Person,
        // so ENT-0002..ENT-0012 carry Persn: 11 (fixtures/generate-investigation-data.mjs, neo4jLexical)
        "the off-schema labels are in the data: Persn 11 and Thing 5": async (g) => {
            const counts = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes({ scope: "graph" })) out[n.label] = (out[n.label] ?? 0) + 1;
                return { persn: out.Persn, thing: out.Thing };
            });
            assert.deepEqual(counts, { persn: 11, thing: 5 });
        },
        "Ada Novak's chunk is a Chunk node with its text": async (g) => {
            const chunk = await g.session((s) => {
                // the whole graph: absent a scope, edges() reads the working graph, which the Entities card cuts
                const e = s.data.edges({ scope: "graph" }).find((x) => String(x.source) === "ENT-0001");
                return s.data.node(e.target);
            });
            assert.equal(String(chunk.id), "CH-0001");
            assert.match(String(chunk.text), /Text of chunk 1\b/);
        },
        "the refresh reported 9 removed and 4 changed, and 991 nodes are left": async (g) => {
            const count = await g.session((s) => s.data.nodes({ scope: "graph" }).length);
            assert.equal(count, 991);
            assert.equal(refreshed.removed.nodes, 9, JSON.stringify(refreshed));
            assert.equal(refreshed.updated.nodes, 4, JSON.stringify(refreshed));
        },
    },

    pending: [
        {
            step: 4,
            action: "List labels and relationship types outside the declared schema with counts",
            reason: "missing capability schema-meta-graph: no schema view or comparison with a declared schema",
        },
        {
            step: 8,
            action: "List which nodes each resolver merged",
            reason: "missing capability node-merging: no merge log",
        },
    ],
    knownBugs: [],
};
