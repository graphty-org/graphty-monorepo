/**
 * Bind an edge style to a column: the Everything layer's Edge tab, a "by attribute" link beside an
 * edge style line, then a column; each edge's drawn value then follows its value, including a
 * diverging palette centered on 0 for signed weights
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Bind an edge style to a
 * column").
 */
import assert from "node:assert/strict";

import { byAttribute, everything, openFile, openSample } from "../steps.mjs";

/**
 * The Everything layer's Edge tab.
 * @param u the user's hands
 */
async function edgeTab(u) {
    await everything(u);
    await u.page.getByRole("tab", { name: "Edge", exact: true }).click();
}

/**
 * Each edge's record with its drawn value of one channel, and the channel's legend blocks.
 * @param g the readers
 * @param channel the style channel ("edge.width")
 * @returns an object with  edges, legend
 */
const drawn = (g, channel) =>
    g.session((s, ch) => {
        const edges = s.data.edges().map((e) => {
            const v = s.styles.explain({ edge: e.id }).merged[ch];
            const look = v && typeof v === "object" && "hex" in v ? v.hex.toUpperCase() : (v ?? null);
            return { ...e, look };
        });
        const legend = s.styles
            .legend()
            .filter((b) => b.channel === ch)
            .map((b) => ({
                kind: b.kind,
                midpoint: b.domain?.midpoint,
                palette: b.palette?.name,
            }));
        return { edges, legend };
    }, channel);

/**
 * Every edge of one value shares one drawn value, and each value has its own.
 * @param channel the style channel
 * @param column the column
 * @returns the check
 */
const onePerValue = (channel, column) => async (g) => {
    const { edges } = await drawn(g, channel);
    const per = new Map();
    for (const e of edges) per.set(e[column], new Set([...(per.get(e[column]) ?? []), JSON.stringify(e.look)]));
    assert.ok(per.size >= 2, `${column} holds two or more values`);
    for (const [v, looks] of per) assert.equal(looks.size, 1, `every ${v} edge is drawn one way: ${[...looks]}`);
    const each = [...per.values()].map((looks) => [...looks][0]);
    assert.equal(new Set(each).size, per.size, `each value of ${column} is drawn its own way: ${each}`);
};

export default {
    id: "bind-an-edge-style-to-a-column",
    name: "Bind an edge style to a column",
    cases: [
        {
            name: "width by number",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Everything, Edge, Edge width by attribute, shared_chapters", async () => {
                    await edgeTab(u);
                    await byAttribute(u, "Edge width by attribute", "shared_chapters");
                });
            },
            checks: {
                "an edge with more shared chapters is never drawn narrower": async (g) => {
                    const { edges } = await drawn(g, "edge.width");
                    const known = edges
                        .filter((e) => Number.isFinite(Number(e.shared_chapters)))
                        .sort((a, b) => Number(a.shared_chapters) - Number(b.shared_chapters));
                    for (let i = 1; i < known.length; i++)
                        assert.ok(known[i].look >= known[i - 1].look, `${known[i].id} is drawn narrower`);
                    assert.ok(known.at(-1).look > known[0].look, "the most is drawn wider than the least");
                },
            },
        },
        {
            name: "color by category",
            async walk(u) {
                await u.step("open neighbors.csv", () => openFile(u, "neighbors.csv"));
                await u.step("Everything, Edge, Edge color by attribute, kind", async () => {
                    await edgeTab(u);
                    await byAttribute(u, "Edge color by attribute", "kind");
                });
            },
            checks: { "each kind of tie has its own color, shared by its edges": onePerValue("edge.color", "kind") },
        },
        {
            name: "color by signed number, diverging around 0",
            async walk(u) {
                await u.step("open signed-ties.csv", () => openFile(u, "signed-ties.csv"));
                await u.step("Everything, Edge, Edge color by attribute, weight", async () => {
                    await edgeTab(u);
                    await byAttribute(u, "Edge color by attribute", "weight");
                });
                await u.step("the color's binding, Palette Red to blue, Midpoint 0", async () => {
                    await u.page.getByRole("button", { name: /^Edge color: / }).click();
                    const binding = u.page.getByRole("group", { name: "Color binding" });
                    await binding.getByRole("combobox", { name: "Palette" }).click();
                    await u.page.getByRole("option", { name: "Red to blue", exact: true }).click();
                    // the weights run from -2 to 8, so the range's middle (3) is not 0: the midpoint
                    // lands on 0 only when the user types it
                    await binding.getByRole("textbox", { name: "Midpoint", exact: true }).click();
                    await u.key("ControlOrMeta+a");
                    await u.type("0");
                    await u.key("Enter");
                });
            },
            checks: {
                "the legend's color block is diverging around the declared midpoint 0": async (g) => {
                    const [block] = (await drawn(g, "edge.color")).legend;
                    assert.deepEqual([block?.kind, block?.midpoint], ["diverging", 0]);
                },
                "negative and positive weights are drawn in different colors, and 0 in the palette's middle": async (
                    g,
                ) => {
                    const { edges } = await drawn(g, "edge.color");
                    const colors = (test) => new Set(edges.filter((e) => test(Number(e.weight))).map((e) => e.look));
                    const [below, above, zero] = [colors((w) => w < 0), colors((w) => w > 0), colors((w) => w === 0)];
                    for (const c of below)
                        assert.ok(!above.has(c), `${c} is drawn for a negative and a positive weight`);
                    const middle = await g.session((s) => {
                        const p = s.catalog.palettes().find((each) => each.id === "red-blue");
                        return p.colors.length % 2 ? p.colors[(p.colors.length - 1) / 2].toUpperCase() : null;
                    });
                    assert.equal(zero.size, 1, "one color for the weight 0");
                    assert.ok(middle, "Red to blue has a middle color stop");
                    assert.equal([...zero][0], middle, "0 takes the palette's middle color");
                    assert.ok(!below.has([...zero][0]) && !above.has([...zero][0]), "0 is neither side's color");
                },
            },
            knownBugs: [
                {
                    check: "negative and positive weights are drawn in different colors, and 0 in the palette's middle",
                    bug: 11257,
                },
            ],
        },
        {
            name: "pattern by category",
            async walk(u) {
                await u.step("open neighbors.csv", () => openFile(u, "neighbors.csv"));
                await u.step("Everything, Edge, Edge pattern by attribute, kind", async () => {
                    await edgeTab(u);
                    await byAttribute(u, "Edge pattern by attribute", "kind");
                });
            },
            checks: { "each kind of tie has its own pattern, shared by its edges": onePerValue("edge.style", "kind") },
        },
        {
            name: "label from a column",
            async walk(u) {
                await u.step("open neighbors.csv", () => openFile(u, "neighbors.csv"));
                await u.step("Everything, Edge, Text +, Label, kind", async () => {
                    await edgeTab(u);
                    await u.click("Add to edge text");
                    await u.page.getByRole("menuitem", { name: "Label", exact: true }).click();
                    await u.page.getByRole("option", { name: /^kind(,|$)/ }).click();
                });
            },
            checks: {
                "every edge carries its kind as a label": async (g) => {
                    const { edges } = await drawn(g, "edge.label");
                    for (const e of edges) assert.equal(e.look, e.kind, `the label of ${e.id}`);
                },
            },
        },
        {
            name: "target-end arrowheads",
            async walk(u) {
                await u.step("open deliveries.csv", () => openFile(u, "deliveries.csv"));
                await u.step("Everything, Edge, Arrowheads +, Target end, the first head offered", async () => {
                    await edgeTab(u);
                    await u.click("Add to edge arrowheads");
                    await u.page.getByRole("menuitem", { name: "Target end", exact: true }).click();
                    await u.page.getByRole("combobox", { name: /^Edge target end/ }).click();
                    await u.page
                        .getByRole("option")
                        .filter({ hasNotText: /^None$/ })
                        .first()
                        .click();
                });
            },
            checks: {
                "the graph is directed": async (g) =>
                    assert.equal(await g.session((s) => s.data.statistics().directedness), "directed"),
                "every edge is drawn with one head at its target end": async (g) => {
                    const { edges } = await drawn(g, "edge.arrowHead");
                    const heads = new Set(edges.map((e) => e.look));
                    assert.equal(heads.size, 1, JSON.stringify([...heads]));
                    assert.ok(![null, "none"].includes([...heads][0]), `a head is drawn: ${[...heads][0]}`);
                },
            },
        },
        {
            name: "opacity by number",
            pending: [
                {
                    step: 1,
                    action: "Everything, Edge, vary edge opacity by a number column",
                    reason: "the Style tab has no way to vary opacity by data: opacity is the line color box's one percent value, and no Line entry or by-attribute link binds edge.opacity (graphty/src/workspace/style/Section.tsx, PropertyRow.tsx)",
                },
            ],
        },
    ],
};
