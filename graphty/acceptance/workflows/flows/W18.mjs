/**
 * W18 Data Import and Validation: a friends table with stray spaces, a repeated row and a name
 * seen once, loaded undirected with repeats summed, its issues fixed, then the source replaced with
 * next month's file. Every step is a shared step, so the walk is empty. The plan reads the state
 * twice: prepare reads the fixed table (kept in fixed) just before it makes the prepared replace,
 * and the checks assert on that reading and on the replaced source.
 *
 * Data: fixtures/friends-dirty.csv is design/ui/studio/tool/files/friends.csv with 'Ava ' and
 * 'Ben ' (a trailing space) in two rows and two rows added (Ava,Ben,3 again and Ava,Zed,1): 43 data
 * rows. Then design/ui/studio/tool/files/friends-v2.csv.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W18.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's text, found as u.file finds it: fixtures/ first, then the design studio's files.
 * (The test cannot import the runner's own fileOf: the runner imports this file.)
 * @param name the file's name
 * @returns its text
 */
const textOf = (name) => {
    const own = join(here, "../fixtures", name);
    return readFileSync(existsSync(own) ? own : join(here, "../../../../design/ui/studio/tool/files", name), "utf8");
};

/**
 * A friends table's facts, counted from its text: data rows, distinct names, distinct pairs.
 * @param text the CSV
 * @returns the counts
 */
function tableFacts(text) {
    const rows = text
        .trim()
        .split("\n")
        .slice(1)
        .map((line) => line.split(",").map((cell) => cell.trim()));
    return {
        rows: rows.length,
        nodes: new Set(rows.flatMap(([a, b]) => [a, b])).size,
        edges: new Set(rows.map(([a, b]) => [a, b].sort().join("|"))).size,
    };
}

const DIRTY = textOf("friends-dirty.csv");
const NEXT = textOf("friends-v2.csv");

/** The fixed table as prepare read it, before the replace. */
let fixed;

export default {
    id: "W18",
    name: "Data Import and Validation",
    data: "fixtures/friends-dirty.csv (43 data rows: stray spaces, a repeated Ava,Ben row, a lone Zed); then friends-v2.csv",

    async prepare(p) {
        await p.openFile("friends-dirty.csv");
        await p.session(async (s, text) => {
            // load-tables-with-column-roles: repeated rows summed into one edge (graphty-element's load policy)
            await s.config.set({ data: { knownFields: { repeatedEdges: "sum" } } });
            const file = new File([text], "friends-dirty.csv", { type: "text/csv" });
            const draft = await s.data.prepare({ config: { file }, name: file.name }, { guess: "values" });
            await draft.load({
                mapping: { source: "source", target: "target", weight: "weight" },
                directed: false,
                mode: "replace",
            });
            await s.config.set({ data: { directed: false } });
            // fix-a-data-issue: trim the spaces and merge the repeated rows, with the fixes each issue offers
            for (const issue of s.data.issues()) {
                const fix =
                    ["trim", "merge-rows", "merge"].find((code) => issue.fixes.includes(code)) ?? issue.fixes[0];
                if (fix) await s.data.fix(issue, fix);
            }
        }, DIRTY);
        // the plan's first read, after the fixes
        fixed = await p.session((s) => ({
            report: s.data.lastImport(),
            issues: s.data.issues().map((i) => i.code),
            names: s.data.nodes().map((n) => String(n.id)),
            avaBen: s.data
                .edges()
                .filter((e) => [String(e.source).trim(), String(e.target).trim()].sort().join("|") === "Ava|Ben")
                .map((e) => e.weight),
        }));
        // replace-a-source-with-a-file
        await p.session(async (s, text) => {
            const [source] = s.data.sources();
            const file = new File([text], "friends-v2.csv", { type: "text/csv" });
            await s.data.replaceSource(source.key, { config: { file }, name: file.name });
        }, NEXT);
    },

    // every step of this workflow is a shared step, proven in its own test
    async walk() {},

    checks: {
        "the load read every data row of friends-dirty.csv": () =>
            assert.equal(
                fixed.report?.counts?.edgeRecords ?? fixed.report?.rows,
                tableFacts(DIRTY).rows,
                JSON.stringify(fixed.report),
            ),
        "no issue is left": () => assert.deepEqual(fixed.issues, []),
        "'Ava ' and 'Ava' are one node, and Zed is a node": () => {
            assert.equal(fixed.names.filter((id) => id.trim() === "Ava").length, 1, fixed.names.join(","));
            assert.ok(fixed.names.includes("Zed"));
        },
        "the Ava-Ben pair is one edge whose weight is the sum of its rows, 6": () =>
            assert.deepEqual(fixed.avaBen, [6]),
        "after replacing it with friends-v2.csv the source keeps its mapping and has the new file's counts": async (
            g,
        ) => {
            const facts = await g.session((s) => ({
                st: s.data.statistics({ scope: "all" }),
                weighted: s.data.edges().every((e) => typeof e.weight === "number"),
            }));
            const want = tableFacts(NEXT);
            assert.deepEqual([facts.st.nodeCount, facts.st.edgeCount], [want.nodes, want.edges]);
            assert.ok(facts.weighted, "weight is still the Weight column");
        },
    },

    pending: [],
    knownBugs: [
        { check: "'Ava ' and 'Ava' are one node, and Zed is a node", bug: 11396 },
        {
            check: "the Ava-Ben pair is one edge whose weight is the sum of its rows, 6",
            bug: 11520,
        },
    ],
};
