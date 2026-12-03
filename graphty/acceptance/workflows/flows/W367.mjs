/**
 * W367 Receiving Party: From Load File to People Graph: a produced load file, converted to CSV, made
 * into a people graph. The file is loaded twice, as the plan says: first with md5 as the Key, so
 * the 6 documents that repeat another's md5 raise the repeated-id issue (the table's duplicate fix
 * exists only for repeated keys), then again with bates as the Key, so the 4 documents with no
 * bates number raise the blank-id issue. The to and cc columns are split on ';' into one address
 * node per value, linked to each document naming it; the alias a.smith@acme.example is merged into
 * alice@acme.example (fixtures/production-aliases.csv) and the documents' date_sent is their time.
 * Reading the .dat load file and counting the unparsed recipient values are missing.
 *
 * Where this differs from the plan: the plan fixes the blank ids with "Keep first". graphty-element
 * offers no fix for blank ids (graphty-element/src/session/issues.ts: the blank-id issue has no
 * fixes, only Ignore settles it), so the prepare ignores the issue, as the issues list's Ignore does.
 *
 * Data: fixtures/production.csv (200 documents: 4 with an empty bates, 6 sharing another's md5,
 * ';'-separated to and cc, 3 sent to 'undisclosed-recipients:;').
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W367.
 */
import assert from "node:assert/strict";

import { loadWithRoles, rowsOf } from "../fixtures/process-map-state.mjs";

const ROWS = rowsOf("production.csv");
/** One edge per document (with a bates number) and each distinct address in its to, then its cc. */
const DOC_ADDRESS_EDGES = ROWS.filter((r) => r.bates !== "").reduce(
    (sum, r) => sum + ["to", "cc"].reduce((n, col) => n + new Set(r[col].split(";").filter((v) => v !== "")).size, 0),
    0,
);
const ALIAS = Object.fromEntries(rowsOf("production-aliases.csv").map((r) => [r.alias, r.entity]));
/**
 * How many connected components the people graph has after the alias merge, worked out from the
 * file: each document with a bates number joined to every address in its to and cc, aliases read
 * as the address they name.
 */
const COMPONENTS = (() => {
    const parent = new Map();
    const root = (x) => {
        if (!parent.has(x)) parent.set(x, x);
        while (parent.get(x) !== x) x = parent.get(x);
        return x;
    };
    for (const r of ROWS.filter((row) => row.bates !== "")) {
        root(`doc:${r.bates}`);
        for (const col of ["to", "cc"])
            for (const v of r[col].split(";").filter((x) => x !== ""))
                parent.set(root(`addr:${ALIAS[v] ?? v}`), root(`doc:${r.bates}`));
    }
    return new Set([...parent.keys()].map((x) => root(x))).size;
})();
const facts = {};

/**
 * Runs in the page: each open issue's code, with its count.
 * @param s the session
 * @returns issue code to count
 */
const issueCounts = (s) => Object.fromEntries(s.data.issues().map((i) => [i.code, i.count]));

export default {
    id: "W367",
    name: "Receiving Party: From Load File to People Graph",
    data: "fixtures/production.csv (200 documents; Key md5, then Key bates; to and cc split on ';')",

    async prepare(p) {
        await p.openFile("production.csv");
        await loadWithRoles(p, { nodes: "production.csv", node: { key: "md5" } });
        facts.byMd5 = await p.session(issueCounts);
        await loadWithRoles(p, { nodes: "production.csv", node: { key: "bates" } });
        facts.byBates = await p.session(issueCounts);
        facts.documents = await p.session((s) => s.data.nodes().length);
        await p.session(async (s) => {
            // fix-a-data-issue: the blank ids, set aside
            for (const issue of s.data.issues().filter((i) => i.code === "blank-id")) await s.data.ignoreIssue(issue);
            // split-a-multi-value-column: to and cc, one node per address
            const key = s.data.sources()[0].key;
            await s.data.extract(key, { column: "to", split: ";" });
            await s.data.extract(key, { column: "cc", split: ";" });
        });
        facts.edges = await p.session((s) => s.data.edges().length);
        /**
         * Runs in the page: each named address node's id and how many edges it has.
         * @param s the session
         * @param addresses the addresses
         * @returns address to { ids, edges }
         */
        const addressNodes = (s, addresses) =>
            Object.fromEntries(
                addresses.map((address) => {
                    const ids = s.data
                        .nodes()
                        .filter((n) => n.bates === undefined && JSON.stringify(n).includes(`"${address}"`))
                        .map((n) => n.id);
                    const edges = s.data.edges().filter((e) => ids.includes(e.source) || ids.includes(e.target));
                    return [address, { ids: ids.length, edges: edges.length }];
                }),
            );
        facts.beforeMerge = await p.session(addressNodes, ["alice@acme.example", "a.smith@acme.example"]);
        await p.session(async (s, rows) => {
            // merge-matching-nodes, the alias table
            const named = (address) =>
                s.data.nodes().find((n) => n.bates === undefined && JSON.stringify(n).includes(`"${address}"`))?.id;
            for (const { alias, entity } of rows)
                await s.data.mergeNodes([named(entity), named(alias)], { into: named(entity) });
            // declare-a-field-role, Time on nodes: date_sent
            await s.time.setField({ nodes: { start: "data.date_sent" } }, { asDates: true });
        }, rowsOf("production-aliases.csv"));
        facts.afterMerge = await p.session(addressNodes, ["alice@acme.example", "a.smith@acme.example"]);
    },

    async walk() {},

    checks: {
        "with md5 as the Key, the 6 repeated documents raise the repeated-id issue": async () =>
            assert.equal(facts.byMd5["repeated-id"], 6, JSON.stringify(facts.byMd5)),
        "with bates as the Key, the 4 documents with no bates number raise the blank-id issue": async () => {
            assert.equal(facts.byBates["blank-id"], 4, JSON.stringify(facts.byBates));
            assert.equal(facts.byBates["repeated-id"], undefined, JSON.stringify(facts.byBates));
            assert.equal(facts.documents, 196);
        },
        "the split made one edge per document and address": async () => assert.equal(facts.edges, DOC_ADDRESS_EDGES),
        "a.smith@acme.example is merged into alice@acme.example, which keeps both addresses' edges": async () => {
            const before = facts.beforeMerge;
            assert.equal(before["alice@acme.example"].ids, 1, JSON.stringify(before));
            assert.equal(before["a.smith@acme.example"].ids, 1, JSON.stringify(before));
            assert.ok(before["a.smith@acme.example"].edges > 0, JSON.stringify(before));
            assert.deepEqual(
                facts.afterMerge,
                {
                    "alice@acme.example": {
                        ids: 1,
                        edges: before["alice@acme.example"].edges + before["a.smith@acme.example"].edges,
                    },
                    "a.smith@acme.example": { ids: 0, edges: 0 },
                },
                JSON.stringify(before),
            );
        },
        "the documents' time is date_sent": async (g) =>
            assert.equal(await g.session((s) => s.time.field?.nodes?.start), "data.date_sent"),
        "the overview counts the graph's components": async (g) => {
            const count = await g.session((s) => s.data.statistics({ scope: "all" }).components.count);
            assert.equal(count, COMPONENTS);
        },
    },

    pending: [
        {
            step: 1,
            action: "Read the .dat load file",
            reason: "delimited-recipient-import missing: no Concordance .dat reader; a CSV conversion is needed",
        },
        {
            step: 4,
            action: "Count the recipient values that could not be parsed",
            reason: "delimited-recipient-import missing: splitting on ';' reports no unparseable addresses; 'undisclosed-recipients:;' only becomes a value plus an empty one",
        },
    ],
    knownBugs: [],
};
