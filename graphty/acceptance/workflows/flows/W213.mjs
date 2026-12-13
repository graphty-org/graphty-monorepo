/**
 * W213 Diffusion Trace of a Claim or URL: an analyst loads who reposted, replied to or quoted whom
 * and when, colors edges by relation, sets the post time as the timeline's field in Grow mode, sizes
 * accounts by how often others passed them on and finds communities. The walk plays the spread a
 * few steps forward and reads the legend.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W213.
 * Differences from the plan, by the source: the UI's Grow mode is the element's "cumulative" (there
 * is no "grow"), the step is set to a day (the default "auto" is picked from the data), the window
 * starts as March 1-3 so stepping has room, and the time window never hides edges
 * (graphty-element/src/session/visibility/VisibilityApi.ts), so the edges inside the window are
 * counted with session.time.inside, not with the visible edges.
 * fixtures/claim-posts.csv: 120 rows between 49 accounts over March 1-10, 2024; seed posts first,
 * alone on March 1; amp1, amp2 and amp3 are each passed on 12 times, more than anyone else. Named
 * for the claim because posts.csv may belong to another test.
 */
import assert from "node:assert/strict";

import { bindStyle, legendShows, loadTables } from "../prepare-data.mjs";
import { resultValues, runFor, showLegend, legendNames } from "../prepare-analysis.mjs";

const DAY = 24 * 60 * 60 * 1000;
// the window and the edges inside it when the walk starts
const start = { window: null, inside: null };

export default {
    id: "W213",
    name: "Diffusion Trace of a Claim or URL",
    data: "fixtures/claim-posts.csv (49 accounts, 120 directed rows over 10 days)",

    async prepare(p) {
        await loadTables(p, {
            edges: "claim-posts.csv",
            roles: { edges: { source: "author", target: "target", time: "time" } },
            directed: true,
        });
        await bindStyle(p, "edge.color", "relation");
        Object.assign(
            start,
            await p.session(async (s) => {
                await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
                await s.time.setSettings({ mode: "cumulative", step: "day" });
                await s.time.window({ from: "2024-03-01", to: "2024-03-03" });
                return { window: { from: s.time.current.from, to: s.time.current.to }, inside: s.time.inside?.edges };
            }),
        );
        const inDegree = await runFor(p, "degree", "Degree", { direction: "in" });
        await bindStyle(p, "node.size", { run: inDegree, field: "value" });
        await runFor(p, "louvain", "Louvain");
    },

    async walk(u) {
        await u.step("1. Play the spread from the first post to the last", async () => {
            await u.key("t");
            const dock = u.page.getByRole("region", { name: "Timeline" });
            await dock.waitFor();
            for (let i = 0; i < 3; i++) await dock.getByRole("button", { name: "Step forward", exact: true }).click();
        });
        await u.step("2. Read the legend card the styling drew", () => showLegend(u));
    },

    checks: {
        "three steps moved the window's end three days later; its start stays March 1": async (g) => {
            const now = await g.session((s) => ({ from: s.time.current.from, to: s.time.current.to }));
            const ms = (t) => (typeof t === "number" ? t : Date.parse(t));
            assert.equal(ms(now.from), ms(start.window.from));
            assert.equal(ms(now.to) - ms(start.window.to), 3 * DAY);
        },
        "the edges inside the window did not fall": async (g) => {
            const inside = await g.session((s) => s.time.inside?.edges);
            assert.ok(inside >= start.inside, `${inside} edges inside, ${start.inside} at the start`);
        },
        "the legend names the relation colors": async (g) => {
            await legendNames(g, ["Edge color: relation", "repost", "reply", "quote"]);
            await legendShows(g, [["edge.color", "relation"]]);
        },
        "the seed posted first among the accounts others passed on": async (g) => {
            const degree = await resultValues(g, "degree");
            const edges = await g.session((s) => s.data.edges().map((e) => [String(e.source), e.time]));
            const first = {};
            for (const [author, time] of edges)
                if (degree[author] >= 1)
                    first[author] = first[author] === undefined ? time : [first[author], time].sort()[0];
            const earliest = Object.entries(first).sort((a, b) => String(a[1]).localeCompare(String(b[1])))[0][0];
            assert.equal(earliest, "seed");
        },
        "the planted amplifiers rank top 3 by in-degree": async (g) => {
            const degree = await resultValues(g, "degree");
            const top = Object.entries(degree)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 3)
                .map(([id]) => id)
                .sort();
            assert.deepEqual(top, ["amp1", "amp2", "amp3"]);
        },
        "the edge list has 120 edges, each with relation, time and post_id": async (g) => {
            const edges = await g.session((s) => s.data.edges().map((e) => [e.relation, e.time, e.post_id]));
            assert.equal(edges.length, 120);
            assert.ok(
                edges.every((e) => e.every((v) => v !== undefined && v !== null && v !== "")),
                "every edge has all three",
            );
        },
    },

    pending: [],
    knownBugs: [],
};
