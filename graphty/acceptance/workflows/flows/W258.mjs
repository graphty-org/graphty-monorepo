/**
 * W258 Hypothesis Ranking in an Internal Pharma Knowledge Graph: a typed knowledge graph
 * (fixtures/pharma-kg.graphml) where compound CPD-7 reaches Fibrosis by a 3-edge path whose middle
 * edge is text-mined and by a 4-edge curated path. The walk finds the least uncertain path, reads
 * the middle edge's evidence, removes text-mined edges and reruns the path, shows the legend and
 * marks the hypothesis reviewed.
 *
 * Against the plan: the plan clicks the middle edge on the canvas; a walk cannot know where an
 * edge is drawn, so it finds the edge with the Find box by a word of its evidence and picks it
 * among the edge matches, which opens the same inspector. The inspector's predicate, source and
 * evidence are read inside step 8, since step 16 then shows CPD-7 there.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W258.
 */
import assert from "node:assert/strict";

import { bindStyle, latestPath, legendShows, oneNoteOn } from "../prepare-data.mjs";
import {
    addNote,
    filterDone,
    filterStep,
    filterValues,
    findAndPick,
    findNode,
    legend,
    newFilter,
    pathBetween,
    rerunResult,
    stepExcept,
} from "../steps.mjs";

// the middle edge's evidence, as fixtures/pharma-kg.graphml holds it
const EVIDENCE = "GENE-1 up-regulates GENE-2 in fibroblasts (text-mined from an abstract).";
const CURATED = ["CPD-7", "GENE-3", "GENE-4", "GENE-5", "Fibrosis"];
// The file's edge key titled "source" (id e_source): an edge's `source` is its first end, so
// graphty-element keeps the key as the column `<title>#<key id>` (graphty-element
// src/data/graph-io-import.ts, attributeKey), and the app lists it by that name.
const ORIGIN = "source#e_source";
// the first run's route, as the inspector lists it: the 3-edge path through the text-mined edge
const FIRST_ROUTE = ["CPD-7 1", "GENE-1 2", "GENE-2 3", "Fibrosis 4"];

/**
 * For checks: the values of one channel the Everything layer gives, read on every node or edge of the
 * graph (the card's hidden ones too) where it is the topmost layer painting that channel: the
 * Shortest path runs' marks paint the nodes and edges on a path over the column bindings.
 * @param g the readers
 * @param kind "node" or "edge"
 * @param channel the style channel
 * @returns the distinct values, as JSON
 */
function bindingValues(g, kind, channel) {
    return g.session(
        (s, o) => {
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === o.kind);
            const values = [];
            const all = { scope: "graph" };
            for (const rec of o.kind === "node" ? s.data.nodes(all) : s.data.edges(all)) {
                const why = s.styles.explain({ [o.kind]: rec.id });
                const top = why.channels.find((c) => c.channel === o.channel)?.layerId;
                const value = JSON.stringify(why.merged[o.channel]);
                if (top === own.id && !values.includes(value)) values.push(value);
            }
            return values;
        },
        { kind, channel },
    );
}

export default {
    id: "W258",
    name: "Hypothesis Ranking in an Internal Pharma Knowledge Graph",
    data: "fixtures/pharma-kg.graphml (40 typed nodes, 70 directed edges: 50 curated, 20 text-mined, with uncertainty and evidence)",

    async prepare(p) {
        await p.openFile("pharma-kg.graphml");
        await bindStyle(p, "node.color", "type");
        await bindStyle(p, "edge.color", ORIGIN);
    },

    async walk(u) {
        await u.step("4. Find the path from CPD-7 to Fibrosis weighted by uncertainty", async () => {
            await pathBetween(u, "CPD-7", "Fibrosis", { follow: "Out", weight: "uncertainty" });
            // the inspector lists the route's nodes in order once it is drawn, Fibrosis last
            const order = u.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Nodes in order" })
                .getByRole("button");
            // by its accessible name: the row's name and number are two grid cells, so its text
            // content runs them together ("Fibrosis4") while the name reads "Fibrosis 4"
            await order.and(u.page.getByRole("button", { name: /^Fibrosis \d+$/ })).waitFor();
            // checked here, with text-mined edges in: the rerun in step 10 replaces this run's
            // answer, so the end state no longer holds it
            assert.deepEqual(
                (await order.allInnerTexts()).map((t) => t.replaceAll(/\s+/g, " ").trim()),
                FIRST_ROUTE,
                "with text-mined edges in, the weighted path was the 3-edge one",
            );
        });
        await u.step("8. Read the evidence of the middle edge", async () => {
            await findAndPick(u, "fibroblasts", "Edges");
            await u.page.getByRole("tab", { name: "Values", exact: true }).click();
            // read here: the later steps pick a node, and the inspector then shows that node instead
            const inspector = u.page.getByRole("complementary", { name: "Inspector" });
            for (const shown of ["regulates", "text-mined", EVIDENCE])
                await inspector.getByText(shown, { exact: true }).first().waitFor();
        });
        await u.step("10. Remove text-mined edges and see the connection change", async () => {
            // a card's first step shows no verb while it does the card's own (Keep on a card that
            // starts with all): the value is ticked first, then Start with all offers Except
            await newFilter(u, "edges");
            await filterStep(u, ORIGIN);
            await filterValues(u, ORIGIN, ["text-mined"]);
            await stepExcept(u, "edges", ORIGIN);
            await filterDone(u);
            await rerunResult(u, "Shortest path");
        });
        await u.step("15. Show the legend", () => legend(u));
        await u.step("16. Mark the reviewed hypothesis", async () => {
            await findNode(u, "CPD-7");
            await addNote(u, "reviewed: supported by curated path", ["reviewed"]);
        });
    },

    checks: {
        "after the rerun the path is the 4-edge curated one, weighted by uncertainty along the arrows": async (g) => {
            const path = await latestPath(g);
            assert.deepEqual(path.nodes, CURATED);
            assert.equal(path.stale, null);
            assert.match(String(path.params?.weight), /uncertainty$/, "the path is weighted by uncertainty");
        },
        "the card hides the 20 text-mined edges": async (g) => {
            const shown = await g.session(
                (s, column) => s.data.edges({ scope: "visible" }).map((e) => e[column]),
                ORIGIN,
            );
            assert.deepEqual(
                shown,
                Array.from({ length: 50 }, () => "curated"),
            );
        },
        "the Legend region lists the node type and edge source colors": (g) =>
            legendShows(g, [
                ["node.color", "type"],
                ["edge.color", ORIGIN],
            ]),
        "node color has 3 values and edge color 2": async (g) => {
            assert.equal((await bindingValues(g, "node", "node.color")).length, 3);
            assert.equal((await bindingValues(g, "edge", "edge.color")).length, 2);
        },
        "the note marks CPD-7 reviewed": async (g) => {
            await oneNoteOn(g, "CPD-7", ["reviewed"], "reviewed: supported by curated path");
        },
    },

    pending: [
        {
            step: 3,
            action: "Triangle pattern search",
            reason: "search-for-a-pattern (pending: missing): Only Every route exists.",
        },
        {
            step: 4,
            action: "Rank several paths by summed uncertainty (a ranked list)",
            reason: "partial: the path form finds one weighted path, not a ranked list",
        },
        {
            step: 12,
            action: "Compare connection with and without",
            reason: "compare-networks-side-by-side (pending: missing): Missing in the app and graphty-element.",
        },
    ],
    knownBugs: [],
};
