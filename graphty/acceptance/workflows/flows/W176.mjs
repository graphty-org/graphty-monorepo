/**
 * W176 Metrics, Communities and a Publication Figure for a Historical Network (Gephi Style): a
 * correspondence network with its unknown correspondent left out, five measures run, people colored
 * by Louvain group and sized by Betweenness, edges translucent and curved. The walk reads the top
 * brokers in the inspector: the broker table is what the reader learns from the result.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-06.json, W176.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const RUNS = [
    ["degree", "Degree"],
    ["betweenness", "Betweenness"],
    ["closeness", "Closeness"],
    ["eigenvector", "Eigenvector"],
    ["louvain", "Louvain"],
];

const inspector = (g) => g.page.getByRole("complementary", { name: "Inspector" });

export default {
    id: "W176",
    name: "Metrics, Communities and a Publication Figure for a Historical Network (Gephi Style)",
    data: "fixtures/correspondents.csv (12 people) and fixtures/letters.csv (20 letters, row 20 names the unknown p13)",

    async prepare(p) {
        await p.openFile("correspondents.csv");
        await p.session(
            async (s, { letters, runs }) => {
                // add-a-second-source: the letters, between the people already there
                const file = new File([letters], "letters.csv", { type: "text/csv" });
                await s.data.import(
                    { config: { file }, name: file.name },
                    { mode: "merge", directed: true, mapping: { rowsAre: "edges", source: "from", target: "to" } },
                );
                // fix-a-data-issue: the unknown end p13 left out
                for (const issue of s.data.issues().filter((i) => i.code === "unknown-end"))
                    await s.data.fix(issue, "leave-out");
                // apply-a-layout
                await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
                await s.layout.settle();
                // run-an-algorithm, with the style the app's Run passes (graphty/src/workspace/analyze/run.ts)
                const palettes = s.catalog
                    .palettes()
                    .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                    .map((palette) => palette.id);
                for (const [key, name] of runs)
                    await s.runs.start(
                        key,
                        {},
                        {
                            style: {
                                name,
                                groups: "layers",
                                groupName: ({ rank, taken }) => {
                                    let n = rank;
                                    while (taken.includes(`Group ${n}`)) n += 1;
                                    return `Group ${n}`;
                                },
                                groupPalettes: palettes,
                            },
                        },
                    );
                // bind-a-node-style-to-a-column: color by Louvain group, size by Betweenness
                const idOf = (key) => s.runs.list().find((r) => r.algorithm === key).id;
                const nodes = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const color = s.styles.proposeEncoding({ run: idOf("louvain"), field: "group", channel: "node.color" });
                const size = s.styles.proposeEncoding({
                    run: idOf("betweenness"),
                    field: "value",
                    channel: "node.size",
                });
                if (!color.ok || !size.ok) throw new Error(`no binding: ${JSON.stringify([color, size])}`);
                await s.styles.update(nodes.id, {
                    set: Object.fromEntries(
                        Object.entries(nodes.set ?? {}).filter(([c]) => c !== "node.color" && c !== "node.size"),
                    ),
                    encode: { ...nodes.encode, "node.color": color.binding, "node.size": size.binding },
                });
                // bind-an-edge-style-to-a-column: the Edge tab's line opacity and curve
                const edges = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
                await s.styles.update(edges.id, {
                    set: { ...edges.set, "edge.opacity": 0.7, "edge.curvature": true },
                });
            },
            { letters: readFileSync(join(here, "../fixtures/letters.csv"), "utf8"), runs: RUNS },
        );
    },

    async walk(u) {
        await u.step("1. Read the top brokers", async () => {
            await u.page
                .getByRole("toolbar", { name: "Places" })
                .getByRole("button", { name: "Data", exact: true })
                .click();
            await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
            await u.page
                .getByRole("region", { name: "Data place" })
                .getByRole("button", { name: /^Betweenness( |$)/ })
                .first()
                .click();
            await inspector(u).getByRole("tab", { name: "Values", exact: true }).click();
        });
    },

    checks: {
        "the Top 10 names the ten highest Betweenness values, in order": async (g) => {
            const top = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "betweenness");
                return s.results
                    .get(run.id)
                    .top("value", 10)
                    .entries.map((e) => s.data.nodeName(e.id).name);
            });
            const rows = (
                await inspector(g).getByRole("group", { name: "Top 10" }).getByRole("button").allInnerTexts()
            ).map((t) => t.replaceAll(/\s+/g, " ").trim());
            assert.ok(top.length >= 9, `the element ranks ${top.length}`);
            assert.equal(rows.length, top.length, JSON.stringify(rows));
            top.forEach((name, i) => assert.ok(rows[i].startsWith(name), `row ${i + 1}: ${rows[i]} is ${name}`));
        },
        "people of one Louvain group share a color and are larger as Betweenness rises": async (g) => {
            const rows = await g.session((s) => {
                const idOf = (key) => s.runs.list().find((r) => r.algorithm === key).id;
                const louvain = s.results.get(idOf("louvain"));
                const betweenness = s.results.get(idOf("betweenness"));
                return s.data.nodes().map((n) => {
                    const merged = s.styles.explain({ node: n.id }).merged;
                    return {
                        group: louvain.node(n.id).group,
                        b: betweenness.node(n.id).value,
                        color: JSON.stringify(merged["node.color"]),
                        size: Number(merged["node.size"]),
                    };
                });
            });
            const by = {};
            for (const r of rows) by[r.group] = (by[r.group] ?? new Set()).add(r.color);
            for (const colors of Object.values(by)) assert.equal(colors.size, 1, JSON.stringify(rows));
            const sorted = rows.toSorted((a, b) => a.b - b.b);
            for (let i = 1; i < sorted.length; i++)
                assert.ok(sorted[i].size >= sorted[i - 1].size, JSON.stringify(sorted));
            assert.ok(sorted.at(-1).size > sorted[0].size, `sizes differ with Betweenness: ${JSON.stringify(sorted)}`);
        },
        "the legend shows color by Louvain group and size by Betweenness": async (g) => {
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => `${b.channel} ${JSON.stringify(b.field?.path ?? null)}`),
            );
            assert.ok(
                blocks.some((b) => b.startsWith("node.color") && b.includes("louvain")),
                blocks.join("; "),
            );
            assert.ok(
                blocks.some((b) => b.startsWith("node.size") && b.includes("betweenness")),
                blocks.join("; "),
            );
        },
        "every person carries all five results": async (g) =>
            assert.deepEqual(
                await g.session(
                    (s, keys) =>
                        keys.flatMap((key) => {
                            const run = s.runs.list().find((r) => r.algorithm === key);
                            const result = s.results.get(run.id);
                            return s.data
                                .nodes()
                                .filter((n) => !result.node(n.id))
                                .map((n) => `${key} ${n.id}`);
                        }),
                    RUNS.map(([key]) => key),
                ),
                [],
            ),
        "every shown edge is drawn at opacity 0.7 and curved": async (g) => {
            const looks = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => {
                    const merged = s.styles.explain({ edge: e.id }).merged;
                    return [merged["edge.opacity"], merged["edge.curvature"]];
                }),
            );
            assert.ok(looks.length > 0);
            assert.ok(
                looks.every(([o, c]) => o === 0.7 && c === true),
                JSON.stringify(looks),
            );
        },
    },

    pending: [],
    knownBugs: [],
};
