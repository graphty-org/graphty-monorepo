/**
 * Run an algorithm from Analyze: each algorithm Analyze offers, run on the Florentine families sample
 * through Analyze and its Run button, finishes with a value on every node (or edge), is listed in the
 * Data place's Calculated tab, and a grouping run draws its groups as layers in a folder named after it
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Run an algorithm from Analyze").
 */
import assert from "node:assert/strict";

import { analyze, openSample } from "../steps.mjs";

const SAMPLE = "Florentine families";

/**
 * The Data place, then its Calculated tab, then the result's row there.
 * @param u the user's hands
 * @param name the result's name, as Analyze names the algorithm
 */
async function calculatedLists(u, name) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.page
        .getByRole("region", { name: "Data place" })
        .getByRole("button", { name: new RegExp(`^${name}( |$)`) })
        .first()
        .waitFor();
}

/**
 * The Graph place again, where the style layers are listed.
 * @param u the user's hands
 */
async function graphPlace(u) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Graph", exact: true }).click();
}

// ---------------------------------------------------------------- what the checks read, in the page

/**
 * In the page: the newest run of one algorithm, its status, and what it holds per node and per edge.
 * @param s the session
 * @param key the algorithm's key
 * @returns the run's facts
 */
function runFacts(s, key) {
    const run = s.runs.list().findLast((r) => r.algorithm === key);
    const result = run?.result;
    return {
        status: run?.status ?? "none",
        graph: result ? structuredClone(result.graph) : null,
        nodes: s.data.nodes().map((n) => ({ id: String(n.id), value: result?.node(n.id) ?? null })),
        edges: s.data.edges().map((e) => ({
            id: String(e.id),
            source: String(e.source),
            target: String(e.target),
            value: result?.edge(e.id) ?? null,
        })),
    };
}

/**
 * The pieces a graph falls into, edge direction ignored.
 * @param ids the node ids
 * @param edges the edges ({ source, target })
 * @returns how many pieces
 */
function pieces(ids, edges) {
    const parent = new Map(ids.map((id) => [id, id]));
    const root = (id) => {
        let r = id;
        while (parent.get(r) !== r) r = parent.get(r);
        return r;
    };
    for (const e of edges) if (parent.has(e.source) && parent.has(e.target)) parent.set(root(e.source), root(e.target));
    return new Set(ids.map((id) => root(id))).size;
}

/**
 * The finished run's facts, once it has finished.
 * @param g the readers
 * @param key the algorithm's key
 * @returns its facts
 */
async function finished(g, key) {
    const facts = await g.session(runFacts, key);
    assert.equal(facts.status, "succeeded", `the ${key} run finished`);
    return facts;
}

// ---------------------------------------------------------------- what each kind of result must hold

/**
 * Checks of a ranking: a number on every node.
 * @param key the algorithm's key
 * @returns the checks
 */
const metric = (key) => ({
    "every node carries a number": async (g) => {
        const { nodes } = await finished(g, key);
        const missing = nodes.filter((n) => !Number.isFinite(n.value?.value)).map((n) => n.id);
        assert.deepEqual(missing, [], "nodes with no value");
    },
});

/**
 * Checks of a grouping: a group on every node, and the folder of one layer per group.
 * @param key the algorithm's key
 * @param name the algorithm, as Analyze names it
 * @returns the checks
 */
const grouping = (key, name) => ({
    "every node carries a group": async (g) => {
        const { nodes } = await finished(g, key);
        const missing = nodes.filter((n) => !Number.isInteger(n.value?.group)).map((n) => n.id);
        assert.deepEqual(missing, [], "nodes with no group");
    },
    [`the style layers hold a ${name} folder with one layer per group`]: async (g) => {
        const { nodes } = await finished(g, key);
        const groups = new Set(nodes.map((n) => n.value.group)).size;
        const layers = groups === 1 ? "1 layer" : `${groups} layers`;
        assert.equal(
            await g.page.getByRole("treeitem", { name: `${name}, folder, ${layers}`, exact: true }).count(),
            1,
            `a "${name}, folder, ${layers}" row`,
        );
    },
});

/**
 * Checks of a node set: yes or no on every node.
 * @param key the algorithm's key
 * @returns the checks
 */
const nodeSet = (key) => ({
    "every node is marked in or out": async (g) => {
        const { nodes } = await finished(g, key);
        assert.deepEqual(
            nodes.filter((n) => typeof n.value?.in !== "boolean").map((n) => n.id),
            [],
        );
    },
});

/**
 * Checks of an edge set: yes or no on every edge.
 * @param key the algorithm's key
 * @returns the checks
 */
const edgeSet = (key) => ({
    "every edge is marked in or out": async (g) => {
        const { edges } = await finished(g, key);
        assert.deepEqual(
            edges.filter((e) => typeof e.value?.in !== "boolean").map((e) => e.id),
            [],
        );
    },
});

/** What some algorithms must find, worked out from the graph itself. */
const ORACLES = {
    degree: {
        "each node's degree is the number of its edges": async (g) => {
            const { nodes, edges } = await finished(g, "degree");
            for (const n of nodes) {
                const count = edges.filter((e) => e.source === n.id || e.target === n.id).length;
                assert.equal(n.value.value, count, `the degree of ${n.id}`);
            }
        },
    },
    components: {
        "the groups are the graph's separate pieces": async (g) => {
            const { nodes, edges } = await finished(g, "components");
            const groups = new Set(nodes.map((n) => n.value.group)).size;
            assert.equal(
                groups,
                pieces(
                    nodes.map((n) => n.id),
                    edges,
                ),
            );
            for (const e of edges)
                assert.equal(
                    nodes.find((n) => n.id === e.source).value.group,
                    nodes.find((n) => n.id === e.target).value.group,
                    `the ends of ${e.id} share a group`,
                );
        },
    },
    "articulation-points": {
        "exactly the nodes whose removal splits the graph are marked": async (g) => {
            const { nodes, edges } = await finished(g, "articulation-points");
            const ids = nodes.map((n) => n.id);
            const before = pieces(ids, edges);
            const want = ids.filter(
                (id) =>
                    pieces(
                        ids.filter((x) => x !== id),
                        edges.filter((e) => e.source !== id && e.target !== id),
                    ) > before,
            );
            assert.deepEqual(
                nodes.filter((n) => n.value.in).map((n) => n.id),
                want,
            );
        },
    },
    bridges: {
        "exactly the edges whose removal splits the graph are marked": async (g) => {
            const { nodes, edges } = await finished(g, "bridges");
            const ids = nodes.map((n) => n.id);
            const before = pieces(ids, edges);
            const want = edges
                .filter(
                    (e) =>
                        pieces(
                            ids,
                            edges.filter((x) => x !== e),
                        ) > before,
                )
                .map((e) => e.id);
            assert.deepEqual(
                edges.filter((e) => e.value.in).map((e) => e.id),
                want,
            );
        },
    },
    kruskal: {
        "the tree's edges join every node with no cycle": async (g) => {
            const { nodes, edges } = await finished(g, "kruskal");
            const ids = nodes.map((n) => n.id);
            const tree = edges.filter((e) => e.value.in);
            assert.equal(tree.length, ids.length - pieces(ids, edges), "a spanning forest has n - pieces edges");
            assert.equal(pieces(ids, tree), pieces(ids, edges), "the tree joins what the graph joins");
        },
    },
    "link-prediction": {
        "it lists likely new links, none of them an existing edge": async (g) => {
            const { graph, edges } = await finished(g, "link-prediction");
            const rows = graph.pairs?.rows ?? graph.pairs;
            assert.ok(Array.isArray(rows) && rows.length > 0, `pairs: ${JSON.stringify(graph).slice(0, 300)}`);
            const joined = new Set(edges.flatMap((e) => [`${e.source}|${e.target}`, `${e.target}|${e.source}`]));
            for (const pair of rows) {
                const [a, b] = [String(pair.source ?? pair[0]), String(pair.target ?? pair[1])];
                assert.ok(!joined.has(`${a}|${b}`), `${a} and ${b} are not joined yet`);
            }
        },
    },
};

/**
 * One algorithm: open the sample, run it from Analyze, see it in Calculated, then back to the layers.
 * @param name the algorithm, as Analyze names it
 * @param key graphty-element's key for it
 * @param kind what its result holds: metric, grouping, nodeSet, edgeSet or pairs
 * @returns the case
 */
const algorithm = (name, key, kind) => ({
    name,
    async walk(u) {
        await u.step(`open the ${SAMPLE} sample`, () => openSample(u, SAMPLE));
        await u.step(`Analyze, ${name}, then Run ${name}`, () => analyze(u, name));
        await u.step(`Data, Calculated lists ${name}`, () => calculatedLists(u, name));
        await u.step("back to the Graph place", () => graphPlace(u));
    },
    checks: {
        [`a finished ${name} run`]: (g) => finished(g, key),
        ...{ metric, grouping, nodeSet, edgeSet, pairs: () => ({}) }[kind](key, name),
        ...ORACLES[key],
    },
});

export default {
    id: "run-an-algorithm",
    name: "Run an algorithm from Analyze",
    cases: [
        algorithm("Degree", "degree", "metric"),
        algorithm("Betweenness", "betweenness", "metric"),
        algorithm("Closeness", "closeness", "metric"),
        algorithm("PageRank", "pagerank", "metric"),
        algorithm("Eigenvector", "eigenvector", "metric"),
        algorithm("HITS", "hits", "metric"),
        algorithm("Katz", "katz", "metric"),
        algorithm("Louvain", "louvain", "grouping"),
        algorithm("Leiden", "leiden", "grouping"),
        algorithm("Label propagation", "label-propagation", "grouping"),
        algorithm("Girvan-Newman", "girvan-newman", "grouping"),
        algorithm("Markov clustering", "markov-clustering", "grouping"),
        algorithm("Connected components", "components", "grouping"),
        algorithm("Core number", "k-core", "metric"),
        algorithm("Clustering coefficient", "clustering-coefficient", "metric"),
        algorithm("Link prediction", "link-prediction", "pairs"),
        algorithm("Articulation points", "articulation-points", "nodeSet"),
        algorithm("Bridges", "bridges", "edgeSet"),
        algorithm("Minimum spanning tree", "kruskal", "edgeSet"),
        {
            name: "Run all under a heading",
            async walk(u) {
                await u.step(`open the ${SAMPLE} sample`, () => openSample(u, SAMPLE));
                await u.step("Analyze, then Run all under Find groups", async () => {
                    await u.click("Analyze");
                    await u.page.getByRole("option", { name: "Run all, Find groups", exact: true }).click();
                });
                await u.step("Data, Calculated lists Louvain", () => calculatedLists(u, "Louvain"));
            },
            checks: {
                "every method under Find groups that can run finished": async (g) => {
                    const runs = await g.session((s) => {
                        const offered = s.catalog
                            .algorithms()
                            .filter((d) => d.shape === "community")
                            .map((d) => d.key);
                        return {
                            offered,
                            done: s.runs
                                .list()
                                .filter((r) => r.status === "succeeded")
                                .map((r) => r.algorithm),
                        };
                    });
                    for (const key of [
                        "louvain",
                        "leiden",
                        "label-propagation",
                        "girvan-newman",
                        "markov-clustering",
                        "components",
                    ])
                        assert.ok(runs.done.includes(key), `${key} finished, in ${JSON.stringify(runs.done)}`);
                },
                "Calculated lists a row per finished grouping": async (g) => {
                    const done = await g.session(
                        (s) => s.runs.list().filter((r) => r.status === "succeeded" && r.shape === "community").length,
                    );
                    const rows = await g.page
                        .getByRole("region", { name: "Data place" })
                        .getByRole("list", { name: "Results" })
                        .getByRole("listitem")
                        .count();
                    assert.ok(rows >= done, `${rows} rows for ${done} finished groupings`);
                },
            },
        },
        {
            name: "Walktrap and Infomap",
            pending: [
                {
                    step: 2,
                    action: "Analyze, Walktrap or Infomap, then Run",
                    reason: "graphty-element has no Walktrap or Infomap algorithm",
                },
            ],
        },
    ],
};
