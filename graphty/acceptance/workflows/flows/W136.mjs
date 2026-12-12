/**
 * W136 Maintain a SKOS Taxonomy: a taxonomist loads concepts and their broader / related links,
 * finds the cycle, the orphans and the cluster apart from the tree, draws the two link kinds
 * differently and reads how many concepts have a German label from the Summary of every concept
 * selected. Opening and exporting SKOS RDF and the version diff are pending.
 *
 * The plan opens a project fixture made from the two tables; the test loads the same tables
 * through the element after opening the relations file (load-tables-with-column-roles' own call),
 * with unmatched ends left out. The Isolated filter card is left out of the prepare, as the plan
 * says, so the Summary counts all 500.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W136.
 */
import assert from "node:assert/strict";

import { bind, loadTables, oneLookPerValue, run, selectionStat, summaryRow } from "../fixtures/prepared-state.mjs";

/** The run ids the prepare made: the plain components run, then the one in both directions. */
const runs = {};

export default {
    id: "W136",
    name: "Maintain a SKOS Taxonomy",
    data: "fixtures/skos-concepts.csv (500 concepts) and fixtures/skos-relations.csv (560 rows)",

    async prepare(p) {
        await p.openFile("skos-relations.csv");
        await loadTables(
            p,
            "skos-concepts.csv",
            "skos-relations.csv",
            { key: "id", source: "from", target: "to" },
            {
                directed: true,
                unmatched: "leave-out",
            },
        );
        await p.session(async (s) => {
            await s.layout.set("graphviz-dot", { options: { rankdir: "BT" } });
            await s.layout.settle();
        });
        runs.plain = await run(p, "components", "Connected components");
        // Connected > Both directions: strong components on the directed broader links
        runs.strong = await run(p, "components", "Connected components", { strength: "strong" });
        await bind(p, { channel: "edge.style", column: "kind" });
        await p.session(async (s) => {
            await s.selection.apply({ nodes: ["C-0100"] }, "replace", { cause: "user" });
            // select-nodes-on-the-canvas: every concept
            await s.selection.apply({ nodes: s.data.nodes().map((n) => n.id) }, "replace", { cause: "user" });
        });
    },

    async walk(u) {
        await u.step("8. Read how many concepts have a German label", async () => {
            await u.page.getByRole("tab", { name: "Values", exact: true }).click();
            await u.page
                .getByText(/of 500 have a value/)
                .first()
                .waitFor();
        });
    },

    checks: {
        "the Summary says 463 of the 500 concepts have a German label": async (g) => {
            const { stat, nodes } = await selectionStat(g, "prefLabel_de");
            assert.equal(nodes, 500);
            assert.equal(stat.count, 463, JSON.stringify(stat));
            assert.equal(await summaryRow(g, "prefLabel_de"), "463 of 500 have a value");
        },
        "the unknown end C-9999 is left out: one row naming one unknown concept": async (g) => {
            // a left-out end makes no node, so data.issues() has no unknown-end for it (that code is
            // for ends the load made); the load's source entry counts what it left out
            // (graphty-element docs/guide/data-sources.md, leftOut)
            const { leftOut, node } = await g.session((s) => ({
                leftOut: s.data
                    .sources()
                    .filter((source) => source.leftOut !== undefined)
                    .map((source) => [source.leftOut.rows, source.leftOut.values]),
                node: s.data.node("C-9999"),
            }));
            assert.equal(node, undefined, "C-9999 is not a concept");
            assert.deepEqual(leftOut, [[1, 1]], "one load left out one row naming one unknown concept");
        },
        "plain components: the tree and the 12-concept cluster, and the orphans alone": async (g) => {
            const sizes = await g.session((s, id) => {
                const result = s.results.get(id);
                const size = {};
                for (const n of s.data.nodes())
                    size[result.node(n.id).group] = (size[result.node(n.id).group] ?? 0) + 1;
                return Object.values(size).sort((a, b) => b - a);
            }, runs.plain);
            assert.deepEqual(sizes, [486, 12, 1, 1]);
        },
        "both directions: the only group larger than one is the cycle C-0100, C-0101": async (g) => {
            const groups = await g.session((s, id) => {
                const result = s.results.get(id);
                const members = {};
                for (const n of s.data.nodes()) {
                    const group = result.node(n.id).group;
                    members[group] = [...(members[group] ?? []), String(n.id)];
                }
                return Object.values(members).filter((m) => m.length > 1);
            }, runs.strong);
            assert.deepEqual(
                groups.map((m) => m.sort()),
                [["C-0100", "C-0101"]],
            );
        },
        "exactly C-0498 and C-0499 have no link": async (g) => {
            const alone = await g.session((s) => {
                const linked = new Set(s.data.edges().flatMap((e) => [String(e.source), String(e.target)]));
                return s.data
                    .nodes()
                    .map((n) => String(n.id))
                    .filter((id) => !linked.has(id));
            });
            assert.deepEqual(alone.sort(), ["C-0498", "C-0499"]);
        },
        "broader and related links are drawn with different patterns": (g) =>
            oneLookPerValue(g, { kind: "edge", column: "kind", channel: "edge.style" }, 2),
        "the graph lists all 500 concepts": async (g) =>
            assert.equal(await g.session((s) => s.data.nodes().length), 500),
    },

    pending: [
        {
            step: 2,
            action: "Open a SKOS file in Turtle or RDF/XML",
            reason: "missing capability rdf-import: RDF files cannot be opened",
        },
        {
            step: 11,
            action: "Show added, removed and moved concepts since the last version",
            reason: "shared step diff-two-graph-versions is pending (element only): graphty-element has a compare join the app never reaches",
        },
        { step: 13, action: "Export as SKOS RDF", reason: "missing capability rdf-export: no RDF writer" },
    ],
    knownBugs: [],
};
