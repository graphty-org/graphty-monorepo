/**
 * W01 First Exploration - Quick Data Assessment: a reader opens an unfamiliar file and decides
 * whether to go on with it from its counts, structure, components and degree facts. The test
 * prepares the Degree run, the force layout, node size by Degree and the two filter cards, then
 * walks the reads the decision rests on: the Overview and the Degree result's Top 10 and histogram.
 * The Degree result is opened from the Data place's Calculated tab, the first of the plan's two
 * paths: the Degree layer row opens the layer's inspector, which has no Top 10.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W01.
 */
import assert from "node:assert/strict";

import { graphValues } from "../steps.mjs";

/**
 * run-an-algorithm's prepared form, in the page: the algorithm started as the app's Analyze Run
 * starts it (graphty/src/workspace/analyze/run.ts), its layers named for it.
 * @param s the workspace element's session
 * @param run the algorithm's key, the app's name for it and its settings
 * @returns the run's id
 */
async function runAs(s, run) {
    const { key, name, params = {} } = run;
    const style = {
        name,
        groups: "layers",
        groupName: ({ rank, taken }) => {
            let n = rank;
            while (taken.includes(`Group ${n}`)) n += 1;
            return `Group ${n}`;
        },
        groupPalettes: s.catalog
            .palettes()
            .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
            .map((palette) => palette.id),
    };
    return (await s.runs.start(key, params, { style })).runId;
}

/** How many nodes show once the filter cards are on, read at the end of prepare for the walk. */
let showing;

/**
 * A result's own inspector, opened from the Data place's Calculated tab: its summary, Top 10,
 * distribution and group sizes (graphty/src/workspace/inspector/RunValues.tsx). A layer or folder
 * row of the style tree opens the layer's inspector instead, which lists the values it reads.
 * @param u the user's hands
 * @param name the result's name, as the Calculated list shows it
 */
async function openResult(u, name) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.page.getByRole("list", { name: "Results" }).getByRole("button").filter({ hasText: name }).first().click();
    // the result's inspector opens on its Style tab
    await u.page
        .getByRole("complementary", { name: "Inspector" })
        .getByRole("tab", { name: "Values", exact: true })
        .click();
}

export default {
    id: "W01",
    name: "First Exploration - Quick Data Assessment",
    data: "yeast-galactose.graphml (GraphML, 331 nodes, 361 edges, node columns name, gal1RGexp, gal4RGexp, gal80Rexp)",

    async prepare(p) {
        await p.openFile("yeast-galactose.graphml");
        await p.session(runAs, { key: "degree", name: "Degree", params: { direction: "total" } });
        // apply-a-layout: force with ForceAtlas2 and the app's starting seed
        await p.session(async (s) => {
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
        });
        // bind-a-node-style-to-a-column: node size on the Everything node layer by the Degree result
        await p.session(async (s) => {
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({ run: "degree", field: "value", channel: "node.size" });
            if (!proposal.ok) throw new Error(`no size binding for the Degree result: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.size"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.size": proposal.binding } });
        });
        // add-a-filter-card, twice: after the run and the layout, so Degree counts the whole graph
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "member", of: "largest-component" },
                name: "Largest component",
            });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "degree", min: 2 },
                name: "Degree 2 or more",
            });
        });
        showing = await p.session((s) => s.data.statistics({ scope: "visible" }).nodeCount);
    },

    async walk(u) {
        // A walk cannot read the element, so the Overview is read against the file's own facts, which
        // the checks then prove are the element's statistics: 331 nodes, 361 edges, undirected,
        // density 0.00661, 26 components, the largest 249 nodes.
        // with filter cards on, the Overview counts what shows and "Full graph" holds the whole graph's facts
        const overview = u.page.getByRole("group", { name: "Full graph" });
        // the value is read in its own element: a row's name and value sit side by side with no
        // space between them ("Nodes331"), so a word boundary never matches across the whole row
        const reads = (name, text) => overview.getByRole("group", { name, exact: true }).getByText(text).waitFor();
        await u.step("2. Read the graph overview: counts, direction, self-loops, repeated edges", async () => {
            await graphValues(u);
            await reads("Nodes", /\b331\b/);
            await reads("Edges", /\b361\b/);
            await reads("Direction", /Undirected/);
            // the Overview lists self-loops and repeated edges only when there are some: this file has none
            assert.equal(await overview.getByText(/from a node to itself|repeated edge/).count(), 0);
        });
        await u.step("3. Read density, components and the largest component's share", async () => {
            await reads("Density", /0\.00661\b/);
            await reads("Components", /\b26\b/);
            await reads("Largest component", /\b249 nodes\b/);
        });
        await u.step("5. Open the Degree result and read Top 10 and the degree histogram", async () => {
            const inspector = u.page.getByRole("complementary", { name: "Inspector" });
            await openResult(u, "Degree");
            await inspector.getByRole("heading", { name: "Top 10", level: 3 }).waitFor();
            await inspector.getByRole("heading", { name: "Distribution", level: 3 }).waitFor();
        });
        await u.step("Deliverable: the header's filter chip reads how many of the 331 nodes show", async () => {
            // the chip sits in the Project banner (graphty/src/workspace/data-place/Filters.tsx),
            // named "Filter: <K> of 331 nodes, ..., filtered by ..."
            await u.page
                .getByRole("banner", { name: "Project" })
                .getByRole("button", { name: `Filter: ${showing} of 331 nodes` })
                .waitFor();
        });
    },

    checks: {
        "the whole graph is 331 nodes and 361 edges, undirected, with no self-loops or repeats": async (g) => {
            const st = await g.session((s) => s.data.statistics({ scope: "all" }));
            assert.deepEqual(
                [st.nodeCount, st.edgeCount, st.directedness, st.selfLoopCount, st.repeatedEdgeCount],
                [331, 361, "undirected", 0, 0],
            );
        },
        "density, components and the largest component are what the Overview read": async (g) => {
            const st = await g.session((s) => s.data.statistics({ scope: "all" }));
            assert.equal(st.density.toFixed(5), "0.00661");
            assert.equal(st.components.count, 26);
            assert.equal(st.components.largestSize, 249, "the largest component is smaller than 331");
        },
        "the Degree inspector's Top 10 are the ten highest-degree nodes": async (g) => {
            const top = await g.session((s) =>
                s.results
                    .get("degree")
                    .ranking("value", 10)
                    .map((entry) => s.data.name(entry.id) ?? String(entry.id)),
            );
            const text = await g.page.getByRole("complementary", { name: "Inspector" }).innerText();
            for (const name of top) assert.ok(text.includes(name), `Top 10 lists ${name}: ${text.slice(0, 600)}`);
        },
        "the Degree inspector shows the distribution histogram": async (g) =>
            assert.ok(
                await g.page
                    .getByRole("complementary", { name: "Inspector" })
                    .getByRole("img", { name: /Degree|Distribution/ })
                    .first()
                    .isVisible(),
            ),
        "the Degree run finished with a value on every node": async (g) => {
            const { status, missing } = await g.session((s) => {
                const result = s.results.get("degree");
                return {
                    status: s.runs.get("degree")?.status,
                    missing: s.data.nodes().filter((n) => typeof result?.node(n.id)?.value !== "number").length,
                };
            });
            assert.equal(status, "succeeded");
            assert.equal(missing, 0);
        },
        "the layout is force with ForceAtlas2": async (g) =>
            assert.deepEqual(await g.session((s) => [s.layout.id, s.layout.engine]), ["force", "forceatlas2"]),
        "node size follows Degree: the highest-degree node is drawn larger than the lowest": async (g) => {
            const sizes = await g.session((s) => {
                const result = s.results.get("degree");
                const ranked = s.data
                    .nodes()
                    .map((n) => ({ id: n.id, value: result.node(n.id).value }))
                    .sort((x, y) => y.value - x.value);
                const [high, low] = [ranked[0], ranked.at(-1)];
                const size = (id) => s.styles.explain({ node: id }).merged["node.size"];
                return [size(high.id), size(low.id)];
            });
            assert.ok(sizes[0] > sizes[1], `sizes ${JSON.stringify(sizes)}`);
        },
        "what shows is the largest component's nodes of degree 2 or more": async (g) => {
            // the test's own count from the edge list: the largest component, then degree 2 or more
            const { visible, expected } = await g.session((s) => {
                // the whole graph: with no scope, nodes() and edges() list only what the cards keep
                const near = new Map(s.data.nodes({ scope: "graph" }).map((n) => [n.id, []]));
                for (const e of s.data.edges({ scope: "graph" })) {
                    near.get(e.source).push(e.target);
                    near.get(e.target).push(e.source);
                }
                const seen = new Set();
                let largest = [];
                for (const start of near.keys()) {
                    if (seen.has(start)) continue;
                    const part = [start];
                    seen.add(start);
                    for (let i = 0; i < part.length; i++)
                        for (const next of near.get(part[i]))
                            if (!seen.has(next)) {
                                seen.add(next);
                                part.push(next);
                            }
                    if (part.length > largest.length) largest = part;
                }
                return {
                    visible: s.data.statistics({ scope: "visible" }).nodeCount,
                    expected: largest.filter((id) => near.get(id).length >= 2).length,
                };
            });
            assert.ok(visible < 331);
            assert.equal(visible, expected);
        },
    },

    pending: [
        {
            step: 11,
            action: "Fit the degree distribution (CCDF, alpha, k_min, likelihood ratio)",
            reason: "capability degree-distribution-fit is missing in the app: no package fits a degree distribution",
        },
    ],
    knownBugs: [],
};
