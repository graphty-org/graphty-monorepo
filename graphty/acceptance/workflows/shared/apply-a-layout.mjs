/**
 * Apply a layout: the canvas toolbar's Layout list, a layout, its settings, then Apply. Each case
 * checks the layout the element reports and a shape only that layout can draw
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Apply a layout").
 *
 * The force layouts draw no shape a check can name, so their cases prove the seed instead: the
 * first case keeps the positions the app opens with, a ForceAtlas2 run with seed 7 must differ from
 * them, a second ForceAtlas2 run with seed 7 in a fresh browser must give the same positions, and
 * seed 8 must give different ones. The cases of one test run in order in one process, so the
 * positions are kept in `kept` between them.
 */
import assert from "node:assert/strict";

import { analyze, canvasTool, openFile, openSample } from "../steps.mjs";

/** Positions kept by one case for a later one, by name. */
const kept = new Map();

/**
 * The Layout list, a layout by its name, its settings, then Apply.
 * @param u the user's hands
 * @param name the layout as the list names it ("ForceAtlas2")
 * @param [settings] what the user sets in the layout's form before Apply
 */
async function applyLayout(u, name, settings) {
    await u.click(canvasTool(u, "Layout"));
    await pickLayout(u, name, settings);
}

/**
 * In the open Layout list, a layout by its name, its settings, then Apply.
 * @param u the user's hands
 * @param name the layout as the list names it ("Circle")
 * @param [settings] what the user sets in the layout's form before Apply
 */
async function pickLayout(u, name, settings) {
    await u.page
        .getByRole("listbox", { name: "Layouts" })
        .getByRole("option")
        .filter({ has: u.page.getByText(name, { exact: true }) })
        .click();
    const form = u.page.getByRole("form", { name });
    if (settings) await settings(form);
    await form.getByRole("button", { name: "Apply" }).click();
}

/**
 * A number typed into one of the form's number boxes, over what it held.
 * @param u the user's hands
 * @param form the layout's form
 * @param label the box's name ("Seed")
 * @param value what to type
 */
async function setNumber(u, form, label, value) {
    await form.getByRole("spinbutton", { name: label }).click();
    await u.key("Control+a");
    await u.type(String(value));
    await u.key("Tab");
}

/**
 * Find, a node's name typed and Enter: the node is selected and its inspector opens.
 * @param u the user's hands
 * @param name the node's name
 */
async function selectNode(u, name) {
    await u.page.getByRole("combobox", { name: "Find" }).click();
    await u.type(name);
    await u.key("Enter");
    await u.page.getByRole("heading", { name, level: 2 }).waitFor();
}

/**
 * Every node's position once the layout has settled, by id.
 * @param g the readers
 * @returns id to [x, y, z]
 */
const positions = (g) =>
    g.session(async (s) => {
        await s.layout.settle();
        const out = {};
        for (const n of s.data.nodes()) {
            const p = s.positions.get(n.id);
            out[n.id] = [p.x, p.y, p.z];
        }
        return out;
    });

/**
 * The layout the element reports as drawn now.
 * @param g the readers
 * @returns its id, engine and options
 */
const current = (g) => g.session((s) => ({ id: s.layout.id, engine: s.layout.engine, options: s.layout.options }));

/**
 * Each node's number of steps from a start node, over the graph's edges.
 * @param g the readers
 * @param start the start node's id
 * @returns id to steps
 */
const hopsFrom = (g, start) =>
    g.session((s, from) => {
        const next = new Map(s.data.nodes().map((n) => [n.id, []]));
        for (const e of s.data.edges()) {
            next.get(e.source).push(e.target);
            next.get(e.target).push(e.source);
        }
        const hops = { [from]: 0 };
        let ring = [from];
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
    }, start);

/**
 * Whether two position maps hold the same positions, to a small part of the drawing's size.
 * @param a id to [x, y, z]
 * @param b id to [x, y, z]
 * @returns true when every node is where it was
 */
function samePositions(a, b) {
    const span = Math.max(
        ...Object.values(a)
            .flat()
            .map((v) => Math.abs(v)),
        1,
    );
    return Object.keys(a).every((id) => b[id] && a[id].every((v, i) => Math.abs(v - b[id][i]) <= span * 1e-3));
}

/**
 * The distance between two points.
 * @param a [x, y, z]
 * @param b [x, y, z]
 * @returns the distance
 */
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * Values that agree to a fraction of the largest of them.
 * @param values the numbers
 * @param share how far apart they may be, as a fraction of the largest
 * @returns true when they agree
 */
const agree = (values, share = 0.01) =>
    Math.max(...values) - Math.min(...values) <= share * Math.max(...values.map((v) => Math.abs(v)), 1e-9);

/**
 * The distinct values of one coordinate, merged when closer than a small part of their spread.
 * @param list the coordinates
 * @returns the distinct values, sorted
 */
function distinct(list) {
    const sorted = [...list].sort((a, b) => a - b);
    const gap = (sorted.at(-1) - sorted[0]) * 1e-3 + 1e-6;
    return sorted.filter((v, i) => i === 0 || v - sorted[i - 1] > gap);
}

/**
 * The checks of a ForceAtlas2 run with a seed: the element draws ForceAtlas2 with that seed.
 * @param seed the seed typed in
 * @returns the check
 */
const forceAtlas2Drawn = (seed) => ({
    [`the element draws Force by ForceAtlas2 with seed ${seed}`]: async (g) => {
        const now = await current(g);
        assert.deepEqual([now.id, now.engine, now.options.seed], ["force", "forceatlas2", seed]);
    },
});

/**
 * The checks of a layout whose drawing is rings around a node: the node sits at the center and
 * the nodes of each number of steps away share one ring, further out the more steps.
 * @param center the center node's id
 * @returns the check
 */
const ringsAround = (center) => async (g) => {
    const [at, hops] = [await positions(g), await hopsFrom(g, center)];
    const byHops = new Map();
    for (const [id, p] of Object.entries(at)) {
        if (id === center) continue;
        byHops.set(hops[id], [...(byHops.get(hops[id]) ?? []), distance(p, at[center])]);
    }
    const steps = [...byHops.keys()].sort((a, b) => a - b);
    assert.ok(steps.length >= 2, `nodes at two or more distances from ${center}`);
    for (const k of steps) assert.ok(agree(byHops.get(k)), `the nodes ${k} steps away share one ring`);
    for (let i = 1; i < steps.length; i++)
        assert.ok(
            Math.min(...byHops.get(steps[i])) > Math.max(...byHops.get(steps[i - 1])),
            `the ring ${steps[i]} steps away is outside the ring ${steps[i - 1]} steps away`,
        );
};

/**
 * The axis along which the nodes of each number of steps from a start node share one coordinate,
 * in order of their steps: the drawing is a tree growing away from the start node.
 * @param g the readers
 * @param start the start node's id
 */
async function treeFrom(g, start) {
    const [at, hops] = [await positions(g), await hopsFrom(g, start)];
    const levels = [...new Set(Object.values(hops))].sort((a, b) => a - b);
    const ranked = [0, 1, 2].some((axis) => {
        const rank = levels.map((k) =>
            Object.keys(at)
                .filter((id) => hops[id] === k)
                .map((id) => at[id][axis]),
        );
        const span = Math.max(...rank.flat()) - Math.min(...rank.flat());
        if (span === 0 || !rank.every((r) => Math.max(...r) - Math.min(...r) <= span * 1e-3)) return false;
        const order = rank.map((r) => r[0]);
        const up = order.every((v, i) => i === 0 || v > order[i - 1]);
        const down = order.every((v, i) => i === 0 || v < order[i - 1]);
        return up || down;
    });
    assert.ok(ranked, `the nodes sit in one row per number of steps from ${start}, in order: ${JSON.stringify(at)}`);
}

/**
 * The check of a layered drawing of a directed graph ranked along one axis: every edge's source
 * comes strictly before its target along that axis, the nodes share few rank values along it, and
 * spread out across the other axis more than along it.
 * @param axis 0 for x, 1 for y
 * @param sign 1 when the ranks run toward larger values, -1 toward smaller ones
 * @returns the check
 */
const rankedAlong = (axis, sign) => async (g) => {
    const at = await positions(g);
    const ranks = distinct(Object.values(at).map((p) => p[axis]));
    const across = distinct(Object.values(at).map((p) => p[1 - axis]));
    assert.ok(ranks.length >= 3, `three or more ranks: ${ranks}`);
    assert.ok(ranks.length < across.length, `fewer ranks (${ranks.length}) than places across (${across.length})`);
    const gap = (ranks.at(-1) - ranks[0]) * 1e-3;
    const edges = await g.session((s) => s.data.edges().map((e) => [e.source, e.target]));
    for (const [a, b] of edges)
        assert.ok(sign * (at[b][axis] - at[a][axis]) > gap, `${a} -> ${b} runs the rank direction`);
};

/**
 * Each node's Louvain community, from the run's result.
 * @param g the readers
 * @returns id to community
 */
const communities = (g) =>
    g.session((s) => {
        const result = s.results.get("louvain");
        return Object.fromEntries(s.data.nodes().map((n) => [n.id, result.node(n.id).group]));
    });

export default {
    id: "apply-a-layout",
    name: "Apply a layout",
    cases: [
        {
            name: "as opened",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
            },
            checks: {
                "the graph opens drawn by Force with the app's seed": async (g) => {
                    const now = await current(g);
                    assert.deepEqual([now.id, now.options.seed], ["force", 1]);
                    kept.set("as opened", await positions(g));
                },
            },
        },
        {
            name: "Force with ForceAtlas2 and a seed",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Layout, ForceAtlas2, Seed 7, Apply", () =>
                    applyLayout(u, "ForceAtlas2", (form) => setNumber(u, form, "Seed", 7)),
                );
            },
            checks: {
                ...forceAtlas2Drawn(7),
                "the nodes moved from where the graph opened": async (g) => {
                    const now = await positions(g);
                    assert.ok(kept.has("as opened"), "the case before kept the opened positions");
                    assert.ok(!samePositions(kept.get("as opened"), now), "the positions changed");
                    kept.set("seed 7", now);
                },
            },
        },
        {
            name: "Force with ForceAtlas2 and the same seed again",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Layout, ForceAtlas2, Seed 7, Apply", () =>
                    applyLayout(u, "ForceAtlas2", (form) => setNumber(u, form, "Seed", 7)),
                );
            },
            checks: {
                ...forceAtlas2Drawn(7),
                "the same seed gives the same positions": async (g) => {
                    assert.ok(kept.has("seed 7"), "the case before kept the seed 7 positions");
                    assert.ok(samePositions(kept.get("seed 7"), await positions(g)));
                },
            },
        },
        {
            name: "Force with ForceAtlas2 and another seed",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Layout, ForceAtlas2, Seed 8, Apply", () =>
                    applyLayout(u, "ForceAtlas2", (form) => setNumber(u, form, "Seed", 8)),
                );
            },
            checks: {
                ...forceAtlas2Drawn(8),
                "another seed gives other positions": async (g) => {
                    assert.ok(kept.has("seed 7"), "an earlier case kept the seed 7 positions");
                    assert.ok(!samePositions(kept.get("seed 7"), await positions(g)));
                },
            },
        },
        ...[
            ["Spring", "spring"],
            ["Kamada-Kawai", "kamada-kawai"],
        ].map(([name, engine]) => ({
            name: `Force with ${name}`,
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step(`Layout, ${name}, Apply`, () => applyLayout(u, name));
            },
            checks: {
                [`the element draws Force by ${name}`]: async (g) => {
                    const now = await current(g);
                    assert.deepEqual([now.id, now.engine], ["force", engine]);
                },
                "the nodes moved from where the graph opened": async (g) => {
                    assert.ok(kept.has("as opened"), "the first case kept the opened positions");
                    assert.ok(!samePositions(kept.get("as opened"), await positions(g)));
                },
            },
        })),
        {
            name: "Circle",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Layout, Circle, Shape 2D, Apply", () =>
                    applyLayout(u, "Circle", (form) => form.getByText("2D", { exact: true }).click()),
                );
            },
            checks: {
                "the element draws Circle": async (g) => assert.equal((await current(g)).id, "circular"),
                "every node is the same distance from the center, in one plane": async (g) => {
                    const at = Object.values(await positions(g));
                    const center = [0, 1, 2].map((i) => at.reduce((sum, p) => sum + p[i], 0) / at.length);
                    assert.ok(agree(at.map((p) => distance(p, center))), JSON.stringify(at));
                    assert.equal(distinct(at.map((p) => p[2])).length, 1, "every node has one depth");
                },
            },
        },
        {
            name: "Rings around a node",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("select Medici", () => selectNode(u, "Medici"));
                await u.step("Layout, Rings around a node, Apply", () => applyLayout(u, "Rings around a node"));
            },
            checks: {
                "the element draws Rings around Medici": async (g) => {
                    const now = await current(g);
                    assert.deepEqual([now.id, now.options.root], ["radial", "Medici"]);
                },
                "Medici is at the center, each step away on its own ring": ringsAround("Medici"),
            },
        },
        {
            name: "Tree from a start node",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("select Medici", () => selectNode(u, "Medici"));
                await u.step("Layout, Tree, Apply", () => applyLayout(u, "Tree"));
            },
            checks: {
                "the element draws Tree from Medici": async (g) => {
                    const now = await current(g);
                    assert.deepEqual([now.id, now.options.start], ["hierarchical", "Medici"]);
                },
                "the nodes sit in rows by their steps from Medici": (g) => treeFrom(g, "Medici"),
            },
        },
        {
            name: "Layered",
            async walk(u) {
                await u.step("open deliveries.csv", () => openFile(u, "deliveries.csv"));
                await u.step("Layout, Layered, Apply", () => applyLayout(u, "Layered"));
            },
            checks: {
                "the element draws Layered by Graphviz": async (g) =>
                    assert.equal((await current(g)).id, "graphviz-dot"),
                "the ranks run top to bottom: every edge's source is drawn above its target": rankedAlong(1, -1),
            },
        },
        {
            name: "Layered with a rank direction",
            async walk(u) {
                await u.step("open deliveries.csv", () => openFile(u, "deliveries.csv"));
                await u.step("Layout, Layered, Rank direction left to right, Apply", () =>
                    applyLayout(u, "Layered", async (form) => {
                        await form.getByRole("combobox", { name: "Rank direction" }).click();
                        await u.page.getByRole("option", { name: "LR", exact: true }).click();
                    }),
                );
            },
            checks: {
                "the element draws Layered left to right": async (g) => {
                    const now = await current(g);
                    assert.deepEqual([now.id, now.options.rankdir], ["graphviz-dot", "LR"]);
                },
                "the ranks run left to right: every edge's source is drawn left of its target": rankedAlong(0, 1),
            },
        },
        {
            name: "Two columns",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("Layout, Two columns by trained, Apply", () =>
                    applyLayout(u, "Two columns", async (form) => {
                        await form.getByRole("combobox").first().click();
                        await u.page.getByRole("option", { name: /^trained\b/ }).click();
                    }),
                );
            },
            checks: {
                "the element draws Two columns by trained": async (g) => {
                    const now = await current(g);
                    assert.deepEqual(
                        [now.id, JSON.stringify(now.options.groupBy).includes("trained")],
                        ["bipartite", true],
                    );
                },
                "the trained and the untrained stand in two columns": async (g) => {
                    const [at, trained] = [
                        await positions(g),
                        await g.session((s) =>
                            Object.fromEntries(s.data.nodes().map((n) => [n.id, String(n.trained)])),
                        ),
                    ];
                    assert.equal(distinct(Object.values(at).map((p) => p[0])).length, 2, JSON.stringify(at));
                    for (const value of new Set(Object.values(trained))) {
                        const xs = Object.keys(at)
                            .filter((id) => trained[id] === value)
                            .map((id) => at[id][0]);
                        assert.equal(distinct(xs).length, 1, `every node whose trained is ${value} shares one column`);
                    }
                },
            },
        },
        {
            name: "Columns by group",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Analyze, Louvain, Run", () => analyze(u, "Louvain"));
                await u.step("Layout, Columns by group, Apply", () => applyLayout(u, "Columns by group"));
            },
            checks: {
                "the element draws Columns by group": async (g) => assert.equal((await current(g)).id, "layers"),
                "each Louvain group stands in a column of its own": async (g) => {
                    const [at, group] = [await positions(g), await communities(g)];
                    const columns = new Map();
                    for (const [id, p] of Object.entries(at))
                        columns.set(group[id], [...(columns.get(group[id]) ?? []), p[0]]);
                    assert.ok(columns.size >= 2, "Louvain found two or more groups");
                    for (const [c, xs] of columns) assert.equal(distinct(xs).length, 1, `group ${c} shares one x`);
                    assert.equal(distinct([...columns.values()].map((xs) => xs[0])).length, columns.size);
                },
            },
        },
        {
            name: "Keep positions",
            async walk(u) {
                await u.step("open five-points-in-a-plus.csv", () => openFile(u, "five-points-in-a-plus.csv"));
                await u.step("Layout, Circle, Apply", () => applyLayout(u, "Circle"));
                await u.step("Layout, Keep positions, Apply", () => applyLayout(u, "Keep positions"));
            },
            checks: {
                "the element draws Keep positions": async (g) => assert.equal((await current(g)).id, "fixed"),
                "every node is back at the file's x and y, at one scale": async (g) => {
                    const [at, file] = [
                        await positions(g),
                        await g.session((s) => s.data.nodes().map((n) => [n.id, Number(n.x), Number(n.y)])),
                    ];
                    const scale = at.East[0] / 40;
                    assert.ok(scale > 0, "East is to the right of Center");
                    for (const [id, x, y] of file) {
                        assert.ok(Math.abs(at[id][0] - x * scale) <= scale * 0.01, `${id}'s x`);
                        assert.ok(Math.abs(at[id][1] - y * scale) <= scale * 0.01, `${id}'s y`);
                    }
                },
            },
        },
        {
            name: "Map",
            async walk(u) {
                await u.step("open pantries.csv", () => openFile(u, "pantries.csv"));
                await u.step("Layout, Map, Apply", () => applyLayout(u, "Map"));
            },
            checks: {
                "the element draws Map": async (g) => assert.equal((await current(g)).id, "location-map"),
                "a node further east is drawn further right, and further north higher": async (g) => {
                    const [at, file] = [
                        await positions(g),
                        await g.session((s) => s.data.nodes().map((n) => [n.id, Number(n.lat), Number(n.lon)])),
                    ];
                    const byLon = [...file].sort((a, b) => a[2] - b[2]);
                    const byLat = [...file].sort((a, b) => a[1] - b[1]);
                    for (let i = 1; i < file.length; i++) {
                        if (byLon[i][2] > byLon[i - 1][2])
                            assert.ok(at[byLon[i][0]][0] > at[byLon[i - 1][0]][0], `${byLon[i][0]} is east`);
                        if (byLat[i][1] > byLat[i - 1][1])
                            assert.ok(at[byLat[i][0]][1] > at[byLat[i - 1][0]][1], `${byLat[i][0]} is north`);
                    }
                },
            },
        },
        {
            name: "Map as a 3D globe",
            async walk(u) {
                await u.step("open pantries.csv", () => openFile(u, "pantries.csv"));
                await u.step("Layout, Map, Shape 3D, Apply", () =>
                    applyLayout(u, "Map", (form) => form.getByText("3D", { exact: true }).click()),
                );
            },
            checks: {
                "the element draws Map in 3D": async (g) => {
                    const now = await current(g);
                    const dimension = await g.session((s) => s.layout.dimension);
                    assert.deepEqual([now.id, dimension], ["location-map", "3d"]);
                },
                "the nodes sit on a sphere: not all in one plane": async (g) => {
                    const at = Object.values(await positions(g));
                    assert.ok(distinct(at.map((p) => p[2])).length > 1, JSON.stringify(at));
                },
            },
        },
        {
            name: "with a Transition",
            async walk(u) {
                await u.step("open the Florentine families sample", () => openSample(u, "Florentine families"));
                await u.step("Layout, Layout settings, Transition, the first one offered", async () => {
                    await u.click(canvasTool(u, "Layout"));
                    await u.click("Layout settings");
                    await u.page.getByRole("combobox", { name: "Transition" }).click();
                    await u.page
                        .getByRole("listbox", { name: "Transition" })
                        .getByRole("option")
                        .filter({ hasNotText: /^None$/ })
                        .first()
                        .click();
                });
                // the Layout list stays open behind its settings: pressing Layout again would close it
                await u.step("Circle, Shape 2D, Apply", () =>
                    pickLayout(u, "Circle", (form) => form.getByText("2D", { exact: true }).click()),
                );
            },
            checks: {
                "the graph's layout transition is set": async (g) =>
                    assert.ok(await g.session((s) => s.config.layoutTransition?.transition)),
                "the element draws Circle once the move ends": async (g) => {
                    assert.equal((await current(g)).id, "circular");
                    const at = Object.values(await positions(g));
                    const center = [0, 1, 2].map((i) => at.reduce((sum, p) => sum + p[i], 0) / at.length);
                    assert.ok(agree(at.map((p) => distance(p, center))));
                },
            },
        },
    ],
};
