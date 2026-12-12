/**
 * W364 Key Players and Custodian Prioritization at Early Case Assessment: the people graph of the
 * mailbox ranked by betweenness, PageRank and eigenvector, custodians drawn as boxes, communities
 * found, a radial drawing around the director (p12) and a saved camera "ECA overview". A
 * "Non-custodians" card (made off) takes out the custodians, so the ranking can be read over the
 * others; the walk switches it on with its Use box, as the deliverable's separate ranking asks.
 * Sending a person to document review is missing; the image export is the shared image export.
 *
 * Data: fixtures/people-custodians.csv (the studio's people.csv with custodian yes for p01, p04,
 * p09 and p12) and the studio's messages.csv (p11 -> p13 is left out: 12 people, 22 edges).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W364.
 */
import assert from "node:assert/strict";

import { layerMembers, runFor } from "../prepare-analysis.mjs";
import { place, useFilter } from "../steps.mjs";
import { card, conditionLayer, loadWithRoles, rowsOf, shown } from "../fixtures/process-map-state.mjs";

const NON_CUSTODIANS = ["p02", "p03", "p05", "p06", "p07", "p08", "p10", "p11"];
const PEOPLE = new Set(rowsOf("people-custodians.csv").map((r) => r.id));
const NEAR = new Map([...PEOPLE].map((id) => [id, []]));
for (const r of rowsOf("messages.csv"))
    if (PEOPLE.has(r.from) && PEOPLE.has(r.to)) {
        NEAR.get(r.from).push(r.to);
        NEAR.get(r.to).push(r.from);
    }

/**
 * The shortest paths out of one person, by breadth-first search over the messages in either
 * direction.
 * @param source the person
 * @returns the people in the order reached, each one's shortest-path count and predecessors
 */
function shortestFrom(source) {
    const order = [];
    const before = new Map([...PEOPLE].map((id) => [id, []]));
    const paths = new Map([...PEOPLE].map((id) => [id, 0]));
    const dist = new Map([[source, 0]]);
    paths.set(source, 1);
    const queue = [source];
    while (queue.length > 0) {
        const v = queue.shift();
        order.push(v);
        for (const w of NEAR.get(v)) {
            if (!dist.has(w)) {
                dist.set(w, dist.get(v) + 1);
                queue.push(w);
            }
            if (dist.get(w) === dist.get(v) + 1) {
                paths.set(w, paths.get(w) + paths.get(v));
                before.get(w).push(v);
            }
        }
    }
    return { order, before, paths };
}

/**
 * Each person's betweenness over the message graph, worked out here from the file (Brandes's
 * method, unweighted: graphty's betweenness reads no weights), messages to a person not in the
 * people table left out. graphty-element's betweenness is undirected (a path may cross a message
 * either way, its caveats say `direction: "undirected"`), and halves its counts because each pair
 * is then reached from both ends; so does this.
 */
const BETWEENNESS = Object.fromEntries([...PEOPLE].map((id) => [id, 0]));
for (const source of PEOPLE) {
    const { order, before, paths } = shortestFrom(source);
    const delta = new Map([...PEOPLE].map((id) => [id, 0]));
    for (const w of order.reverse()) {
        for (const v of before.get(w)) delta.set(v, delta.get(v) + (paths.get(v) / paths.get(w)) * (1 + delta.get(w)));
        if (w !== source) BETWEENNESS[w] += delta.get(w) / 2;
    }
}

export default {
    id: "W364",
    name: "Key Players and Custodian Prioritization at Early Case Assessment",
    data: "fixtures/people-custodians.csv (Key id) and the studio's messages.csv (From from, To to, Weight emails), directed, unmatched ends left out",

    async prepare(p) {
        await p.openFile("messages.csv");
        await loadWithRoles(p, {
            nodes: "people-custodians.csv",
            edges: "messages.csv",
            node: { key: "id", label: "name" },
            edge: { source: "from", target: "to", weight: "emails" },
            directed: true,
            unmatched: "leave-out",
        });
        await runFor(p, "betweenness", "Betweenness");
        await runFor(p, "pagerank", "PageRank");
        await runFor(p, "eigenvector", "Eigenvector");
        await conditionLayer(p, "Custodians", "node", "data.custodian == 'yes'", { "node.shape": "box" });
        await runFor(p, "louvain", "Louvain");
        await p.session(async (s) => {
            await s.layout.set("radial", { options: { root: "p12" } });
            await s.layout.settle();
        });
        await card(
            p,
            "Non-custodians",
            "nodes",
            [{ op: "except", rule: { kind: "categories", attribute: "data.custodian", values: ["yes"] } }],
            false,
        );
        await p.session((s) => s.views.save([{ name: "ECA overview" }]));
        assert.deepEqual(await p.session((s) => s.data.count()), { nodes: 12, edges: 22 });
    },

    async walk(u) {
        await u.step("deliverable: switch the Non-custodians card on", async () => {
            await place(u, "Data");
            await useFilter(u, "Non-custodians", true);
        });
    },

    checks: {
        "the shown people are the 8 non-custodians": async (g) => assert.deepEqual(await shown(g), NON_CUSTODIANS),
        "the betweenness ranking over them is the shown people by their betweenness": async (g) => {
            const ranked = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "betweenness");
                const path = s.results.path(run.id);
                return s.data
                    .nodes({ scope: "visible" })
                    .map((n) => [String(n.id), s.styles.valueAt({ node: n.id }, path)])
                    .sort((a, b) => b[1] - a[1]);
            });
            assert.deepEqual(ranked.map(([id]) => id).sort(), NON_CUSTODIANS);
            // the ranking's order agrees with the betweenness worked out from the file
            for (let i = 1; i < ranked.length; i += 1)
                assert.ok(
                    BETWEENNESS[ranked[i - 1][0]] >= BETWEENNESS[ranked[i][0]] - 1e-9,
                    `${JSON.stringify(ranked)} against ${JSON.stringify(BETWEENNESS)}`,
                );
            // and its values are in proportion to it
            const [topId, top] = ranked[0];
            for (const [id, v] of ranked)
                assert.ok(
                    Math.abs(v * BETWEENNESS[topId] - top * BETWEENNESS[id]) <
                        1e-6 * Math.max(1, top * BETWEENNESS[topId]),
                    `${id}: ${JSON.stringify(ranked)} against ${JSON.stringify(BETWEENNESS)}`,
                );
        },
        "the Custodians layer paints p01, p04, p09 and p12": async (g) =>
            assert.deepEqual(await layerMembers(g, "Custodians", "graph"), ["p01", "p04", "p09", "p12"]),
        "the camera ECA overview is saved": async (g) => assert.ok(await g.session((s) => s.views.has("ECA overview"))),
        "p12 is at the center with its neighbors on the first ring": async (g) => {
            const r = await g.session((s) => {
                const at = Object.fromEntries(
                    s.data.nodes({ scope: "graph" }).map((n) => [n.id, s.positions.get(n.id)]),
                );
                const near = new Set(
                    s.data
                        .edges({ scope: "graph" })
                        .filter((e) => e.source === "p12" || e.target === "p12")
                        .map((e) => (e.source === "p12" ? e.target : e.source)),
                );
                const d = (id) =>
                    Math.hypot(at[id].x - at.p12.x, at[id].y - at.p12.y, (at[id].z ?? 0) - (at.p12.z ?? 0));
                return {
                    ring: [...near].map((id) => d(id)),
                    rest: Object.keys(at)
                        .filter((id) => id !== "p12" && !near.has(id))
                        .map((id) => d(id)),
                };
            });
            const inner = Math.max(...r.ring);
            assert.ok(Math.min(...r.ring) > 0, "p12's neighbors are off the center");
            assert.ok(Math.max(...r.ring) - Math.min(...r.ring) < inner * 0.05, `one ring: ${r.ring}`);
            assert.ok(
                r.rest.every((d) => d > inner),
                `everyone else is farther out: ${r.rest} vs ${inner}`,
            );
        },
    },

    pending: [
        {
            step: 9,
            action: "Send a person to search / review",
            reason: "external-record-facet missing: no hand-off to a document search",
        },
    ],
    knownBugs: [],
};
