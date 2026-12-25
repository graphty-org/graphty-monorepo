/**
 * Bind a node style to a column: the Everything layer's Style tab, a "by attribute" link beside a
 * node style line, then a column; each node's drawn value then follows its value
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Bind a node style to a
 * column"). The walks reuse the dry run's steps (../routes.mjs t43a, t44a, t51a).
 */
import assert from "node:assert/strict";

import { analyze, byAttribute, everything, openFile, openSample } from "../steps.mjs";

/**
 * Each node's record with its drawn value of one channel, and the channel's legend blocks.
 * @param g the readers
 * @param channel the style channel ("node.size")
 * @param [run] a run whose result value to add to each record as `result`
 * @returns an object with  nodes, legend
 */
const drawn = (g, channel, run) =>
    g.session(
        (s, [ch, id]) => {
            const result = id ? s.results.get(id) : null;
            const nodes = s.data.nodes().map((n) => {
                const v = s.styles.explain({ node: n.id }).merged[ch];
                const look = v && typeof v === "object" && "hex" in v ? v.hex.toUpperCase() : (v ?? null);
                return { ...n, look, ...(result ? { result: result.node(n.id)?.value } : {}) };
            });
            const legend = s.styles
                .legend()
                .filter((b) => b.channel === ch)
                .map((b) => ({
                    kind: b.kind,
                    midpoint: b.domain?.midpoint,
                }));
            return { nodes, legend };
        },
        [channel, run],
    );

/**
 * Every node of one value shares one drawn value, and each value has its own.
 * @param channel the style channel
 * @param column the column
 * @returns the check
 */
const onePerValue = (channel, column) => async (g) => {
    const { nodes } = await drawn(g, channel);
    const per = new Map();
    for (const n of nodes) per.set(n[column], new Set([...(per.get(n[column]) ?? []), JSON.stringify(n.look)]));
    assert.ok(per.size >= 2, `${column} holds two or more values`);
    for (const [v, looks] of per) assert.equal(looks.size, 1, `every ${v} is drawn one way: ${[...looks]}`);
    const each = [...per.values()].map((looks) => [...looks][0]);
    assert.equal(new Set(each).size, per.size, `each value of ${column} is drawn its own way: ${each}`);
};

/**
 * A number channel follows a number: never smaller for a larger value, and the node with the most
 * strictly larger than the one with the least.
 * @param channel the style channel
 * @param value reads the number from a node's record
 * @param [run] a run whose result value the record carries as `result`
 * @returns the check
 */
const followsNumber = (channel, value, run) => async (g) => {
    const { nodes } = await drawn(g, channel, run);
    const known = nodes.filter((n) => Number.isFinite(value(n))).sort((a, b) => value(a) - value(b));
    assert.ok(known.length >= 2, "two or more nodes have a value");
    for (let i = 1; i < known.length; i++)
        assert.ok(
            known[i].look >= known[i - 1].look,
            `${known[i].id} has more but is drawn smaller: ${known[i].look} < ${known[i - 1].look}`,
        );
    assert.ok(known.at(-1).look > known[0].look, "the most is drawn larger than the least");
};

export default {
    id: "bind-a-node-style-to-a-column",
    name: "Bind a node style to a column",
    cases: [
        {
            name: "color by category",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("Everything, Node color by attribute, role", async () => {
                    await everything(u);
                    await byAttribute(u, "Node color by attribute", "role");
                });
            },
            checks: {
                "each role has its own color, shared by its nodes": onePerValue("node.color", "role"),
                "the legend's color block is categorical": async (g) =>
                    assert.deepEqual(
                        (await drawn(g, "node.color")).legend.map((b) => b.kind),
                        ["categorical"],
                    ),
            },
        },
        {
            name: "color by number",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("Everything, Node color by attribute, hours", async () => {
                    await everything(u);
                    await byAttribute(u, "Node color by attribute", "hours");
                });
            },
            checks: {
                "nodes of equal hours share a color, and two or more colors are drawn": async (g) => {
                    const { nodes } = await drawn(g, "node.color");
                    const per = new Map();
                    for (const n of nodes) per.set(n.hours, new Set([...(per.get(n.hours) ?? []), n.look]));
                    for (const [v, looks] of per) assert.equal(looks.size, 1, `every ${v} hours is one color`);
                    assert.ok(new Set(nodes.map((n) => n.look)).size >= 2, "two or more colors");
                },
                "the legend's color block is sequential": async (g) =>
                    assert.deepEqual(
                        (await drawn(g, "node.color")).legend.map((b) => b.kind),
                        ["sequential"],
                    ),
            },
        },
        {
            name: "color by number, diverging around a midpoint",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("Everything, Node color by attribute, hours", async () => {
                    await everything(u);
                    await byAttribute(u, "Node color by attribute", "hours");
                });
                await u.step("the color's binding, Palette Red to blue, Midpoint 10", async () => {
                    await u.page.getByRole("button", { name: /^Node color: / }).click();
                    const binding = u.page.getByRole("group", { name: "Color binding" });
                    await binding.getByRole("combobox", { name: "Palette" }).click();
                    await u.page.getByRole("option", { name: "Red to blue", exact: true }).click();
                    // 10 is not the middle of 2 to 52 hours (27): the midpoint is 10 only when typed
                    await binding.getByRole("textbox", { name: "Midpoint", exact: true }).click();
                    await u.key("ControlOrMeta+a");
                    await u.type("10");
                    await u.key("Enter");
                });
            },
            checks: {
                "the legend's color block is diverging around the declared midpoint 10": async (g) => {
                    const [block] = (await drawn(g, "node.color")).legend;
                    assert.deepEqual([block?.kind, block?.midpoint], ["diverging", 10]);
                },
                "hours below and above 10 are drawn in different colors": async (g) => {
                    const { nodes } = await drawn(g, "node.color");
                    const below = new Set(nodes.filter((n) => Number(n.hours) < 10).map((n) => n.look));
                    const above = new Set(nodes.filter((n) => Number(n.hours) > 10).map((n) => n.look));
                    assert.ok(below.size && above.size, "nodes on both sides of the midpoint");
                    for (const c of below) assert.ok(!above.has(c), `${c} is drawn on both sides`);
                },
            },
        },
        {
            name: "size by number",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("Everything, Node size by attribute, hours", async () => {
                    await everything(u);
                    await byAttribute(u, "Node size by attribute", "hours");
                });
            },
            checks: {
                "a volunteer with more hours is never drawn smaller": followsNumber("node.size", (n) =>
                    Number(n.hours),
                ),
            },
        },
        {
            name: "size by result",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Analyze, Degree, Run", () => analyze(u, "Degree"));
                await u.step("Everything, Node size by attribute, Degree", async () => {
                    await everything(u);
                    await byAttribute(u, "Node size by attribute", "Degree");
                });
            },
            checks: {
                "a node of higher degree is never drawn smaller": followsNumber("node.size", (n) => n.result, "degree"),
            },
        },
        {
            name: "shape by category",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("Everything, Node shape by attribute, role", async () => {
                    await everything(u);
                    await byAttribute(u, "Node shape by attribute", "role");
                });
            },
            checks: { "each role has its own shape, shared by its nodes": onePerValue("node.shape", "role") },
        },
        {
            name: "label from a column",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("Everything, Text +, Label, name", async () => {
                    await everything(u);
                    await u.click("Add to node text");
                    await u.page.getByRole("menuitem", { name: "Label", exact: true }).click();
                    await u.page.getByRole("option", { name: /^name(,|$)/ }).click();
                });
            },
            checks: {
                "every node carries its name as a label": async (g) => {
                    const { nodes } = await drawn(g, "node.label");
                    for (const n of nodes) assert.equal(n.look, n.name, `the label of ${n.id}`);
                },
            },
        },
        {
            name: "opacity by number",
            pending: [
                {
                    step: 1,
                    action: "Everything, vary node opacity by a number column",
                    reason: "the Style tab has no way to vary opacity by data: opacity is the color box's one percent value, and no Fill entry or by-attribute link binds node.opacity (graphty/src/workspace/style/Section.tsx, PropertyRow.tsx)",
                },
            ],
        },
    ],
};
