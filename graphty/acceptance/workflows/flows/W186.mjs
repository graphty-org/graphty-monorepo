/**
 * W186 DNA Shared Matches to Clusters (Leeds Method, AutoClusters, Gephi): a DNA test's shared
 * matches (who matches whom in common) clustered into family lines. The match details, the 50 to
 * 400 cM card, the ForceAtlas2 drawing, Louvain on what the card shows, size by shared cM, one group
 * renamed for the couple it stands for and labels off are prepared through graphty-element; the walk
 * shows the legend. The AutoCluster matrix is missing in the app.
 *
 * Differences from the plan, found in the source: the match table is joined onto the in-common-with
 * pairs' nodes by match (the join-columns-onto-nodes call), and Louvain is started with seed 1 as a
 * start option (it declares no seed setting).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W186.
 */
import assert from "node:assert/strict";

import { legendNames } from "../prepare-analysis.mjs";
import { toggleLegend } from "../steps.mjs";
import { fileText } from "../prepare-data.mjs";

const SHOWN = ["M01", "M02", "M03", "M04", "M05", "M06", "M07", "M08", "M10", "M11"];

export default {
    id: "W186",
    name: "DNA Shared Matches to Clusters (Leeds Method, AutoClusters, Gephi)",
    data: "fixtures/dna-icw.csv (16 in-common-with pairs) with fixtures/dna-matches.csv (12 matches) joined onto its nodes",

    async prepare(p) {
        await p.openFile("dna-icw.csv");
        await p.session(async (s, matches) => {
            const palettes = s.catalog
                .palettes()
                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                .map((palette) => palette.id);
            await s.config.set({ data: { directed: false } });
            const file = new File([matches], "dna-matches.csv", { type: "text/csv" });
            await (
                await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
            ).load({ join: { keys: [{ file: "match", graph: "id" }], columns: ["shared_cm", "relationship"] } });
            await s.visibility.addCondition({
                name: "50 to 400 cM",
                effect: "keep",
                rule: { kind: "range", attribute: "data.shared_cm", min: 50, max: 400 },
            });
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
            await s.runs.start(
                "louvain",
                { resolution: 1 },
                {
                    seed: 1,
                    style: {
                        name: "Louvain",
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
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "node", name: "shared_cm" },
                channel: "node.size",
            });
            if (!proposal.ok) throw new Error(`no size by shared_cm: ${JSON.stringify(proposal)}`);
            // the size binding, and (set-graph-display-options) no label on the Everything layer
            const set = Object.fromEntries(
                Object.entries(own.set ?? {}).filter(([c]) => c !== "node.size" && c !== "node.label"),
            );
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.size": proposal.binding } });
            const folder = s.styles.tree().find((row) => row.name === "Louvain" && row.kind === "folder");
            const first = folder?.children.find((row) => row.name === "Group 1");
            if (!first) throw new Error(`no Louvain Group 1 row: ${JSON.stringify(s.styles.tree())}`);
            await s.styles.renameRow(first.id, "Holm - Vik couple");
        }, fileText("dna-matches.csv"));
    },

    async walk(u) {
        await u.step("11. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown with node size by shared cM and the renamed Holm - Vik couple": async (g) => {
            // the Louvain groups are each a layer with one color, which the card names by the layer's
            // name (graphty/src/workspace/canvas/legendWords.ts keyBlocks keeps fixed-color blocks)
            await legendNames(g, ["Color: Louvain", "Holm - Vik couple", "Group 2", "Group 3"]);
            const legend = g.page.getByRole("region", { name: "Legend" });
            assert.equal(await legend.getByRole("group", { name: "Size: shared_cm", exact: true }).count(), 1);
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.size" && b.path.includes("shared_cm")),
                JSON.stringify(blocks),
            );
        },
        "10 matches are shown (M09 and M12 are outside 50 to 400 cM), with 12 pairs": async (g) => {
            const shown = await g.session((s) => ({
                nodes: [...s.visibility.nodes].sort(),
                edges: s.data.statistics({ scope: "visible" }).edgeCount,
            }));
            assert.deepEqual(shown, { nodes: SHOWN, edges: 12 });
        },
        "Louvain finds the three family lines, each drawn in its own color": async (g) => {
            const groups = await g.session((s, ids) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const result = s.results.get(run.id);
                const by = {};
                for (const id of ids) {
                    const key = result.node(id)?.value;
                    by[key] ??= { ids: [], colors: new Set() };
                    by[key].ids.push(id);
                    by[key].colors.add(JSON.stringify(s.styles.explain({ node: id }).merged["node.color"]));
                }
                return Object.values(by).map((x) => ({ ids: x.ids.sort().join(","), colors: [...x.colors] }));
            }, SHOWN);
            assert.deepEqual(groups.map((x) => x.ids).sort(), ["M01,M02,M03,M04", "M05,M06,M07,M08", "M10,M11"]);
            for (const x of groups) assert.equal(x.colors.length, 1, `one color for ${x.ids}`);
            assert.equal(new Set(groups.map((x) => x.colors[0])).size, 3, "each line its own color");
        },
        "node size grows with shared cM: M05 is drawn larger than M10": async (g) => {
            const [m05, m10] = await g.session((s) =>
                ["M05", "M10"].map((id) => Number(s.styles.explain({ node: id }).merged["node.size"])),
            );
            assert.ok(m05 > m10, `M05 ${m05} > M10 ${m10}`);
        },
        "a group layer is named Holm - Vik couple": async (g) =>
            assert.ok(
                await g.session((s) =>
                    s.styles
                        .tree()
                        .find((row) => row.name === "Louvain")
                        ?.children.some((row) => row.name === "Holm - Vik couple"),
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
            step: 12,
            action: "Show the AutoCluster matrix reordered by cluster",
            reason: "missing capability: no adjacency matrix view",
        },
    ],
    knownBugs: [],
};
