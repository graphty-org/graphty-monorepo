/**
 * W27 Handling Non-Respondents and Partial Responses: a message network with a respondents table
 * joined on, the non-respondents marked and filtered out, the overview compared with and without
 * them, and the legend. The test prepares the join, the layer and the card, then walks the
 * comparison (the measures under each treatment are this workflow's deliverable) and the legend;
 * coding unobserved dyads as missing is pending.
 *
 * Data: design/ui/studio/tool/files/messages.csv (p01 to p13) and fixtures/respondents.csv
 * (id,respondent; false for p04, p09 and p13).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W27.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { showLegend } from "../prepare-analysis.mjs";
import { graphValues, place, useFilter } from "../steps.mjs";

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

const NON_RESPONDENTS = ["p04", "p09", "p13"];

/**
 * A Values tab section's Nodes, Edges and Density, as a reader sees them.
 * @param page the page
 * @param section the section's name: "Overview", or "Full graph" while a filter is on
 * @returns the three texts, by name
 */
async function measuresIn(page, section) {
    const overview = page.getByRole("group", { name: section });
    const text = async (name) =>
        (await overview.getByRole("group", { name, exact: true }).innerText()).replace(name, "").trim();
    return { Nodes: await text("Nodes"), Edges: await text("Edges"), Density: await text("Density") };
}

export default {
    id: "W27",
    name: "Handling Non-Respondents and Partial Responses",
    data: "messages.csv (from,to,emails; p01 to p13) and fixtures/respondents.csv (id,respondent; false for p04, p09, p13)",

    async prepare(p) {
        await p.openFile("messages.csv");
        await p.session(
            async (s, [messages, respondents]) => {
                const table = new File([messages], "messages.csv", { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file: table }, name: table.name }, { guess: "values" });
                await draft.load({ mapping: { source: "from", target: "to", weight: "emails" }, mode: "replace" });
                const file = new File([respondents], "respondents.csv", { type: "text/csv" });
                // joined through a draft onto the graph: session.data.import drops a join choice
                // (issue #11096)
                const joined = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
                await joined.load({ join: { keys: [{ file: "id", graph: "id" }], columns: ["respondent"] } });
                const none = "data.respondent == `false` || data.respondent == 'false'";
                await s.styles.add({
                    name: "Non-respondents",
                    target: "node",
                    selector: { match: "expression", where: none },
                    set: { "node.color": "#999999" },
                });
                await s.visibility.addCondition({
                    effect: "exclude",
                    rule: { kind: "expression", where: none },
                    name: "Respondents only",
                });
            },
            [textOf("messages.csv"), textOf("respondents.csv")],
        );
    },

    async walk(u) {
        const overview = u.page.getByRole("group", { name: "Overview" });
        /**
         * Switch the 'Respondents only' card in the Data place, then read the Overview again in the
         * Graph place (the Data place replaced its "Graph <name>" button).
         * @param on the card's new state
         */
        const respondentsOnly = async (on) => {
            await place(u, "Data");
            await useFilter(u, "Respondents only", on);
            await place(u, "Graph");
            await graphValues(u);
            // while a filter is on, the Overview counts what is showing, "10 of 13"
            // (graphty/src/workspace/inspector/GraphValues.tsx). hasText reads the row's text content,
            // where the name and the value run together ("Nodes showing10 of 13"), so the number is
            // bounded by "not a digit" rather than a word boundary.
            await (
                on
                    ? overview
                          .getByRole("group", { name: "Nodes showing", exact: true })
                          .filter({ hasText: /(?<!\d)10 of 13(?!\d)/ })
                    : overview.getByRole("group", { name: "Nodes", exact: true }).filter({ hasText: /(?<!\d)13(?!\d)/ })
            ).waitFor();
        };
        await u.step("6. Compare the overview with and without the non-respondent filter", async () => {
            await graphValues(u);
            await overview
                .getByRole("group", { name: "Nodes showing", exact: true })
                .filter({ hasText: /(?<!\d)10 of 13(?!\d)/ })
                .waitFor();
            // the card off: the Overview reads the whole graph, its density included
            await respondentsOnly(false);
            await overview.getByRole("group", { name: "Density", exact: true }).waitFor();
            // and on again, so the checks read the Overview with the treatment applied
            await respondentsOnly(true);
        });
        await u.step("8. Show the legend, with the non-respondents drawn while the card is off", async () => {
            // the legend lists only rows that are drawn: the card hides every non-respondent, so the
            // 'Non-respondents' row shows in the legend only while the card is off
            await respondentsOnly(false);
            await showLegend(u, ["Non-respondents"]);
            await respondentsOnly(true);
            await u.page
                .getByRole("region", { name: "Legend" })
                .getByText("Non-respondents")
                .first()
                .waitFor({ state: "detached" });
            // With its only keyed row hidden, the key closes unless the reader asked for it: the
            // Legend button read pressed while the row was drawn, so the first showLegend never
            // clicked it (graphty/src/workspace/canvas/CanvasOverlays.tsx, keyed || legendAsked).
            // The reader presses Legend now to see the key with the card on.
            await showLegend(u);
        });
    },

    checks: {
        "with the card on, the Overview shows the density of the 10 nodes showing": async (g) => {
            const on = await g.session((s) => s.data.statistics({ scope: "visible" }));
            const density = g.page
                .getByRole("group", { name: "Overview" })
                .getByRole("group", { name: "Density", exact: true });
            assert.equal(on.nodeCount, 10);
            assert.equal(await density.count(), 1, "the Overview shows no Density while the card is on");
            const shown = Number((await density.innerText()).replace("Density", "").trim());
            assert.ok(Math.abs(shown - on.density) < 1e-3, `${shown} is ${on.density}`);
        },
        "the whole graph's measures, 13 nodes, read under Full graph and differ from what is showing": async (g) => {
            const [all, on] = await g.session((s) => [
                s.data.statistics({ scope: "all" }),
                s.data.statistics({ scope: "visible" }),
            ]);
            const read = await measuresIn(g.page, "Full graph");
            assert.equal(read.Nodes, "13");
            assert.equal(Number(read.Edges), all.edgeCount);
            assert.ok(Math.abs(Number(read.Density) - all.density) < 1e-3, `${read.Density} is ${all.density}`);
            assert.ok(Math.abs(all.density - on.density) > 1e-3, "the treatment changes the density");
        },
        "the 'Respondents only' card is on again": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.visibility.conditions.filter((c) => c.name === "Respondents only").map((c) => c.on),
                ),
                [true],
            ),
        "the 'Non-respondents' layer colors exactly p04, p09 and p13": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "graph" })
                        .filter((n) =>
                            s.styles.explain({ node: n.id }).contributions.some((c) => c.name === "Non-respondents"),
                        )
                        .map((n) => n.id)
                        .sort(),
                ),
                NON_RESPONDENTS,
            ),
        "every node carries respondent": async (g) =>
            assert.equal(
                await g.session(
                    (s) =>
                        s.data
                            .nodes({ scope: "graph" })
                            .filter((n) => n.respondent === undefined || n.respondent === null).length,
                ),
                0,
            ),
        "with the card on, the Legend region is shown and no longer lists the hidden non-respondents": async (g) => {
            const legend = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await legend.isVisible());
            assert.doesNotMatch(await legend.innerText(), /Non-respondents/);
        },
    },

    pending: [
        {
            step: 7,
            action: "Code unobserved dyads as missing and impute ties",
            reason: "capability missing-tie-states is missing in the app: no missing-tie state or imputation",
        },
    ],
    knownBugs: [
        {
            check: "with the card on, the Overview shows the density of the 10 nodes showing",
            bug: 11398,
        },
    ],
};
