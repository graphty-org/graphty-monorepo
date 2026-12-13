/**
 * Add a style layer with a condition: Style layers "+", Layer, Which nodes (or Which edges), a
 * condition on a value, a range, text, a result, a relation to a node, or a source; then a look, and
 * exactly the matching nodes or edges take it
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Add a style layer with a
 * condition"). The walks reuse the dry run's steps (../routes.mjs t38a to t45b).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
    addCondition,
    analyze,
    edgeCondition,
    fill,
    line,
    match,
    newLayer,
    openFile,
    openSample,
    yesOrNo,
} from "../steps.mjs";

/** The second source the "from one source" case adds, read to know which nodes it names. */
const TRAILS = new URL("../../../../design/ui/studio/tool/files/trails.csv", import.meta.url);

const STARTING_NODE_COLOR = "#6366F1";
const STARTING_EDGE_COLOR = "#A9A9A9";
const STARTING_EDGE_WIDTH = 8;

/**
 * Each node's or edge's record and its drawn look on some channels, as the element explains it.
 * @param g the readers
 * @param kind "node" or "edge"
 * @param channels the style channels
 * @returns the records, each with `look` (channel to value; a color as "#RRGGBB")
 */
const drawn = (g, kind, channels) =>
    g.session(
        (s, [k, chs]) =>
            (k === "node" ? s.data.nodes() : s.data.edges()).map((r) => {
                const merged = s.styles.explain({ [k]: r.id }).merged;
                const look = {};
                for (const ch of chs) {
                    const v = merged[ch];
                    look[ch] = v && typeof v === "object" && "hex" in v ? v.hex.toUpperCase() : (v ?? null);
                }
                return { ...r, look };
            }),
        [kind, channels],
    );

/**
 * Exactly the nodes passing `test` -- `count` of them -- are drawn in `color`, and every other node
 * keeps the starting color.
 * @param test which node records are meant
 * @param color the color, as "#RRGGBB"
 * @param count how many there are
 * @returns the check
 */
const onlyTheseNodes = (test, color, count) => async (g) => {
    const nodes = await drawn(g, "node", ["node.color"]);
    const want = nodes.filter((n) => test(n)).map((n) => n.id);
    assert.equal(want.length, count, `the data holds ${count} such nodes`);
    for (const n of nodes) {
        const expect = want.includes(n.id) ? color : STARTING_NODE_COLOR;
        assert.equal(n.look["node.color"], expect, `node ${n.id}`);
    }
};

/**
 * Exactly the edges passing `test` -- `count` of them -- are drawn with `look`; every other edge
 * keeps the starting width and gray.
 * @param test which edge records are meant
 * @param look { width, color } they are drawn with
 * @param count how many there are
 * @returns the check
 */
const onlyTheseEdges = (test, look, count) => async (g) => {
    const edges = await drawn(g, "edge", ["edge.width", "edge.color"]);
    const want = edges.filter((e) => test(e)).map((e) => e.id);
    assert.equal(want.length, count, `the data holds ${count} such edges`);
    for (const e of edges) {
        const expect = want.includes(e.id) ? look : { width: STARTING_EDGE_WIDTH, color: STARTING_EDGE_COLOR };
        assert.deepEqual({ width: e.look["edge.width"], color: e.look["edge.color"] }, expect, `edge ${e.id}`);
    }
};

/**
 * The new layer's row in the Style layers tree counts the matched items.
 * @param count how many it should count
 * @param what "nodes" or "edges"
 * @returns the check
 */
const layerCounts = (count, what) => async (g) =>
    assert.equal(
        await g.page.getByRole("treeitem", { name: new RegExp(String.raw`^Layer 1, .*\b${count} ${what}\b`) }).count(),
        1,
        `the Layer 1 row says ${count} ${what}`,
    );

const yes = (v) => v === true || v === "yes" || v === "true";
const missing = (v) => v === null || v === undefined || v === "";

/**
 * Each node's number of steps from a node over the edges, following their direction or not.
 * @param g the readers
 * @param from the node's id
 * @param directed whether to follow only source to target
 * @returns id to steps, for the nodes reached
 */
const hopsFrom = (g, from, directed) =>
    g.session(
        (s, [start, onlyOut]) => {
            const next = new Map(s.data.nodes().map((n) => [n.id, []]));
            for (const e of s.data.edges()) {
                next.get(e.source).push(e.target);
                if (!onlyOut) next.get(e.target).push(e.source);
            }
            const hops = { [start]: 0 };
            let ring = [start];
            while (ring.length) {
                const after = [];
                for (const id of ring)
                    for (const to of next.get(id))
                        if (!(to in hops)) {
                            hops[to] = hops[id] + 1;
                            after.push(to);
                        }
                ring = after;
            }
            return hops;
        },
        [from, directed],
    );

/**
 * A Relative to condition: its name typed into the value picker, then the card's Reference and a
 * node's name typed and picked.
 * @param u the user's hands
 * @param relation "Within hops of", "Downstream of", ...
 * @param node the node's name
 */
async function relativeTo(u, relation, node) {
    await addCondition(u, relation);
    // the condition's card sits in the selection workspace, a dialog
    await u.page
        .getByRole("dialog")
        .getByRole("button", { name: /^Reference/ })
        .click();
    await u.page.getByRole("listbox", { name: "References" }).waitFor();
    await u.type(node);
    await u.page.getByRole("option", { name: node, exact: true }).click();
}

export default {
    id: "add-a-style-layer-with-a-condition",
    name: "Add a style layer with a condition",
    cases: [
        {
            name: "category value",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("new layer", () => newLayer(u));
                await u.step("role is board or staff", async () => {
                    await addCondition(u, "role");
                    await u.page.getByRole("checkbox", { name: /^board/ }).click();
                    await u.page.getByRole("checkbox", { name: /^staff/ }).click();
                    await u.click("Done");
                });
                await u.step("fill blue", () => fill(u, "blue"));
            },
            checks: {
                "exactly the 8 board and staff are blue": onlyTheseNodes(
                    (n) => n.role === "board" || n.role === "staff",
                    "#0000FF",
                    8,
                ),
                "the layer counts 8 nodes": layerCounts(8, "nodes"),
            },
        },
        {
            name: "number at or over",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("new layer", () => newLayer(u));
                await u.step("hours at or over 20", async () => {
                    await addCondition(u, "hours");
                    await u.type("20");
                    await u.key("Enter");
                    await u.click("Done");
                });
                await u.step("fill orange", () => fill(u, "orange"));
            },
            checks: {
                "exactly the 11 with 20 or more hours are orange": onlyTheseNodes(
                    (n) => Number(n.hours) >= 20,
                    "#FFA500",
                    11,
                ),
                "the layer counts 11 nodes": layerCounts(11, "nodes"),
            },
        },
        {
            name: "text contains",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("new layer", () => newLayer(u));
                await u.step("name contains Mme", async () => {
                    await addCondition(u, "name");
                    await u.type("Mme");
                    await u.key("Enter");
                    await u.click("Done");
                });
                await u.step("fill purple", () => fill(u, "purple"));
            },
            checks: {
                "exactly the 6 names holding Mme are purple": onlyTheseNodes(
                    (n) => String(n.name).includes("Mme"),
                    "#800080",
                    6,
                ),
                "the layer counts 6 nodes": layerCounts(6, "nodes"),
            },
        },
        {
            name: "text starts with",
            async walk(u) {
                await u.step("open yeast-galactose.graphml", () => openFile(u, "yeast-galactose.graphml"));
                await u.step("new layer", () => newLayer(u));
                await u.step("name starts with GAL", async () => {
                    await addCondition(u, "name");
                    await match(u, "name", "Starts with");
                    await u.page.getByRole("combobox", { name: "name: text to match" }).click();
                    await u.type("GAL");
                    await u.key("Enter");
                    await u.click("Done");
                });
                await u.step("fill purple", () => fill(u, "purple"));
            },
            checks: {
                "exactly the 8 names starting with GAL are purple": onlyTheseNodes(
                    (n) => String(n.name).startsWith("GAL"),
                    "#800080",
                    8,
                ),
                "the layer counts 8 nodes": layerCounts(8, "nodes"),
            },
        },
        {
            name: "two conditions",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("new layer", () => newLayer(u));
                await u.step("trained is Yes and phone has no value", async () => {
                    await addCondition(u, "trained");
                    await yesOrNo(u, "trained", "Yes");
                    await addCondition(u, "phone");
                    await match(u, "phone", "Has no value");
                    await u.click("Done");
                });
                await u.step("fill red", () => fill(u, "red"));
            },
            checks: {
                "exactly the 4 trained with no phone are red": onlyTheseNodes(
                    (n) => yes(n.trained) && missing(n.phone),
                    "#FF0000",
                    4,
                ),
                "the layer counts 4 nodes": layerCounts(4, "nodes"),
            },
        },
        {
            name: "edge category",
            async walk(u) {
                await u.step("open neighbors.csv", () => openFile(u, "neighbors.csv"));
                await u.step("new layer", () => newLayer(u));
                await u.step("Which edges: kind is family", async () => {
                    await edgeCondition(u, "kind");
                    await u.page.getByRole("checkbox", { name: /^family/ }).click();
                    await u.click("Done");
                });
                await u.step("line width 24 and red", async () => {
                    await line(u, "Width", "24");
                    await line(u, "Color", "red");
                });
            },
            checks: {
                "exactly the 8 family ties are thick and red": onlyTheseEdges(
                    (e) => e.kind === "family",
                    { width: 24, color: "#FF0000" },
                    8,
                ),
                "the layer counts 8 edges": layerCounts(8, "edges"),
            },
        },
        {
            name: "edge number",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("new layer", () => newLayer(u));
                await u.step("Which edges: shared_chapters at or over 5", async () => {
                    await edgeCondition(u, "shared_chapters");
                    await u.type("5");
                    await u.key("Tab");
                    await u.click("Done");
                });
                await u.step("line width 24 and blue", async () => {
                    await line(u, "Width", "24");
                    await line(u, "Color", "blue");
                });
            },
            checks: {
                "exactly the 51 ties with 5 or more shared chapters are thick and blue": onlyTheseEdges(
                    (e) => Number(e.shared_chapters) >= 5,
                    { width: 24, color: "#0000FF" },
                    51,
                ),
                "the layer counts 51 edges": layerCounts(51, "edges"),
            },
        },
        {
            name: "result value",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Analyze, Degree, Run", () => analyze(u, "Degree"));
                await u.step("new layer", () => newLayer(u));
                await u.step("Degree at or over 10", async () => {
                    await addCondition(u, "Degree");
                    await u.type("10");
                    await u.key("Enter");
                    await u.click("Done");
                });
                await u.step("fill orange", () => fill(u, "orange"));
            },
            checks: {
                "exactly the nodes of degree 10 or more are orange": async (g) => {
                    const degree = await g.session((s) => {
                        const r = s.results.get("degree");
                        return Object.fromEntries(s.data.nodes().map((n) => [n.id, r.node(n.id).value]));
                    });
                    // the Degree run adds its own layer coloring every node by degree, so the
                    // nodes outside the new layer keep that run's colors, never orange
                    const nodes = await drawn(g, "node", ["node.color"]);
                    const want = nodes.filter((n) => degree[n.id] >= 10);
                    assert.ok(want.length > 0, "some node has degree 10 or more");
                    for (const n of nodes)
                        assert.equal(n.look["node.color"] === "#FFA500", degree[n.id] >= 10, `node ${n.id}`);
                    await layerCounts(want.length, "nodes")(g);
                },
            },
        },
        {
            name: "relative to a set: within hops of",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("new layer", () => newLayer(u));
                await u.step("Within hops of Medici", async () => {
                    await relativeTo(u, "Within hops of", "Medici");
                    await u.click("Done");
                });
                await u.step("fill orange", () => fill(u, "orange"));
            },
            checks: {
                "exactly Medici and the nodes 1 or 2 steps from it are orange": async (g) => {
                    const hops = await hopsFrom(g, "Medici", false);
                    const near = Object.keys(hops).filter((id) => hops[id] <= 2);
                    await onlyTheseNodes((n) => near.includes(n.id), "#FFA500", near.length)(g);
                },
            },
        },
        {
            name: "relative to a set: downstream of",
            async walk(u) {
                await u.step("open deliveries.csv", () => openFile(u, "deliveries.csv"));
                await u.step("new layer", () => newLayer(u));
                await u.step("Downstream of P02", async () => {
                    await relativeTo(u, "Downstream of", "P02");
                    await u.click("Done");
                });
                await u.step("fill orange", () => fill(u, "orange"));
            },
            checks: {
                "exactly P02 and the nodes its edges lead to are orange": async (g) => {
                    const reached = Object.keys(await hopsFrom(g, "P02", true));
                    const all = await g.session((s) => s.data.nodes().length);
                    assert.ok(reached.length < all, "some node is not downstream of P02");
                    await onlyTheseNodes((n) => reached.includes(n.id), "#FFA500", reached.length)(g);
                },
            },
        },
        {
            name: "relative to a set: upstream of",
            async walk(u) {
                await u.step("open deliveries.csv", () => openFile(u, "deliveries.csv"));
                await u.step("new layer", () => newLayer(u));
                await u.step("Upstream of P02", async () => {
                    await relativeTo(u, "Upstream of", "P02");
                    await u.click("Done");
                });
                await u.step("fill orange", () => fill(u, "orange"));
            },
            checks: {
                "exactly P02 and the nodes whose edges lead to it are orange": async (g) => {
                    const reached = await g.session((s) => {
                        const into = new Map(s.data.nodes().map((n) => [n.id, []]));
                        for (const e of s.data.edges()) into.get(e.target).push(e.source);
                        const seen = new Set(["P02"]);
                        const queue = ["P02"];
                        while (queue.length)
                            for (const from of into.get(queue.pop()))
                                if (!seen.has(from)) {
                                    seen.add(from);
                                    queue.push(from);
                                }
                        return [...seen];
                    });
                    await onlyTheseNodes((n) => reached.includes(n.id), "#FFA500", reached.length)(g);
                },
            },
        },
        {
            name: "from one source",
            async walk(u) {
                await u.step("open bus-stops.csv", () => openFile(u, "bus-stops.csv"));
                await u.step("Data, Add source, File..., trails.csv", async () => {
                    await u.click("Data");
                    await u.click("Add source");
                    await u.upload(u.page.getByRole("menuitem", { name: /^File/ }), "trails.csv");
                    // the new file opens the Join workspace: Add rows keeps its rows as a source of their own
                    const join = u.page.getByRole("region", { name: "Join trails.csv" });
                    await join.getByRole("tab", { name: "Add rows", exact: true }).click();
                    await join.getByRole("button", { name: "Add as rows", exact: true }).click();
                    await u.page.getByRole("listitem", { name: "trails.csv" }).waitFor();
                    await u.click("Graph");
                });
                await u.step("new layer", () => newLayer(u));
                await u.step("Source is trails.csv", async () => {
                    await addCondition(u, "Source");
                    await u.page.getByRole("checkbox", { name: /^trails/ }).click();
                    await u.click("Done");
                });
                await u.step("fill orange", () => fill(u, "orange"));
            },
            checks: {
                "exactly the places named in trails.csv are orange": async (g) => {
                    const rows = readFileSync(TRAILS, "utf8").trim().split("\n").slice(1);
                    const trail = new Set(rows.flatMap((row) => row.split(",").slice(0, 2)));
                    await onlyTheseNodes((n) => trail.has(String(n.id)), "#FFA500", trail.size)(g);
                },
            },
        },
    ],
};
