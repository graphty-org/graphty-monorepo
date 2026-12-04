/**
 * W09 Criminal Network Analysis: a graded message table with a roster joined on, two suspects and
 * their common contacts kept, the actors ranked four ways, the top broker's removal simulated, the
 * link pattern by grade, a time field and a note on the key actor. Every walkable step is a shared
 * step, so the walk is empty; per-pair counts of parallel links, time-ordered paths and pattern
 * search are pending.
 *
 * Data: fixtures/messages-graded.csv is design/ui/studio/tool/files/messages.csv (13 people p01 to
 * p13) with two added columns, grade (A, B or C) and sent (a date in January 2026), and three
 * repeated p01,p02 rows; design/ui/studio/tool/files/people.csv (p01 to p12) is the roster.
 *
 * Correction to the plan, from the data: p01 and p05 have no contact in common in messages.csv
 * (p01 writes with p02, p03, p08 and p12; p05 with p04, p09 and p10), so the plan's intersection of
 * their neighborhoods is empty and every later run would read an empty graph. The test takes the
 * pair p01 and p04, whose common contact is p12, and keeps the two suspects with their common
 * contacts as the plan means: any of [the two, all of [p01's neighborhood, p04's neighborhood]].
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W09.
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
 * run-an-algorithm's prepared form, in the page: the algorithm started as the app's Analyze Run
 * starts it (graphty/src/workspace/analyze/run.ts), its layers named for it.
 * @param s the workspace element's session
 * @param run the algorithm's key, the app's name for it and its seed
 * @returns the run's id
 */
async function runAs(s, run) {
    const { key, name, seed } = run;
    const style = {
        name,
        groups: "layers",
        groupName: ({ rank, taken }) => {
            let n = rank;
            while (taken.includes(`Group ${n}`)) n += 1;
            return `Group ${n}`;
        },
        groupPalettes: s.catalog
            .palettes()
            .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
            .map((palette) => palette.id),
    };
    return (await s.runs.start(key, {}, seed === undefined ? { style } : { seed, style })).runId;
}

const ALGORITHMS = ["degree", "betweenness", "eigenvector", "louvain"];

export default {
    id: "W09",
    name: "Criminal Network Analysis",
    data: "fixtures/messages-graded.csv (from,to,emails,grade,sent; p01 to p13, 26 rows) and people.csv (id,name,team; p01 to p12)",

    async prepare(p) {
        await p.openFile("messages-graded.csv");
        await p.session(
            async (s, [messages, people]) => {
                // load-tables-with-column-roles: From, To, Weight, Kind and Time stated
                const table = new File([messages], "messages-graded.csv", { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file: table }, name: table.name }, { guess: "values" });
                await draft.load({
                    mapping: { source: "from", target: "to", weight: "emails", kind: "grade", time: "sent" },
                    mode: "replace",
                });
                // join-columns-onto-nodes: name and team from the roster, by id
                const roster = new File([people], "people.csv", { type: "text/csv" });
                // joined through a draft onto the graph: session.data.import drops a join choice
                // (issue #11096)
                const joined = await s.data.prepare({ config: { file: roster }, name: roster.name }, { onto: "graph" });
                await joined.load({ join: { keys: [{ file: "id", graph: "id" }], columns: ["name", "team"] } });
                // select-nodes-on-the-canvas, then the common-contacts card
                await s.selection.apply({ nodes: ["p01", "p04"] }, "replace", { cause: "user" });
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: {
                        kind: "any",
                        of: [
                            { kind: "member", of: { nodes: ["p01", "p04"] } },
                            {
                                kind: "all",
                                of: [
                                    { kind: "neighborhood", seeds: ["p01"], depth: 1 },
                                    { kind: "neighborhood", seeds: ["p04"], depth: 1 },
                                ],
                            },
                        ],
                    },
                    name: "Common contacts",
                });
            },
            [textOf("messages-graded.csv"), textOf("people.csv")],
        );
        await p.session(runAs, { key: "degree", name: "Degree" });
        await p.session(runAs, { key: "betweenness", name: "Betweenness" });
        await p.session(runAs, { key: "eigenvector", name: "Eigenvector" });
        await p.session(runAs, { key: "louvain", name: "Louvain", seed: 1 });
        await p.session(async (s) => {
            const [top] = s.results
                .get(s.runs.list().find((r) => r.algorithm === "betweenness").id)
                .ranking("value", 1);
            // simulate-removing-nodes: the top broker selected, then removal impact
            await s.selection.apply({ nodes: [top.id] }, "replace", { cause: "user" });
            await s.runs.start("removal-impact", { nodes: [top.id] });
            // bind-an-edge-style-to-a-column: line pattern by grade on the Everything edge layer
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "edge", name: "grade" },
                channel: "edge.style",
            });
            if (!proposal.ok) throw new Error(`no line pattern binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.style"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "edge.style": proposal.binding } });
            await s.time.setField({ edges: { start: "data.sent" } }, { asDates: true });
            await s.notes.add({ text: "Key actor", targets: [{ node: top.id }] });
        });
    },

    // every runnable step of this workflow is a shared step, proven in its own test
    async walk() {},

    checks: {
        "p01 to p12 carry name and team; p13 is unmatched": async (g) => {
            // the whole graph: the app turns workingGraph on, so data.nodes() with no scope lists only
            // what 'Common contacts' keeps
            const named = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => typeof n.name === "string" && typeof n.team === "string")
                    .map((n) => n.id)
                    .sort(),
            );
            assert.deepEqual(
                named,
                Array.from({ length: 12 }, (_, i) => `p${String(i + 1).padStart(2, "0")}`),
            );
        },
        "with 'Common contacts' on, exactly p01, p04 and their common contact p12 show": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "visible" })
                        .map((n) => n.id)
                        .sort(),
                ),
                ["p01", "p04", "p12"],
            ),
        "the three added p01-p02 rows stay parallel edges": async (g) =>
            assert.ok((await g.session((s) => s.data.statistics({ scope: "all" }).repeatedEdgeCount)) >= 3),
        "Degree, Betweenness, Eigenvector and Louvain finished with a value on every visible node": async (g) => {
            const missing = await g.session((s, keys) => {
                const out = [];
                for (const key of keys) {
                    const run = s.runs.list().find((r) => r.algorithm === key);
                    if (run?.status !== "succeeded") out.push(`${key} ${run?.status}`);
                    const result = s.results.get(run.id);
                    for (const n of s.data.nodes({ scope: "visible" }))
                        if (!result.node(n.id)) out.push(`${key} ${String(n.id)}`);
                }
                return out;
            }, ALGORITHMS);
            assert.deepEqual(missing, []);
        },
        "the removal of the top broker reports the nodes cut off": async (g) => {
            const impact = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
                return { status: run.status, graph: s.results.get(run.id).graph };
            });
            assert.equal(impact.status, "succeeded");
            assert.equal(impact.graph.removedNodes, 1);
            assert.equal(typeof impact.graph.cutOffShare, "number");
        },
        "edge line pattern follows grade": async (g) => {
            const byGrade = await g.session((s) => {
                const out = {};
                for (const e of s.data.edges()) {
                    out[e.grade] ??= new Set();
                    out[e.grade].add(JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.style"] ?? null));
                }
                return Object.entries(out).map(([grade, looks]) => [grade, [...looks]]);
            });
            for (const [grade, looks] of byGrade) assert.equal(looks.length, 1, `grade ${grade} has one pattern`);
            assert.ok(new Set(byGrade.map(([, looks]) => looks[0])).size > 1, JSON.stringify(byGrade));
        },
        "the time field is 'sent' and the key actor's note exists": async (g) => {
            const facts = await g.session((s) => ({
                field: s.time.field?.edges?.start,
                notes: s.notes.list().filter((n) => n.text === "Key actor").length,
            }));
            assert.match(facts.field, /sent/);
            assert.equal(facts.notes, 1);
        },
    },

    pending: [
        {
            step: 3,
            action: "Keep parallel typed links and count them per pair",
            reason: "capability parallel-edge-aggregation is in development: counting repeated rows of the loaded table per pair runs only through the source-steps experiment's join workspace, and join-an-edge-table's prepared call imports a second table, which this workflow does not have",
        },
        {
            step: 14,
            action: "Find time-ordered paths",
            reason: "pending shared step find-a-time-respecting-path: assistant only; PathForm.tsx hides timeOrder",
        },
        {
            step: 15,
            action: "Search for a structural pattern",
            reason: "pending shared step search-for-a-pattern: missing; no pattern search",
        },
    ],
    knownBugs: [],
};
