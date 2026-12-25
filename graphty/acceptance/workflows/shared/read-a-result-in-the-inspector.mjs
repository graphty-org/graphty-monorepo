/**
 * Read a result in the inspector: a finished result opened from the Data place's Calculated tab shows
 * its distribution and Top 10 (a ranking), its group sizes (a grouping), a group's members and the
 * values over-represented in it, and how much of the graph it ran over; a number column's condition
 * card shows the column's histogram
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Read a result in the inspector").
 */
import assert from "node:assert/strict";

import {
    addCondition,
    analyze,
    filterDone,
    filterRange,
    filterStep,
    newFilter,
    newLayer,
    openFile,
    openSample,
} from "../steps.mjs";

/**
 * Data, Calculated, the result's row, then the inspector's Values tab.
 * @param u the user's hands
 * @param name the result's name, as Analyze names the algorithm
 */
async function openResult(u, name) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.page
        .getByRole("region", { name: "Data place" })
        .getByRole("button", { name: new RegExp(`^${name}( |$)`) })
        .first()
        .click();
    await inspectorValues(u);
}

/**
 * The inspector's Values tab.
 * @param u the user's hands
 */
async function inspectorValues(u) {
    await u.page
        .getByRole("complementary", { name: "Inspector" })
        .getByRole("tab", { name: "Values", exact: true })
        .click();
}

// ---------------------------------------------------------------- what the checks read

const inspector = (g) => g.page.getByRole("complementary", { name: "Inspector" });

/**
 * A histogram's table: each bar's label and count, as a screen reader reads its rows.
 * @param table the table's locator
 * @returns the bars: { label, count }
 */
async function bars(table) {
    const heads = await table.getByRole("rowheader").allInnerTexts();
    const cells = await table.getByRole("cell").allInnerTexts();
    return heads.map((label, i) => ({ label: label.trim(), count: Number(cells[i].replaceAll(",", "")) }));
}

/**
 * The buttons of one inspector section, as their names read: "Valjean 36".
 * @param g the readers
 * @param section the section's name
 * @returns the names
 */
const rowsOf = async (g, section) =>
    (await inspector(g).getByRole("group", { name: section }).getByRole("button").allInnerTexts()).map((t) =>
        t.replaceAll(/\s+/g, " ").trim(),
    );

/**
 * In the page: the Degree run's Top 10, by name, and its range and measured count.
 * @param s the session
 * @returns the Top 10 as rows read, the lowest and highest value and how many carry one
 */
function degreeFacts(s) {
    const result = s.results.get("degree");
    const top = result.top("value", 10);
    const summary = result.summary();
    return {
        top: top.entries.map((e) => `${s.data.nodeName(e.id).name} ${e.value}`),
        min: summary.min,
        max: summary.max,
        measured: summary.measured,
    };
}

/**
 * In the page: the Louvain run's groups, largest first: their sizes and each member's name.
 * @param s the session
 * @returns each group's members' names and its over-represented values, largest group first
 */
function groupFacts(s) {
    const run = s.runs.list().find((r) => r.algorithm === "louvain");
    const byGroup = new Map();
    for (const n of s.data.nodes()) {
        const group = run.result.node(n.id)?.group;
        if (!byGroup.has(group)) byGroup.set(group, []);
        byGroup.get(group).push(s.data.nodeName(n.id).name);
    }
    const path = s.results.path(run.id, "group");
    const profile = s.data.overRepresented(path);
    return [...byGroup.entries()]
        .map(([group, names]) => ({
            group,
            names,
            over: (profile.groups.find((p) => p.group === group)?.values ?? [])
                .filter((row) => row.adjustedP < 0.05)
                .map((row) => String(row.value)),
        }))
        .sort((a, b) => b.names.length - a.names.length);
}

// ---------------------------------------------------------------- the cases

const ranking = {
    name: "ranking result (Top 10, histogram)",
    async walk(u) {
        await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
        await u.step("Analyze, then Run Degree", () => analyze(u, "Degree"));
        await u.step("Data, Calculated, Degree, then Values", () => openResult(u, "Degree"));
    },
    checks: {
        "Top 10 lists the highest values the Degree result holds, in order": async (g) => {
            const { top } = await g.session(degreeFacts);
            assert.ok(top.length >= 9, `the element ranks ${top.length}`);
            assert.deepEqual(await rowsOf(g, "Top 10"), top);
        },
        "the histogram's bars count every node with a value, from the lowest to the highest": async (g) => {
            const { min, max, measured } = await g.session(degreeFacts);
            const shown = await bars(
                inspector(g).getByRole("group", { name: "Distribution" }).getByRole("table", { name: "Degree" }),
            );
            assert.equal(
                shown.reduce((sum, b) => sum + b.count, 0),
                measured,
                "the bars sum to the nodes measured",
            );
            assert.match(shown[0].label, new RegExp(`^${min} to `), "the first bar starts at the lowest value");
            assert.match(shown.at(-1).label, new RegExp(` to ${max}:`), "the last bar ends at the highest value");
        },
    },
};

const sizes = {
    name: "grouping result (sizes)",
    async walk(u) {
        await u.step("open the College football sample", () => openSample(u, "College football"));
        await u.step("Analyze, then Run Louvain", () => analyze(u, "Louvain"));
        await u.step("Data, Calculated, Louvain, then Values", () => openResult(u, "Louvain"));
    },
    checks: {
        "Sizes lists each group's size, largest first, as the result holds them": async (g) => {
            const groups = await g.session(groupFacts);
            const shown = await bars(inspector(g).getByRole("table", { name: "Group sizes" }));
            assert.deepEqual(
                shown.map((b) => b.count),
                groups.map((x) => x.names.length),
            );
            assert.deepEqual(
                shown.map((b) => b.label),
                groups.map((x, i) => `Group ${i + 1}: ${x.names.length} nodes`),
            );
        },
        "the Groups line counts the groups": async (g) => {
            const groups = await g.session(groupFacts);
            assert.equal(
                (await inspector(g).getByRole("group", { name: "Groups", exact: true }).innerText()).replace(
                    /^Groups\s*/,
                    "",
                ),
                String(groups.length),
            );
        },
    },
};

const members = {
    name: "grouping result (members, over-represented values)",
    async walk(u) {
        await u.step("open two-teams.graphml", () => openFile(u, "two-teams.graphml"));
        await u.step("Analyze, then Run Louvain", () => analyze(u, "Louvain"));
        await u.step("Data, Calculated, Louvain, then Values", () => openResult(u, "Louvain"));
        await u.step("the largest group, Group 1", async () => {
            await inspector(u)
                .getByRole("button", { name: /^Group 1 \d/ })
                .click();
            await inspectorValues(u);
        });
    },
    checks: {
        "the file's two teams are the two groups": async (g) => {
            const groups = await g.session(groupFacts);
            // node ids start with the team: r1..r8 are red, b1..b8 blue
            assert.deepEqual(
                groups.map((x) => new Set(x.names.map((n) => n[0])).size),
                [1, 1],
            );
            assert.deepEqual(
                groups.map((x) => x.names.length),
                [8, 8],
            );
        },
        "Members lists members of Group 1 only, and how many more": async (g) => {
            const groups = await g.session(groupFacts);
            const shown = await rowsOf(g, "Members");
            const more = shown.find((t) => /^\d+ more$/.test(t));
            const named = shown.filter((t) => t !== more);
            const group = groups.find((x) => x.names.includes(named[0]));
            assert.ok(group, `${named[0]} is in a group`);
            for (const name of named) assert.ok(group.names.includes(name), `${name} is in the same group`);
            assert.equal(named.length + (more ? Number.parseInt(more, 10) : 0), group.names.length);
        },
        "Over-represented lists the team over-represented in the group": async (g) => {
            const groups = await g.session(groupFacts);
            const shown = await rowsOf(g, "Members");
            const group = groups.find((x) => x.names.includes(shown[0]));
            assert.ok(group.over.length > 0, "graphty-element finds the group's team over-represented");
            // counted first: innerText waits for the section, so an inspector without one would hang
            const section = inspector(g).getByRole("group", { name: "Over-represented" });
            assert.equal(await section.count(), 1, "the inspector has an Over-represented section");
            const text = await section.innerText();
            for (const value of group.over) assert.ok(text.includes(`: ${value}`), `${value} in ${text}`);
        },
    },
    knownBugs: [
        {
            check: "Over-represented lists the team over-represented in the group",
            bug: 11089,
        },
    ],
};

/**
 * In the page: how many nodes the Degree run went over, and how many are showing and in the graph.
 * @param s the session
 * @returns [the run's nodes, the nodes showing, all nodes]
 */
const scopeFacts = (s) => [
    s.runs.get("degree").record.scope.nodes,
    s.data.statistics({ scope: "visible" }).nodeCount,
    s.data.statistics({ scope: "all" }).nodeCount,
];

const scope = {
    name: "result scope (showing / whole graph)",
    async walk(u) {
        await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
        await u.step("Data, Add filter, hours from 20, then Done", async () => {
            await newFilter(u, "nodes", "No");
            await filterStep(u, "hours");
            await filterRange(u, "hours", { from: 20 });
            await filterDone(u);
        });
        await u.step("Analyze, then Run Degree", () => analyze(u, "Degree"));
        await u.step("Data, Calculated, Degree, then Values", () => openResult(u, "Degree"));
    },
    checks: {
        "the run went over the nodes showing, fewer than the whole graph": async (g) => {
            const [run, shown, all] = await g.session(scopeFacts);
            assert.ok(shown > 0 && shown < all, `the filter shows ${shown} of ${all}`);
            assert.equal(run, shown);
        },
        "the inspector counts the values over the nodes showing": async (g) => {
            const [, shown] = await g.session(scopeFacts);
            assert.match(
                await inspector(g).getByRole("group", { name: "Distribution" }).innerText(),
                new RegExp(String.raw`\b${shown} of ${shown} have a value\b`),
            );
        },
    },
};

/**
 * The volunteers' hours, as the records hold them. The selection workspace draws its own preview in
 * place of the graph drawing, so this reads the records rather than the workspace element.
 * @param g the readers
 * @returns how many nodes carry hours, and the lowest and highest
 */
async function hoursFacts(g) {
    const hours = (await g.nodes())
        .map((n) => n.hours)
        .filter((v) => v !== undefined && v !== null && v !== "")
        .map(Number);
    return { count: hours.length, min: Math.min(...hours), max: Math.max(...hours) };
}

const conditionCard = (g) => g.page.getByRole("group", { name: /^Add, hours, / });

const conditionHistogram = {
    name: "histogram of a data column on a condition card",
    async walk(u) {
        await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
        await u.step("a new layer", () => newLayer(u));
        await u.step("Which nodes, Add a condition, hours", () => addCondition(u, "hours"));
    },
    checks: {
        "the card draws the hours histogram": async (g) =>
            assert.ok(await conditionCard(g).getByRole("img", { name: "hours", exact: true }).isVisible()),
        "the card's range runs from the lowest to the highest hours": async (g) => {
            const { min, max } = await hoursFacts(g);
            const card = conditionCard(g);
            assert.deepEqual(
                [
                    await card.getByRole("textbox", { name: "hours from, number" }).getAttribute("placeholder"),
                    await card.getByRole("textbox", { name: "hours to, number" }).getAttribute("placeholder"),
                ],
                [String(min), String(max)],
            );
        },
        "the histogram's bars, as a reader can read them, count every node with hours": async (g) => {
            const { count } = await hoursFacts(g);
            const shown = await bars(conditionCard(g).getByRole("table", { name: /hours/ }).first());
            assert.equal(
                shown.reduce((sum, b) => sum + b.count, 0),
                count,
                `the bars ${JSON.stringify(shown)} sum to the nodes with hours`,
            );
        },
    },
    knownBugs: [
        {
            check: "the histogram's bars, as a reader can read them, count every node with hours",
            bug: 11101,
        },
    ],
};

export default {
    id: "read-a-result-in-the-inspector",
    name: "Read a result in the inspector",
    cases: [ranking, sizes, members, scope, conditionHistogram],
};
