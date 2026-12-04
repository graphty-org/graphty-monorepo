/**
 * W13 Knowledge Graph Construction: a graph built from three sources (a SPARQL endpoint, a GraphML
 * file and a table of more records), the records that name the same thing merged, one entity found
 * and its neighbors selected. Every walkable step is a shared step, so the walk is empty; the schema
 * meta-graph, comparing two versions and RDF export are pending.
 *
 * Data: a SPARQL endpoint answered in the prepare phase (page.route) with 20 canned N-Triples: ten
 * entities (kg/e01 to kg/e10), each with an rdfs:label, joined by ten links of two relationship types
 * (knows, worksWith); design/ui/studio/tool/files/sources.graphml (24 nodes, 59 edges); and
 * fixtures/sources-duplicates.csv (id,name,kind; 6 rows, of which Harlan Development, Rita Vance and
 * Cole Brandt repeat names of sources.graphml's s01, s02 and s03).
 *
 * The base open is the GraphML file (one 'Open a file' upload, a UI action); the SPARQL source and
 * the table are then added through the element, as the plan's own order would leave them: three
 * sources in one graph. The merge is graphty-element's mergeNodes on each pair of records with one
 * name, the first (the GraphML node) kept.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W13.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's text, found as u.file finds it: fixtures/ first, then the design studio's files.
 * (The test cannot import the runner's own fileOf: the runner imports this file.)
 * @param name the file's name
 * @returns its text
 */
const textOf = (name) => {
    const own = join(here, "../fixtures", name);
    return readFileSync(existsSync(own) ? own : join(here, "../../../../design/ui/studio/tool/files", name), "utf8");
};

/** Where the canned SPARQL endpoint answers. */
const ENDPOINT = "https://sparql.example.org/kg";
const KG = "http://example.org/kg/";
const LABELS = [
    "Ardent",
    "Bellwether",
    "Cobalt",
    "Driftwood",
    "Ember",
    "Foxglove",
    "Gossamer",
    "Halcyon",
    "Ironwood",
    "Juniper",
];

/** The canned answer: ten labeled entities and ten links of two types, 20 triples. */
const TRIPLES = [
    ...LABELS.map(
        (label, i) =>
            `<${KG}e${String(i + 1).padStart(2, "0")}> <http://www.w3.org/2000/01/rdf-schema#label> "${label} Entity" .`,
    ),
    ...LABELS.map((_, i) => {
        const from = `${KG}e${String(i + 1).padStart(2, "0")}`;
        const to = `${KG}e${String(((i + 1) % 10) + 1).padStart(2, "0")}`;
        return `<${from}> <${KG}${i % 2 === 0 ? "knows" : "worksWith"}> <${to}> .`;
    }),
].join("\n");

const REPEATED = ["Harlan Development", "Rita Vance", "Cole Brandt"];

export default {
    id: "W13",
    name: "Knowledge Graph Construction",
    data: "a canned SPARQL endpoint (20 triples, 10 entities, 2 relationship types); sources.graphml (24 nodes, 59 edges); fixtures/sources-duplicates.csv (6 records, 3 repeating names)",

    async prepare(p) {
        // the endpoint is answered here, in the prepare phase, never in the walk. The SPARQL source
        // pages its query with LIMIT and OFFSET and asks for the next page until one comes back empty
        // (graph-io/src/sources/sparql/index.ts), so the first page holds the 20 triples and any later
        // page (a query with an OFFSET) holds none, as a real endpoint would answer
        await p.page.route(ENDPOINT, (route) => {
            const query = new URLSearchParams(route.request().postData() ?? "").get("query") ?? "";
            return route.fulfill({
                status: 200,
                contentType: "application/n-triples",
                headers: { "access-control-allow-origin": "*" },
                body: /\bOFFSET\b/i.test(query) ? "" : TRIPLES,
            });
        });
        await p.openFile("sources.graphml");
        // load-from-a-network-source, as graphty/src/workspace/server/commands.ts builds the call
        await p.session(async (s, endpoint) => {
            await s.data.import(
                {
                    source: "sparql",
                    config: { query: "CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }" },
                    name: "SPARQL endpoint",
                },
                { endpoint, mode: "merge" },
            );
        }, ENDPOINT);
        // add-a-second-source: the duplicates table, as records of nodes keyed by id
        await p.session(async (s, text) => {
            const file = new File([text], "sources-duplicates.csv", { type: "text/csv" });
            await s.data.import(
                { config: { file }, name: file.name },
                { mode: "merge", mapping: { rowsAre: "nodes", key: "id" } },
            );
        }, textOf("sources-duplicates.csv"));
        // merge-matching-nodes on name, keeping the first; then find-a-node and select-a-neighborhood
        await p.session(async (s, names) => {
            for (const name of names) {
                const ids = s.data
                    .nodes()
                    .filter((n) => n.name === name)
                    .map((n) => n.id);
                await s.data.mergeNodes(ids);
            }
            const hit = s.find("Harlan Development").records.find((r) => r.kind === "node");
            await s.selection.apply({ neighborsOf: [hit.id], depth: 1 }, "replace", { cause: "user" });
        }, REPEATED);
    },

    // every runnable step of this workflow is a shared step, proven in its own test
    async walk() {},

    checks: {
        "the graph has three sources: the SPARQL endpoint, the GraphML file and the duplicates table": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .sources()
                        .map((x) => x.name)
                        .sort(),
                ),
                ["SPARQL endpoint", "sources-duplicates.csv", "sources.graphml"].sort(),
            ),
        "after the merge there are 37 nodes, and each repeated name is on one node, the GraphML record kept": async (
            g,
        ) => {
            const facts = await g.session(
                (s, names) => ({
                    nodes: s.data.statistics({ scope: "all" }).nodeCount,
                    perName: names.map((name) =>
                        s.data
                            .nodes()
                            .filter((n) => n.name === name)
                            .map((n) => String(n.id)),
                    ),
                }),
                REPEATED,
            );
            assert.equal(facts.nodes, 37, "10 + 24 + 6 - 3");
            // keep first: the GraphML node (s01, s02, s03) survives, not the table's d01, d02, d03
            // (the plan also asks session.data.lastImport() to report the merge, but it reports the
            // last load only: mergeNodes is an edit, not a load)
            assert.deepEqual(facts.perName, [["s01"], ["s02"], ["s03"]]);
        },
        "the selection is Harlan Development and its neighbors": async (g) => {
            const facts = await g.session((s) => {
                const harlan = s.data.nodes().find((n) => n.name === "Harlan Development").id;
                const near = new Set([harlan]);
                for (const e of s.data.edges()) {
                    if (e.source === harlan) near.add(e.target);
                    if (e.target === harlan) near.add(e.source);
                }
                return { selected: [...s.selection.nodes].map(String).sort(), expected: [...near].map(String).sort() };
            });
            assert.ok(facts.expected.length > 1);
            assert.deepEqual(facts.selected, facts.expected);
        },
    },

    pending: [
        {
            step: 5,
            action: "Show the schema meta-graph (types joined by relationship types with counts)",
            reason: "capability schema-meta-graph is missing in the app: no schema summary view",
        },
        {
            step: 10,
            action: "Compare two versions of the graph",
            reason: "pending shared step diff-two-graph-versions: element-only; graphty-element's compare join is not reached from the app",
        },
        {
            step: 12,
            action: "Export RDF (Turtle or N-Triples)",
            reason: "capability rdf-export is partial in the app: no RDF writer",
        },
    ],
    knownBugs: [],
};
