/**
 * Read the graph overview: the Graph place's graph button opens the Graph inspector, whose Values tab
 * shows the Overview and Degree sections; every number there equals graphty-element's graph
 * statistics, for the whole graph and for what a filter shows
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Read the graph overview").
 */
import assert from "node:assert/strict";

import { filterDone, filterRange, filterStep, graphValues, newFilter, openFile, openSample, place } from "../steps.mjs";

const inspector = (g) => g.page.getByRole("complementary", { name: "Inspector" });

/**
 * One labeled value of a section, as it reads: "Density" in "Density 0.08681" reads "0.08681".
 * @param g the readers
 * @param section the section
 * @param name the value's label
 * @returns its text, or null when the section does not show it
 */
async function valueOf(g, section, name) {
    const row = inspector(g).getByRole("group", { name: section }).getByRole("group", { name, exact: true });
    if ((await row.count()) === 0) return null;
    return (await row.innerText()).replace(name, "").replaceAll(/\s+/g, " ").trim();
}

/**
 * A number as the inspector prints it, read back: "1,234" and "0.08681".
 * @param text the printed number
 * @returns the number
 */
const number = (text) => Number(text.replaceAll(",", ""));

/**
 * A count as the inspector words it: "1 edge", "1,234 nodes".
 * @param n the count
 * @param noun the singular noun
 * @returns the words
 */
const plural = (n, noun) => `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;

/**
 * In the page: the graph statistics the Overview and Degree sections show, as plain values (the
 * statistics also carry functions, which cannot leave the page).
 * @param s the session
 * @param scope "all" or "visible"
 * @returns the numbers
 */
function statistics(s, scope) {
    const st = s.data.statistics({ scope });
    return {
        nodeCount: st.nodeCount,
        edgeCount: st.edgeCount,
        directedness: st.directedness,
        density: st.density,
        selfLoopCount: st.selfLoopCount,
        repeatedEdgeCount: st.repeatedEdgeCount,
        degreeRange: [...st.degreeRange],
        components: { count: st.components.count, largestSize: st.components.largestSize },
        degreeHistogram: { median: st.degreeHistogram.median, bins: st.degreeHistogram.bins.map((b) => b.count) },
    };
}

/**
 * The checks of the whole graph's numbers in one section (Overview with no filter, Full graph under one).
 * @param section the section
 * @returns the checks
 */
const wholeGraphChecks = (section) => ({
    [`${section}'s nodes, edges, direction, density and components equal the whole graph's statistics`]: async (g) => {
        const st = await g.session(statistics, "all");
        assert.equal(number(await valueOf(g, section, "Nodes")), st.nodeCount);
        assert.equal(number(await valueOf(g, section, "Edges")), st.edgeCount);
        assert.equal((await valueOf(g, section, "Direction")).toLowerCase(), st.directedness);
        const density = number(await valueOf(g, section, "Density"));
        assert.ok(
            Math.abs(density - st.density) <= 5e-5 * Math.max(1, st.density),
            `density ${density} vs ${st.density}`,
        );
        assert.equal(number(await valueOf(g, section, "Components")), st.components.count);
    },
    [`${section}'s largest component, self-loop and repeated-edge rows show exactly when the graph has them`]: async (
        g,
    ) => {
        const st = await g.session(statistics, "all");
        const largest = await valueOf(g, section, "Largest component");
        if (st.components.count > 1) assert.equal(largest, plural(st.components.largestSize, "node"));
        else assert.equal(largest, null, "no Largest component row for a graph in one piece");
        const rows = inspector(g).getByRole("group", { name: section });
        for (const [suffix, n, noun] of [
            [" from a node to itself", st.selfLoopCount, "edge"],
            ["", st.repeatedEdgeCount, "repeated edge"],
        ]) {
            const pattern = new RegExp(String.raw`^[\d,]+ ${noun}s?${suffix}$`);
            const shown = await rows.getByText(pattern).allInnerTexts();
            assert.deepEqual(shown, n > 0 ? [`${plural(n, noun)}${suffix}`] : [], `${noun}${suffix}`);
        }
    },
});

/**
 * The checks of the degree section: its histogram and its lowest, median and highest degree.
 * @param section the section ("Degree", or "Degree showing" under a filter)
 * @param scope "all" or "visible"
 * @returns the checks
 */
const degreeChecks = (section, scope) => ({
    [`the ${section} histogram's bars equal the degree histogram`]: async (g) => {
        const st = await g.session(statistics, scope);
        const table = inspector(g)
            .getByRole("group", { name: section, exact: true })
            .getByRole("table", { name: "Degree" });
        const counts = (await table.getByRole("cell").allInnerTexts()).map((t) => number(t));
        assert.deepEqual(counts, st.degreeHistogram.bins);
        assert.equal(
            counts.reduce((a, b) => a + b, 0),
            st.nodeCount,
            "every node is in a bar",
        );
    },
    "Lowest, Median and Highest degree equal the statistics": async (g) => {
        const st = await g.session(statistics, scope);
        assert.deepEqual(
            [
                number(await valueOf(g, "Distribution", "Lowest")),
                number(await valueOf(g, "Distribution", "Median")),
                number(await valueOf(g, "Distribution", "Highest")),
            ],
            [st.degreeRange[0], st.degreeHistogram.median, st.degreeRange[1]],
        );
    },
});

export default {
    id: "read-the-graph-overview",
    name: "Read the graph overview",
    cases: [
        {
            name: "whole graph",
            async walk(u) {
                await u.step("open the Les Miserables sample", () => openSample(u, "Les Miserables"));
                await u.step("the Graph button, then Values", () => graphValues(u));
            },
            checks: {
                "the Overview reads 77 nodes and 254 edges": async (g) =>
                    assert.deepEqual(
                        [await valueOf(g, "Overview", "Nodes"), await valueOf(g, "Overview", "Edges")],
                        ["77", "254"],
                    ),
                ...wholeGraphChecks("Overview"),
                ...degreeChecks("Degree", "all"),
            },
        },
        {
            name: "two components, a self-loop and a repeated edge",
            async walk(u) {
                await u.step("open overview-quirks.graphml", () => openFile(u, "overview-quirks.graphml"));
                await u.step("the Graph button, then Values", () => graphValues(u));
            },
            checks: {
                "the file holds two components, a self-loop and a repeated edge": async (g) => {
                    const st = await g.session(statistics, "all");
                    assert.deepEqual(
                        [st.nodeCount, st.edgeCount, st.components.count, st.components.largestSize],
                        [5, 6, 2, 3],
                    );
                    assert.deepEqual([st.selfLoopCount, st.repeatedEdgeCount], [1, 1]);
                },
                ...wholeGraphChecks("Overview"),
            },
        },
        {
            name: "what a filter shows",
            async walk(u) {
                await u.step("open volunteers.graphml", () => openFile(u, "volunteers.graphml"));
                await u.step("Data, Add filter, hours from 20, then Done", async () => {
                    await newFilter(u, "nodes", "No");
                    await filterStep(u, "hours");
                    await filterRange(u, "hours", { from: 20 });
                    await filterDone(u);
                });
                await u.step("Graph, the Graph button, then Values", async () => {
                    await place(u, "Graph");
                    await graphValues(u);
                });
            },
            checks: {
                "the Overview reads the nodes and edges showing of the whole graph's": async (g) => {
                    const [shown, all] = await Promise.all([
                        g.session(statistics, "visible"),
                        g.session(statistics, "all"),
                    ]);
                    assert.ok(shown.nodeCount > 0 && shown.nodeCount < all.nodeCount, "the filter hides some nodes");
                    assert.equal(
                        await valueOf(g, "Overview", "Nodes showing"),
                        `${shown.nodeCount} of ${all.nodeCount}`,
                    );
                    assert.equal(
                        await valueOf(g, "Overview", "Edges showing"),
                        `${shown.edgeCount} of ${all.edgeCount}`,
                    );
                },
                ...wholeGraphChecks("Full graph"),
                ...degreeChecks("Degree showing", "visible"),
            },
        },
    ],
};
