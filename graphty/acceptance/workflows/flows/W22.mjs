/**
 * W22 Enrichment Map - Pathway Similarity Network: pathways linked by similarity, with enrichment
 * results joined on, sized by gene count, colored by NES on a scale centered on 0, edges as wide as
 * their similarity, only similar links and significant pathways kept, themes by Louvain, a note and
 * the legend. The test prepares the state and walks the legend.
 *
 * Data: fixtures/pathways.csv (source,target,similarity; 15 pathways PW01 to PW15, 30 edges,
 * similarity 0.1 to 0.9) and fixtures/enrichment.csv (pathway,size,NES,FDR; one row per pathway,
 * NES -2.5 to 2.5, FDR 0.001 to 0.2).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W22.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { canvasTool } from "../steps.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's text, found as u.file finds it: fixtures/ first, then the design studio's files.
 * (The test cannot import the runner's own fileOf: the runner imports this file.)
 * @param name the file's name
 * @returns its text
 */
const textOf = (name) => {
    const own = join(here, "../fixtures", name);
    return readFileSync(existsSync(own) ? own : join(here, "../../../../design/ui/studio/tool/files", name), "utf8");
};

export default {
    id: "W22",
    name: "Enrichment Map - Pathway Similarity Network",
    data: "fixtures/pathways.csv (source,target,similarity; 15 pathways, 30 edges) and fixtures/enrichment.csv (pathway,size,NES,FDR)",

    async prepare(p) {
        await p.openFile("pathways.csv");
        await p.session(
            async (s, [pathways, enrichment]) => {
                const table = new File([pathways], "pathways.csv", { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file: table }, name: table.name }, { guess: "values" });
                await draft.load({
                    mapping: { source: "source", target: "target", weight: "similarity" },
                    mode: "replace",
                });
                const file = new File([enrichment], "enrichment.csv", { type: "text/csv" });
                // joined through a draft onto the graph: session.data.import drops a join choice
                // (issue #11096)
                const joined = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
                await joined.load({
                    join: { keys: [{ file: "pathway", graph: "id" }], columns: ["size", "NES", "FDR"] },
                });
                const diverging = s.catalog.palettes().find((palette) => palette.kind === "diverging");
                const bind = async (target, entries) => {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const encode = { ...own.encode };
                    for (const [column, channel, midpoint] of entries) {
                        const proposal = s.styles.proposeEncoding({ column: { kind: target, name: column }, channel });
                        if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                        // centered: the proposal names the default sequential palette, so a diverging
                        // palette is named with the midpoint, as the Style panel's palette picker does
                        encode[channel] =
                            midpoint === undefined
                                ? proposal.binding
                                : { ...proposal.binding, palette: diverging.id, midpoint };
                    }
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => !(c in encode)));
                    await s.styles.update(own.id, { set, encode });
                };
                await bind("node", [
                    ["size", "node.size"],
                    ["NES", "node.color", 0],
                ]);
                await bind("edge", [["similarity", "edge.width"]]);
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "edges", where: "data.similarity >= `0.375`" },
                    name: "Similar",
                });
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "range", attribute: "data.FDR", max: 0.05 },
                    name: "Significant",
                });
                const { runId } = await s.runs.start(
                    "louvain",
                    {},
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
                            groupPalettes: s.catalog
                                .palettes()
                                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                                .map((palette) => palette.id),
                        },
                    },
                );
                const [first] = s.results.get(runId).groups();
                s.notes.add({
                    text: "Theme: immune signaling",
                    targets: [{ item: { result: runId, key: { field: "group", value: first.group } } }],
                });
                await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
                await s.layout.settle();
            },
            [textOf("pathways.csv"), textOf("enrichment.csv")],
        );
    },

    async walk(u) {
        await u.step("11. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "the Legend region shows the NES diverging scale, the size entry and the similarity width": async (g) => {
            // the region itself names what it keys, each section titled "<Property>: <name>"
            const legend = await g.page.getByRole("region", { name: "Legend" }).innerText();
            for (const name of ["NES", "size", "similarity"])
                assert.ok(legend.includes(`: ${name}`), `the Legend lists ${name}: ${legend}`);
            const blocks = await g.session((s) =>
                s.styles
                    .legend()
                    .map((b) => ({ channel: b.channel, kind: b.kind, field: JSON.stringify(b.field ?? null) })),
            );
            const has = (channel, column, kind) =>
                blocks.some((b) => b.channel === channel && b.field.includes(column) && (!kind || b.kind === kind));
            assert.ok(has("node.color", "NES", "diverging"), JSON.stringify(blocks));
            assert.ok(has("node.size", "size"), JSON.stringify(blocks));
            assert.ok(has("edge.width", "similarity"), JSON.stringify(blocks));
        },
        "only pathways with FDR below 0.05 and edges with similarity 0.375 or more show": async (g) => {
            const facts = await g.session((s) => ({
                nodes: s.data.nodes({ scope: "visible" }).map((n) => n.FDR),
                edges: s.data.edges({ scope: "visible" }).map((e) => e.similarity),
                significant: s.data.nodes().filter((n) => n.FDR < 0.05).length,
            }));
            assert.equal(facts.nodes.length, facts.significant);
            assert.ok(
                facts.nodes.every((fdr) => fdr < 0.05),
                JSON.stringify(facts.nodes),
            );
            assert.ok(facts.edges.length > 0);
            assert.ok(
                facts.edges.every((sim) => sim >= 0.375),
                JSON.stringify(facts.edges),
            );
        },
        "size follows size, color follows NES around 0, and edge width follows similarity": async (g) => {
            const facts = await g.session((s) => {
                const nodes = s.data.nodes().map((n) => ({ ...n, look: s.styles.explain({ node: n.id }).merged }));
                const bySize = [...nodes].sort((a, b) => a.size - b.size);
                const byNes = [...nodes].sort((a, b) => a.NES - b.NES);
                const edges = s.data
                    .edges()
                    .map((e) => ({ sim: e.similarity, width: s.styles.explain({ edge: e.id }).merged["edge.width"] }))
                    .sort((a, b) => a.sim - b.sim);
                return {
                    size: [bySize[0].look["node.size"], bySize.at(-1).look["node.size"]],
                    color: [byNes[0].look["node.color"]?.hex, byNes.at(-1).look["node.color"]?.hex],
                    width: [edges[0].width, edges.at(-1).width],
                };
            });
            assert.ok(facts.size[1] > facts.size[0], JSON.stringify(facts));
            assert.notEqual(facts.color[0], facts.color[1]);
            assert.ok(facts.width[1] > facts.width[0], JSON.stringify(facts));
        },
        "the Louvain run (seed 1) finished, its record holds its settings, and the theme note exists": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.get("louvain");
                return {
                    status: run.status,
                    seed: run.record.seed,
                    params: typeof run.record.params,
                    note: s.notes.list().some((n) => n.text === "Theme: immune signaling"),
                };
            });
            assert.deepEqual(facts, { status: "succeeded", seed: 1, params: "object", note: true });
        },
    },

    pending: [],
    knownBugs: [],
};
