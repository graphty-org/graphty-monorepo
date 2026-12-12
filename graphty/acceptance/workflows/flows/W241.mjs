/**
 * W241 AP-MS Hit List to an Interactor Figure: bait-prey hits from a pull-down, merged with known
 * STRING interactions, styled so known and new edges differ and the baits stand out, laid out and
 * grouped. The walk shows the legend; everything before it is prepared.
 *
 * Against the plan: the merge of matching nodes needs no experiment here. The STRING table is
 * added as a separate source (session.data.import, mode merge), and its protein ids are the same
 * node ids as the hits' preys, so the nodes are shared as loaded; no merge step is left to make.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W241.
 */
import assert from "node:assert/strict";

import { hideRunLayers, legendNames } from "../prepare-analysis.mjs";
import {
    addSource,
    applyLayout,
    bindStyle,
    fixIssues,
    joinOntoNodes,
    legendShows,
    loadTables,
    look,
    runAlgorithm,
    styleLayer,
} from "../prepare-data.mjs";
import { legend } from "../steps.mjs";

const BAITS = new Set(["BAIT1", "BAIT2", "BAIT3"]);

/**
 * Every edge with its "source" column (AP-MS or STRING) and score; the record's own `source` is
 * the edge's first end, so the column is read by its path.
 * @param g the readers
 * @returns [{ id, from, score }]
 */
const edgeSources = (g) =>
    g.session((s) =>
        s.data
            .edges()
            .map((e) => ({ id: e.id, from: s.styles.valueAt({ edge: e.id }, "data.source"), score: e.score })),
    );

export default {
    id: "W241",
    name: "AP-MS Hit List to an Interactor Figure",
    data: "fixtures/apms-hits.csv, fixtures/string-ppi.csv and fixtures/apms-proteins.csv (27 proteins; 30 AP-MS and 12 STRING edges after the fixes)",

    async prepare(p) {
        await loadTables(p, {
            edges: "apms-hits.csv",
            roles: { edges: { rowsAre: "edges", source: "bait", target: "prey" } },
            directed: true,
            // the app guesses no ends for bait and prey (no bait is ever a prey), so "Open a file"
            // of the hits leaves them to be picked on the Data place; the protein table opens drawn
            open: "apms-proteins.csv",
        });
        // the repeated row merged; the blank prey offers no fix and its row is already left out
        await fixIssues(p, { "repeated-edge": "merge", "blank-id": "ignore" });
        await addSource(p, "string-ppi.csv", { rowsAre: "edges", source: "protein1", target: "protein2" });
        await joinOntoNodes(p, "apms-proteins.csv", "id", ["is_bait", "go_term"]);
        await bindStyle(p, "edge.color", { column: "source", values: { "AP-MS": "#2E7D32", STRING: "#9E9E9E" } });
        await bindStyle(p, "edge.width", "score");
        await styleLayer(p, {
            name: "Baits",
            target: "node",
            selector: { match: "expression", where: "is_bait == true" },
            set: { "node.color": "#D32F2F" },
        });
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        const louvain = await runAlgorithm(p, "louvain", "Louvain");
        // the run's group layers sit above the Baits layer and paint every node its group's color,
        // so the figure keeps the baits standing out with them switched off (the groups stay)
        await hideRunLayers(p, [louvain]);
        const size = await p.session((s) => [s.data.nodes().length, s.data.edges().length]);
        assert.deepEqual(size, [27, 42], "the prepared graph is 27 proteins and 42 edges");
    },

    async walk(u) {
        await u.step("13. Show the legend", () => legend(u));
    },

    checks: {
        "the Legend region lists edge color by source, edge width by score and the Baits layer": async (g) => {
            await legendShows(g, [
                ["edge.color", "source"],
                ["edge.width", "score"],
            ]);
            // a fixed color reads no field: its block is the Baits layer's, and the card names the layer
            const baits = await g.session((s) => {
                const layer = s.styles.list().find((l) => l.name === "Baits");
                return s.styles.legend().some((b) => b.channel === "node.color" && b.layerId === layer?.id);
            });
            assert.ok(baits, "graphty-element's legend has the Baits layer's node color block");
            await legendNames(g, ["Baits"]);
        },
        "the graph is 27 nodes and 42 edges": async (g) =>
            assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [27, 42]),
        "every AP-MS edge shares one color and every STRING edge another": async (g) => {
            const [colors, edges] = [await look(g, "edge", "edge.color"), await edgeSources(g)];
            const by = (from) => new Set(edges.filter((e) => e.from === from).map((e) => colors[e.id]));
            assert.deepEqual([...by("AP-MS")], ["#2E7D32"]);
            assert.deepEqual([...by("STRING")], ["#9E9E9E"]);
        },
        "edge width rises with score across AP-MS edges": async (g) => {
            const [widths, edges] = [await look(g, "edge", "edge.width"), await edgeSources(g)];
            const hits = edges.filter((e) => e.from === "AP-MS").sort((a, b) => a.score - b.score);
            for (let i = 1; i < hits.length; i++)
                assert.ok(widths[hits[i].id] >= widths[hits[i - 1].id], `${hits[i].id} has more score but is thinner`);
            assert.ok(widths[hits.at(-1).id] > widths[hits[0].id], "the width varies");
        },
        "the baits are drawn in the Baits color and no other node is": async (g) => {
            const colors = await look(g, "node", "node.color");
            for (const bait of BAITS) assert.equal(colors[bait], "#D32F2F", bait);
            for (const [id, c] of Object.entries(colors)) if (!BAITS.has(id)) assert.notEqual(c, "#D32F2F", id);
        },
        "the layout is ForceAtlas2 force with seed 1": async (g) => {
            const layout = await g.session(async (s) => {
                await s.layout.settle();
                return { id: s.layout.id, seed: s.layout.options?.seed };
            });
            assert.deepEqual(layout, { id: "force", seed: 1 });
        },
        "every node has a Louvain group and one group holds P01 to P04": async (g) => {
            const groups = await g.session((s) => {
                const run = s.runs.list().findLast((each) => each.algorithm === "louvain");
                const r = run && s.results.get(run.id);
                return Object.fromEntries(s.data.nodes().map((n) => [n.id, r?.node(n.id)?.group]));
            });
            assert.ok(
                Object.values(groups).every((v) => v !== undefined && v !== null),
                JSON.stringify(groups),
            );
            assert.equal(new Set(["P01", "P02", "P03", "P04"].map((id) => groups[id])).size, 1, JSON.stringify(groups));
        },
        "the saved project carries 27 nodes and the Baits layer": async (g) => {
            const saved = await g.session(async (s) => JSON.parse((await s.project.save({ format: 1 })).text));
            const text = JSON.stringify(saved);
            assert.ok(text.includes('"Baits"'), "the Baits layer is saved");
            assert.equal(await g.session((s) => s.data.nodes().length), 27);
        },
    },

    pending: [
        {
            step: 4,
            action: "Map UniProt accessions to STRING ids before merging",
            reason: "map-identifiers (pending: missing): Missing.",
        },
        {
            step: 10,
            action: "Outline each complex as a hull",
            reason: "element-only: capability community-detection: hulls around groups are not drawn by the app (no hull style control); verify against graphty-element group styles before enabling",
        },
        {
            step: 12,
            action: "Draw a pie on each node for membership in the top terms",
            reason: "draw-node-pie-charts (pending: experiment and open PR): Needs the file-styles experiment and open PR 10588 (a node chart replaces the node's shape), not on master.",
        },
        {
            step: 15,
            action: "Export SVG for the paper",
            reason: "export-a-vector-image (pending: element-only): graphty-element can write SVG and PDF; the app's Export offers PNG, JPEG and WebP only (graphty/src/workspace/export/choices.ts).",
        },
        {
            step: 17,
            action: "Read PSI-MITAB or BioGRID TAB exports directly",
            reason: "missing: capability biological-network-formats: no PSI-MITAB reader",
        },
    ],
    knownBugs: [],
};
