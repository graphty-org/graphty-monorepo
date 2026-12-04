/**
 * W138 Explore Around a Resource While Writing a Query: a query author loads a resource and a few
 * of its neighbors from a SPARQL endpoint, expands one predicate, labels edges by predicate, colors
 * by type and keeps the resource's 2-hop neighborhood. The walk shows the type legend, then rests
 * the real pointer on a neighbor to preview its label.
 *
 * No triple store runs: fixtures/mock-sparql.mjs answers the endpoint from
 * fixtures/mock-sparql-resource.nt in the prepare (page.route); the start query returns ex:Ada and
 * 10 of the people it knows, and the expansion returns what the endpoint holds around ex:Ada along
 * ex:wrote. The load is the call the server form's Load makes, with "Expand on double-click"
 * ticked. The base open is "Open a file" with a small studio file (the app opens network data only
 * into a project); the network load replaces it.
 *
 * The expansion along ex:wrote adds nothing: graph-io's SPARQL expand asks the endpoint for the
 * first 20 triples around ex:Ada of every predicate and only then keeps the ex:wrote ones
 * (graph-io/src/sources/sparql/index.ts, expand), and the first 20 by subject, predicate and object
 * are ex:influenced and ex:knows. That is issue #11095; the
 * check on the 15 works keeps asserting what the expand should add. With no ex:wrote neighbor drawn,
 * the walk rests the pointer on ex:P01, a neighbor ex:Ada knows, which the start query drew with
 * its label. The walk cannot read the element, so the
 * neighbor's place on the screen is read at the end of the prepare; a listener for
 * graphty-node-hover is installed there and a check reads what it heard.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W138.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { canvasTool } from "../steps.mjs";
import { readTriples, serveSparql } from "../fixtures/mock-sparql.mjs";
import { bind, fileOf, listenForHovers, loadSparql, screenPoint } from "../fixtures/prepared-state.mjs";

const EX = "http://example.org/";
const ENDPOINT = "https://sparql.example/query";
const QUERY = `CONSTRUCT { <${EX}Ada> ?p ?o . ?o ?q ?v } WHERE { <${EX}Ada> ?p ?o . ?o ?q ?v }`;
const TRIPLES = readTriples(readFileSync(fileOf("mock-sparql-resource.nt"), "utf8"));
/** The start query's answer: ex:Ada's own values and 10 people it knows, with theirs. */
const KNOWN = new Set(Array.from({ length: 10 }, (_, i) => `<${EX}P${String(i + 1).padStart(2, "0")}>`));
const start = (t) =>
    (t.s === `<${EX}Ada>` &&
        (t.o.startsWith('"') || t.p === "<http://www.w3.org/1999/02/22-rdf-syntax-ns#type>" || KNOWN.has(t.o))) ||
    KNOWN.has(t.s);
const NEIGHBOR = `${EX}P01`;
/** Where NEIGHBOR is drawn on the page, and the node count, read in the prepare. */
let neighborAt = null;
const counts = {};

export default {
    id: "W138",
    name: "Explore Around a Resource While Writing a Query",
    data: "Stand-in SPARQL endpoint (fixtures/mock-sparql-resource.nt): ex:Ada and 60 neighbors over 4 predicates",

    async prepare(p) {
        await serveSparql(p.page, { endpoint: ENDPOINT, triples: TRIPLES, queries: { [QUERY]: start } });
        await p.openFile("neighbors.csv");
        await loadSparql(p, {
            endpoint: ENDPOINT,
            query: QUERY,
            limit: 100,
            expand: { depth: 1, direction: "both", limit: 20 },
        });
        counts.before = await p.session((s) => s.data.nodes().length);
        await p.session(async (s, ex) => {
            await s.selection.apply({ nodes: [`${ex}Ada`] }, "replace", { cause: "user" });
            await s.data.expand([`${ex}Ada`], { depth: 1, relationshipTypes: [`${ex}wrote`], limit: 20 });
        }, EX);
        counts.after = await p.session((s) => s.data.nodes().length);
        await bind(p, { channel: "node.tooltip", column: "label" });
        // The plan colors nodes by "type", but graph-io's SPARQL source reads rdf:type as an edge to
        // the class node, so no node carries a type column (graph-io/src/sources/sparql/ntriples.ts,
        // graphTriples) and proposeEncoding throws. Bug #11395; bind
        // node.color to "type" here again once the source gives resources their type.
        await bind(p, { channel: "edge.label", column: "predicate" });
        await p.session(
            (s, ex) =>
                s.visibility.addCondition({
                    effect: "keep",
                    name: "Around Ada",
                    rule: { kind: "neighborhood", seeds: [`${ex}Ada`], depth: 2 },
                }),
            EX,
        );
        await listenForHovers(p);
        neighborAt = await screenPoint(p, NEIGHBOR);
    },

    async walk(u) {
        // the legend first: clicking it moves the pointer, which would end the hover step 6 rests
        await u.step("8. Show the legend of types", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
        await u.step("6. Rest the pointer on a neighbor to preview its label", async () => {
            await u.page.mouse.move(neighborAt.x - 4, neighborAt.y - 4);
            await u.page.mouse.move(neighborAt.x, neighborAt.y);
        });
    },

    checks: {
        "resting on the neighbor heard its hover, with its label as the tooltip": async (g) => {
            const { heard, label } = await g.session(
                (s, id) => ({ heard: globalThis.heardHovers ?? [], label: s.data.node(id)?.label }),
                NEIGHBOR,
            );
            assert.ok(
                heard.some((h) => h.node === NEIGHBOR && h.tooltip === String(label)),
                `${label}: ${JSON.stringify(heard)}`,
            );
        },
        "the element holds the rested-on neighbor as hovered": async (g) =>
            assert.equal(String(await g.session((s) => s.selection.hovered)), NEIGHBOR),
        "the legend lists the neighbors' types": async (g) => {
            const text = await g.page.getByRole("region", { name: "Legend" }).innerText();
            for (const type of ["Person", "Work"]) assert.ok(text.includes(type), `${type} in ${text}`);
        },
        "ex:Ada's record carries its literal labels": async (g) => {
            const record = await g.session((s, ex) => s.data.node(`${ex}Ada`), EX);
            assert.match(JSON.stringify(record), /Ada Lovelace/);
        },
        "edge labels are the predicates": async (g) => {
            const wrong = await g.session((s) =>
                s.data
                    .edges()
                    .filter(
                        (e) => String(s.styles.explain({ edge: e.id }).merged["edge.label"]) !== String(e.predicate),
                    )
                    .map((e) => e.id),
            );
            assert.deepEqual(wrong, []);
        },
        "the filter shows ex:Ada's 2-hop neighborhood": async (g) => {
            const r = await g.session((s) => ({
                shown: s.visibility.summary.visibleNodes,
                all: s.data.nodes().length,
            }));
            assert.equal(r.shown, r.all, "everything loaded is within 2 hops of ex:Ada");
        },
        // The node menu's Expand... reads "Expand... (+N on the server)" from this count
        // (graphty/src/workspace/server/commands.ts, node.expand); the plan's N is 35 (60 less the 25 drawn).
        "ex:Ada's Expand... names its 35 neighbors still on the server": async (g) =>
            assert.equal(await g.session((s, ex) => s.data.nodeSource(`${ex}Ada`)?.hiddenNeighbors, EX), 35),
        "the expand added the 15 works along ex:wrote, every new edge an ex:wrote": async (g) => {
            const wrote = await g.session(
                (s, predicate) =>
                    s.data
                        .edges()
                        .filter((e) => String(e.predicate ?? "") === predicate)
                        .map((e) => String(e.target)),
                `${EX}wrote`,
            );
            assert.equal(counts.after - counts.before, 15);
            assert.equal(wrote.length, 15);
        },
    },

    pending: [],
    knownBugs: [
        {
            check: "the expand added the 15 works along ex:wrote, every new edge an ex:wrote",
            bug: 11095,
        },
        { check: "the legend lists the neighbors' types", bug: 11395 },
        {
            check: "ex:Ada's Expand... names its 35 neighbors still on the server",
            bug: 11541,
        },
    ],
};
