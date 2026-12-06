/**
 * W146 Gremlin, openCypher and SPARQL Exploration on Amazon Neptune: an analyst loads an airport's
 * routes with a Gremlin traversal, expands it, keeps the busy airports, ranks by degree and saves a
 * camera.
 *
 * Every step is pending. Amazon Neptune is a graph-io source for Node only, so the app does not
 * offer it, and the plan's stand-in, the Gremlin source, is not offered either: graph-io ships one
 * (@graphty/graph-io/sources/gremlin), but graphty-element's source catalog never registers it
 * (graph-io/src/sources/builtins.ts lists ndex, cypher, neo4j, neptune, rest, openalex, sparql and
 * url), so session.data.import refuses source "gremlin" with E_SOURCE_UNKNOWN and the Network data
 * form has no Gremlin entry. Recorded as issue #11094. The SPARQL half of
 * the workflow is covered by W137 and W138.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W146.
 */

const NO_GREMLIN =
    "no Gremlin source in the app: graphty-element never registers graph-io's Gremlin source, so a Gremlin endpoint cannot be loaded (issue #11094)";

export default {
    id: "W146",
    name: "Gremlin, openCypher and SPARQL Exploration on Amazon Neptune",
    data: 'A Gremlin endpoint answering g.V().has("code", "LIS").bothE().limit(50) (31 vertices, 50 edges)',

    // the base open a Gremlin load would replace; with no walk and no checks the runner reports the
    // test pending without running it
    async prepare(p) {
        await p.openFile("neighbors.csv");
    },
    pending: [
        {
            step: 1,
            action: "Load an airport's routes with a Gremlin traversal (load-from-a-network-source)",
            reason: NO_GREMLIN,
        },
        {
            step: 2,
            action: "Find Lisbon and expand it, at most 20 (expand-a-node-from-a-network-source)",
            reason: NO_GREMLIN,
        },
        { step: 3, action: "Keep the busy airports with a filter card and rank by Degree", reason: NO_GREMLIN },
        { step: 4, action: "Save the Lisbon camera and reopen the saved exploration", reason: NO_GREMLIN },
        {
            step: 10,
            action: "Say whether an empty expand came from filters or the data",
            reason: "missing capability supernode-safeguards: no reason code for an empty expand",
        },
    ],
    knownBugs: [],
};
