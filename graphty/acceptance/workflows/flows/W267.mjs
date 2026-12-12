/**
 * W267 Spot-Check One User's Recommendations: a user-item history (fixtures/history-nodes.csv,
 * fixtures/interactions-history.csv) with node kind declared and one user's recommendations
 * joined on (fixtures/recommendations.csv), sized by probability and shaped by kind. The walk opens
 * U07's neighborhood, finds the path from a history item to the top recommendation, shows the
 * legend and rates that recommendation with a tagged note.
 *
 * Against the plan: the plan opens U07's neighborhood at 2 hops and then finds a path to a
 * recommended item, but a recommended item is never within 2 hops of U07 (U07 has not used it), and
 * a path runs only over what is shown; the walk opens 3 hops, which reaches the items of the users
 * who share U07's items, the recommendation among them.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W267.
 */
import assert from "node:assert/strict";

import {
    bindStyle,
    csvRows,
    joinOntoNodes,
    latestPath,
    legendShows,
    loadTables,
    look,
    oneNoteOn,
} from "../prepare-data.mjs";
import { addNote, filterToNeighbors, findNode, legend, neighborhood, pathBetween, setHops } from "../steps.mjs";

const HISTORY = csvRows("interactions-history.csv");
const FIRST_ITEM = HISTORY.find((r) => r.user === "U07").item;
const TOP = csvRows("recommendations.csv").find((r) => r.rank === 1).item;

export default {
    id: "W267",
    name: "Spot-Check One User's Recommendations",
    data: "fixtures/history-nodes.csv (20 users, 40 items), fixtures/interactions-history.csv (150 interactions) and fixtures/recommendations.csv (10 items for U07)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "history-nodes.csv",
            edges: "interactions-history.csv",
            roles: { nodes: { key: "id" }, edges: { source: "user", target: "item" } },
            directed: true,
        });
        // declare-a-field-role: kind as the nodes' Kind, as the Fields "+" menu sets it
        await p.session(async (s) => {
            await s.data.setRole({ kind: "node", name: "kind" }, "kind");
        });
        await joinOntoNodes(p, "recommendations.csv", "item", ["prob", "rank"]);
        await bindStyle(p, "node.size", "prob");
        await bindStyle(p, "node.shape", "kind");
    },

    async walk(u) {
        await u.step("5. Open U07's neighborhood", async () => {
            await findNode(u, "U07");
            await neighborhood(u, "U07");
            await setHops(u, 3);
            await filterToNeighbors(u);
        });
        await u.step("7. Find the path from a history item to a recommended item", () =>
            pathBetween(u, FIRST_ITEM, TOP, { follow: "All" }),
        );
        await u.step("11. Show the legend", () => legend(u));
        await u.step("14. Record the judgment on the rank-1 recommendation", async () => {
            await findNode(u, TOP);
            await addNote(u, "plausible", ["rating:4"]);
        });
    },

    checks: {
        "the shown nodes are U07, its items, the users who share them and their items": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
            );
            const items = HISTORY.filter((r) => r.user === "U07").map((r) => r.item);
            const users = HISTORY.filter((r) => items.includes(r.item)).map((r) => r.user);
            const theirs = HISTORY.filter((r) => users.includes(r.user)).map((r) => r.item);
            assert.deepEqual(shown, [...new Set(["U07", ...items, ...users, ...theirs])].sort());
            assert.ok(shown.includes(TOP), "the top recommendation is within reach");
        },
        "the path runs from the history item through another user to the top recommendation": async (g) => {
            const { nodes: path } = await latestPath(g);
            assert.equal(path[0], FIRST_ITEM);
            assert.equal(path.at(-1), TOP);
            assert.ok(
                path.slice(1, -1).some((id) => id.startsWith("U") && id !== "U07"),
                JSON.stringify(path),
            );
        },
        "the Legend region lists the kind shapes and the size by probability": (g) =>
            legendShows(g, [
                ["node.shape", "kind"],
                ["node.size", "prob"],
            ]),
        "node shape has 2 values and size follows prob on the 10 recommended items": async (g) => {
            assert.equal(new Set(Object.values(await look(g, "node", "node.shape"))).size, 2);
            // the whole graph's: the neighborhood filter may hide recommended items
            const [nodes, sizes] = [
                await g.session((s) => s.data.nodes({ scope: "graph" })),
                await look(g, "node", "node.size", "graph"),
            ];
            const recs = nodes.filter((n) => typeof n.prob === "number").sort((a, b) => a.prob - b.prob);
            assert.equal(recs.length, 10);
            for (let i = 1; i < recs.length; i++) assert.ok(sizes[recs[i].id] >= sizes[recs[i - 1].id]);
        },
        "the top recommendation carries a note tagged rating:4": async (g) => {
            await oneNoteOn(g, TOP, ["rating:4"], "plausible");
        },
    },

    pending: [
        {
            step: 13,
            action: "Star-rate a recommendation",
            reason: "missing: capability annotation: no rating control; a note with a tag is the closest",
        },
        {
            step: 16,
            action: "Return ratings to Python through a notebook widget",
            reason: "missing: capability notebook-widget: PENDING",
        },
    ],
    knownBugs: [],
};
