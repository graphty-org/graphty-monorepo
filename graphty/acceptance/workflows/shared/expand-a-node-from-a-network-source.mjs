/**
 * Expand a node from a network source: on a node loaded from a network source, Expand... (or a
 * double-click) fetches its neighbors with Depth, Direction and Limit, shows "+N on the server"
 * first, and Collapse takes them back (design/user-research/app-coverage/acceptance/
 * common-functionality.md, "Expand a node from a network source").
 *
 * Every case is pending: Expand... is offered only on a node from a network source, and loading
 * one needs a server answering its protocol. The run serves only the built app and stays offline,
 * the runner has no mock server, and a walk may not route requests.
 */
const NO_SERVER =
    "Expand is offered only on a node loaded from a network source, which needs a server answering the query; the run serves only the build, stays offline and has no mock server, and a walk may not route requests";

/**
 * A pending case.
 * @param name the variant
 * @param action what the user does and sees
 * @returns the case
 */
const pendingCase = (name, action) => ({ name, pending: [{ step: 1, action, reason: NO_SERVER }] });

export default {
    id: "expand-a-node-from-a-network-source",
    name: "Expand a node from a network source",
    cases: [
        pendingCase(
            "Expand... with depth 1",
            "Right-click a node > Expand... > Depth 1 > Expand: the new nodes and edges equal the server's neighbors",
        ),
        pendingCase("double-click", "Double-click a node: its neighbors from the server are added"),
        pendingCase("Collapse", "Node menu > Collapse: the counts return to what they were before the expand"),
        pendingCase("read '+N on the server'", "Point at a node: it reads '+N on the server' before any expand"),
    ],
};
