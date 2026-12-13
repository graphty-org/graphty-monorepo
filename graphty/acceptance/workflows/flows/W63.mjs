/**
 * W63 Overlaying Genetic and Contact Networks: 30 cases with genetic links, named contacts and venue
 * links in one edge table (its layer column the edges' Kind), edges colored by layer, and Connected
 * components run over the genetic links only. An epidemiologist hides the genetic layer to read
 * contacts alone and selects the contacts that join different genetic clusters.
 *
 * Where the plan differs from the app: the plan Shift-clicks the four edges on the canvas. Where an
 * edge is drawn is not something a walk can read, so the walk picks each edge from the Find box's
 * results with Shift, which adds to the selection the same way.
 * The plant: genetic clusters c01-c08, c09-c15 and c16-c22; 8 contacts lie along genetic links, 3
 * within one cluster, and 4 (c02-c10, c05-c18, c12-c20, c07-c16) join two clusters.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W63.
 */
import assert from "node:assert/strict";

import { timeField } from "../prepare.mjs";
import { bindStyle, filterCard as addCard, loadTables, look, runAlgorithm } from "../prepare-data.mjs";
import { filterDone, filterStep, filterValues, newFilter, place, stepExcept, useFilter } from "../steps.mjs";

const UNSUPPORTED = [
    ["c02", "c10"],
    ["c05", "c18"],
    ["c12", "c20"],
    ["c07", "c16"],
];

export default {
    id: "W63",
    name: "Overlaying Genetic and Contact Networks",
    data: "fixtures/overlay-cases.csv (30 cases) and fixtures/overlay-edges.csv (genetic, contact and venue links)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "overlay-cases.csv",
            edges: "overlay-edges.csv",
            // declare-a-field-role: layer is the edges' Kind
            roles: {
                nodes: { key: "id" },
                edges: { source: { column: "source" }, target: { column: "target" }, kind: "layer" },
            },
            directed: false,
        });
        await timeField(p, "onset_date");
        await bindStyle(p, "edge.color", "layer");
        await bindStyle(p, "edge.width", "distance");
        // run-an-algorithm over the genetic links only: run while a card takes out the other links
        const card = await addCard(p, {
            name: "Genetic only",
            side: "edges",
            steps: [
                { op: "except", rule: { kind: "categories", attribute: "data.layer", values: ["contact", "venue"] } },
            ],
        });
        await runAlgorithm(p, "components", "Connected components");
        await p.session(async (s, id) => {
            await s.visibility.removeCondition(id);
        }, card);
        assert.deepEqual(
            await p.session((s) => [s.data.nodes({ scope: "graph" }).length, s.data.edges({ scope: "graph" }).length]),
            [33, 41],
        );
    },

    async walk(u) {
        await u.step("2. Hide the genetic layer to read contacts alone", async () => {
            await newFilter(u, "edges");
            await filterStep(u, "layer");
            await filterValues(u, "layer", ["genetic"]);
            await stepExcept(u, "edges", "layer");
            await filterDone(u);
            // the card counts the 20 genetic links it takes out; 21 links stay
            await u.page.getByRole("button", { name: /^Filter: .*\b21 of 41 edges/ }).waitFor();
        });
        await u.step(
            "3. Find named contacts with no genetic support: select contact edges between different genetic clusters",
            async () => {
                await place(u, "Data");
                await useFilter(u, null, false);
                await place(u, "Graph");
                const box = u.page.getByRole("combobox", { name: "Find" });
                for (const [a, b] of UNSUPPORTED) {
                    await box.click();
                    await u.key("Control+a");
                    await u.type(b);
                    await u.page
                        .getByRole("listbox", { name: "Find results" })
                        .getByRole("group", { name: "Edges" })
                        .getByRole("option", { name: new RegExp(String.raw`^${a} \S+ ${b}$`) })
                        .click({ modifiers: ["Shift"] });
                }
                await u.key("Escape");
            },
        );
    },

    checks: {
        "edges are colored by layer, one color per layer": async (g) => {
            const [edges, color] = await Promise.all([
                g.session((s) => s.data.edges({ scope: "graph" })),
                look(g, "edge", "edge.color"),
            ]);
            const per = {};
            for (const e of edges) {
                per[e.layer] ??= new Set();
                per[e.layer].add(color[e.id]);
            }
            assert.deepEqual(Object.keys(per).sort(), ["contact", "genetic", "venue"]);
            for (const [layer, colors] of Object.entries(per)) assert.equal(colors.size, 1, `${layer}: ${[...colors]}`);
            assert.equal(new Set(Object.values(per).map((c) => [...c][0])).size, 3);
        },
        "the selection is exactly the 4 contacts between different genetic clusters": async (g) => {
            const st = await g.session((s) => {
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "components").id);
                return s.selection.edges.map((id) => {
                    const e = s.data.edges({ scope: "graph" }).find((x) => x.id === id);
                    return [e.source, e.target, e.layer, result.node(e.source).group !== result.node(e.target).group];
                });
            });
            assert.deepEqual(
                st.map(([a, b]) => [a, b].sort().join("-")).sort(),
                UNSUPPORTED.map((pair) => pair.join("-")).sort(),
            );
            for (const [a, b, layer, apart] of st)
                assert.ok(layer === "contact" && apart, `${a}-${b} is a contact across clusters`);
            assert.match(
                await g.page
                    .getByRole("complementary", { name: "Inspector" })
                    .getByRole("group", { name: /^Edges/ })
                    .first()
                    .innerText(),
                /(^|\D)4$/,
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Build genetic links from FASTA, PHYLIP or a Newick tree inside the app",
            reason: "distance-threshold-network and tree-import-and-axes (no FASTA, PHYLIP or Newick reader)",
        },
        {
            step: 4,
            action: "Prune each node to its nearest genetic neighbor",
            reason: "nearest-neighbor-pruning (missing per-node strongest-link pruning)",
        },
        {
            step: 5,
            action: "Hide clusters below a minimum size",
            reason: "nearest-neighbor-pruning (no minimum component size filter)",
        },
        {
            step: 6,
            action: "Warn on topologies that signal a data error (starburst hub, long chain)",
            reason: "topology-warnings (no structure-based warning)",
        },
        {
            step: 7,
            action: "Switch to a linked map, epi curve or tree on the same selection",
            reason: "linked-views-selection (only canvas, Table and Timeline are linked); tree-import-and-axes",
        },
        {
            step: 8,
            action: "Group cases into polygons by an attribute",
            reason: "the hull shader is proven by add-a-shader; grouping by an attribute value with one hull per value is not offered (visual-encoding-nodes partial)",
        },
        { step: 9, action: "Write per-cluster node and edge files", reason: "export-by-cluster (missing)" },
    ],
    knownBugs: [],
};
