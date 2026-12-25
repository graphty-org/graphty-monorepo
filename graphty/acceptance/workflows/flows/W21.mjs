/**
 * W21 Cluster and Functionally Annotate a Molecular Network: Markov clustering of an interaction
 * network, clusters under 3 nodes hidden, color by cluster, a note on the first cluster, and the
 * per-cluster reads a reader builds the annotation table from: the clustering result, one cluster's
 * size and members, and the legend. Over-represented values, pie charts per node and dense regions
 * are pending.
 *
 * Correction to the plan, from the source: the 'Markov clustering' folder row's inspector lists the
 * values its layers read (graphty/src/workspace/inspector/LayerValues.tsx FolderValues), not the
 * group count and sizes; those are on the result's own inspector, opened from the Data place's
 * Calculated tab, which the walk uses for step 3.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W21.
 */
import assert from "node:assert/strict";

import { canvasTool } from "../steps.mjs";

/** The id prepare gives the Markov clustering run (runs.start's `as`), so later reads can name it. */
const MCL = "markov-clustering";

/** Group 1's size, read at the end of prepare (a walk cannot read the element). */
let groupOneSize;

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
    id: "W21",
    name: "Cluster and Functionally Annotate a Molecular Network",
    data: "yeast-galactose.graphml (331 nodes, 361 edges)",

    async prepare(p) {
        await p.openFile("yeast-galactose.graphml");
        await p.session(async (s, id) => {
            await s.runs.start(
                id,
                {},
                {
                    as: id,
                    style: {
                        name: "Markov clustering",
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
                    },
                },
            );
            await s.visibility.addCondition({
                effect: "exclude",
                rule: { kind: "range", attribute: s.results.path(id, "groupSize"), max: 2 },
                name: "Small clusters",
            });
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({ run: id, field: "group", channel: "node.color" });
            if (!proposal.ok) throw new Error(`no color binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            // add-a-note on Group 1, the largest cluster
            const [first] = s.results.get(id).groups();
            s.notes.add({
                text: "Top term: galactose metabolism",
                targets: [{ item: { result: id, key: { field: "group", value: first.group } } }],
            });
        }, MCL);
        groupOneSize = await p.session((s, id) => s.results.get(id).groups()[0].size, MCL);
    },

    async walk(u) {
        const inspector = u.page.getByRole("complementary", { name: "Inspector" });
        const folder = u.page.getByRole("treeitem", { name: /^Markov clustering,/ });
        await u.step("3. Open the Markov clustering result and read group count and sizes", async () => {
            await openResult(u, "Markov clustering");
            await inspector.getByRole("group", { name: "Groups", exact: true }).waitFor();
            await inspector.getByRole("heading", { name: "Sizes", level: 3 }).waitFor();
        });
        await u.step("5. Open one cluster and read its size and members", async () => {
            await graphPlace(u);
            // the folder starts collapsed: the right arrow on its row opens it
            if ((await folder.getAttribute("aria-expanded")) !== "true") {
                await folder.click();
                await u.key("ArrowRight");
            }
            await u.page.getByRole("treeitem", { name: /^Group 1,/ }).click();
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            await inspector.getByRole("heading", { name: "Members", level: 3 }).waitFor();
            // the list shows its first eight members, then "N more" lists the rest
            // (graphty/src/workspace/inspector/LayerValues.tsx FirstRows)
            if (groupOneSize > 8) {
                await u.click(
                    inspector
                        .getByRole("group", { name: "Members", exact: true })
                        .getByRole("button", { name: /^\d+ more$/ }),
                );
            }
        });
        await u.step("11. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "Group 1's inspector shows its size and lists its members": async (g) => {
            const { size, members } = await g.session((s, id) => {
                const result = s.results.get(id);
                const [first] = result.groups();
                return {
                    size: first.size,
                    members: s.data
                        .nodes({ scope: "graph" })
                        .filter((n) => result.node(n.id)?.group === first.group)
                        // the name the inspector writes for a node (graphty/src/workspace/inspector/words.ts
                        // nodeName): this graph has no label column, so each node's id
                        .map((n) => s.data.nodeName(n.id).name),
                };
            }, MCL);
            assert.equal(members.length, size);
            const inspector = g.page.getByRole("complementary", { name: "Inspector" });
            // a group painted by its own layer opens that layer's inspector: its size is the
            // layer's "Matched nodes" row
            assert.match(
                await inspector.getByRole("group", { name: "Matched nodes", exact: true }).innerText(),
                new RegExp(String.raw`\b${size}\b`),
            );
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
        "the Legend region lists the cluster colors": async (g) => {
            // the region itself names what it keys, each section titled "<Property>: <name>"
            const legend = await g.page.getByRole("region", { name: "Legend" }).innerText();
            for (const name of ["Markov clustering"])
                assert.ok(legend.includes(`: ${name}`), `the Legend lists ${name}: ${legend}`);
            const channels = await g.session((s) => s.styles.legend().map((b) => b.channel));
            assert.ok(channels.includes("node.color"), JSON.stringify(channels));
        },
        "every node has a cluster, and the 'Small clusters' card hides the clusters under 3 nodes": async (g) => {
            const facts = await g.session((s, id) => {
                const result = s.results.get(id);
                const visible = new Set(s.data.nodes({ scope: "visible" }).map((n) => n.id));
                // the whole graph: with no scope, nodes() lists only what the card keeps
                const wrong = s.data.nodes({ scope: "graph" }).filter((n) => {
                    const size = result.node(n.id)?.groupSize;
                    return size === undefined || visible.has(n.id) !== size >= 3;
                });
                return { wrong: wrong.length, visible: visible.size };
            }, MCL);
            assert.equal(facts.wrong, 0);
            assert.ok(facts.visible > 0);
        },
        "node color follows the cluster": async (g) => {
            const colors = await g.session((s, id) => {
                const result = s.results.get(id);
                const out = {};
                for (const n of s.data.nodes({ scope: "visible" })) {
                    const group = String(result.node(n.id).group);
                    out[group] ??= new Set();
                    out[group].add(JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"]));
                }
                return Object.values(out).map((set) => set.size);
            }, MCL);
            assert.ok(
                colors.every((n) => n === 1),
                "one color per cluster",
            );
        },
        "the note on Group 1 exists": async (g) =>
            assert.ok(
                await g.session(
                    (s, id) =>
                        s.notes
                            .list()
                            .some((n) => n.text.startsWith("Top term") && n.targets.some((t) => t.item?.result === id)),
                    MCL,
                ),
            ),
    },

    pending: [
        {
            step: 6,
            action: "Read the cluster's over-represented attribute values",
            reason: "nothing can be over-represented on this data: graphty-element tests only categorical and list node columns (session.data.overRepresented), and yeast-galactose.graphml's node columns are a unique name and three numbers; the app's Over-represented section is also unreachable for a group Analyze's Run paints with its own layer (issue #11089)",
        },
        {
            step: 9,
            action: "Draw a pie chart on each node from a list column",
            reason: "pending shared step draw-node-pie-charts: experiment file-styles and open pull request 10588 (a node chart replaces the node shape), not on master",
        },
        {
            step: 10,
            action: "Find MCODE-style dense regions",
            reason: "capability dense-region-detection is missing in the app: no seeded dense-region finder",
        },
    ],
    knownBugs: [],
};
