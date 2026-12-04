/**
 * W19 Network Evolution Analysis: a timed contact network read one month at a time, PageRank and
 * Louvain rerun for each window. The test prepares the time field, a sliding one-month window on
 * January, the layout, the two runs and the rerun policy, and walks the step that is this
 * workflow's deliverable: stepping the window forward in the Timeline and seeing the analysis rerun.
 * Matching communities across windows, small multiples and playback video are pending.
 *
 * Data: fixtures/contacts-timed.csv (source,target,start,end; 12 people, 40 rows across 2026-01 to
 * 2026-06), with one cluster (Kai, Lea, Max, Noa) whose six edges exist only in March.
 *
 * The time window never hides anything (graphty-element/src/session/visibility/VisibilityApi.ts), so
 * what a window holds is read from session.time, not from what is visible.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W19.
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

const CLUSTER = ["Kai", "Lea", "Max", "Noa"];

/** PageRank's values in the January window, read at the end of the prepare. */
let january;

export default {
    id: "W19",
    name: "Network Evolution Analysis",
    data: "fixtures/contacts-timed.csv (source,target,start,end; 12 people, 40 rows, 2026-01 to 2026-06; one cluster only in March)",

    async prepare(p) {
        await p.openFile("contacts-timed.csv");
        await p.session(async (s, text) => {
            const file = new File([text], "contacts-timed.csv", { type: "text/csv" });
            const draft = await s.data.prepare({ config: { file }, name: file.name }, { guess: "values" });
            await draft.load({ mapping: { source: "source", target: "target", time: "start" }, mode: "replace" });
            // declare-a-field-role: start and end, as dates
            await s.time.setField({ edges: { start: "data.start", end: "data.end" } }, { asDates: true });
            // move-the-timeline-window: one month, sliding, on January
            await s.time.setSettings({ step: "month", mode: "sliding" });
            await s.time.window({ from: "2026-01-01", to: "2026-01-31T23:59:59" });
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
            const style = (name) => ({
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
            });
            await s.runs.start("pagerank", {}, { style: style("PageRank") });
            await s.runs.start("louvain", {}, { seed: 1, style: style("Louvain") });
            // the per-window rerun policy
            await s.time.setSettings({ results: "rerun" });
        }, textOf("contacts-timed.csv"));
        january = await p.session((s) => {
            const result = s.results.get("pagerank");
            return Object.fromEntries(s.data.nodes().map((n) => [n.id, result.node(n.id)?.value ?? null]));
        });
    },

    async walk(u) {
        await u.step("8. Step the window forward and see the analysis rerun for the new window", async () => {
            // the dock's open state is the app's: a prepared time field does not open it, T does
            await u.key("t");
            const forward = u.page.getByRole("button", { name: "Step forward", exact: true });
            await forward.click();
            await forward.click();
        });
    },

    checks: {
        "the window is March 2026 after two steps from January": async (g) => {
            const current = await g.session((s) => s.time.current);
            assert.equal(new Date(current.from).toISOString().slice(0, 7), "2026-03");
            assert.equal(new Date(current.to).toISOString().slice(0, 7), "2026-03");
        },
        // the element keeps the column name without the data. prefix the field was set with
        "the time field is start with end": async (g) =>
            assert.deepEqual(await g.session((s) => [s.time.field?.edges?.start, s.time.field?.edges?.end]), [
                "start",
                "end",
            ]),
        "PageRank reran for the window: its values differ from January's on at least one node": async (g) => {
            const now = await g.session((s) => {
                const result = s.results.get("pagerank");
                return {
                    status: s.runs.get("pagerank").status,
                    values: Object.fromEntries(s.data.nodes().map((n) => [n.id, result.node(n.id)?.value ?? null])),
                };
            });
            assert.equal(now.status, "succeeded");
            assert.ok(
                Object.keys(now.values).some((id) => now.values[id] !== january[id]),
                "a value changed between January and March",
            );
        },
        "the March window holds the March-only cluster's six edges": async (g) => {
            const facts = await g.session((s, cluster) => {
                const { from, to } = s.time.current;
                const at = (text) => Date.parse(text);
                const inMarch = s.data.edges().filter((e) => at(e.start) <= to && at(e.end) >= from);
                return {
                    inside: s.time.inside?.edges,
                    expected: inMarch.length,
                    cluster: inMarch.filter((e) => cluster.includes(e.source) && cluster.includes(e.target)).length,
                };
            }, CLUSTER);
            assert.equal(facts.cluster, 6);
            assert.equal(facts.inside, facts.expected);
        },
        "Louvain also ran for the window, with a group on every node": async (g) => {
            const facts = await g.session((s) => ({
                status: s.runs.get("louvain").status,
                missing: s.data.nodes().filter((n) => s.results.get("louvain").node(n.id)?.group === undefined).length,
            }));
            assert.deepEqual(facts, { status: "succeeded", missing: 0 });
        },
    },

    pending: [
        {
            step: 10,
            action: "Match communities across windows (births, deaths, merges)",
            reason: "capability community-evolution-tracking is missing in the app: no cross-window matching",
        },
        {
            step: 11,
            action: "Show windows as small multiples",
            reason: "capability network-collection-small-multiples is missing in the app: one graph view at a time",
        },
        {
            step: 12,
            action: "Record timeline playback to video",
            reason: "capability playback-video-export is missing in the app: video only of camera tours",
        },
    ],
    knownBugs: [
        {
            // fixed on master by pull request 11276, which this branch does not hold yet
            check: "PageRank reran for the window: its values differ from January's on at least one node",
            bug: 11098,
        },
    ],
};
