/**
 * Load from a network source: Network data... connects to a graph server or web API, Test reports
 * what the query returns, and Load brings at most Limit items, marking the source capped when the
 * server had more (design/user-research/app-coverage/acceptance/common-functionality.md, "Load from a
 * network source").
 *
 * Every case is pending: each needs a server answering its protocol. The run serves only the
 * built app and stays offline, the runner has no mock server, and a walk may not route requests.
 * The cases turn on when the runner can serve a canned answer per protocol.
 */

/**
 * Why a source kind cannot run yet.
 * @param protocol what its server speaks
 * @returns the reason
 */
const NO_SERVER = (protocol) =>
    `needs a ${protocol} server answering a canned query; the run serves only the build, stays offline and has no mock server, and a walk may not route requests`;

/**
 * A pending case for one kind of network source.
 * @param name the source kind, as the case is named
 * @param protocol what its server speaks
 * @returns the case
 */
const pendingSource = (name, protocol) => ({
    name,
    pending: [
        {
            step: 1,
            action: `Open network data > ${name} > address and query > Limit > Test > Load: the counts equal the server's answer up to Limit, the source is listed, a capped load is marked capped`,
            reason: NO_SERVER(protocol),
        },
    ],
});

export default {
    id: "load-from-a-network-source",
    name: "Load from a network source",
    cases: [
        pendingSource("SPARQL", "SPARQL"),
        pendingSource("Cypher (Neo4j or Memgraph)", "Bolt or Cypher HTTP"),
        pendingSource("Gremlin", "Gremlin"),
        pendingSource("NDEx", "NDEx REST"),
        pendingSource("REST (OpenAlex)", "OpenAlex REST"),
    ],
};
