/**
 * W3058 Check Network Connectivity Per Decision Question and Under Exclusions: twelve trials
 * among seven treatments, kept to the adult trials, checked with Connected components and Bridges,
 * then trial T09 excluded and Connected components run again, with a note recording the finding.
 * The walk reads the verdict: the second Connected components result's Summary (two groups, where
 * the first reads one). Seeing both states side by side is pending.
 *
 * Data: fixtures/nma-trials.csv (12 trials, 9 adult; T09 is the only adult trial reaching G), built
 * into fixtures/nma-trials.graphty.json by fixtures/build-law-genealogy-evidence-projects.mjs.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W3058.
 */
import assert from "node:assert/strict";

import { run } from "../fixtures/prepared-state.mjs";
import { place } from "../steps.mjs";

const NOTE = "Excluding T09 disconnects G";
/** The two Connected components runs' ids, set in the prepare. */
const RUNS = {};

export default {
    id: "W3058",
    name: "Check Network Connectivity Per Decision Question and Under Exclusions",
    data: "fixtures/nma-trials.graphty.json: 12 trials (from, to, population) among 7 treatments",

    async prepare(p) {
        await p.openProject("nma-trials.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [7, 12]);
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Adults",
                rule: { kind: "categories", attribute: "data.population", values: ["adults"] },
            }),
        );
        RUNS.before = await run(p, "components", "Connected components");
        RUNS.bridges = await run(p, "bridges", "Bridges");
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "exclude",
                name: "Exclude T09",
                rule: { kind: "categories", attribute: "data.trial", values: ["T09"] },
            }),
        );
        RUNS.after = await run(p, "components", "Connected components");
        assert.notEqual(RUNS.after, RUNS.before, "the after-exclusion run is a run of its own");
        await p.session(async (s, text) => {
            await s.notes.add({ text, targets: [{ graph: true }] });
        }, NOTE);
    },

    async walk(u) {
        await u.step("1. Read the connectivity verdict after the exclusion", async () => {
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
            // the newest of the two Connected components results
            await u.page
                .getByRole("list", { name: "Results" })
                .getByRole("button", { name: /^Connected components/ })
                .last()
                .click();
            // A run's row opens on its Style tab; the verdict is on its Values tab.
            const inspector = u.page.getByRole("complementary", { name: "Inspector" });
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            await inspector.getByRole("heading", { name: "Summary", level: 3 }).waitFor();
        });
    },

    checks: {
        "the inspector shows the after-exclusion result, whose Summary reads 2 groups": async (g) => {
            const shown = await g.session((s, id) => s.runs.get(id).result.summary().groupCount, RUNS.after);
            assert.equal(shown, 2);
            const text = await g.page.getByRole("complementary", { name: "Inspector" }).innerText();
            assert.match(text, /Groups\s*2(?!\d)/, text);
        },
        "the first components run found 1 group, the second 2 with G alone": async (g) => {
            const r = await g.session(
                (s, ids) => {
                    const after = s.results.get(ids.after);
                    const groupOfG = after.node("G")?.group;
                    return {
                        before: s.runs.get(ids.before).result.summary().groupCount,
                        after: s.runs.get(ids.after).result.summary().groupCount,
                        withG: s.data
                            .nodes()
                            .filter((n) => after.node(n.id)?.group === groupOfG)
                            .map((n) => n.id),
                    };
                },
                { before: RUNS.before, after: RUNS.after },
            );
            assert.deepEqual(r, { before: 1, after: 2, withG: ["G"] });
        },
        "the Bridges result marks the T09 edge": async (g) => {
            const marked = await g.session((s, id) => {
                const result = s.results.get(id);
                // every edge: the exclusion hides the T09 edge since the run
                return s.data
                    .edges({ scope: "graph" })
                    .filter((e) => result.edge(e.id)?.in === true)
                    .map((e) => e.trial);
            }, RUNS.bridges);
            assert.ok(marked.includes("T09"), JSON.stringify(marked));
        },
        "the exclusion note is kept": async (g) =>
            assert.ok((await g.session((s) => s.notes.list().map((n) => n.text))).includes(NOTE)),
    },

    pending: [
        {
            step: 2,
            action: "See connectivity before and after an exclusion side by side",
            reason: "pending shared step compare-networks-side-by-side (missing)",
        },
    ],
    knownBugs: [],
};
