/**
 * Set what a higher edge weight means: the Data place's Fields list takes the edge weight column, its
 * "Higher means" choice (closer, farther or capacity) is written to the graph's settings, and a run
 * made after it records the meaning it read
 * (design/user-research/app-coverage/acceptance/common-functionality.md, "Set what a higher edge weight means").
 */
import assert from "node:assert/strict";

import { analyze, openSample } from "../steps.mjs";

const SAMPLE = "Les Miserables";
// the sample's edge column counting the chapters two characters share
const WEIGHT = "shared_chapters";

/**
 * Data, then "+" beside the edges' fields, Weight (the column it offers is the sample's only number
 * column), then a choice in Higher means.
 * @param u the user's hands
 * @param choice the choice as the control shows it: "closer", "farther" or "capacity"
 */
async function higherMeans(u, choice) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    await u.click("Add to edge attributes");
    await u.page.getByRole("menuitem", { name: "Weight", exact: true }).click();
    const meaning = u.page.getByRole("radiogroup", { name: "Higher means, edge weight" });
    // the segmented control's radio input is drawn under its label: a user clicks the label
    await meaning.getByText(choice, { exact: true }).click();
}

/**
 * One meaning: open the sample, set the weight and its meaning, then run Louvain, which reads weights.
 * @param choice the choice as the control shows it
 * @param meaning what graphty-element calls it
 * @returns the case
 */
const meaningCase = (choice, meaning) => ({
    name: choice.charAt(0).toUpperCase() + choice.slice(1),
    async walk(u) {
        await u.step(`open the ${SAMPLE} sample`, () => openSample(u, SAMPLE));
        await u.step(`Data, edge Weight, then Higher means ${choice}`, () => higherMeans(u, choice));
        await u.step("Analyze, then Run Louvain", () => analyze(u, "Louvain"));
    },
    checks: {
        [`the graph's settings say a higher ${WEIGHT} means ${meaning}`]: async (g) =>
            assert.deepEqual(
                await g.session((s) => [
                    s.config.data.knownFields.edgeWeightMeaning,
                    s.data.attributes().find((a) => a.kind === "edge" && a.roles?.includes("weight"))?.name,
                ]),
                [meaning, WEIGHT],
            ),
        [`Higher means shows ${choice} checked`]: async (g) =>
            assert.ok(
                await g.page
                    .getByRole("radiogroup", { name: "Higher means, edge weight" })
                    .getByRole("radio", { name: choice, exact: true })
                    .isChecked(),
            ),
        [`the Louvain run made after it records that ${WEIGHT} means ${meaning}`]: async (g) => {
            const read = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const caveats = run?.record.caveats;
                return {
                    status: run?.status,
                    weight: caveats?.weight ?? null,
                    skipped: caveats?.weightSkipped?.params ?? null,
                };
            });
            assert.equal(read.status, "succeeded");
            const named = read.weight ?? read.skipped;
            assert.deepEqual(
                { attribute: named?.attribute, meaning: named?.meaning },
                { attribute: WEIGHT, meaning },
                JSON.stringify(read),
            );
        },
    },
});

export default {
    id: "set-edge-weight-meaning",
    name: "Set what a higher edge weight means",
    cases: [meaningCase("closer", "strength"), meaningCase("farther", "distance"), meaningCase("capacity", "capacity")],
};
