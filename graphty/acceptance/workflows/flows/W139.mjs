/**
 * W139 Query Wikidata and View the Result as a Graph: a researcher turns a saved SPARQL SELECT
 * result into a graph: items linked to items, labeled by name, sized by a number, the big items
 * kept, an Overview camera saved and the project ready for a colleague to reopen. The walk rests
 * the real pointer on an item to preview it. Opening a SELECT JSON result and sharing a link are
 * pending.
 *
 * Differences from the plan, each because of the app as built:
 *  - the file is one table of links: an item's label and size are columns of its rows, not of a
 *    node. A user gets them onto the items with the join screen (the same file joined onto the
 *    nodes by item, first row per item), so the test joins it that way before binding them;
 *  - the plan's deliverable reopens the saved project in a fresh page; a test has one base open,
 *    so the checks read the saved project's text for what the reopened project would hold;
 *  - the walk cannot read the element, so the item's place on the screen is read at the end of the
 *    prepare; a listener for graphty-node-hover is installed there and a check reads what it heard.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W139.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { addFile, bind, fileOf, listenForHovers, screenPoint } from "../fixtures/prepared-state.mjs";

const ITEM = "Q15";
/** Where ITEM is drawn on the page, read at the end of the prepare. */
let itemAt = null;

export default {
    id: "W139",
    name: "Query Wikidata and View the Result as a Graph",
    data: "fixtures/wikidata-select.csv (120 rows over 85 items, directed item > linkTo)",

    async prepare(p) {
        await p.openFile("wikidata-select.csv");
        await p.session(
            async (s, text) => {
                const file = new File([text], "wikidata-select.csv", { type: "text/csv" });
                await s.data.import(
                    { config: { file }, name: "wikidata-select.csv" },
                    {
                        mode: "replace",
                        directed: true,
                        mapping: { rowsAre: "edges", source: "item", target: "linkTo" },
                    },
                );
            },
            readFileSync(fileOf("wikidata-select.csv"), "utf8"),
        );
        await addFile(p, "wikidata-select.csv", {
            join: {
                keys: [{ file: "item", graph: "id" }],
                shape: "node-values",
                columns: ["itemLabel", "size", "rgb"],
                repeated: "first",
            },
        });
        await bind(p, { channel: "node.label", column: "itemLabel" });
        await bind(p, { channel: "node.size", column: "size" });
        await bind(p, { channel: "edge.label", column: "edgeLabel" });
        await p.session(async (s) => {
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
            await s.visibility.addCondition({
                effect: "keep",
                name: "Big items",
                rule: { kind: "range", attribute: "data.size", min: 10 },
            });
        });
        await bind(p, { channel: "node.tooltip", column: "itemLabel" });
        await p.session((s) => s.views.save([{ name: "Overview" }]));
        await listenForHovers(p);
        itemAt = await screenPoint(p, ITEM);
    },

    async walk(u) {
        await u.step("8. Rest the pointer on a node to preview it", async () => {
            await u.page.mouse.move(itemAt.x - 4, itemAt.y - 4);
            await u.page.mouse.move(itemAt.x, itemAt.y);
        });
    },

    checks: {
        "resting on the item heard its hover, with its label as the tooltip": async (g) => {
            const { heard, hovered } = await g.session((s) => ({
                heard: globalThis.heardHovers ?? [],
                hovered: s.selection.hovered,
            }));
            assert.ok(
                heard.some((h) => h.node === ITEM && h.tooltip === "Item 15"),
                JSON.stringify(heard),
            );
            assert.equal(String(hovered), ITEM);
        },
        "the result is 85 items and 120 links": async (g) =>
            // the whole result, not only what the Big items card keeps
            assert.deepEqual(
                await g.session((s) => [
                    s.data.nodes({ scope: "graph" }).length,
                    s.data.edges({ scope: "graph" }).length,
                ]),
                [85, 120],
            ),
        "node labels are the items' labels and edge labels the links' labels": async (g) => {
            const wrong = await g.session((s) => [
                ...s.data
                    .nodes()
                    .filter((n) => s.styles.explain({ node: n.id }).merged["node.label"] !== n.itemLabel)
                    .map((n) => n.id),
                ...s.data
                    .edges()
                    .filter((e) => s.styles.explain({ edge: e.id }).merged["edge.label"] !== e.edgeLabel)
                    .map((e) => e.id),
            ]);
            assert.deepEqual(wrong, []);
        },
        "the saved project holds the layers, the Big items card and the Overview camera": async (g) => {
            const r = await g.session(async (s) => ({
                text: (await s.project.save({ format: 1 })).text,
                cards: s.visibility.conditions.map((c) => c.name),
                overview: s.views.has("Overview"),
            }));
            assert.ok(r.cards.includes("Big items"));
            assert.ok(r.overview);
            for (const word of ['"Big items"', '"Overview"', "data.itemLabel", "data.edgeLabel", "data.size"])
                assert.ok(r.text.includes(word), `the saved project holds ${word}`);
        },
    },

    pending: [
        {
            step: 2,
            action: "Open a saved SELECT JSON result",
            reason: "missing capability query-result-import: saved SPARQL JSON results cannot be opened",
        },
        {
            step: 11,
            action: "Share the view as a link",
            reason: "missing capability deep-links: the app reads no link that opens a view",
        },
    ],
    knownBugs: [],
};
