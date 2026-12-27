/**
 * W238 AI Assistant in Student Network Work: a student starts from the start page's guided chips,
 * then, without the assistant, reads what Betweenness means. Asking the assistant is pending, so the
 * prepare runs Betweenness on the karate club in its place, and the checks read the methods record
 * a report would draw.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-08.json, W238.
 * The guided chips are walked first, on the start page, before the base open: the runner walks
 * after the prepare, so the chips are a named step inside the prepare, through the user's hands.
 * The plan says each chip reads pressed after its click; Communities starts on
 * (HeroGraph.tsx: shown.communities is true at first), so it is read, not clicked, and Key players
 * and Shortest path are clicked.
 */
import assert from "node:assert/strict";

import { guidedChips, readMeaning, runFor } from "../prepare-analysis.mjs";

const BETWEENNESS_MEANS = "Which nodes sit on the most shortest paths between others.";
// what the reader saw on the start page and in Analyze, for the checks
const read = { chips: null, runsBefore: null };

export default {
    id: "W238",
    name: "AI Assistant in Student Network Work",
    data: "Sample 'Zachary's karate club' (34 nodes, 78 edges)",

    async prepare(p) {
        await p.u.step("1. Start from the guided start page", async () => {
            read.chips = await guidedChips(p.u);
        });
        await p.openSample("Zachary's karate club");
        // stands in for the run the pending assistant step would make
        await runFor(p, "betweenness", "Betweenness");
        read.runsBefore = await p.session((s) => s.runs.list().length);
    },

    async walk(u) {
        await u.step("3. Read what a measure means without the assistant", async () => {
            await readMeaning(u, "Betweenness", BETWEENNESS_MEANS);
        });
    },

    checks: {
        "each guided chip turned on and added its caption line, with no project open": () => {
            assert.deepEqual(read.chips.pressed, ["Communities", "Key players", "Shortest path"]);
            assert.equal(read.chips.lines.length, 3, JSON.stringify(read.chips.lines));
            assert.equal(read.chips.workspaces, 0, "the chips act on the start page's demo graph only");
        },
        "the Analyses list is closed": async (g) =>
            assert.equal(await g.page.getByRole("listbox", { name: "Analyses" }).count(), 0),
        "closing Analyze ran nothing": async (g) =>
            assert.equal(await g.session((s) => s.runs.list().length), read.runsBefore),
        "every run the session made is listed with its record": async (g) => {
            const runs = await g.session((s) =>
                s.runs
                    .list()
                    .map((r) => ({ algorithm: r.algorithm, recorded: Boolean(r.record?.algorithm ?? r.record) })),
            );
            assert.ok(runs.length > 0);
            assert.ok(
                runs.every((r) => r.recorded),
                JSON.stringify(runs),
            );
            assert.ok(
                runs.some((r) => r.algorithm === "betweenness"),
                JSON.stringify(runs),
            );
        },
    },

    pending: [
        {
            step: 2,
            action: "Ask the AI Assistant to explain what betweenness means and run it",
            reason: "the AI Assistant needs a cloud provider key and sends data to that provider; acceptance tests run with no key",
        },
        {
            step: 4,
            action: "Mark which steps the assistant performed",
            reason: "analysis-provenance is partial: the methods record does not mark assistant steps",
        },
    ],
    knownBugs: [],
};
