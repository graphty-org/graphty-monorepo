/**
 * W362 Email Thread Tree in the Document Viewer: a 30-message thread drawn as a reply tree left to
 * right, non-inclusive messages faded, shape by action (reply, reply-all, forward), color by
 * coding and a tooltip of sender, date and attachments. The walk rests the real pointer on m07 to
 * read its tooltip, then selects the branch from the first email to the last: m01 found and
 * selected, Node actions > Path between..., To m30, Find path. Marking coding conflicts among
 * duplicates (m14 and m22) is missing.
 *
 * Data: fixtures/thread.csv (m01..m30, 9 inclusive) and fixtures/thread-replies.csv (29 parent ->
 * child rows); the branch to m30 is m01 m02 m04 m06 m09 m11 m14 m17 m20 m22 m25 m27 m30.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W362.
 */
import assert from "node:assert/strict";

import { layerMembers } from "../prepare-analysis.mjs";
import { bindStyle, latestPath } from "../prepare-data.mjs";
import { pathTo } from "../steps.mjs";
import { oneLookPerValue } from "../fixtures/prepared-state.mjs";
import {
    conditionLayer,
    layered,
    listenForHovers,
    loadWithRoles,
    looks,
    nodePoint,
    rowsOf,
    tooltip,
} from "../fixtures/process-map-state.mjs";

const BRANCH = ["m01", "m02", "m04", "m06", "m09", "m11", "m14", "m17", "m20", "m22", "m25", "m27", "m30"];
const M07 = rowsOf("thread.csv").find((r) => r.id === "m07");
let m07 = null;
let m01 = null;

export default {
    id: "W362",
    name: "Email Thread Tree in the Document Viewer",
    data: "fixtures/thread.csv (Key id, 30 messages) and fixtures/thread-replies.csv (From parent, To child, 29 replies), directed",

    async prepare(p) {
        await p.openFile("thread-replies.csv");
        await loadWithRoles(p, {
            nodes: "thread.csv",
            edges: "thread-replies.csv",
            node: { key: "id" },
            edge: { source: "parent", target: "child" },
            directed: true,
        });
        await layered(p, "LR");
        await conditionLayer(p, "Not inclusive", "node", "data.inclusive == 'no'", { "node.opacity": 0.35 });
        await bindStyle(p, "node.shape", "action");
        await bindStyle(p, "node.color", "coding");
        await tooltip(p, "node", ["sender", "sent", "attachments"]);
        assert.deepEqual(await p.session((s) => s.data.count()), { nodes: 30, edges: 29 });
        await listenForHovers(p);
        m07 = await nodePoint(p, "m07");
        m01 = await nodePoint(p, "m01");
    },

    async walk(u) {
        await u.step("4. Hover a message to read its sender, date and attachments", async () => {
            await u.page.mouse.move(m07.x - 6, m07.y - 6);
            await u.page.mouse.move(m07.x, m07.y);
        });
        await u.step("8. Select the branch from the first to the last email in two clicks", async () => {
            await u.page.mouse.click(m01.x, m01.y);
            await u.page.getByRole("heading", { name: "m01", level: 2 }).waitFor();
            await pathTo(u, "m30");
        });
    },

    checks: {
        "the tree is drawn left to right: every parent before its children": async (g) => {
            const wrong = await g.session((s) =>
                s.data
                    .edges()
                    .filter((e) => s.positions.get(e.source).x >= s.positions.get(e.target).x)
                    .map((e) => `${e.source}>${e.target}`),
            );
            assert.deepEqual(wrong, []);
        },
        "non-inclusive messages are faded to 0.35, inclusive ones are not": async (g) => {
            const opacity = await looks(g, "node", "node.opacity");
            const inclusive = await g.session((s) =>
                Object.fromEntries(s.data.nodes().map((n) => [n.id, n.inclusive])),
            );
            for (const [id, o] of Object.entries(opacity)) {
                if (inclusive[id] === "no") assert.equal(o, 0.35, `${id}: ${o}`);
                else assert.ok(o === null || o > 0.35, `${id}: ${o}`);
            }
        },
        "each action has its own shape": async (g) =>
            oneLookPerValue(g, { kind: "node", column: "action", channel: "node.shape" }, 3),
        // the walk's path paints its own color over the branch, so the binding is read off it
        "each coding has its own color off the painted branch": async (g) =>
            oneLookPerValue(g, { kind: "node", column: "coding", channel: "node.color", except: BRANCH }, 3),
        "resting on m07 shows its sender, date and attachments": async (g) => {
            const heard = await g.session(() => globalThis.heardHovers ?? []);
            const hover = heard.find((h) => h.kind === "node" && h.id === "m07");
            assert.ok(hover, JSON.stringify(heard));
            for (const column of ["sender", "sent", "attachments"])
                assert.ok(String(hover.tooltip).includes(`${column}: ${M07[column]}`), `${column} in ${hover.tooltip}`);
        },
        "the path selects the branch from m01 to m30 in reply order": async (g) =>
            assert.deepEqual((await latestPath(g)).nodes, BRANCH),
        "the Shortest path layer paints exactly the branch": async (g) =>
            assert.deepEqual(await layerMembers(g, "Shortest path"), [...BRANCH].sort()),
        "the inspector lists the branch's messages in order": async (g) => {
            const shown = await g.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Nodes in order" })
                .getByRole("button")
                .allInnerTexts();
            assert.deepEqual(
                shown.map((t) => t.replaceAll(/\s+/g, " ").trim()),
                BRANCH.map((id, i) => `${id} ${i + 1}`),
            );
        },
    },

    pending: [
        {
            step: 7,
            action: "Mark coding conflicts among duplicates",
            reason: "visual-encoding-nodes missing: no conflict computation",
        },
    ],
    knownBugs: [],
};
