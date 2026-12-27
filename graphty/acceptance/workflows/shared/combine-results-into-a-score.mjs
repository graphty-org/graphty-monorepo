/**
 * Combine results into a score: a result's "Combine into a score..." in the Data place's Calculated
 * tab makes a computed column from finished results and their weights; each node's score is the sum
 * of each result rescaled to 0..1 (lowest 0, highest 1) times its weight, as graphty-element
 * documents deriveScore
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Combine results into a score").
 */
import assert from "node:assert/strict";

import { analyze, openSample } from "../steps.mjs";

const SAMPLE = "Florentine families";

/**
 * Data, Calculated, the first result's menu, then "Combine into a score...".
 * @param u the user's hands
 * @param first the result whose menu opens the dialog
 */
async function openScore(u, first) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.click(`More for ${first}`);
    await u.page.getByRole("menuitem", { name: "Combine into a score...", exact: true }).click();
}

/**
 * A spin box's value replaced with a typed one.
 * @param u the user's hands
 * @param box the box's locator
 * @param value what to type
 */
async function retype(u, box, value) {
    await box.click();
    await u.key("Control+a");
    await u.type(value);
}

/**
 * The score dialog filled in: each further metric added and picked, every weight typed, the name
 * typed, then Create.
 * @param u the user's hands
 * @param terms the metrics in order, the first already in the dialog: { name, weight }
 * @param name the score's name
 */
async function fillScore(u, terms, name) {
    const dialog = u.page.getByRole("dialog", { name: "Custom score" });
    for (const [i, term] of terms.entries()) {
        const n = i + 1;
        if (i > 0) {
            await dialog.getByRole("button", { name: "Add metric", exact: true }).click();
            const metric = dialog.getByRole("combobox", { name: `Metric ${n}`, exact: true });
            // a new metric starts on the next result not yet used; pick another only when it differs
            if ((await metric.inputValue()) !== term.name) {
                await metric.click();
                await u.page.getByRole("option", { name: term.name, exact: true }).click();
            }
        }
        await retype(u, dialog.getByRole("spinbutton", { name: `Weight ${n}`, exact: true }), String(term.weight));
    }
    await retype(u, dialog.getByRole("textbox", { name: "Name", exact: true }), name);
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
}

/**
 * In the page: each node's score and the values of each run the score combines.
 * @param s the session
 * @param arg what to read
 * @param arg.name the score's column
 * @param arg.keys the algorithms the score combines
 * @returns the computed columns' names, and per node its score and each run's value
 */
function scoreFacts(s, { name, keys }) {
    const results = keys.map((key) => s.runs.list().find((r) => r.algorithm === key)?.result);
    return {
        derived: s.data.derivedColumns().map((c) => c.name),
        rows: s.data.nodes().map((n) => ({
            id: String(n.id),
            score: n[name] ?? null,
            values: results.map((r) => r?.node(n.id)?.value ?? null),
        })),
    };
}

/**
 * One score: run each result from Analyze, open the dialog from the first, fill it in, and check
 * each node's score against the weighted sum of the rescaled results.
 * @param label the variant
 * @param terms { name (as Analyze and the dialog name it), key, weight }
 * @returns the case
 */
const scoreCase = (label, terms) => {
    const name = "Importance";
    return {
        name: label,
        async walk(u) {
            await u.step(`open the ${SAMPLE} sample`, () => openSample(u, SAMPLE));
            for (const term of terms) await u.step(`Analyze, then Run ${term.name}`, () => analyze(u, term.name));
            await u.step(`Data, Calculated, More for ${terms[0].name}, Combine into a score...`, () =>
                openScore(u, terms[0].name),
            );
            await u.step(`the metrics and weights, the name ${name}, then Create`, () => fillScore(u, terms, name));
        },
        checks: {
            [`a computed column ${name} exists`]: async (g) => {
                const { derived } = await g.session(scoreFacts, { name, keys: terms.map((t) => t.key) });
                assert.ok(derived.includes(name), `in ${JSON.stringify(derived)}`);
            },
            "each node's score is the weighted sum of its rescaled results": async (g) => {
                const { rows } = await g.session(scoreFacts, { name, keys: terms.map((t) => t.key) });
                const ranges = terms.map((_, i) => {
                    const values = rows.map((r) => r.values[i]);
                    return [Math.min(...values), Math.max(...values)];
                });
                for (const row of rows) {
                    const want = terms.reduce((sum, term, i) => {
                        const [lo, hi] = ranges[i];
                        return sum + term.weight * (hi === lo ? 0 : (row.values[i] - lo) / (hi - lo));
                    }, 0);
                    assert.ok(
                        typeof row.score === "number" && Math.abs(row.score - want) < 1e-9,
                        `${row.id}: score ${row.score}, expected ${want}`,
                    );
                }
            },
        },
    };
};

export default {
    id: "combine-results-into-a-score",
    name: "Combine results into a score",
    cases: [
        scoreCase("two results, equal weights", [
            { name: "Degree", key: "degree", weight: 1 },
            { name: "Betweenness", key: "betweenness", weight: 1 },
        ]),
        scoreCase("three results, unequal weights", [
            { name: "Degree", key: "degree", weight: 2 },
            { name: "Betweenness", key: "betweenness", weight: 1 },
            { name: "Closeness", key: "closeness", weight: 0.5 },
        ]),
    ],
};
