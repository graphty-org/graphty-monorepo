/**
 * W1156 Bacterial Assembly Graph Check for Closed Replicons, Plasmids and Repeats: 14 assembly
 * segments and 17 links (a 5-segment circular chromosome with 2 repeat segments and 2 dead ends
 * hanging off it, a 3-segment plasmid, and a 2-segment pair linked twice) in 3 components; sized by
 * length, colored by depth, the repeats selected. The walk opens a filter card's depth condition to
 * read the depth histogram and closes it without adding a filter. GFA reading, the circular flag
 * with oriented segment ends and headless batch rendering are pending.
 *
 * Difference from the plan, from the source: the tables are loaded through graphty-element after
 * "Open a file" (load-tables-with-column-roles' own call), not from a saved project; the histogram's
 * range is read from the condition's "from" and "to" boxes, which start empty and show the column's
 * ends as their placeholders.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W1156.
 */
import assert from "node:assert/strict";

import { applyLayout, bindStyle, csvRows, loadTables } from "../prepare-data.mjs";
import { runFor, selectNodes } from "../prepare-analysis.mjs";
import { filterStep, newFilter } from "../steps.mjs";

const SEGMENTS = csvRows("w1156-segments.csv");

export default {
    id: "W1156",
    name: "Bacterial Assembly Graph Check for Closed Replicons, Plasmids and Repeats",
    data: "fixtures/w1156-segments.csv (14 segments) and w1156-links.csv (17 links)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w1156-segments.csv",
            edges: "w1156-links.csv",
            roles: { nodes: { key: "id" }, edges: { source: "a", target: "b" } },
            directed: false,
        });
        await applyLayout(p, "force", { options: { seed: 1 } });
        await runFor(p, "components", "Connected components");
        await p.session(async (s) => {
            const card = await s.visibility.addCondition({
                effect: "keep",
                name: "Dead ends",
                rule: { kind: "degree", min: 1, max: 1 },
            });
            await s.visibility.updateCondition(card.id, { on: false });
        });
        await bindStyle(p, "node.size", "length");
        await bindStyle(p, "node.color", "depth");
        await selectNodes(p, ["s09", "s10"]);
    },

    async walk(u) {
        await u.step("3. Read the depth histogram", async () => {
            await newFilter(u, "nodes", "All");
            await filterStep(u, "depth");
            const box = (end) => u.page.getByRole("textbox", { name: `depth ${end}, number`, exact: true }).last();
            await box("from").waitFor();
            // an untouched box is empty and shows the column's end as its placeholder
            const read = async (end) => {
                const text = (await box(end).inputValue()) || ((await box(end).getAttribute("placeholder")) ?? "");
                return Number(text.replaceAll(",", ""));
            };
            const depths = SEGMENTS.map((r) => r.depth);
            const range = [await read("from"), await read("to")];
            if (range[0] !== Math.min(...depths) || range[1] !== Math.max(...depths))
                throw new Error(
                    `the depth condition spans ${range}, not the segments' ${Math.min(...depths)} to ${Math.max(...depths)}`,
                );
            // focus sits in the condition's "from" box after the pick, where Escape only leaves the box
            // for its card (SelectionEditor, spec 3.4); Cancel closes the editor without adding the card
            const editor = u.page.getByRole("dialog", { name: /^Filters/ });
            await u.click(editor.getByRole("button", { name: "Cancel", exact: true }));
            await editor.waitFor({ state: "hidden" });
        });
    },

    checks: {
        "no filter was added: the only card is 'Dead ends'": async (g) =>
            assert.deepEqual(await g.session((s) => s.visibility.conditions.map((c) => c.name)), ["Dead ends"]),
        "14 nodes, 17 edges and 3 components": async (g) => {
            const st = await g.session((s) => {
                const all = s.data.statistics({ scope: "all" });
                return [all.nodeCount, all.edgeCount, all.components.count];
            });
            assert.deepEqual(st, [14, 17, 3]);
        },
        "Connected components gives 3 groups of 9, 3 and 2 segments": async (g) => {
            const sizes = await g.session((s) => {
                const r = s.results.get(s.runs.list().find((x) => x.algorithm === "components").id);
                const size = {};
                for (const n of s.data.nodes()) size[r.node(n.id).group] = (size[r.node(n.id).group] ?? 0) + 1;
                return Object.values(size).sort((a, b) => b - a);
            });
            assert.deepEqual(sizes, [9, 3, 2]);
        },
        // before the Dead ends check: turning a filter on drops the nodes it hides from the selection
        "the selected repeats carry their depth": async (g) => {
            const sel = await g.session((s) => s.selection.nodes.map((id) => [String(id), s.data.node(id).depth]));
            assert.deepEqual(
                sel.sort(),
                SEGMENTS.filter((r) => r.id === "s09" || r.id === "s10").map((r) => [r.id, r.depth]),
            );
        },
        "turning 'Dead ends' on shows exactly the 2 dead ends": async (g) => {
            const shown = await g.session(async (s) => {
                const card = s.visibility.conditions.find((c) => c.name === "Dead ends");
                await s.visibility.updateCondition(card.id, { on: true });
                const ids = s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort();
                await s.visibility.updateCondition(card.id, { on: false });
                return ids;
            });
            assert.deepEqual(shown, ["s11", "s12"]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Open the GFA assembly graph (segments, oriented links, paths)",
            reason: "gfa-sequence-graph-import (pending: missing; shared step open-an-unsupported-format): no GFA or FASTG reader; segments and links written as two CSVs load instead",
        },
        {
            step: 2,
            action: "Mark each component as a closed circle or not, and link ends to segment ends",
            reason: "bidirected-edge-model (missing): no bidirected edge model and no circular flag",
        },
        {
            step: 4,
            action: "Render images in batch without a browser",
            reason: "headless-image-rendering (missing): no headless rendering",
        },
    ],
    knownBugs: [],
};
