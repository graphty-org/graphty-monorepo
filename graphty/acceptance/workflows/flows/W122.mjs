/**
 * W122 Tracing APP Scam Proceeds From a First-Hop Mule: an investigator follows a victim's payment
 * forward from the first mule account, hides the earlier activity with the time window, draws the
 * trace as a tree, colors accounts by bank and notes a freeze and a notify decision. The walk shows
 * the legend of receiving banks; following only time-respecting payments is pending.
 *
 * The plan opens a project fixture made from the two tables; the test loads the same two tables
 * through the element after opening the payments file (load-tables-with-column-roles' own
 * prepared-state call), which gives the same graph without a builder. The plan's "follow out"
 * neighborhood is a hops rule with direction "out" from the selection: graphty-element's
 * neighborhood rule has no direction (common.json, filter-to-a-neighborhood). The app keeps
 * graphty-element's working graph on, so session.data.nodes() and edges() with no scope list only
 * what the trace filter keeps (VICTIM and its payment drop out); counts and the reach computed here
 * read the whole graph (scope "graph").
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W122.
 */
import assert from "node:assert/strict";

import { canvasTool } from "../steps.mjs";
import { bind, hopsRule, loadTables, oneLookPerValue } from "../fixtures/prepared-state.mjs";

const BANKS = ["Coast Mutual", "Ferro Bank", "Lindqvist", "Northbank", "Quay Savings"];

export default {
    id: "W122",
    name: "Tracing APP Scam Proceeds From a First-Hop Mule",
    data: "fixtures/app-mule-accounts.csv (31 accounts) and fixtures/app-mule-payments.csv (36 payments), directed",

    async prepare(p) {
        await p.openFile("app-mule-payments.csv");
        await loadTables(
            p,
            "app-mule-accounts.csv",
            "app-mule-payments.csv",
            { key: "id", source: "from", target: "to", weight: "amount" },
            { directed: true },
        );
        await p.session(
            async (s, a) => {
                // declare-a-field-role: the payments' time
                await s.time.setField({ edges: { start: "time" } }, { asDates: true });
                // find-a-node: MULE-1 selected
                await s.selection.apply({ nodes: ["MULE-1"] }, "replace", { cause: "user" });
                // move-the-timeline-window: from the victim's payment to the day's last (17:40); a
                // window's "to" is the first instant past it (graphty-element TimeWindow.to), so 17:41
                await s.time.window({ from: s.time.parse("2025-03-14T09:02"), to: s.time.parse("2025-03-14T17:41") });
                // filter-to-a-neighborhood: what MULE-1 pays onward, up to 5 hops
                await s.visibility.addCondition({
                    effect: "keep",
                    name: "Traced from MULE-1",
                    rule: a.traced,
                });
                // apply-a-layout: Tree from MULE-1
                await s.layout.set("hierarchical", { options: { start: "MULE-1" } });
                await s.layout.settle();
            },
            { traced: hopsRule({ nodes: ["MULE-1"] }, "out", 5) },
        );
        await bind(p, { channel: "node.color", column: "receiving_bank" });
        await bind(p, { channel: "edge.color", column: "channel" });
        await p.session(async (s) => {
            await s.notes.add({ text: "freeze 2025-03-14T10:15", tags: ["freeze"], targets: [{ node: "MULE-1" }] });
            await s.notes.add({ text: "notify 2025-03-14T11:30", tags: ["notify"], targets: [{ node: "ACC-B2" }] });
        });
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [31, 36],
            "the two tables load as 31 accounts and 36 payments",
        );
    },

    async walk(u) {
        await u.step("8. Show the legend of receiving banks", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "the legend card lists the 5 receiving banks": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const block = await g.session((s) => s.styles.legend().find((b) => b.channel === "node.color"));
            assert.deepEqual(block.swatches.map((w) => String(w.value ?? w.label)).sort(), BANKS);
            const text = await region.innerText();
            for (const bank of BANKS) assert.ok(text.includes(bank), `the legend names ${bank}: ${text}`);
        },
        "the shown accounts are exactly those MULE-1 pays onward within 5 hops": async (g) => {
            const { shown, reach } = await g.session((s) => {
                const out = new Map();
                for (const e of s.data.edges({ scope: "graph" }))
                    out.set(e.source, [...(out.get(e.source) ?? []), e.target]);
                const seen = new Set(["MULE-1"]);
                let frontier = ["MULE-1"];
                for (let hop = 0; hop < 5; hop++) {
                    frontier = frontier.flatMap((id) => out.get(id) ?? []).filter((id) => !seen.has(id));
                    for (const id of frontier) seen.add(id);
                }
                return { shown: [...s.visibility.nodes].map(String).sort(), reach: [...seen].sort() };
            });
            assert.equal(reach.length, 30, "MULE-1 and its 29 onward accounts");
            assert.deepEqual(shown, reach);
        },
        "the time window is the prepared one and leaves out exactly the 4 earlier payments": async (g) => {
            // the window never hides anything (common.json, move-the-timeline-window): time.inside counts
            // what the filters keep inside it, and the trace filter drops VICTIM's own payment
            const { current, from, to, inside, kept, early } = await g.session((s) => {
                const traced = s.data.edges({ scope: "graph" }).filter((e) => s.visibility.edges.has(e.id));
                return {
                    current: s.time.current,
                    from: s.time.parse("2025-03-14T09:02"),
                    to: s.time.parse("2025-03-14T17:41"),
                    inside: s.time.inside,
                    kept: traced.length,
                    early: traced.filter((e) => Date.parse(e.time) < Date.parse("2025-03-14T09:02")).length,
                };
            });
            assert.deepEqual([current.from, current.to], [from, to]);
            assert.equal(kept, 36 - 1, "the trace keeps every payment but VICTIM's");
            assert.equal(early, 4, "4 traced payments are dated before the victim's");
            assert.equal(inside.edges, kept - 4, "every traced payment but the 4 earlier ones is inside the window");
        },
        "the trace is drawn as a tree from MULE-1, one rank per hop": async (g) => {
            const { id, ranks } = await g.session((s) => {
                const depth = new Map([["MULE-1", 0]]);
                let frontier = ["MULE-1"];
                const tree = s.data
                    .edges({ scope: "graph" })
                    .filter((e) => Date.parse(e.time) >= Date.parse("2025-03-14T09:02"));
                while (frontier.length > 0) {
                    const next = [];
                    for (const e of tree)
                        if (frontier.includes(e.source) && !depth.has(e.target)) {
                            depth.set(e.target, depth.get(e.source) + 1);
                            next.push(e.target);
                        }
                    frontier = next;
                }
                return {
                    id: s.layout.id,
                    ranks: [...depth].map(([node, d]) => ({ d, at: s.positions.get(node) })),
                };
            });
            assert.equal(id, "hierarchical");
            // the rank axis: the one on which every node of a depth shares a coordinate
            const axis = ["x", "y", "z"].find((a) =>
                [0, 1, 2, 3].every((d) => {
                    const at = ranks.filter((r) => r.d === d).map((r) => r.at[a]);
                    return Math.max(...at) - Math.min(...at) < 1e-3;
                }),
            );
            assert.ok(axis, `every depth shares one coordinate: ${JSON.stringify(ranks.slice(0, 6))}`);
            const level = [0, 1, 2, 3].map((d) => ranks.find((r) => r.d === d).at[axis]);
            const step = Math.sign(level[1] - level[0]);
            assert.ok(step !== 0, "MULE-1's rank differs from its children's");
            for (let d = 1; d < 4; d++)
                assert.equal(Math.sign(level[d] - level[d - 1]), step, `depth ${d} is one rank further: ${level}`);
        },
        "each bank has its own node color": (g) =>
            oneLookPerValue(g, { kind: "node", column: "receiving_bank", channel: "node.color" }, 5),
        "the freeze and notify notes sit on their accounts": async (g) => {
            const notes = await g.session((s) =>
                s.notes.list().map((n) => ({ tags: n.tags ?? [], targets: n.targets.map((t) => t.node) })),
            );
            assert.ok(
                notes.some((n) => n.tags.includes("freeze") && n.targets.includes("MULE-1")),
                JSON.stringify(notes),
            );
            assert.ok(
                notes.some((n) => n.tags.includes("notify") && n.targets.includes("ACC-B2")),
                JSON.stringify(notes),
            );
        },
        "the shown table lists every traced account": async (g) => {
            const rows = await g.session((s) => s.data.nodes({ scope: "visible" }).map((n) => n.id));
            assert.equal(rows.length, 30);
            assert.ok(!rows.includes("VICTIM"));
        },
    },

    pending: [
        {
            step: 6,
            action: "Expand forward hop by hop only along time-respecting payments, capped at the amount received",
            reason: "shared step find-a-time-respecting-path is pending (assistant only): graphty-element's path takes a time order, but the Path form hides it; only the Assistant reaches it",
        },
    ],
    knownBugs: [],
};
