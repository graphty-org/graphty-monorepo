/**
 * W208 Retweet or Mention Map from a Post Collection (Gephi Method): a collection of reposts and
 * mentions among accounts whose ids are digits with leading zeros (007), loaded with the author as
 * the source and the reposted account as the target, kept to reposts, drawn with ForceAtlas2,
 * grouped with Louvain, sized by in-degree, colored by relation, one community renamed and noted,
 * labels off. All of it is prepared through graphty-element. The walk shows the legend, then, last,
 * the scale step: back to the start page, "Open a file" with a 50,000-node graph standing in for the
 * 100,000-account network, watching its loading card, then a wheel zoom.
 *
 * The scale step replaces the prepared graph, so what the checks hold the prepared graph to is read
 * at the end of the prepare, and the walk waits for the legend card to list every categorical entry
 * graphty-element's legend reports, and the renamed Louvain group, before it opens the large graph. The
 * large graph is design/ui/studio/tool/files/staff-50k.graphml, which git ignores: run
 * `python3 design/ui/studio/tool/files/big-50k.py` first to write it.
 *
 * Differences from the plan, found in the source: the base open is fixtures/actor-ties.csv, since
 * "Open a file" on reposts.csv draws no graph until its ends are picked; the roles are set by loading
 * reposts.csv with session.data.prepare and LoadDraft.load (author as source, reposted as target),
 * which reads a CSV file's endpoint cells as text, so 007 stays 007.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W208.
 */
import assert from "node:assert/strict";

import {
    applyLayout,
    bindStyle,
    fileText,
    largeGraph,
    legendEntries,
    nodesOffCanvas,
    runAlgorithm,
} from "../prepare-data.mjs";
import { hideRunLayers } from "../prepare-analysis.mjs";
import { legendLists, openLargeFromStart, toggleLegend, wheelZoomIn } from "../steps.mjs";

// the prepared graph's facts, read at the end of the prepare, before the walk opens the large graph
let prepared = null;

export default {
    id: "W208",
    name: "Retweet or Mention Map from a Post Collection (Gephi Method)",
    data: "fixtures/reposts.csv (14 rows: author, reposted, relation, date; ids with leading zeros); the scale step opens design/ui/studio/tool/files/staff-50k.graphml",

    async prepare(p) {
        largeGraph();
        // "Open a file" on reposts.csv opens it on the Data place for its ends to be picked (author and
        // reposted are not names the app reads as From and To), with no graph drawn and so no
        // Everything layer to wait on: another file is the base open, and the load below replaces it.
        await p.openFile("actor-ties.csv");
        // load-tables-with-column-roles: each row an edge from author to reposted, ids as text
        await p.session(async (s, posts) => {
            const file = new File([posts], "reposts.csv", { type: "text/csv" });
            const draft = await s.data.prepare({ config: { file }, name: file.name }, { guess: "values" });
            await draft.load({
                mapping: { tables: { rows: { rowsAre: "edges", source: "author", target: "reposted" } } },
                directed: true,
                mode: "replace",
            });
            await s.visibility.addCondition({
                name: "Reposts only",
                effect: "keep",
                rule: { kind: "categories", attribute: "data.relation", values: ["repost"] },
            });
        }, fileText("reposts.csv"));
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        const louvain = await runAlgorithm(p, "louvain", "Louvain", { resolution: 1 }, { seed: 1 });
        const degree = await runAlgorithm(p, "degree", "Degree", { direction: "in" });
        // Degree's own color layer sits above the Louvain folder and paints every node, so no
        // community would be drawn in its color or listed in the legend: the reader switches it off
        // and keeps in-degree on the size binding below
        await hideRunLayers(p, [degree]);
        await bindStyle(p, "node.size", { run: degree, field: "value" });
        await bindStyle(p, "edge.color", "relation");
        await p.session(async (s) => {
            const folder = s.styles.tree().find((row) => row.name === "Louvain" && row.kind === "folder");
            const first = folder?.children.find((row) => row.name === "Group 1");
            if (!first) throw new Error(`no Louvain Group 1 row: ${JSON.stringify(s.styles.tree())}`);
            await s.styles.renameRow(first.id, "Community 101");
            s.notes.add({ text: "Amplifies account 101", tags: ["community"], targets: [{ node: "101" }] });
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.label"));
            await s.styles.update(own.id, { set });
        });
        prepared = await p.session(
            (s, runs) => {
                const louvainResult = s.results.get(runs.louvain);
                const groups = {};
                for (const id of s.visibility.nodes) {
                    const key = louvainResult.node(id)?.group;
                    if (key === undefined) continue;
                    groups[key] ??= [];
                    groups[key].push(JSON.stringify(s.styles.explain({ node: id }).merged["node.color"]));
                }
                const degreeResult = s.results.get(runs.degree);
                return {
                    ids: s.data.nodes().map((n) => n.id),
                    top: degreeResult.ranking("value", 1)[0]?.id,
                    in101: degreeResult.node("101")?.value,
                    groupColors: Object.values(groups).map((colors) => [...new Set(colors)]),
                    named: s.styles
                        .tree()
                        .find((row) => row.name === "Louvain")
                        ?.children.some((row) => row.name === "Community 101"),
                    notes: s.notes.list().map((n) => [n.text, n.targets[0]?.node]),
                    labeled: s.data
                        .nodes()
                        .filter((n) => {
                            const label = s.styles.explain({ node: n.id }).merged["node.label"];
                            return label !== undefined && label !== null && label !== "";
                        })
                        .map((n) => n.id),
                };
            },
            { louvain, degree },
        );
        prepared.legend = await legendEntries(p);
        prepared.blocks = await p.session((s) =>
            s.styles.legend().map((b) => ({
                channel: b.channel,
                path: JSON.stringify(b.field?.path ?? null),
                layer: s.styles.get(b.layerId)?.name ?? null,
            })),
        );
    },

    async walk(u) {
        await u.step("22. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
            // the categorical entries (the relation colors) and the renamed Louvain group: a run's
            // groups are one layer each, so the group is a layer's block, not a categorical swatch
            await legendLists(u, [...new Set([...prepared.legend, "Community 101"])]);
        });
        await u.step("5. Load and draw a 100,000-account network", async () => {
            await openLargeFromStart(u, "staff-50k.graphml");
            await wheelZoomIn(u);
        });
    },

    checks: {
        "the legend the walk found listed has edge color by relation, size by in-degree and Community 101": () => {
            assert.ok(prepared.legend.includes("repost"), JSON.stringify(prepared.legend));
            assert.ok(
                prepared.blocks.some((b) => b.channel === "node.color" && b.layer === "Community 101"),
                JSON.stringify(prepared.blocks),
            );
            assert.ok(
                prepared.blocks.some((b) => b.channel === "edge.color" && b.path.includes("relation")),
                JSON.stringify(prepared.blocks),
            );
            assert.ok(
                prepared.blocks.some((b) => b.channel === "node.size" && b.path.includes("degree")),
                JSON.stringify(prepared.blocks),
            );
        },
        "account ids keep their leading zeros: 007, 008, 010 and 011": () => {
            for (const id of ["007", "008", "010", "011"])
                assert.ok(prepared.ids.includes(id), `${id} in ${JSON.stringify(prepared.ids)}`);
            assert.ok(!prepared.ids.includes("7") && !prepared.ids.includes(7), "no id lost its zeros");
        },
        "on reposts, account 101 has the highest in-degree, 4 (five reposts from four accounts)": () => {
            // graphty-element's Degree counts each group of parallel edges once, as every run reads
            // the graph (graphty-element/src/algorithms/DegreeAlgorithm.ts): 007's two reposts of 101
            // are one tie, so 101's reposters are 007, 008, 010 and 011; 102 and 201 have three each
            assert.equal(prepared.top, "101");
            assert.equal(prepared.in101, 4);
        },
        "each Louvain community is drawn in its own color": () => {
            const groups = prepared.groupColors;
            assert.ok(groups.length > 1);
            for (const colors of groups) assert.equal(colors.length, 1);
            assert.equal(new Set(groups.map((c) => c[0])).size, groups.length);
        },
        "a community layer is named Community 101 and the note is on 101": () =>
            assert.deepEqual(
                { named: prepared.named, notes: prepared.notes },
                { named: true, notes: [["Amplifies account 101", "101"]] },
            ),
        "no node carries a label": () => assert.deepEqual(prepared.labeled, []),
        "the large graph has 50,000 nodes and 100,000 edges": async (g) =>
            assert.deepEqual(
                await g.session((s) => [
                    s.data.nodes({ scope: "graph" }).length,
                    s.data.edges({ scope: "graph" }).length,
                ]),
                [50_000, 100_000],
            ),
        "the wheel zoom carried part of the large graph off the canvas": async (g) => {
            const { nodes, outside } = await nodesOffCanvas(g);
            assert.equal(nodes, 50_000);
            assert.ok(outside > 0, "every node is still inside the canvas");
        },
    },

    pending: [
        {
            step: 2,
            action: "Combine repeated reposts into one weighted edge",
            reason: "missing capability: no combining of repeated edges into one weighted edge",
        },
        {
            step: 17,
            action: "Compute a per-account repost count column",
            reason: "missing capability: no per-node count of an edge value",
        },
    ],
    knownBugs: [],
};
