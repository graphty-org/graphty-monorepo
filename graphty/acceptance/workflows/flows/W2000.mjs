/**
 * W2000 Bacterial Gene-Level Pangenome Graph by Genome Count and Lineage: a Panaroo-shaped GML
 * pangenome (60 gene families with their genome count as size, 90 links, 4 cut edges) colored by
 * genome count; the rare families (in 1 to 3 genomes) are selected and kept, annotations joined on,
 * cut edges hidden and the remaining islands grouped. The walk reads the genome-count histogram on a
 * filter card's condition and closes it without adding a filter. Joining the isolate lineage table
 * through each family's genome list is pending.
 *
 * Differences from the plan, from the source: the annotation table is joined on the families' name
 * (the join's graph key is the name column, not the id); GML writes is_cut_edge as 1 or 0, so 'No
 * cut edges' takes out the links whose is_cut_edge is 1; the histogram's range is read from the
 * condition's "from" and "to" boxes, which start empty and show the column's ends as their
 * placeholders; the import counts are read before the join (whose own report replaces them).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W2000.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { applyLayout, bindStyle, fixturePath } from "../prepare-data.mjs";
import { runFor, selectNodes } from "../prepare-analysis.mjs";
import { filterStep, newFilter } from "../steps.mjs";

/** The GML load's counts, read in the prepare. */
const seen = { counts: null };

export default {
    id: "W2000",
    name: "Bacterial Gene-Level Pangenome Graph by Genome Count and Lineage",
    data: "fixtures/w2000-panaroo.gml (60 families, 90 links, 4 cut edges) and w2000-annotations.csv",

    async prepare(p) {
        await p.openFile("w2000-panaroo.gml");
        seen.counts = await p.session((s) => ({ ...s.data.lastImport().counts }));
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await bindStyle(p, "node.color", "size");
        await bindStyle(p, "edge.width", "size");
        await selectNodes(
            p,
            await p.session((s) =>
                s.data
                    .nodes()
                    .filter((n) => n.size >= 1 && n.size <= 3)
                    .map((n) => n.id),
            ),
        );
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Accessory 1-3",
                rule: { kind: "member", of: "selection" },
            }),
        );
        await p.session(
            async (s, f) => {
                const draft = await s.data.prepare(
                    { config: { file: new File([f.text], f.name) }, name: f.name },
                    { onto: "graph", guess: "values" },
                );
                await draft.load({ join: { keys: [{ file: "name", graph: "name" }], columns: ["annotation"] } });
            },
            { name: "w2000-annotations.csv", text: readFileSync(fixturePath("w2000-annotations.csv"), "utf8") },
        );
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "exclude",
                name: "No cut edges",
                rule: { kind: "range", attribute: "data.is_cut_edge", min: 1 },
            }),
        );
        await runFor(p, "components", "Connected components");
    },

    async walk(u) {
        await u.step("1. Read the genome-count histogram", async () => {
            await newFilter(u, "nodes", "All");
            await filterStep(u, "size");
            const box = (end) => u.page.getByRole("textbox", { name: `size ${end}, number`, exact: true }).last();
            await box("from").waitFor();
            // an untouched box is empty and shows the column's end as its placeholder
            const read = async (end) =>
                Number((await box(end).inputValue()) || ((await box(end).getAttribute("placeholder")) ?? ""));
            // the condition's range spans genome counts 1 to 20, or the step fails
            const range = [await read("from"), await read("to")];
            if (range[0] !== 1 || range[1] !== 20) throw new Error(`the size condition spans ${range}, not 1 to 20`);
            // focus sits in the condition's "from" box after the pick, where Escape only leaves the box
            // for its card (SelectionEditor, spec 3.4); Cancel closes the editor without adding the card
            const editor = u.page.getByRole("dialog", { name: /^Filters/ });
            await u.click(editor.getByRole("button", { name: "Cancel", exact: true }));
            await editor.waitFor({ state: "hidden" });
        });
    },

    checks: {
        "no filter was added": async (g) =>
            assert.deepEqual(await g.session((s) => s.visibility.conditions.map((c) => c.name)), [
                "Accessory 1-3",
                "No cut edges",
            ]),
        "the GML load read 60 families and 90 links": async () =>
            assert.deepEqual([seen.counts.nodes, seen.counts.edges], [60, 90]),
        "the visible families are those in 1 to 3 genomes, and no cut edge shows": async (g) => {
            const { sizes, cut, total } = await g.session((s) => ({
                sizes: s.data.nodes({ scope: "visible" }).map((n) => n.size),
                total: s.data.nodes({ scope: "graph" }).filter((n) => n.size <= 3).length,
                cut: s.data.edges({ scope: "visible" }).filter((e) => Number(e.is_cut_edge) === 1).length,
            }));
            assert.ok(sizes.length > 0 && sizes.every((n) => n >= 1 && n <= 3), JSON.stringify(sizes));
            assert.equal(sizes.length, total);
            assert.equal(cut, 0);
        },
        "Connected components groups every visible family into an island, each carrying its annotation": async (g) => {
            const rows = await g.session((s) => {
                const r = s.results.get(s.runs.list().find((x) => x.algorithm === "components").id);
                return s.data
                    .nodes({ scope: "visible" })
                    .map((n) => [String(n.name), typeof r.node(n.id)?.group, n.annotation]);
            });
            for (const [name, group, annotation] of rows) {
                assert.equal(group, "number", name);
                assert.equal(annotation, `protein ${Number(name.slice(3))}`, name);
            }
        },
    },

    pending: [
        {
            step: 2,
            action: "Join the isolate table (lineage) through each node's genome list",
            reason: "sample-membership-sets (missing): no list attribute type or join through a list",
        },
    ],
    knownBugs: [],
};
