/**
 * W334 Export a Note Vault and Analyze It Elsewhere: a note vault's link graph with the measures an
 * outside tool would read. Prepared: the notes and links loaded as one directed graph, PageRank,
 * Louvain and link prediction (Adamic-Adar) run, and node size by PageRank. The check reads that
 * every note carries its PageRank value and Louvain group as result columns, which a network-file
 * export with computed columns writes. Reading the vault's link index from the note app and
 * writing per-note values back need a host adapter that does not exist.
 *
 * Data: fixtures/vault-notes.csv (n001..n300) and fixtures/vault-links.csv (900 directed links).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W334.
 */
import assert from "node:assert/strict";

import { runFor } from "../prepare-analysis.mjs";
import { bindStyle } from "../prepare-data.mjs";
import { loadWithRoles, looks, neverFalls } from "../fixtures/process-map-state.mjs";

const runs = {};

export default {
    id: "W334",
    name: "Export a Note Vault and Analyze It Elsewhere",
    data: "fixtures/vault-notes.csv (300 notes, Key id) and fixtures/vault-links.csv (900 links, From from, To to), directed",

    async prepare(p) {
        await p.openFile("vault-links.csv");
        await loadWithRoles(p, {
            nodes: "vault-notes.csv",
            edges: "vault-links.csv",
            node: { key: "id", label: "title" },
            edge: { source: "from", target: "to" },
            directed: true,
        });
        assert.deepEqual(await p.session((s) => s.data.count()), { nodes: 300, edges: 900 });
        runs.pagerank = await runFor(p, "pagerank", "PageRank");
        runs.louvain = await runFor(p, "louvain", "Louvain");
        runs.links = await runFor(p, "link-prediction", "Link prediction", { method: "adamic-adar" });
        await bindStyle(p, "node.size", { run: runs.pagerank, field: "value" });
    },

    async walk() {},

    checks: {
        "every note carries its PageRank value and a Louvain group": async (g) => {
            const missing = await g.session((s, r) => {
                const rank = s.results.path(r.pagerank);
                const group = s.results.path(r.louvain);
                return s.data
                    .nodes()
                    .filter(
                        (n) =>
                            typeof s.styles.valueAt({ node: n.id }, rank) !== "number" ||
                            s.styles.valueAt({ node: n.id }, group) === undefined,
                    )
                    .map((n) => n.id);
            }, runs);
            assert.deepEqual(missing, []);
        },
        "the node result columns list PageRank and Louvain, for an export with computed columns": async (g) => {
            const columns = await g.session((s) => JSON.stringify(s.data.resultColumns("node")));
            assert.ok(columns.includes(runs.pagerank) && columns.includes(runs.louvain), columns);
        },
        "link prediction suggests pairs that are not links yet": async (g) => {
            const r = await g.session((s, id) => {
                const pairs = s.results.get(id)?.graph?.pairs ?? [];
                const linked = new Set(
                    s.data.edges().flatMap((e) => [`${e.source}|${e.target}`, `${e.target}|${e.source}`]),
                );
                return {
                    count: pairs.length,
                    existing: pairs.filter((x) => linked.has(`${x.source}|${x.target}`)).length,
                };
            }, runs.links);
            assert.ok(r.count > 0, JSON.stringify(r));
            assert.equal(r.existing, 0);
        },
        "node size never falls as PageRank rises": async (g) => {
            const size = await looks(g, "node", "node.size");
            const rows = await g.session((s, id) => {
                const path = s.results.path(id);
                return s.data.nodes().map((n) => [n.id, s.styles.valueAt({ node: n.id }, path)]);
            }, runs.pagerank);
            neverFalls(
                rows.map(([id, v]) => [v, size[id]]),
                "node size by PageRank",
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Extract the vault's link index from the note app",
            reason: "host-link-index-adapter missing: no host link-index adapter and no vault reader",
        },
        {
            step: 9,
            action: "Hand results back to the note app as per-note values",
            reason: "host-link-index-adapter missing: no host adapter",
        },
    ],
    knownBugs: [],
};
