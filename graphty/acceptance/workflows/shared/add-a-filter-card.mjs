/**
 * Add a filter card: Data place > Filters "Add filter" builds a card on nodes or edges that keeps
 * (or, starting from all, takes out) what its steps match: a number range, category values, the
 * largest component, isolated nodes, a degree range, self-loops, the top N by a result, nodes
 * relative to the selection, edges by weight or by kind; and a named card switches on and off
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Add a filter card").
 *
 * Every check compares what graphty-element shows (session.visibility) with what the card's rule
 * picks out of the data, worked out in the page from the records. The records are read with
 * `{ scope: "graph" }`: the app turns the element's working graph on, so the records read without
 * a scope are only what the filters show.
 */
import assert from "node:assert/strict";

import {
    filterCard,
    filterDone,
    filterRange,
    filterStep,
    filterValues,
    findNode,
    newFilter,
    openFile,
    openSample,
    place,
    relativeStep,
    stepExcept,
} from "../steps.mjs";

const PEOPLE = "directed-messages-by-month.graphml";

/**
 * The check that exactly these nodes are shown.
 * @param what the nodes, in words
 * @param ids the node ids
 * @returns the checks
 */
const showsNodes = (what, ids) => ({
    [`the shown nodes are ${what}`]: async (g) =>
        assert.deepEqual((await g.session((s) => [...s.visibility.nodes].map(String))).sort(), ids.map(String).sort()),
});

/**
 * The check that the shown nodes are those whose column passes a test.
 * @param what the nodes, in words
 * @param rule the column and its test: `in` a list of values, `notIn` one, or `from` and `to` a number range
 * @returns the checks
 */
const showsNodesWhere = (what, rule) => ({
    [`the shown nodes are ${what}`]: async (g) => {
        const { shown, expected } = await g.session((s, r) => {
            const passes = (v) => {
                if (r.in) return r.in.includes(v);
                if (r.notIn) return !r.notIn.includes(v);
                return Number(v) >= r.from && Number(v) <= r.to;
            };
            return {
                shown: [...s.visibility.nodes].map(String).sort(),
                expected: s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => passes(n[r.column]))
                    .map((n) => String(n.id))
                    .sort(),
            };
        }, rule);
        assert.ok(
            expected.length > 0 && expected.length < (await g.session((s) => s.data.nodes({ scope: "graph" }).length)),
        );
        assert.deepEqual(shown, expected);
    },
});

/**
 * The check that the shown nodes are those with a degree in a range, counting edges in the data.
 * @param kept which nodes are kept
 * @param kept.from the lowest degree kept
 * @param kept.top or, instead, how many of the highest degrees are kept
 * @returns the checks
 */
const showsByDegree = ({ from, top }) => ({
    [top ? `the shown nodes are the ${top} with the highest degree` : `the shown nodes have degree ${from} or more`]:
        async (g) => {
            const { shown, expected } = await g.session(
                (s, a) => {
                    const degree = new Map(s.data.nodes({ scope: "graph" }).map((n) => [String(n.id), 0]));
                    for (const e of s.data.edges({ scope: "graph" })) {
                        degree.set(String(e.source), degree.get(String(e.source)) + 1);
                        degree.set(String(e.target), degree.get(String(e.target)) + 1);
                    }
                    const ranked = [...degree].sort((x, y) => y[1] - x[1]);
                    const kept = a.top ? ranked.slice(0, a.top) : ranked.filter(([, d]) => d >= a.from);
                    return {
                        shown: [...s.visibility.nodes].map(String).sort(),
                        expected: kept.map(([id]) => id).sort(),
                    };
                },
                { from, top },
            );
            assert.deepEqual(shown, expected);
        },
});

/**
 * The check that the shown edges are those whose column passes a test.
 * @param what the edges, in words
 * @param rule the column and its test: `in` a list of values, or `from` a number
 * @returns the checks
 */
const showsEdgesWhere = (what, rule) => ({
    [`the shown edges are ${what}`]: async (g) => {
        const { shown, expected } = await g.session((s, r) => {
            const passes = (e) => {
                if (r.loops) return String(e.source) !== String(e.target);
                if (r.in) return r.in.includes(e[r.column]);
                return Number(e[r.column]) >= r.from;
            };
            return {
                shown: [...s.visibility.edges].map(String).sort(),
                expected: s.data
                    .edges({ scope: "graph" })
                    .filter((e) => passes(e))
                    .map((e) => String(e.id))
                    .sort(),
            };
        }, rule);
        assert.ok(
            expected.length > 0 && expected.length < (await g.session((s) => s.data.edges({ scope: "graph" }).length)),
        );
        assert.deepEqual(shown, expected);
    },
});

/**
 * Add filter, then one card: its one step on a column or a calculated row of the value picker
 * (Largest component, Isolated, Self-loops, ...), the step's range or values, and Done. An Except
 * card is built the way the app offers it: a card's first step says no verb while the card starts
 * where the step leaves it, so the step is added to a card starting with none, then the card is
 * switched to start with all, which offers what the step does, and Except is chosen.
 * @param u the user's hands
 * @param spec the card
 * @param spec.column the column or row, as the value picker names it
 * @param [spec.side] "nodes" or "edges"
 * @param [spec.except] true to start from all and take out what the step matches
 * @param [spec.range] a number step's { from, to }
 * @param [spec.values] a category step's values
 */
async function card(u, { column, side = "nodes", except = false, range, values }) {
    await newFilter(u, side);
    await filterStep(u, column);
    if (range) await filterRange(u, column, range);
    if (values) await filterValues(u, column, values);
    if (except) await stepExcept(u, side, column);
    await filterDone(u);
}

/**
 * Open a sample or a file, as a named step.
 * @param u the user's hands
 * @param data { sample } (as its card names it) or { file }
 */
async function openData(u, data) {
    if (data.sample) await u.step(`open the ${data.sample} sample`, () => openSample(u, data.sample));
    else await u.step(`open ${data.file}`, () => openFile(u, data.file));
}

/**
 * A case that opens the data and adds one card.
 * @param name the case's name
 * @param data what to open
 * @param action the step's name
 * @param spec the card (see card)
 * @param checks the case's checks
 * @returns the case
 */
const cardCase = (name, data, action, spec, checks) => ({
    name,
    async walk(u) {
        await openData(u, data);
        await u.step(action, () => card(u, spec));
    },
    checks,
});

/**
 * A case that adds a card named Board keeping the board, then clicks its Use box in Filters.
 * @param name the case's name
 * @param clicks how many times the Use box is clicked
 * @param checks the case's checks
 * @returns the case
 */
const namedCardCase = (name, clicks, checks) => ({
    name,
    async walk(u) {
        await openData(u, VOLUNTEERS);
        await u.step("Add filter, name it Board, role board, Done", async () => {
            await newFilter(u, "nodes");
            await u.page.getByRole("button", { name: /^New filter, rename$/ }).click();
            await u.key("ControlOrMeta+a");
            await u.type("Board");
            await u.key("Enter");
            await filterStep(u, "role");
            await filterValues(u, "role", ["board"]);
            await filterDone(u);
        });
        const use = filterCard(u, "Board").getByRole("checkbox", { name: /^Use/ });
        await u.step("the Board card's Use box off", () => use.click());
        if (clicks > 1) {
            await filterCard(u, "Board").getByRole("checkbox", { name: /^Use/, checked: false }).waitFor();
            await u.step("the Board card's Use box on again", () => use.click());
        }
    },
    checks,
});

const VOLUNTEERS = { file: "volunteers.graphml" };
const MESSAGES = { file: PEOPLE };
const LES_MISERABLES = { sample: "Les Miserables" };

export default {
    id: "add-a-filter-card",
    name: "Add a filter card",
    cases: [
        cardCase(
            "Keep a number range",
            VOLUNTEERS,
            "Add filter, hours from 20 to 40, Done",
            { column: "hours", range: { from: 20, to: 40 } },
            showsNodesWhere("the volunteers with 20 to 40 hours", { column: "hours", from: 20, to: 40 }),
        ),
        cardCase(
            "Keep category values",
            VOLUNTEERS,
            "Add filter, role board and staff, Done",
            { column: "role", values: ["board", "staff"] },
            {
                ...showsNodesWhere("the board and the staff", { column: "role", in: ["board", "staff"] }),
                "the card in Filters reads K of N nodes, as the element counts them": async (g) => {
                    const { visibleNodes, totalNodes } = await g.session((s) => s.visibility.summary);
                    assert.ok(visibleNodes < totalNodes);
                    const name = new RegExp(`, ${visibleNodes} of ${totalNodes} nodes$`);
                    assert.equal(
                        await g.page.getByRole("list", { name: "Filters" }).getByRole("group", { name }).count(),
                        1,
                    );
                },
            },
        ),
        cardCase(
            "Except category values",
            VOLUNTEERS,
            "Add filter from all nodes, role Except volunteer, Done",
            { column: "role", except: true, values: ["volunteer"] },
            showsNodesWhere("everyone but the volunteers", { column: "role", notIn: ["volunteer"] }),
        ),
        cardCase(
            "Keep the largest component",
            MESSAGES,
            "Add filter, Largest component, Done",
            { column: "Largest component" },
            showsNodes("Ana and the six people connected to her", ["Ana", "Ben", "Cal", "Dee", "Eve", "Fay", "Gus"]),
        ),
        cardCase(
            "Except isolated",
            MESSAGES,
            "Add filter from all nodes, Isolated, Except, Done",
            { column: "Isolated", except: true },
            showsNodes("everyone but Joe, who wrote to no one", [
                "Ana",
                "Ben",
                "Cal",
                "Dee",
                "Eve",
                "Fay",
                "Gus",
                "Hal",
                "Ivy",
            ]),
        ),
        cardCase(
            "a degree range",
            LES_MISERABLES,
            "Add filter, Degree from 10, Done",
            { column: "Degree", range: { from: 10 } },
            showsByDegree({ from: 10 }),
        ),
        cardCase(
            "Except self-loops",
            MESSAGES,
            "Add filter on edges from all, Self-loops, Except, Done",
            { column: "Self-loops", side: "edges", except: true },
            showsEdgesWhere("every edge but Ivy's note to herself", { loops: true }),
        ),
        {
            name: "Top N by a result (By position)",
            async walk(u) {
                await openData(u, LES_MISERABLES);
                await u.step("Add filter, Degree, By position, top 5, Done", async () => {
                    await newFilter(u, "nodes");
                    await filterStep(u, "Degree");
                    await u.page.getByRole("button", { name: "Settings for Degree", exact: true }).click();
                    await u.page
                        .getByRole("radiogroup", { name: "Test" })
                        .getByText("By position", { exact: true })
                        .click();
                    await u.click("Close Degree");
                    const many = u.page.getByRole("textbox", { name: "Degree: how many" }).last();
                    await many.click();
                    await u.key("ControlOrMeta+a");
                    await u.type("5");
                    await u.key("Tab");
                    await filterDone(u);
                });
            },
            checks: showsByDegree({ top: 5 }),
        },
        ...[
            ["Is in", ["Ana"]],
            ["Within hops of", ["Ana", "Ben", "Cal", "Dee", "Eve", "Fay", "Gus"]],
            ["Downstream of", ["Ana", "Ben", "Cal", "Fay"]],
            ["Upstream of", ["Ana", "Dee", "Eve", "Gus"]],
        ].map(([row, ids]) => ({
            name: `relative to the selection: ${row}`,
            async walk(u) {
                await openData(u, MESSAGES);
                await u.step("Find Ana, Enter", () => findNode(u, "Ana"));
                await u.step(`Add filter, ${row} the selection, Done`, async () => {
                    await newFilter(u, "nodes");
                    await relativeStep(u, row);
                    await filterDone(u);
                });
            },
            checks: showsNodes(ids.join(", "), ids),
        })),
        cardCase(
            "edges by weight",
            LES_MISERABLES,
            "Add filter on edges, shared_chapters from 10, Done",
            { column: "shared_chapters", side: "edges", range: { from: 10 } },
            showsEdgesWhere("the edges of 10 or more shared chapters", { column: "shared_chapters", from: 10 }),
        ),
        {
            // Kind is a load-time role: the app offers it for a table file it can read again, so
            // this case opens neighbors.csv, whose edges carry a kind column.
            name: "edges by kind",
            async walk(u) {
                await openData(u, { file: "neighbors.csv" });
                await u.step("Data, edge attributes '+', Kind, kind", async () => {
                    await place(u, "Data");
                    await u.click("Add to edge attributes");
                    await u.page.getByRole("menuitem", { name: "Kind", exact: true }).hover();
                    await u.page.getByRole("menuitem", { name: "kind", exact: true }).click();
                });
                await u.step("Add filter on edges, kind family, Done", async () => {
                    await card(u, { column: "kind", side: "edges", values: ["family"] });
                });
            },
            checks: {
                // data.kinds() counts the working graph, which the app turns on: what the filter shows
                "the kind column is the edges' kind, and the edges shown are all of kind family": async (g) =>
                    assert.deepEqual(
                        await g.session((s) => {
                            const kinds = s.data.kinds().edges;
                            return kinds && { column: kinds.column, values: kinds.values.map((v) => v.value) };
                        }),
                        { column: "kind", values: ["family"] },
                    ),
                ...showsEdgesWhere("the family ties", { column: "kind", in: ["family"] }),
            },
        },
        namedCardCase("a named card switched off", 1, {
            "the card is named Board and is off": async (g) =>
                assert.deepEqual(await g.session((s) => s.visibility.conditions.map((c) => [c.name, c.on])), [
                    ["Board", false],
                ]),
            "every node is shown again": async (g) =>
                assert.deepEqual(
                    await g.session((s) => [s.visibility.nodes.size, s.data.nodes({ scope: "graph" }).length]),
                    [24, 24],
                ),
        }),
        namedCardCase("a named card switched off and on again", 2, {
            "the card is named Board and is on": async (g) =>
                assert.deepEqual(await g.session((s) => s.visibility.conditions.map((c) => [c.name, c.on])), [
                    ["Board", true],
                ]),
            ...showsNodesWhere("the board alone again", { column: "role", in: ["board"] }),
        }),
    ],
};
