/**
 * W26 From Roster Survey to an Analyzable Whole Network: a message table with the staff roster
 * joined on, read as directed, the ties dichotomized at 6 emails, isolates dropped, the largest
 * component kept, and Core number and Degree run for a statistics package. Every walkable step is a
 * shared step, so the walk is empty; reshaping a wide survey and marking non-respondents are
 * pending.
 *
 * Data: design/ui/studio/tool/files/messages.csv (from,to,emails; p01 to p13, 23 rows) and
 * design/ui/studio/tool/files/people.csv (id,name,team; p01 to p12, so p13 is unmatched).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W26.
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
 * @param run the algorithm's key and the app's name for it
 * @returns the run's id
 */
async function runAs(s, run) {
    const { key, name } = run;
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
    return (await s.runs.start(key, {}, { style })).runId;
}

export default {
    id: "W26",
    name: "From Roster Survey to an Analyzable Whole Network",
    data: "messages.csv (from,to,emails; p01 to p13, 23 rows) and people.csv (id,name,team; p01 to p12)",

    async prepare(p) {
        await p.openFile("messages.csv");
        await p.session(
            async (s, [messages, people]) => {
                const table = new File([messages], "messages.csv", { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file: table }, name: table.name }, { guess: "values" });
                await draft.load({ mapping: { source: "from", target: "to", weight: "emails" }, mode: "replace" });
                const roster = new File([people], "people.csv", { type: "text/csv" });
                // joined through a draft onto the graph: session.data.import drops a join choice
                // (issue #11096)
                const joined = await s.data.prepare({ config: { file: roster }, name: roster.name }, { onto: "graph" });
                await joined.load({ join: { keys: [{ file: "id", graph: "id" }], columns: ["name", "team"] } });
                await s.config.set({ data: { directed: true } });
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "edges", where: "data.emails >= `6`" },
                    name: "Ties of 6 or more",
                });
                await s.visibility.addCondition({ effect: "exclude", rule: { kind: "isolated" }, name: "No isolates" });
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "member", of: "largest-component" },
                    name: "Largest component",
                });
            },
            [textOf("messages.csv"), textOf("people.csv")],
        );
        await p.session(runAs, { key: "k-core", name: "Core number" });
        await p.session(runAs, { key: "degree", name: "Degree" });
    },

    // every runnable step of this workflow is a shared step, proven in its own test
    async walk() {},

    checks: {
        "the load read 23 rows and the roster join left p13 unmatched": async (g) => {
            const facts = await g.session((s) => ({
                edges: s.data.statistics({ scope: "all" }).edgeCount,
                unnamed: s.data
                    .nodes()
                    .filter((n) => typeof n.name !== "string")
                    .map((n) => n.id),
            }));
            assert.deepEqual(facts, { edges: 23, unnamed: ["p13"] });
        },
        "the graph is directed": async (g) => assert.equal(await g.session((s) => s.config.data.directed), true),
        "the visible graph is exactly p01, p02, p03, p04, p05 and p12, joined by ties of 6 or more": async (g) => {
            const facts = await g.session((s) => ({
                nodes: s.data
                    .nodes({ scope: "visible" })
                    .map((n) => n.id)
                    .sort(),
                emails: s.data.edges({ scope: "visible" }).map((e) => e.emails),
            }));
            assert.deepEqual(facts.nodes, ["p01", "p02", "p03", "p04", "p05", "p12"]);
            assert.ok(
                facts.emails.every((n) => n >= 6),
                JSON.stringify(facts.emails),
            );
        },
        "Core number and Degree finished, their records document the settings, and the visible nodes carry them":
            async (g) => {
                const facts = await g.session((s) =>
                    ["k-core", "degree"].map((key) => {
                        // a run's id is its algorithm's suggested name ("k_core"), not its key
                        const run = s.runs.list().find((r) => r.algorithm === key);
                        const result = run && s.results.get(run.id);
                        return {
                            status: run?.status,
                            record: run?.record.algorithm,
                            missing: s.data
                                .nodes({ scope: "visible" })
                                .filter((n) => typeof result?.node(n.id)?.value !== "number").length,
                        };
                    }),
                );
                assert.deepEqual(facts, [
                    { status: "succeeded", record: "k-core", missing: 0 },
                    { status: "succeeded", record: "degree", missing: 0 },
                ]);
            },
        "the visible nodes carry name and team": async (g) => {
            const rows = await g.session((s) => s.data.nodes({ scope: "visible" }).map((n) => [n.name, n.team]));
            assert.ok(
                rows.every(([name, team]) => typeof name === "string" && typeof team === "string"),
                JSON.stringify(rows),
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Reshape a wide friend1..friendN survey export into edges",
            reason: "capability survey-network-import is missing in the app: no wide-to-long reader or roster matcher",
        },
        {
            step: 10,
            action: "Mark non-respondents and unknown ties",
            reason: "capability missing-tie-states is missing in the app: an absent edge is always no tie",
        },
    ],
    knownBugs: [
        // the largest-component and isolated filters read the whole graph, not the graph the edge
        // filter left, so all 13 people stay visible (and p13, who has no roster row, with them)
        {
            check: "the visible graph is exactly p01, p02, p03, p04, p05 and p12, joined by ties of 6 or more",
            bug: 11397,
        },
        { check: "the visible nodes carry name and team", bug: 11397 },
    ],
};
