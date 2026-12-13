/**
 * W369 Chat and Insider-Risk Communication Data: chat messages turned into a who-messaged-whom
 * graph with one edge per sender and recipient pair, weighted by how many messages the pair
 * exchanged (the per-pair join's Count). Channel posts with no recipient make no edge, so two
 * people who only post in the same channel are not linked. The canvas is filtered to the busiest
 * sender's neighbors and a tooltip shows each participant's name (the message counts are the
 * edges' Count; participants carry no count of their own). The walk hides
 * names for screen sharing (Everything's node Label removed in the Style panel), then rests the
 * real pointer on the busiest sender, whose tooltip is now the only place the name shows. Reading
 * Teams or Slack exports channel-aware is missing.
 *
 * Where this differs from the plan: a join needs an open graph, so the base open is
 * fixtures/chat-participants.csv (the 30 participants and their names); chat-messages.csv is
 * loaded once, as the per-pair join onto it. The names start out drawn as labels (node Label bound
 * to name), the state the step takes them away from.
 *
 * Data: fixtures/chat-participants.csv (u01..u30) and fixtures/chat-messages.csv (600 messages,
 * one row per message and recipient, plus 40 channel posts with no recipient; u01 sends the most;
 * u29 and u30 only post to ch5).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W369.
 */
import assert from "node:assert/strict";

import { bindStyle } from "../prepare-data.mjs";
import { everything } from "../steps.mjs";
import { fileArg, listenForHovers, nodePoint, rowsOf, tooltip } from "../fixtures/process-map-state.mjs";

const MESSAGES = rowsOf("chat-messages.csv").filter((r) => r.recipient !== "");
/** Messages per sender>recipient pair, from the file. */
const PAIRS = {};
for (const r of MESSAGES) PAIRS[`${r.sender}>${r.recipient}`] = (PAIRS[`${r.sender}>${r.recipient}`] ?? 0) + 1;
let busiest = null;
let joined = null;

export default {
    id: "W369",
    name: "Chat and Insider-Risk Communication Data",
    data: "fixtures/chat-participants.csv (30 participants) with fixtures/chat-messages.csv joined per sender and recipient pair (Count)",

    async prepare(p) {
        await p.openFile("chat-participants.csv");
        // join-an-edge-table, per pair with Count: one edge per sender and recipient pair
        joined = await p.session(async (s, f) => {
            await s.config.set({ data: { directed: true } });
            const draft = await s.data.prepare(
                { config: { file: new File([f.text], f.name) }, name: f.name },
                { onto: "graph" },
            );
            const join = {
                shape: "edges",
                keys: [
                    { file: "sender", graph: "id" },
                    { file: "recipient", graph: "id" },
                ],
                // the pair's messages counted on the time column, every message having one: counting
                // the sender key column writes the count over the edge's source end (bug issue #11093)
                aggregate: { time: ["count"] },
                names: { "time (count)": "count" },
                unknownEnds: "add",
            };
            const r = draft.joinReport(join);
            await draft.load({ join });
            return { newEdges: r.newEdges, unknownEndRows: r.unknownEndRows };
        }, fileArg("chat-messages.csv"));
        busiest = await p.session((s) => {
            const sent = {};
            for (const e of s.data.edges()) sent[e.source] = (sent[e.source] ?? 0) + Number(e.count);
            return Object.entries(sent).sort((a, b) => b[1] - a[1])[0][0];
        });
        assert.equal(busiest, "u01", "u01 sends the most messages");
        // filter-to-a-neighborhood: the busiest sender, one hop
        await p.session(
            (s, id) =>
                s.visibility.addCondition({
                    effect: "keep",
                    name: `Around ${id}`,
                    rule: { kind: "neighborhood", seeds: [id], depth: 1 },
                }),
            busiest,
        );
        // the names drawn as labels, the state step 6 hides them from
        await bindStyle(p, "node.label", "name");
        await tooltip(p, "node", ["name"]);
        await listenForHovers(p);
        busiest = { id: "u01", at: await nodePoint(p, "u01") };
    },

    async walk(u) {
        await u.step("6. Hide names for screen sharing", async () => {
            await everything(u);
            // the Node tab's Text group names the button "Remove label"
            await u.click("Remove label");
        });
        await u.step("7. Hover a participant for details", async () => {
            await u.page.mouse.move(busiest.at.x - 6, busiest.at.y - 6);
            await u.page.mouse.move(busiest.at.x, busiest.at.y);
        });
    },

    checks: {
        "one edge per sender and recipient pair, each counting that pair's messages": async (g) => {
            // every edge, the ones the neighborhood card hides too
            const edges = await g.session((s) =>
                s.data.edges({ scope: "graph" }).map((e) => [`${e.source}>${e.target}`, Number(e.count)]),
            );
            assert.equal(edges.length, Object.keys(PAIRS).length, JSON.stringify(joined));
            for (const [pair, count] of edges) assert.equal(count, PAIRS[pair], pair);
        },
        "the two people who only post in ch5 are not linked": async (g) => {
            const linked = await g.session((s) =>
                s.data.edges({ scope: "graph" }).some((e) => [e.source, e.target].sort().join(" ") === "u29 u30"),
            );
            assert.equal(linked, false);
        },
        "the busiest sender's neighborhood narrows the graph": async (g) => {
            const r = await g.session((s) => s.visibility.summary);
            assert.ok(r.visibleNodes > 1 && r.visibleNodes < r.totalNodes, JSON.stringify(r));
        },
        "no node label is drawn": async (g) => {
            const labeled = await g.session(
                (s) =>
                    s.data.nodes().filter((n) => {
                        const v = s.styles.explain({ node: n.id }).merged["node.label"];
                        return v !== undefined && v !== null && v !== "";
                    }).length,
            );
            assert.equal(labeled, 0);
        },
        "resting on the busiest sender shows their name": async (g) => {
            const heard = await g.session(() => globalThis.heardHovers ?? []);
            const hover = heard.find((h) => h.kind === "node" && h.id === "u01");
            assert.ok(hover, JSON.stringify(heard));
            assert.ok(String(hover.tooltip).includes("Participant 1"), hover.tooltip);
        },
    },

    pending: [
        {
            step: 1,
            action: "Read Teams / Slack exports channel-aware",
            reason: "channel-aware-chat-import missing: no chat reader",
        },
    ],
    knownBugs: [],
};
