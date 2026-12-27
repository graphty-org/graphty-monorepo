/**
 * W04 Community Analysis: a seeded Leiden partition of the largest component, profiled group by
 * group, with node color by group and size by Betweenness and a legend. The test prepares the
 * filter, the two runs and the two bindings, and walks the reads a reader builds the profiles from:
 * the Leiden result, one group, and the legend.
 *
 * Correction to the plan, from the source: the 'Leiden' folder row's inspector lists the values its
 * layers read (graphty/src/workspace/inspector/LayerValues.tsx FolderValues), not the group count,
 * modularity and sizes; those are on the result's own inspector, opened from the Data place's
 * Calculated tab, which the walk uses for step 5. Group 1's row opens its layer's inspector, whose
 * Values tab gives the size it covers and its members.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W04.
 */
import assert from "node:assert/strict";

import { hideRunLayers } from "../prepare-analysis.mjs";
import { canvasTool } from "../steps.mjs";

/**
 * run-an-algorithm and bind-a-node-style-to-a-column, prepared in the page: the algorithm started
 * as the app's Analyze Run starts it (graphty/src/workspace/analyze/run.ts), then one channel of the
 * Everything node layer bound to its result as the Style panel writes it
 * (graphty/src/workspace/style/row.ts).
 * @param s the workspace element's session
 * @param run the algorithm, the app's name for it, its seed, and the channel and field to bind
 * @returns the run's id
 */
async function runAndBind(s, run) {
    const { key, name, seed, channel, field } = run;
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
    const { runId } = await s.runs.start(key, {}, seed === undefined ? { style } : { seed, style });
    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
    const proposal = s.styles.proposeEncoding({ run: runId, field, channel });
    if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
    return runId;
}

/**
 * The members of the largest Leiden group, the one the tree names "Group 1", by name.
 * @param s the workspace element's session
 * @returns the group's value and its members' names
 */
function groupOne(s) {
    const result = s.results.get("leiden");
    const [first] = result.groups();
    const members = s.data
        .nodes()
        .filter((n) => result.node(n.id)?.group === first.group)
        // the name the inspector writes for a node (graphty/src/workspace/inspector/words.ts nodeName)
        .map((n) => s.data.nodeName(n.id).name);
    return { group: first.group, members };
}

/**
 * What the walk expects the inspector to show, read through the public API at the end of prepare
 * (a walk cannot read the element, and the inspector it reads is replaced by the next step's).
 */
let shown;

/**
 * A number as the app's inspector writes a measured value: four significant digits in the browser's
 * own locale (graphty/src/workspace/settings/numberFormat.ts, its default "system" choice).
 * @param s the workspace element's session
 * @returns the Leiden result's group count, its modularity as written, Group 1's size, and the
 *     values graphty-element finds over-represented in Group 1 (adjusted p under 0.05)
 */
function leidenFacts(s) {
    const result = s.results.get("leiden");
    const [first] = result.groups();
    const profile = s.data.overRepresented(s.results.path("leiden", "group"));
    const over = (profile.groups.find((g) => g.group === first.group)?.values ?? [])
        .filter((row) => row.adjustedP < 0.05)
        .map((row) => String(row.value));
    return {
        groupCount: result.summary().groupCount,
        modularity: new Intl.NumberFormat(undefined, { maximumSignificantDigits: 4 }).format(result.graph.modularity),
        groupOneSize: first.size,
        over,
    };
}

/** A period, escaped for a regular expression. */
const DOT = String.raw`\.`;

/**
 * A row of the inspector by its name, once it reads the expected value.
 * @param inspector the Inspector region
 * @param name the row's name
 * @param value the value it should show
 * @returns the row
 */
const rowReading = (inspector, name, value) =>
    inspector
        .getByRole("group", { name, exact: true })
        .filter({ hasText: new RegExp(String.raw`(?<![\d.]|\d,)${value.replaceAll(".", DOT)}(?!\d|[.,]\d)`) });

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

/**
 * The Graph place, with the style tree.
 * @param u the user's hands
 */
async function graphPlace(u) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Graph", exact: true }).click();
}

export default {
    id: "W04",
    name: "Community Analysis",
    data: "Sample 'Les Miserables' (77 nodes, 254 edges)",

    async prepare(p) {
        await p.openSample("Les Miserables");
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "member", of: "largest-component" },
                name: "Largest component",
            }),
        );
        await p.session(runAndBind, { key: "leiden", name: "Leiden", seed: 1, channel: "node.color", field: "group" });
        const betweenness = await p.session(runAndBind, {
            key: "betweenness",
            name: "Betweenness",
            channel: "node.size",
            field: "value",
        });
        // the Betweenness run's own color layer paints over the Leiden group colors; the reader
        // switches it off in the Style tree (the Leiden group layers stay: step 6 opens Group 1)
        await hideRunLayers(p, [betweenness]);
        shown = await p.session(leidenFacts);
    },

    async walk(u) {
        const inspector = u.page.getByRole("complementary", { name: "Inspector" });
        await u.step("5. Open the Leiden result and read group count, modularity and the sizes histogram", async () => {
            await openResult(u, "Leiden");
            // the Summary's rows read the result's own group count and modularity
            await rowReading(inspector, "Groups", String(shown.groupCount)).waitFor();
            await rowReading(inspector, "Modularity", shown.modularity).waitFor();
            await inspector.getByRole("heading", { name: "Sizes", level: 3 }).waitFor();
        });
        await u.step("6. Open one group and read its size, members and over-represented values", async () => {
            await graphPlace(u);
            // the folder starts collapsed: the right arrow on its row opens it
            const leiden = u.page.getByRole("treeitem", { name: /^Leiden,/ });
            if ((await leiden.getAttribute("aria-expanded")) !== "true") {
                await leiden.click();
                await u.key("ArrowRight");
            }
            await u.page.getByRole("treeitem", { name: /^Group 1,/ }).click();
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            await inspector.getByRole("heading", { name: "Members", level: 3 }).waitFor();
            // the list shows its first eight members, then "N more" lists the rest
            // (graphty/src/workspace/inspector/LayerValues.tsx FirstRows)
            if (shown.groupOneSize > 8) {
                await u.click(
                    inspector
                        .getByRole("group", { name: "Members", exact: true })
                        .getByRole("button", { name: /^\d+ more$/ }),
                );
            }
        });
        await u.step("9. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "Group 1's inspector shows its size and lists its members": async (g) => {
            const { members } = await g.session(groupOne);
            assert.equal(members.length, shown.groupOneSize);
            const inspector = g.page.getByRole("complementary", { name: "Inspector" });
            // a group painted by its own layer opens that layer's inspector: its size is the
            // layer's "Matched nodes" row
            assert.equal(await rowReading(inspector, "Matched nodes", String(members.length)).count(), 1);
            const listed = await inspector
                .getByRole("group", { name: "Members", exact: true })
                .getByRole("button")
                .allInnerTexts();
            assert.deepEqual(
                listed.map((text) => text.trim()).sort(),
                [...members].sort(),
                "Members lists exactly the group's nodes",
            );
        },
        "Group 1's inspector lists its over-represented values": async (g) => {
            assert.ok(shown.over.length > 0, "graphty-element finds values over-represented in Group 1");
            const inspector = g.page.getByRole("complementary", { name: "Inspector" });
            const section = await inspector.getByRole("group", { name: "Over-represented", exact: true }).innerText();
            for (const value of shown.over) assert.ok(section.includes(value), `Over-represented lists ${value}`);
        },
        "the Leiden run finished with seed 1, on the largest component, with a modularity": async (g) => {
            const run = await g.session((s) => {
                const r = s.runs.get("leiden");
                return {
                    status: r.status,
                    seed: r.record.seed,
                    algorithm: r.record.algorithm,
                    scopeNodes: r.record.scope.nodes,
                    largest: s.data.statistics({ scope: "all" }).components.largestSize,
                    modularity: s.results.get("leiden").graph.modularity,
                };
            });
            assert.equal(run.status, "succeeded");
            assert.equal(run.algorithm, "leiden");
            assert.equal(run.seed, 1);
            assert.equal(run.scopeNodes, run.largest, "the run read the largest component");
            assert.equal(typeof run.modularity, "number");
        },
        "every visible node has a Leiden group and a Betweenness value": async (g) => {
            const missing = await g.session((s) => {
                const leiden = s.results.get("leiden");
                const betweenness = s.results.get("betweenness");
                return s.data
                    .nodes({ scope: "visible" })
                    .filter(
                        (n) =>
                            leiden.node(n.id)?.group === undefined || typeof betweenness.node(n.id)?.value !== "number",
                    )
                    .map((n) => n.id);
            });
            assert.deepEqual(missing, []);
        },
        "node color follows the Leiden group and node size follows Betweenness": async (g) => {
            const look = await g.session((s) => {
                const leiden = s.results.get("leiden");
                const betweenness = s.results.get("betweenness");
                const colorByGroup = {};
                const sizes = [];
                for (const n of s.data.nodes({ scope: "visible" })) {
                    const merged = s.styles.explain({ node: n.id }).merged;
                    const group = String(leiden.node(n.id).group);
                    colorByGroup[group] ??= new Set();
                    colorByGroup[group].add(JSON.stringify(merged["node.color"]));
                    sizes.push([betweenness.node(n.id).value, merged["node.size"]]);
                }
                sizes.sort((a, b) => a[0] - b[0]);
                return {
                    colors: Object.values(colorByGroup).map((set) => [...set]),
                    lowest: sizes[0],
                    highest: sizes.at(-1),
                };
            });
            for (const colors of look.colors) assert.equal(colors.length, 1, "one color per group");
            assert.equal(new Set(look.colors.map((c) => c[0])).size, look.colors.length, "each group its own color");
            assert.ok(look.highest[1] > look.lowest[1], `size grows with Betweenness: ${JSON.stringify(look)}`);
        },
        "the Legend region is shown with the group colors and the Betweenness size": async (g) => {
            // the region itself names what it keys, each section titled "<Property>: <name>"
            const legend = await g.page.getByRole("region", { name: "Legend" }).innerText();
            for (const name of ["Leiden", "Betweenness"])
                assert.ok(legend.includes(`: ${name}`), `the Legend lists ${name}: ${legend}`);
            const channels = await g.session((s) => s.styles.legend().map((b) => b.channel));
            assert.ok(channels.includes("node.color") && channels.includes("node.size"), JSON.stringify(channels));
        },
    },

    pending: [
        {
            step: 10,
            action: "Rerun across seeds and report adjusted Rand / mutual information",
            reason: "capability partition-stability is element-only in the app: graphty-element computes seed stability; no app control reaches it",
        },
        {
            step: 11,
            action: "Sweep the resolution and compare partitions",
            reason: "pending shared step check-result-stability: element-only; graphty-element has session.runs.sweep; the app offers one Resolution value per run",
        },
        {
            step: 12,
            action: "Compute within-module degree z-score and participation coefficient",
            reason: "capability hub-role-analysis is missing in the app: no package computes module roles",
        },
    ],
    knownBugs: [
        {
            check: "Group 1's inspector lists its over-represented values",
            bug: 11089,
        },
    ],
};
