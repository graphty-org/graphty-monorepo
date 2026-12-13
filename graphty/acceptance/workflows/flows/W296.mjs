/**
 * W296 Identifier List to Network via a Public Database: a biologist pastes gene identifiers, gets the
 * interaction network among them from a public interaction database (STRING-like), expands one gene,
 * and joins their own measurements onto the genes. The walk previews a query with Test before
 * loading. A per-identifier found and not-found list is pending.
 *
 * No database runs: page.route() in the prepare answers https://interactions.example.org, a
 * STRING-like REST API, through graphty-element's generic "rest" source with a mapping in STRING's
 * shape (graph-io/src/sources/rest/examples/string.ts). For the list GAL1 GAL4 GAL80 NOTAGENE it
 * answers 3 interactions among the found genes and one interactor each for GAL4 (GAL3) and GAL80
 * (GAL2): 5 genes and 5 edges, and NOTAGENE nowhere; expanding GAL4 answers 2 more partners. The
 * walk pastes the list into the mapping it types (the form has no field for a mapping's own params).
 * The base open is "Open a file" with a small studio file (the app opens network data only into a
 * project); the network load replaces it, with the endpoint passed as the app's form passes it. fixtures/expression.csv holds log2fc for GAL1, GAL4 and
 * GAL80.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W296.
 */
import assert from "node:assert/strict";

import { addFile } from "../fixtures/prepared-state.mjs";
import { place } from "../steps.mjs";

const ENDPOINT = "https://interactions.example.org";
const LIST = "GAL1 GAL4 GAL80 NOTAGENE";
const MAPPING = {
    version: 1,
    endpoint: ENDPOINT,
    load: "network",
    expand: "partners",
    directed: false,
    params: [{ name: "identifiers", plainName: "Identifiers", type: "string" }],
    requests: {
        network: {
            path: "/api/json/network",
            query: { identifiers: "{identifiers}" },
            records: ".",
            entity: "interaction",
        },
        partners: {
            path: "/api/json/interaction_partners",
            query: { identifiers: "{ids}" },
            records: ".",
            entity: "interaction",
            batch: { max: 10, join: "," },
        },
    },
    entities: {
        interaction: {
            id: "preferredName_A",
            node: false,
            edges: [
                {
                    from: "preferredName_A",
                    to: "preferredName_B",
                    type: "interacts_with",
                    entity: "protein-b",
                    fields: { score: "score" },
                },
            ],
            embedded: [
                { at: ".", entity: "protein-a" },
                { at: ".", entity: "protein-b" },
            ],
        },
        "protein-a": { id: "preferredName_A", label: "protein" },
        "protein-b": { id: "preferredName_B", label: "protein" },
    },
};
// The form has a field for a REST source's mapping and none for the mapping's own params
// (graphty/src/workspace/server/commands.ts serverRequest), so in the walk the pasted list sits in the
// mapping's query itself.
const PASTED = {
    ...MAPPING,
    params: [],
    requests: { ...MAPPING.requests, network: { ...MAPPING.requests.network, query: { identifiers: LIST } } },
};
const pair = (a, b, score) => ({ preferredName_A: a, preferredName_B: b, score });
const NETWORK = [
    pair("GAL1", "GAL4", 0.9),
    pair("GAL4", "GAL80", 0.99),
    pair("GAL1", "GAL80", 0.8),
    pair("GAL4", "GAL3", 0.7),
    pair("GAL80", "GAL2", 0.6),
];
const PARTNERS = [pair("GAL4", "GAL11", 0.75), pair("GAL4", "MIG1", 0.65)];

export default {
    id: "W296",
    name: "Identifier List to Network via a Public Database",
    data: "Stand-in STRING-like REST API (page.route) for GAL1 GAL4 GAL80 NOTAGENE; fixtures/expression.csv (3 rows)",

    async prepare(p) {
        // the network request answers only for the pasted list (spaces or commas), so a lost or
        // unsubstituted list gets an empty answer and fails the checks
        const words = (text) =>
            (text ?? "")
                .split(/[\s,]+/)
                .filter(Boolean)
                .join(" ");
        await p.page.route(`${ENDPOINT}/**`, (route) => {
            const url = new URL(route.request().url());
            const asked = words(url.searchParams.get("identifiers"));
            let body = asked === LIST ? NETWORK : [];
            if (url.pathname.endsWith("interaction_partners")) body = PARTNERS;
            return route.fulfill({
                status: 200,
                headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
                body: JSON.stringify(body),
            });
        });
        await p.openFile("neighbors.csv");
        // load-from-a-network-source, then expand-a-node-from-a-network-source (GAL4, one hop)
        await p.session(
            async (s, a) => {
                await s.data.import(
                    {
                        source: "rest",
                        config: { mapping: a.mapping, identifiers: a.list },
                        name: "REST API interactions.example.org",
                    },
                    // the endpoint, as the app's Network data form passes it (graphty/src/workspace/server/commands.ts)
                    { mode: "replace", endpoint: a.endpoint },
                );
                await s.data.expand(["GAL4"], { depth: 1 });
            },
            { mapping: MAPPING, list: LIST, endpoint: ENDPOINT },
        );
        // add-a-second-source and join-columns-onto-nodes: log2fc by gene
        await addFile(p, "expression.csv", { join: { keys: [{ file: "gene", graph: "id" }], columns: ["log2fc"] } });
    },

    async walk(u) {
        await u.step("2. Preview the result before loading", async () => {
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
            await u.click(u.page.getByRole("button", { name: /^Add (a )?source/ }).first());
            await u.page.getByRole("menuitem", { name: /^Network data/ }).click();
            const form = u.page.getByRole("form", { name: "Network data" });
            await form.getByLabel("Kind", { exact: true }).click();
            // the app names graphty-element's "REST API" source "Web API" (graphty/src/workspace/server/words.ts)
            await u.page.getByRole("option", { name: "Web API", exact: true }).click();
            // a REST API has no default endpoint, so Test waits for one (formReady in commands.ts)
            await form.getByLabel("Endpoint", { exact: true }).click();
            await u.type(ENDPOINT);
            await form.getByLabel("Mapping", { exact: true }).click();
            await u.type(JSON.stringify(PASTED));
            await form.getByRole("button", { name: "Test", exact: true }).click();
            await form.getByRole("group", { name: "Preview" }).waitFor();
        });
    },

    checks: {
        "the Test preview shows 5 nodes and 5 edges before Load": async (g) => {
            const text = await g.page
                .getByRole("form", { name: "Network data" })
                .getByRole("group", { name: "Preview" })
                .innerText();
            // the preview reads "Node 5 Edge 5" (a capped count would read "5+"); the chip's spoken kind is
            // a visually hidden, absolutely positioned span, so innerText puts a line break after it
            assert.match(text, /^\s*Node\s+5(?![\d+])\s+Edge\s+5(?![\d+])/, text);
        },
        "the network holds the 3 found genes, their 2 interactors and the GAL4 expansion": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes()
                        .map((n) => String(n.id))
                        .sort(),
                ),
                ["GAL1", "GAL11", "GAL2", "GAL3", "GAL4", "GAL80", "MIG1"],
            ),
        "NOTAGENE is absent": async (g) =>
            assert.equal(await g.session((s) => s.data.nodes().filter((n) => String(n.id) === "NOTAGENE").length), 0),
        "GAL1, GAL4 and GAL80 carry log2fc from the join": async (g) => {
            const values = await g.session((s) =>
                Object.fromEntries(
                    ["GAL1", "GAL4", "GAL80", "GAL3"].map((id) => [id, s.data.node(id)?.log2fc ?? null]),
                ),
            );
            assert.deepEqual(values, { GAL1: 2.1, GAL4: -0.8, GAL80: 1.4, GAL3: null });
        },
    },

    pending: [
        {
            step: 1,
            action: "Check which identifiers were found and which not",
            reason: "capability data-validation (partial): the Test preview shows counts but no per-identifier not-found list",
        },
    ],
    knownBugs: [],
};
