/**
 * W24 Condition Comparison - Disease vs Control Networks: a team network (condition A) and next
 * month's (condition B) joined by id in the join workspace, with Before and After flipped before the
 * join is committed, then the edges only B has marked and Degree run again. The test prepares
 * condition A, its Degree run and B staged (not joined), walks the join, then prepares the layer and
 * the second Degree run after it, and walks the legend. The Degree difference score and its card,
 * and the side-by-side view, are pending.
 *
 * This test needs graphty-element's source-steps experiment, which stages a second source instead
 * of opening the join screen: run it with `--features source-steps`. In a run without the
 * experiment the test opens team.csv and reports every step pending, naming the experiment.
 *
 * Data: design/ui/studio/tool/files/team.csv (12 people, 16 edges) and team-v2.csv (14 people, 21
 * edges: Kit-Nia, Mo-Abe, Mo-Di, Nia-Di and Nia-Mo added).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W24.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { canvasTool } from "../steps.mjs";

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

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

/** The five edges only team-v2.csv has, by their ends sorted. */
const ADDED = ["Kit|Nia", "Abe|Mo", "Di|Mo", "Di|Nia", "Mo|Nia"].sort();

/**
 * run-an-algorithm's prepared form, in the page: Degree started as the app's Analyze Run starts it
 * (graphty/src/workspace/analyze/run.ts), named as the plan names it.
 * @param s the workspace element's session
 * @param run the run's id and name: its own id, so a second Degree run is a run of its own and not
 *     the first one answered again
 * @returns the run's id
 */
async function degreeAs(s, run) {
    const [as, name] = run;
    const style = {
        name,
        groups: "layers",
        groupPalettes: s.catalog
            .palettes()
            .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
            .map((palette) => palette.id),
    };
    const started = await s.runs.start("degree", {}, { as, style });
    await s.runs.rename(started.runId, name);
    return started.runId;
}

/**
 * Picks an option of a select in the join workspace.
 * @param u the user's hands
 * @param modal the workspace
 * @param name the select's name
 * @param option the option's name, or the start of it
 */
async function choose(u, modal, name, option) {
    await modal.getByRole("combobox", { name }).click();
    await u.page
        .getByRole("option", { name: new RegExp(`^${option}( |$)`) })
        .first()
        .click();
}

const full = {
    id: "W24",
    name: "Condition Comparison - Disease vs Control Networks",
    data: "team.csv (source,target,weight; 12 people, 16 edges) as condition A and team-v2.csv (14 people, 21 edges) as condition B",

    async prepare(p) {
        await p.openFile("team.csv");
        const on = await p.session((s) => s.features.enabled.includes("source-steps"));
        assert.ok(on, "the app did not open with the source-steps experiment it was asked for");
        await p.session(async (s, text) => {
            const file = new File([text], "team.csv", { type: "text/csv" });
            const draft = await s.data.prepare({ config: { file }, name: file.name }, { guess: "values" });
            await draft.load({ mapping: { source: "source", target: "target", weight: "weight" }, mode: "replace" });
        }, textOf("team.csv"));
        await p.session(degreeAs, ["degree-team", "Degree (team)"]);
        // add-a-second-source, staged only: the walk joins it
        await p.session(async (s, text) => {
            const file = new File([text], "team-v2.csv", { type: "text/csv" });
            await s.data.stage({ config: { file }, name: file.name }, { guess: "values" });
        }, textOf("team-v2.csv"));
    },

    async walk(u) {
        await u.step(
            "3. Join the staged team-v2 network by id and flip Before / After in the join workspace before committing",
            async () => {
                await u.page
                    .getByRole("toolbar", { name: "Places" })
                    .getByRole("button", { name: "Data", exact: true })
                    .click();
                await u.page
                    .getByRole("region", { name: "Data place" })
                    .getByRole("button", { name: "Join", exact: true })
                    .click();
                const modal = u.page.getByRole("dialog", { name: "Join" });
                // team-v2 added as it is onto team: the ids team already has are the same nodes
                await choose(u, modal, "Source 1", "team-v2");
                await modal.getByRole("button", { name: "Add as is", exact: true }).click();
                await modal.getByRole("button", { name: "Merge", exact: true }).click();
                const side = modal.getByRole("radiogroup", { name: "Before / After" });
                // each side is drawn once its radio reads checked (the drawn edge counts, 16 and 21,
                // are not in the page's accessibility tree, and a walk cannot read the element)
                await side.getByText("Before", { exact: true }).click();
                await side.getByRole("radio", { name: "Before", checked: true }).waitFor();
                await side.getByText("After", { exact: true }).click();
                await side.getByRole("radio", { name: "After", checked: true }).waitFor();
                await modal.getByRole("button", { name: "Done" }).click();
                await modal.waitFor({ state: "hidden" });
            },
        );
        // The plan prepares the 'Only in team-v2' layer and Degree again after this join; a prepare
        // cannot follow a walked step, so the checks that read them make them first, once.
        await u.step("9. Show the legend", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
    },

    checks: {
        "after Done the merged graph has 21 edges, each carrying the sources it came from": async (g) => {
            const facts = await g.session((s) => ({
                edges: s.data.statistics({ scope: "all" }).edgeCount,
                sourced: s.data.edges().every((e) => (s.data.sourcesOf?.(e.id) ?? []).length > 0),
            }));
            assert.deepEqual(facts, { edges: 21, sourced: true });
        },
        "the 'Only in team-v2' layer colors exactly the 5 added edges": async (g) => {
            const painted = await g.session(async (s) => {
                // add-a-style-layer-with-a-condition, prepared after the walked join as the plan orders it
                if (!s.styles.list().some((l) => l.name === "Only in team-v2")) {
                    const v2 = s.data.sources().find((x) => x.name === "team-v2.csv").key;
                    const team = s.data.sources().find((x) => x.name === "team.csv").key;
                    await s.styles.add({
                        name: "Only in team-v2",
                        target: "edge",
                        selector: {
                            match: "rule",
                            where: {
                                kind: "all",
                                of: [
                                    { kind: "source", sources: [v2] },
                                    { kind: "not", of: { kind: "source", sources: [team] } },
                                ],
                            },
                        },
                        set: { "edge.color": "#D55E00" },
                    });
                }
                return s.data
                    .edges()
                    .filter((e) =>
                        s.styles.explain({ edge: e.id }).contributions.some((c) => c.name === "Only in team-v2"),
                    )
                    .map((e) => [String(e.source), String(e.target)].sort().join("|"))
                    .sort();
            });
            assert.deepEqual(painted, ADDED);
        },
        "'Degree (team)' and 'Degree (team-v2)' both exist as named runs": async (g) => {
            const names = await g.session(async (s) => {
                if (!s.runs.list().some((r) => r.record.name === "Degree (team-v2)")) {
                    const run = await s.runs.start(
                        "degree",
                        {},
                        { as: "degree-team-v2", style: { name: "Degree (team-v2)" } },
                    );
                    await s.runs.rename(run.runId, "Degree (team-v2)");
                }
                return s.runs
                    .list()
                    .map((r) => r.record.name)
                    .filter(Boolean)
                    .sort();
            });
            assert.deepEqual(names, ["Degree (team)", "Degree (team-v2)"]);
        },
        "the Legend region lists the 'Only in team-v2' layer": async (g) => {
            const legend = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await legend.isVisible());
            assert.match(await legend.innerText(), /Only in team-v2/);
        },
    },

    pending: [
        {
            step: 7,
            action: "Combine 'Degree (team-v2)' minus 'Degree (team)' into a 'Degree difference' score and keep the Top 5 by it ('Biggest change')",
            reason: "needs the 'Degree (team)' run, made before the join, to stay readable after the join; the plan cannot show that graphty-element keeps a pre-merge result valid across a merge",
        },
        {
            step: 12,
            action: "Show the two conditions side by side with synchronized positions",
            reason: "capability network-collection-small-multiples is missing in the app: one graph view at a time",
        },
    ],
    knownBugs: [],
};

// Without the experiment there is no staged source and no join workspace: only the base open runs.
const plain = {
    id: full.id,
    name: full.name,
    data: full.data,
    async prepare(p) {
        await p.openFile("team.csv");
    },
    async walk() {},
    checks: {
        "team.csv opens as 12 people and 16 edges": async (g) =>
            assert.deepEqual(await g.session((s) => [s.data.nodes().length, s.data.edges().length]), [12, 16]),
    },
    pending: [
        {
            step: 3,
            action: "Join the staged team-v2 network by id and flip Before / After in the join workspace before committing",
            reason: "needs the source-steps experiment: run with --features source-steps",
        },
        {
            step: 9,
            action: "Show the legend",
            reason: "it shows the 'Only in team-v2' layer, which needs the join of step 3",
        },
        ...full.pending,
    ],
    knownBugs: [],
};

export default SOURCE_STEPS ? full : plain;
