/**
 * W204 Interview-to-Causal-Map Coding with Provenance: eleven causal claims coded from three
 * interviews, each with its quote, kept claim by claim (the repeated Rent -> Stress claim stays three
 * claims), drawn with a pattern per sign, and the variable Anxiety merged into Stress, which means the
 * same. The checks read the merged map and that every claim kept its quote. With the source-steps
 * experiment on, a second modeler's map is staged and its merge drafted, and the walk compares it
 * with the merged map through the join workspace's Before / After switch. Combining repeated claims
 * with a source count, the quote list per edge, loop finding and pattern search are missing in the
 * app.
 *
 * The prepared state is the project fixtures/claims-anxiety-merged.graphty.json, opened with "Open a
 * file" (fixtures/build-claims-anxiety-merged.mjs builds it). graphty-element refuses the Anxiety
 * merge (session.data.mergeNodes) while the source-steps experiment is on, so the merge is made with
 * it off, saved, and opened with it on (common.json, merge-matching-nodes).
 *
 * Undoing the merge (step 8) is pending: the runner clears the element's history once the prepare is
 * done (run.mjs, walkAndCheck) and has no way to keep the last prepared call's history, which the
 * plan asks for; the gap is recorded as runner-clears-history-the-plan-keeps, #11728.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W204.
 */
import assert from "node:assert/strict";

import { joinKeyMatches } from "../prepare-analysis.mjs";
import { fileText } from "../prepare-data.mjs";

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

/**
 * The second map's drafted merge, as the join workspace shows it: Shift+J opens the workspace on the
 * open draft, After first; B flips it to Before and back to After, where its key counts what the
 * commit would do.
 * @param u the user's hands
 */
async function beforeAndAfter(u) {
    await u.key("Shift+J");
    const side = u.page.getByRole("radiogroup", { name: "Before / After" });
    await side.waitFor();
    await u.key("b");
    await side.getByRole("radio", { name: "Before", checked: true }).waitFor();
    await u.key("b");
    await side.getByRole("radio", { name: "After", checked: true }).waitFor();
}

const plain = {
    id: "W204",
    name: "Interview-to-Causal-Map Coding with Provenance",
    data: "fixtures/claims.csv (11 coded claims from 3 interviews, each with a quote), Anxiety merged into Stress, saved as fixtures/claims-anxiety-merged.graphty.json; fixtures/claims-modeller2.csv staged",

    async prepare(p) {
        await p.openProject("claims-anxiety-merged.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [6, 11],
            "the project fixture",
        );
        if (!SOURCE_STEPS) return;
        // add-a-second-source, staged; merge-matching-nodes, drafted and not committed
        await p.session(async (s, text) => {
            const map = new File([text], "claims-modeller2.csv", { type: "text/csv" });
            const base = s.data.sources().find((x) => x.name === "claims.csv");
            const key = await s.data.stage(
                { config: { file: map }, name: map.name },
                { guess: "values", space: `source:${base.key}` },
            );
            s.data.draft().add(key, { overlap: "merge" });
        }, fileText("claims-modeller2.csv"));
    },

    // Every step this workflow has of its own is pending without the source-steps experiment (below).
    async walk() {},

    checks: {
        "after the merge: 6 variables, and Anxiety's claim now runs Stress -> Sleep": async (g) => {
            const facts = await g.session((s) => ({
                nodes: s.data
                    .nodes()
                    .map((n) => n.id)
                    .sort(),
                worry: s.data
                    .edges()
                    .filter((e) => e.quote === "Worry keeps me up.")
                    .map((e) => `${e.source} -> ${e.target}`),
            }));
            assert.deepEqual(facts.nodes, ["Health", "Income", "Rent", "Sleep", "Stress", "Work hours"]);
            assert.deepEqual(facts.worry, ["Stress -> Sleep"]);
        },
        "all 11 claims are kept, each with its quote and interview": async (g) => {
            const claims = await g.session((s) => s.data.edges().map((e) => [e.interview, e.quote]));
            assert.equal(claims.length, 11);
            assert.ok(
                claims.every(([interview, quote]) => /^I[123]$/.test(interview) && String(quote).length > 0),
                JSON.stringify(claims),
            );
            assert.equal(
                claims.filter(([, quote]) => /rent/i.test(quote)).length,
                3,
                "the three Rent -> Stress claims stay three",
            );
        },
        "negative claims have a different line pattern from positive ones": async (g) => {
            const bySign = await g.session((s) => {
                const out = {};
                for (const e of s.data.edges()) {
                    out[e.sign] ??= new Set();
                    out[e.sign].add(JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.style"]));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            assert.equal(bySign["+"].length, 1);
            assert.equal(bySign["-"].length, 1);
            assert.notEqual(bySign["+"][0], bySign["-"][0]);
        },
    },

    pending: [
        {
            step: 3,
            action: "Combine repeated claims into one edge with a source count",
            reason: "missing capability: no combining of repeated edges with a count",
        },
        {
            step: 8,
            action: "Undo the merge of two variables",
            reason: "runner gap runner-clears-history-the-plan-keeps, #11728: the runner clears the element's history after every prepare (run.mjs, walkAndCheck), so the prepared merge the plan keeps undoable cannot be undone",
        },
        {
            step: 12,
            action: "List every supporting quote, transcript and coder behind a merged edge",
            reason: "missing capability: no records behind a merged edge",
        },
        { step: 13, action: "Find the loops through a chosen variable", reason: "missing capability: no loop finding" },
        { step: 14, action: "Search for a causal pattern", reason: "missing capability: no pattern search" },
        ...(SOURCE_STEPS
            ? []
            : [
                  {
                      step: 16,
                      action: "Compare one microstructure with the merged map",
                      reason: "needs the source-steps experiment: run with --features source-steps",
                  },
              ]),
    ],
    knownBugs: [],
};

// With the source-steps experiment on, the walk opens the join workspace on the drafted merge, and the
// checks add the comparison's.
const compared = {
    ...plain,
    async walk(u) {
        await u.step("16. Compare one microstructure with the merged map", () => beforeAndAfter(u));
    },
    checks: {
        ...plain.checks,
        "Before / After: the key counts the second map's join, which adds Debt": async (g) => {
            await joinKeyMatches(g);
            const draft = await g.session((s) => {
                const d = s.data.currentDraft();
                const preview = d?.preview();
                return { side: d?.side, before: preview?.before, nodes: preview?.nodes };
            });
            assert.equal(draft.side, "after");
            assert.deepEqual([draft.before.nodes, draft.before.edges], [6, 11], JSON.stringify(draft));
            assert.equal(draft.nodes.added, 1, `Debt is the one new variable: ${JSON.stringify(draft)}`);
        },
    },
};

export default SOURCE_STEPS ? compared : plain;
