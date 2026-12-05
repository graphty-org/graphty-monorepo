/**
 * W129 Inspect a Microsoft GraphRAG Index in Gephi: an engineer opens the graph a GraphRAG index
 * wrote, ranks entities by degree, colors them by community and reads the noise: the boilerplate
 * hub, the two-node islands and the same organization under two spellings. The walk shows the
 * community legend, which draws 12 swatches and says how many more there are, once the run layers
 * painted over the community colors are hidden. Opening the parquet
 * tables and collapsing a community are pending.
 *
 * The data is fixtures/graphrag-index.graphml, written by fixtures/generate-investigation-data.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W129.
 */
import assert from "node:assert/strict";

import { canvasTool } from "../steps.mjs";
import { bind, oneLookPerValue, run } from "../fixtures/prepared-state.mjs";

export default {
    id: "W129",
    name: "Inspect a Microsoft GraphRAG Index in Gephi",
    data: "fixtures/graphrag-index.graphml (1,200 entities, 1,900 undirected relationships)",

    async prepare(p) {
        await p.openFile("graphrag-index.graphml");
        await run(p, "degree", "Degree");
        await bind(p, { channel: "node.size", run: "degree", field: "value" });
        // 30 communities are more than the palette's colors, so the default binding folds the rest
        // into Other (8 rows and an Other row in the legend); the plan's 30 colors are the Style
        // panel's "More values than colors: Extend the palette" (graphty/src/workspace/style/BindingPopover.tsx)
        await bind(p, { channel: "node.color", column: "community_level_1", extra: { overflow: "extend" } });
        await run(p, "leiden", "Leiden", { randomSeed: 1 });
        await p.session(async (s) => {
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
        });
        await run(p, "components", "Connected components");
        // find-a-node: the OpenAI entity
        await p.session((s) => s.selection.apply({ nodes: ["E-0011"] }, "replace", { cause: "user" }));
    },

    async walk(u) {
        await u.step("9. Show the legend of GraphRAG communities", async () => {
            // the Degree run's layer (its own color and size by degree) and the Leiden and Connected
            // components group layers sit above the community colors and paint over every node, so
            // the key lists only what is drawn: the reader hides all three first
            await u.click(u.page.getByRole("button", { name: "Hide Connected components", exact: true }));
            await u.click(u.page.getByRole("button", { name: "Hide Leiden", exact: true }));
            await u.click(u.page.getByRole("button", { name: "Hide Degree", exact: true }));
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "the legend shows 12 community swatches and 18 more": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const block = await g.session((s) =>
                s.styles
                    .legend()
                    .find(
                        (b) =>
                            b.channel === "node.color" &&
                            JSON.stringify(b.field?.path ?? "").includes("community_level_1"),
                    ),
            );
            assert.equal(block.swatches.length, 12);
            assert.equal(block.overflow?.hidden, 18);
            assert.match(await region.innerText(), /18 more/);
        },
        "the index is 1,200 entities and 1,900 relationships": async (g) =>
            assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [1200, 1900]),
        "THE COMPANY has the largest degree, and size never shrinks as degree grows": async (g) => {
            const rows = await g.session((s) => {
                const result = s.results.get("degree");
                return s.data.nodes().map((n) => ({
                    title: n.title,
                    degree: result.node(n.id).value,
                    size: s.styles.explain({ node: n.id }).merged["node.size"],
                }));
            });
            rows.sort((a, b) => a.degree - b.degree);
            assert.equal(rows.at(-1).title, "THE COMPANY");
            assert.ok(rows.at(-1).degree > rows.at(-2).degree);
            for (let i = 1; i < rows.length; i++)
                assert.ok(rows[i].size >= rows[i - 1].size, `${rows[i - 1].degree} then ${rows[i].degree}`);
        },
        "each of the 30 level-1 communities has its own color": (g) =>
            oneLookPerValue(g, { kind: "node", column: "community_level_1", channel: "node.color" }, 30),
        "Leiden finished, with its group layers": async (g) => {
            const { status, groups } = await g.session((s) => ({
                status: s.runs.get("leiden")?.status,
                groups: s.styles.list().filter((l) => /^Group \d+$/.test(l.name)).length,
            }));
            assert.equal(status, "succeeded");
            assert.ok(groups > 0, "the run's group layers");
        },
        "the force layout settled with seed 1": async (g) => {
            const { id, seed, settled } = await g.session(async (s) => ({
                id: s.layout.id,
                seed: s.layout.options.seed,
                settled: await s.layout.settle(),
            }));
            assert.deepEqual({ id, seed }, { id: "force", seed: 1 });
            assert.ok(settled !== false, "settle resolved");
        },
        "Connected components finds the 150 two-node islands": async (g) => {
            const pairs = await g.session((s) => {
                const result = s.results.get("components");
                const size = {};
                for (const n of s.data.nodes())
                    size[result.node(n.id).group] = (size[result.node(n.id).group] ?? 0) + 1;
                return Object.values(size).filter((n) => n === 2).length;
            });
            assert.equal(pairs, 150);
        },
        "the selected OpenAI record carries its type and description, and OPENAI is a node of its own": async (g) => {
            const { selected, record, other } = await g.session((s) => ({
                selected: s.selection.nodes.map(String),
                record: s.data.node("E-0011"),
                other: s.data.node("E-0010"),
            }));
            assert.deepEqual(selected, ["E-0011"]);
            assert.equal(record.title, "OpenAI");
            assert.ok(record.type && record.description, JSON.stringify(record));
            assert.equal(other.title, "OPENAI");
        },
    },

    pending: [
        {
            step: 2,
            action: "Open the GraphRAG parquet tables directly (v1, v2, v3 names)",
            reason: "missing capability graphrag-output-import: the app reads no Parquet",
        },
        {
            step: 12,
            action: "Collapse a community into one node",
            reason: "shared step collapse-a-group is pending (assistant only): only the AI Assistant reaches group collapse; the node menu's Collapse undoes a server Expand, not a grouping",
        },
    ],
    knownBugs: [],
};
