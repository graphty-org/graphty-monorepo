/**
 * W207 Topic Network Map and Typology with NodeXL (the Pew Method): a small conversation about one
 * topic (replies, mentions and retweets among nine accounts) measured, grouped and drawn the way
 * the Pew method draws it: eight measures, columns by Louvain group, size by followers, edge color by
 * relation, isolates hidden, one group renamed, labels off. All of it is prepared through
 * graphty-element; the walk shows the legend. A saved metrics recipe, the six-structure typology and
 * the comparison with another collection are missing in the app.
 *
 * Differences from the plan, found in the source: the account table is joined onto the edge list's
 * nodes by id, adding iris (an account with no edges) as a node; "Open a file" keeps the repeated
 * ana -> ben reply and both self-loops as they are, which is the plan's keep fix.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W207.
 */
import assert from "node:assert/strict";

import { toggleLegend } from "../steps.mjs";
import { fileText, legendMatches } from "../prepare-data.mjs";

const RUNS = [
    ["degree", "Degree"],
    ["betweenness", "Betweenness"],
    ["closeness", "Closeness"],
    ["eigenvector", "Eigenvector"],
    ["pagerank", "PageRank"],
    ["clustering-coefficient", "Clustering coefficient"],
    ["louvain", "Louvain"],
    ["components", "Connected components"],
];

export default {
    id: "W207",
    name: "Topic Network Map and Typology with NodeXL (the Pew Method)",
    data: "fixtures/topic-edges.csv (12 edges) with fixtures/topic-accounts.csv (9 accounts) joined onto its nodes",

    async prepare(p) {
        await p.openFile("topic-edges.csv");
        await p.session(
            async (s, { accounts, runs }) => {
                const palettes = s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id);
                const style = (name) => ({
                    name,
                    groups: "layers",
                    groupName: ({ rank, taken }) => {
                        let n = rank;
                        while (taken.includes(`Group ${n}`)) n += 1;
                        return `Group ${n}`;
                    },
                    groupPalettes: palettes,
                });
                const bind = async (target, channel, spec) => {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const proposal = s.styles.proposeEncoding({ ...spec, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
                };
                await s.config.set({ data: { directed: true } });
                const file = new File([accounts], "topic-accounts.csv", { type: "text/csv" });
                await (
                    await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
                ).load({ join: { keys: [{ file: "id", graph: "id" }], unmatchedRows: "add" } });
                const done = {};
                for (const [key, name] of runs)
                    done[key] = await s.runs.start(
                        key,
                        {},
                        { ...(key === "louvain" ? { seed: 1 } : {}), style: style(name) },
                    );
                // apply-a-layout: Columns by group, the Louvain group as the grouping
                const partition = (await s.catalog.optionsFor("layers")).find((o) => o.type === "partition");
                const group = s.results.path(done.louvain.runId);
                await s.layout.set("layers", {
                    options: {
                        [partition.name]:
                            partition.values?.find((v) => String(v.value).startsWith(group))?.value ?? group,
                    },
                });
                await s.layout.settle();
                await bind("node", "node.size", { column: { kind: "node", name: "followers" } });
                await bind("edge", "edge.color", { column: { kind: "edge", name: "relation" } });
                // add-a-filter-card: Hide isolates (degree 0 over the whole graph)
                await s.visibility.addCondition({
                    name: "Hide isolates",
                    effect: "exclude",
                    rule: { kind: "degree", min: 0, max: 0 },
                });
                // rename-a-style-layer: the Louvain folder's Group 1 row
                const folder = s.styles.tree().find((row) => row.name === "Louvain" && row.kind === "folder");
                const first = folder?.children.find((row) => row.name === "Group 1");
                if (!first) throw new Error(`no Louvain Group 1 row: ${JSON.stringify(s.styles.tree())}`);
                await s.styles.renameRow(first.id, "Group A");
                // set-graph-display-options: no label on the Everything node layer
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.label"));
                await s.styles.update(own.id, { set });
            },
            { accounts: fileText("topic-accounts.csv"), runs: RUNS },
        );
    },

    async walk(u) {
        await u.step("27. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown, listing the relations": async (g) => {
            await legendMatches(g);
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "edge.color" && b.path.includes("relation")),
                JSON.stringify(blocks),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.size" && b.path.includes("followers")),
                JSON.stringify(blocks),
            );
            const text = await region.innerText();
            for (const value of ["reply", "mention", "retweet"])
                assert.ok(text.includes(value), `the legend lists ${value}`);
        },
        "9 accounts and 12 edges, with the 2 self-loops and 1 repeated edge kept": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const st = s.data.statistics({ scope: "all" });
                    return [st.nodeCount, st.edgeCount, st.selfLoopCount, st.repeatedEdgeCount];
                }),
                [9, 12, 2, 1],
            ),
        "all eight measures finished": async (g) =>
            assert.deepEqual(
                await g.session(
                    (s, keys) => keys.map((key) => s.runs.list().find((r) => r.algorithm === key)?.status),
                    RUNS.map(([key]) => key),
                ),
                RUNS.map(() => "succeeded"),
            ),
        "iris, with no edges, is hidden by the isolates card": async (g) =>
            assert.deepEqual(await g.session((s) => [s.visibility.isVisible("iris"), s.visibility.isVisible("dan")]), [
                false,
                true,
            ]),
        "node size grows with followers: dan is the largest": async (g) => {
            const sizes = await g.session((s) =>
                Object.fromEntries(
                    s.data.nodes().map((n) => [n.id, Number(s.styles.explain({ node: n.id }).merged["node.size"])]),
                ),
            );
            const largest = Math.max(...Object.values(sizes));
            assert.deepEqual(
                Object.keys(sizes).filter((id) => sizes[id] === largest),
                ["dan"],
                JSON.stringify(sizes),
            );
        },
        "edges have 3 colors, one per relation": async (g) => {
            const byRelation = await g.session((s) => {
                const out = {};
                for (const e of s.data.edges()) {
                    out[e.relation] ??= new Set();
                    out[e.relation].add(JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.color"]));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            for (const colors of Object.values(byRelation)) assert.equal(colors.length, 1, JSON.stringify(byRelation));
            assert.equal(new Set(Object.values(byRelation).map((c) => c[0])).size, 3, JSON.stringify(byRelation));
        },
        "a Louvain group layer is named Group A": async (g) =>
            assert.ok(
                await g.session((s) =>
                    s.styles
                        .tree()
                        .find((row) => row.name === "Louvain")
                        ?.children.some((row) => row.name === "Group A"),
                ),
            ),
        "no node carries a label": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes()
                        .filter((n) => {
                            const label = s.styles.explain({ node: n.id }).merged["node.label"];
                            return label !== undefined && label !== null && label !== "";
                        })
                        .map((n) => n.id),
                ),
                [],
            ),
    },

    pending: [
        {
            step: 5,
            action: "Run a saved metrics-and-layout recipe in one action",
            reason: "missing capability: no saved metrics recipe that runs in one action",
        },
        {
            step: 24,
            action: "Classify the conversation as one of six structures",
            reason: "missing capability: no conversation typology classifier",
        },
        {
            step: 25,
            action: "Compare with another topic collection",
            reason: "missing capability: no comparison of two collections",
        },
    ],
    knownBugs: [],
};
