/**
 * W197 Hand-Authored Causal Loop Systems Map: a causal loop map of a service (7 factors, 9 signed
 * links) that keeps its pins, notes, camera and styles across a save and a reopen. The map is a
 * project fixture (fixtures/build-cld-reputation-loop.mjs) built with every prepared step and saved;
 * opening it is the reopen the deliverable is about. The walk shows the legend. Finding, classifying
 * and naming feedback loops, cycle search and the influence-dependence grid are missing in the app.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W197.
 */
import assert from "node:assert/strict";

import { toggleLegend } from "../steps.mjs";
import { legendMatches } from "../prepare-data.mjs";

const LOOP = ["Funding", "Reputation", "Service quality", "Staff"];

export default {
    id: "W197",
    name: "Hand-Authored Causal Loop Systems Map",
    data: "fixtures/cld-reputation-loop.graphty.json (built by fixtures/build-cld-reputation-loop.mjs from cld-links.csv and cld-grants.csv)",

    async prepare(p) {
        await p.openProject("cld-reputation-loop.graphty.json");
        // a stale fixture fails here, loudly, rather than in the walk
        const facts = await p.session((s) => ({
            nodes: s.data.nodes().length,
            edges: s.data.edges().length,
            view: s.views.has("Reputation loop"),
        }));
        assert.deepEqual(facts, { nodes: 7, edges: 9, view: true }, "the fixture is what its builder makes");
    },

    async walk(u) {
        await u.step("18. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown with line pattern by sign and node size by grant": async (g) => {
            await legendMatches(g);
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "edge.style" && b.path.includes("sign")),
                JSON.stringify(blocks),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.size" && b.path.includes("grant_amount")),
                JSON.stringify(blocks),
            );
        },
        "after the reopen: 7 factors and 9 links, directed": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const st = s.data.statistics({ scope: "all" });
                    return [st.nodeCount, st.edgeCount, st.directedness];
                }),
                [7, 9, "directed"],
            ),
        "the four factors of the reputation loop are still pinned": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.positions.pinned].sort()), LOOP),
        "Funding's definition note kept its two tags": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.notes.list().map((n) => ({ text: n.text, tags: n.tags, node: n.targets[0]?.node })),
                ),
                [{ text: "Money available to hire", tags: ["definition", "leverage:resources"], node: "Funding" }],
            ),
        "the camera Reputation loop is saved": async (g) =>
            assert.ok(await g.session((s) => s.views.get("Reputation loop")?.camera !== undefined)),
        "negative links have a different line pattern from positive ones": async (g) => {
            const bySign = await g.session((s) => {
                const out = {};
                for (const e of s.data.edges()) {
                    out[e.sign] ??= new Set();
                    out[e.sign].add(JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.style"]));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            assert.deepEqual(Object.keys(bySign).sort(), ["+", "-"]);
            assert.equal(bySign["+"].length, 1);
            assert.equal(bySign["-"].length, 1);
            assert.notEqual(bySign["+"][0], bySign["-"][0]);
        },
        "Staff, with the largest grant, is drawn largest": async (g) => {
            const sizes = await g.session((s) =>
                Object.fromEntries(
                    s.data.nodes().map((n) => [n.id, Number(s.styles.explain({ node: n.id }).merged["node.size"])]),
                ),
            );
            const largest = Math.max(...Object.values(sizes));
            assert.deepEqual(
                Object.keys(sizes).filter((id) => sizes[id] === largest),
                ["Staff"],
                JSON.stringify(sizes),
            );
        },
        "every route from Staff to Demand is the one through Service quality": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "all-paths");
                const result = run && s.results.get(run.id);
                return {
                    status: run?.status,
                    found: result?.graph.found,
                    on: s.data
                        .nodes()
                        .filter((n) => result?.node(n.id)?.in === true)
                        .map((n) => n.id)
                        .sort(),
                };
            });
            assert.deepEqual(facts, { status: "succeeded", found: 1, on: ["Demand", "Service quality", "Staff"] });
        },
    },

    pending: [
        {
            step: 5,
            action: "Find the feedback loops through a factor and classify each as reinforcing or balancing",
            reason: "missing capability: no loop finding or R/B classification",
        },
        {
            step: 6,
            action: "Save each loop as a named object with type and narrative",
            reason: "missing capability: no named loop objects",
        },
        { step: 7, action: "Search for cycles of a given length", reason: "missing capability: no cycle search" },
        {
            step: 15,
            action: "Plot factors on an influence-versus-dependence grid",
            reason: "missing capability: no quadrant chart",
        },
    ],
    knownBugs: [],
};
