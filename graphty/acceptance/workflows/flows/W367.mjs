/**
 * W367 Receiving Party: From Load File to People Graph: a produced load file, converted to CSV, made
 * into a people graph. The file is loaded twice, as the plan says: first with md5 as the Key, so
 * the 6 documents that repeat another's md5 raise the repeated-id issue (the table's duplicate fix
 * exists only for repeated keys), then again with bates as the Key, so the 4 documents with no
 * bates number raise the blank-id issue. The to and cc columns are split on ';' into one address
 * node per value, linked to each document naming it, and the documents' date_sent is their time.
 * Reading the .dat load file and counting the unparsed recipient values are missing.
 *
 * The split is one of graphty-element's source steps (s.data.extract), which the app offers only
 * with the source-steps experiment, so this test prepares it only in a run with
 * `--features source-steps`; in a run without it the split and the alias merge are reported
 * pending and the documents stand alone. With the experiment on, the alias merge
 * (fixtures/production-aliases.csv, a.smith@acme.example into alice@acme.example) is pending:
 * graphty-element refuses mergeNodes under it (graphty-element/src/session/data.ts mergeNodes,
 * refuseUnderSteps).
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

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

const ROWS = rowsOf("production.csv");
/** One edge per document (with a bates number) and each distinct address in its to, then its cc. */
const DOC_ADDRESS_EDGES = ROWS.filter((r) => r.bates !== "").reduce(
    (sum, r) => sum + ["to", "cc"].reduce((n, col) => n + new Set(r[col].split(";").filter((v) => v !== "")).size, 0),
    0,
);
/**
 * How many connected components the graph has, worked out from the file: each document with a
 * bates number, joined to every address in its to and cc when the split is made.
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
        if (!SOURCE_STEPS) continue;
        for (const col of ["to", "cc"])
            for (const v of r[col].split(";").filter((x) => x !== ""))
                parent.set(root(`addr:${v}`), root(`doc:${r.bates}`));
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

const splitChecks = {
    "the split made one edge per document and address": async () => assert.equal(facts.edges, DOC_ADDRESS_EDGES),
};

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
        });
        if (SOURCE_STEPS) {
            await p.session(async (s) => {
                // split-a-multi-value-column: to and cc, one address node per value (one type, so an
                // address named in both columns is one node), tied to its document's row
                const key = s.data.sources()[0].key;
                for (const column of ["to", "cc"])
                    await s.data.extract(key, { column, split: ";", type: "address", from: "row" });
            });
            facts.edges = await p.session((s) => s.data.edges().length);
        }
        // declare-a-field-role, Time on nodes: date_sent
        await p.session((s) => s.time.setField({ nodes: { start: "data.date_sent" } }, { asDates: true }));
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
        ...(SOURCE_STEPS ? splitChecks : {}),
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
        SOURCE_STEPS
            ? {
                  step: "prepared merge-matching-nodes",
                  action: "Merge the alias a.smith@acme.example into alice@acme.example",
                  reason: "graphty-element refuses mergeNodes under the source-steps experiment, which the split needs: merging two nodes by hand there 'comes later' (graphty-element/src/session/data.ts mergeNodes, refuseUnderSteps)",
              }
            : {
                  step: "prepared split and merge",
                  action: "Split to and cc on ';' into address nodes, then merge the alias a.smith@acme.example into alice@acme.example",
                  reason: "the split is a source step the app offers only with the source-steps experiment (s.data.extract refuses without it): run with --features source-steps",
              },
    ],
    knownBugs: [],
};
