/**
 * W137 Find Root Causes of SHACL Violations: a data engineer loads a knowledge graph from a SPARQL
 * endpoint, joins the SHACL validation results onto the focus nodes, colors by severity, selects
 * the violations and reads from the selection's Summary which shapes and classes they fall on. The
 * walk shows the severity legend and reads the Summary. Reading a SHACL report directly and grouping
 * equivalent violations are pending.
 *
 * No triple store runs: fixtures/mock-sparql.mjs answers the endpoint from
 * fixtures/mock-sparql-classes.nt in the prepare (page.route), and the load is the call the server
 * form's Load makes. The base open is "Open a file" with a small studio file (the app opens network
 * data only into a project); the network load replaces it. The runner opens the app without the
 * source-steps experiment, so the results table is joined as the join screen joins it: onto the
 * nodes, focus_node to the node id.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W137.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { canvasTool } from "../steps.mjs";
import { readTriples, serveSparql } from "../fixtures/mock-sparql.mjs";
import { addFile, bind, fileOf, loadSparql, summaryRow } from "../fixtures/prepared-state.mjs";

const ENDPOINT = "https://sparql.example/query";
const QUERY = "CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }";
const TRIPLES = readTriples(readFileSync(fileOf("mock-sparql-classes.nt"), "utf8"));

export default {
    id: "W137",
    name: "Find Root Causes of SHACL Violations",
    data: "Stand-in SPARQL endpoint (fixtures/mock-sparql-classes.nt: 6 classes, 120 instances) and fixtures/shacl-violations.csv (45 results)",

    async prepare(p) {
        await serveSparql(p.page, { endpoint: ENDPOINT, triples: TRIPLES });
        await p.openFile("neighbors.csv");
        await loadSparql(p, { endpoint: ENDPOINT, query: QUERY, limit: 2000 });
        await addFile(p, "shacl-violations.csv", {
            join: { keys: [{ file: "focus_node", graph: "id" }], shape: "node-values" },
        });
        await bind(p, { channel: "node.color", column: "severity" });
        await p.session(async (s) => {
            await s.selection.apply({ where: "data.severity == 'Violation'" }, "replace", { cause: "user" });
            await s.layout.set("graphviz-dot", { options: { rankdir: "BT" } });
            await s.layout.settle();
        });
    },

    async walk(u) {
        await u.step("4. Show the legend of severities", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
        await u.step("6. Read violation counts per class and shape for the selection", async () => {
            await u.page.getByRole("tab", { name: "Values", exact: true }).click();
            await u.page.getByText("PersonShape").first().waitFor();
        });
    },

    checks: {
        "the legend lists Violation, Warning and Info": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const text = await region.innerText();
            for (const word of ["Violation", "Warning", "Info"]) assert.ok(text.includes(word), `${word} in ${text}`);
        },
        "the 45 results joined onto their focus nodes": async (g) => {
            const joined = await g.session(
                (s) => s.data.nodes().filter((n) => n.severity !== undefined && n.shape && n.path).length,
            );
            assert.equal(joined, 45);
        },
        "the selection is the 30 Violation focus nodes, on 2 shapes and 2 classes": async (g) => {
            const r = await g.session((s) => {
                const picked = s.selection.nodes.map((id) => s.data.node(id));
                const count = (key) => {
                    const out = {};
                    for (const n of picked) out[n[key]] = (out[n[key]] ?? 0) + 1;
                    return out;
                };
                return { size: picked.length, shapes: count("shape"), classes: count("class") };
            });
            assert.equal(r.size, 30);
            assert.deepEqual(r.shapes, { PersonShape: 18, CityShape: 12 });
            assert.deepEqual(r.classes, { Person: 18, City: 12 });
        },
        "the Summary counts the violations per shape and per class": async (g) => {
            const shape = await summaryRow(g, "shape");
            const kind = await summaryRow(g, "class");
            for (const part of ["PersonShape (18)", "CityShape (12)"])
                assert.ok(shape.includes(part), `${part} in ${shape}`);
            for (const part of ["Person (18)", "City (12)"]) assert.ok(kind.includes(part), `${part} in ${kind}`);
            assert.equal(await summaryRow(g, "Nodes"), "30");
        },
    },

    pending: [
        {
            step: 2,
            action: "Read the SHACL validation report and color focus nodes by violation",
            reason: "missing capability validation-report-overlay: no SHACL report reader",
        },
        {
            step: 8,
            action: "Group equivalent violations and cluster focus nodes by violation profile",
            reason: "missing capability computed-attributes: no per-group aggregation into a column",
        },
    ],
    knownBugs: [],
};
