/**
 * W255 Residue Interaction Networks from Structures and Simulations: residue contacts of two
 * chains (fixtures/residue-contacts.csv) at the residues' 3D coordinates (fixtures/residues.csv),
 * persistent contacts kept, colored by chain and contact type, with Girvan-Newman and Betweenness
 * run. The walk finds the shortest path A3 to B12 and every route up to one residue longer.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W255.
 */
import assert from "node:assert/strict";

import { hideRunLayers } from "../prepare-analysis.mjs";
import {
    bindStyle,
    csvRows,
    filterCard,
    latestPath,
    latestRoutes,
    loadTables,
    runAlgorithm,
    simpleRoutes,
} from "../prepare-data.mjs";
import { everyRoute, pathBetween } from "../steps.mjs";

// the persistent contacts (frequency >= 0.5) of the fixture, to know the shortest length and the routes
const PERSISTENT = csvRows("residue-contacts.csv")
    .filter((c) => c.frequency >= 0.5)
    .map((c) => [c.res_a, c.res_b]);
/**
 * Contacts on a shortest path from one residue to another, by breadth-first search.
 * @param from the first residue
 * @param to the last residue
 * @returns the number of contacts
 */
function hops(from, to) {
    const seen = new Map([[from, 0]]);
    const queue = [from];
    while (queue.length) {
        const at = queue.shift();
        for (const [a, b] of PERSISTENT) {
            const n = [a, b].find((end) => end !== at && (a === at || b === at));
            if (n && !seen.has(n)) {
                seen.set(n, seen.get(at) + 1);
                queue.push(n);
            }
        }
    }
    return seen.get(to);
}
const SHORTEST = hops("A3", "B12");
const LONGEST = SHORTEST + 1;
const isContact = (a, b) => PERSISTENT.some(([x, y]) => (x === a && y === b) || (x === b && y === a));

/**
 * For checks: how many values of one channel the Everything layer draws, read on the shown nodes or
 * edges where it is the topmost layer painting that channel. The walk's Shortest path and Every
 * route marks paint the elements they chose over the column bindings.
 * @param g the readers
 * @param kind "node" or "edge"
 * @param channel the style channel
 * @returns the number of distinct values
 */
function everythingValues(g, kind, channel) {
    return g.session(
        (s, o) => {
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === o.kind);
            const values = new Set();
            for (const rec of o.kind === "node" ? s.data.nodes() : s.data.edges()) {
                const why = s.styles.explain({ [o.kind]: rec.id });
                if (why.channels.find((c) => c.channel === o.channel)?.layerId === own.id)
                    values.add(JSON.stringify(why.merged[o.channel]));
            }
            return values.size;
        },
        { kind, channel },
    );
}

export default {
    id: "W255",
    name: "Residue Interaction Networks from Structures and Simulations",
    data: "fixtures/residue-contacts.csv (40 residues, 90 contacts; 60 with frequency >= 0.5) and fixtures/residues.csv (chain, x, y, z)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "residues.csv",
            edges: "residue-contacts.csv",
            roles: {
                nodes: { key: "id", x: "x", y: "y", z: "z" },
                edges: { source: "res_a", target: "res_b", weight: "weight" },
            },
            directed: false,
        });
        await filterCard(p, {
            name: "Persistent contacts",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "range", attribute: "data.frequency", min: 0.5 } }],
        });
        await bindStyle(p, "node.color", "chain");
        await bindStyle(p, "edge.color", "type");
        const runs = [
            await runAlgorithm(p, "girvan-newman", "Girvan-Newman"),
            await runAlgorithm(p, "betweenness", "Betweenness"),
        ];
        // the runs' color layers sit above the Everything layer and would paint over the chain
        // colors: the reader switches them off, as the Style tree's switch does
        await hideRunLayers(p, runs);
    },

    async walk(u) {
        await u.step("9. Find the shortest path between A3 and B12", () => pathBetween(u, "A3", "B12"));
        await u.step("10. List every route from A3 to B12 up to one residue longer than the shortest", () =>
            everyRoute(u, "A3", "B12", LONGEST),
        );
    },

    checks: {
        "the shortest path runs A3 to B12 over persistent contacts": async (g) => {
            const { nodes: path } = await latestPath(g);
            assert.equal(path[0], "A3");
            assert.equal(path.at(-1), "B12");
            assert.equal(path.length, LONGEST, "a shortest path");
            for (let i = 1; i < path.length; i++)
                assert.ok(isContact(path[i - 1], path[i]), `${path[i - 1]}-${path[i]} is persistent`);
        },
        "the routes equal every route of at most one contact more than the shortest, over persistent contacts": async (
            g,
        ) => {
            const { routes: found } = await latestRoutes(g);
            assert.deepEqual(found, simpleRoutes(PERSISTENT, "A3", "B12", LONGEST));
        },
        "60 of 90 contacts are shown; chain colors 2, type colors 3": async (g) => {
            assert.equal(await g.session((s) => s.data.edges({ scope: "visible" }).length), 60);
            assert.equal(await everythingValues(g, "node", "node.color"), 2);
            assert.equal(await everythingValues(g, "edge", "edge.color"), 3);
        },
        "Girvan-Newman and Betweenness results are on every node": async (g) =>
            assert.ok(
                await g.session((s) => {
                    // results are read by run id: the last run of each algorithm
                    const result = (key) => {
                        const run = s.runs.list().findLast((r) => r.algorithm === key);
                        return run && s.results.get(run.id);
                    };
                    const groups = result("girvan-newman");
                    const between = result("betweenness");
                    return s.data
                        .nodes({ scope: "graph" })
                        .every(
                            (n) => groups?.node(n.id) !== undefined && typeof between?.node(n.id)?.value === "number",
                        );
                }),
            ),
        "the residues sit at their x, y, z": async (g) => {
            // positions are held as 32-bit floats, so 38.78 reads back as Math.fround(38.78)
            const off = await g.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => {
                        const at = s.positions.get(n.id);
                        return at.x !== Math.fround(n.x) || at.y !== Math.fround(n.y) || at.z !== Math.fround(n.z);
                    })
                    .map((n) => n.id),
            );
            assert.deepEqual(off, []);
        },
    },

    pending: [
        {
            step: 1,
            action: "Upload a PDB or mmCIF and compute contacts",
            reason: "missing: capability data-import: no structure reader or contact builder; load a precomputed contact table instead",
        },
        {
            step: 8,
            action: "Weighted betweenness on contact weight",
            reason: "partial: the Betweenness run is unweighted",
        },
        {
            step: 10,
            action: "Suboptimal paths within an offset of the optimal path length (within-N option)",
            reason: "partial: Every route takes a longest length, not an offset from the shortest",
        },
    ],
    knownBugs: [],
};
