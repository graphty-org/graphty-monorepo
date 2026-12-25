/**
 * W52 CiteSpace Co-citation with Time Slicing, Bursts and Timeline: Paper citations sliced by
 * publication year in a growing window, cut to the well-cited papers, clustered by Louvain, measured
 * by betweenness, placed in columns by year and colored by cluster. The walk does this workflow's
 * own labeling step: it opens the largest cluster's profile, reads its most over-represented value
 * and renames the cluster's layer to it. Web of Science readers, the cluster timeline view and burst
 * detection are pending.
 *
 * Against the plan: the time window never hides anything (graphty-element/src/session/visibility/
 * VisibilityApi.ts), so the growing window is read from the timeline's count of what is inside it
 * (session.time.inside), not from the visible nodes.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W52.
 */
import assert from "node:assert/strict";

import { legend } from "../steps.mjs";

const inspectorOf = (page) => page.getByRole("complementary", { name: "Inspector" });

// the largest cluster's over-represented values (adjusted p under 0.05), as graphty-element finds them,
// recorded by the prepare: the profile should list them, and the reader names the cluster by the first
let profile = null;

/**
 * Data place > Calculated, the Louvain result, then its group whose row starts with a name.
 * @param u the user's hands
 * @param group the group's row name, or its start
 */
async function openGroup(u, group) {
    await u.page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }).click();
    await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
    await u.page
        .getByRole("region", { name: "Data place" })
        .getByRole("button", { name: /^Louvain( |$)/ })
        .first()
        .click();
    await inspectorOf(u.page).getByRole("tab", { name: "Values", exact: true }).click();
    await inspectorOf(u.page)
        .getByRole("button", { name: new RegExp(String.raw`^${group} \d`) })
        .click();
    await inspectorOf(u.page).getByRole("tab", { name: "Values", exact: true }).click();
}

export default {
    id: "W52",
    name: "CiteSpace Co-citation with Time Slicing, Bursts and Timeline",
    data: "Sample: Paper citations (159 nodes, 453 directed edges; node columns year 1995-2024, topic)",

    async prepare(p) {
        await p.openSample("Paper citations");
        profile = await p.session(async (s) => {
            // declare-a-field-role and move-the-timeline-window: the year, one year at a time, growing
            await s.time.setField({ nodes: { start: "data.year", unit: "year" } });
            // a year column reads as calendar years, so the window's bounds are instants (epoch
            // milliseconds, or text Date.parse reads) and a step of one year is the calendar step
            // "year", never the number 1 (one millisecond)
            await s.time.setSettings({ step: "year", mode: "cumulative" });
            await s.time.window({ from: "1995", to: "1996", step: "year", mode: "cumulative" });
            // add-a-filter-card: papers cited 3 or more times
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "degree", min: 3, direction: "in" },
                name: "Well cited",
            });
            // run-an-algorithm: Louvain (seeded) and Betweenness, with the style the app's Run passes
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
            const louvain = s.runs.start("louvain", {}, { seed: 1, style: style("Louvain") });
            await louvain;
            const betweenness = s.runs.start("betweenness", {}, { style: style("Betweenness") });
            await betweenness;
            // the reader measures with Betweenness but colors by cluster: the run's own color layer,
            // which would paint over the clusters' layers and fill the legend, is turned off (the
            // hideRunLayers way)
            for (const layer of s.styles.list())
                if (layer.source?.by === "run" && layer.source.runId === betweenness.id)
                    await s.styles.update(layer.id, { enabled: false });
            // apply-a-layout: Columns by group, on the year
            await s.layout.set("layers", { options: { groupBy: "year" } });
            await s.layout.settle();
            // bind-a-node-style-to-a-column: node color by the Louvain group
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({ run: louvain.id, field: "group", channel: "node.color" });
            if (!proposal.ok) throw new Error(`no color binding for the Louvain groups: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
            const largest = s.results.get(louvain.id).summary().groups[0].group;
            const over = (
                s.data.overRepresented(s.results.path(louvain.id, "group")).groups.find((g) => g.group === largest)
                    ?.values ?? []
            ).filter((row) => row.adjustedP < 0.05);
            return {
                // the profile lists the first 10
                over: over.slice(0, 10).map((row) => String(row.value)),
                topics: over.filter((row) => row.path === "data.topic").map((row) => String(row.value)),
            };
        });
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
        await u.step("7. Profile and rename clusters: Group 1's profile, then F2 with its dominant topic", async () => {
            if (profile.topics.length === 0)
                throw new Error("graphty-element finds no topic over-represented in Group 1");
            await openGroup(u, "Group 1");
            await inspectorOf(u.page).getByRole("group", { name: "Members" }).getByRole("button").first().waitFor();
            // the reader names the cluster by its first over-represented topic's first word ("networks").
            // The app's group profile never lists those values for a group that has a layer (issue 11089),
            // so the name is the one graphty-element finds; the check below asks the profile for it
            const label = profile.topics[0].replaceAll(/\s+/g, " ").trim().split(" ")[0];
            await u.page
                .getByRole("toolbar", { name: "Places" })
                .getByRole("button", { name: "Graph", exact: true })
                .click();
            await u.page.getByRole("treeitem", { name: /^Group 1,/ }).click();
            await u.key("F2");
            await u.page.getByRole("textbox", { name: "Layer name" }).waitFor();
            await u.key("Control+a");
            await u.type(label);
            await u.key("Enter");
            await u.page.getByRole("treeitem", { name: new RegExp(`^${label},`) }).waitFor();
            // back to the cluster's profile (the layer row is open now), which the check reads
            await openGroup(u, "Group 1");
            await inspectorOf(u.page).getByRole("group", { name: "Members" }).getByRole("button").first().waitFor();
        });
    },

    checks: {
        "the largest cluster's layer is renamed to a topic, and the legend shows the new name": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "louvain");
                const result = s.results.get(run.id);
                const largest = result.summary().groups[0].group;
                const topics = s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => result.node(n.id)?.group === largest)
                    .map((n) => String(n.topic));
                return { names: s.styles.list().map((l) => l.name), topics };
            });
            assert.ok(!facts.names.includes("Group 1"), JSON.stringify(facts.names));
            const renamed = facts.names.find((name) => facts.topics.some((t) => t.startsWith(name)));
            assert.ok(renamed, `a layer is named for a topic of the cluster: ${JSON.stringify(facts)}`);
            assert.match(await g.page.getByRole("region", { name: "Legend" }).innerText(), new RegExp(renamed));
        },
        "7. Group 1's profile shows its size and lists its over-represented values": async (g) => {
            const inspector = inspectorOf(g.page);
            assert.ok(
                await inspector
                    .getByRole("group", { name: "Summary" })
                    .getByRole("button", { name: /^Size/ })
                    .isVisible(),
                "the profile's Size row, which selects the group's members",
            );
            // counted first: reading a section that is not there would wait for it
            const section = inspector.getByRole("group", { name: "Over-represented", exact: true });
            assert.ok((await section.count()) > 0, "the profile has an Over-represented section");
            const text = await section.innerText();
            for (const value of profile.over) assert.ok(text.includes(value), `Over-represented lists ${value}`);
        },
        "the time field is the year, and each step of the growing window takes in the next year's papers": async (
            g,
        ) => {
            const steps = await g.session(async (s) => {
                await s.time.window({ from: "1995", to: "1996", step: "year", mode: "cumulative" });
                const byYear = {};
                for (const n of s.data.nodes()) byYear[n.year] = (byYear[n.year] ?? 0) + 1;
                const out = [];
                for (let k = 0; k < 4; k++) {
                    if (k > 0) await s.time.stepBy(1);
                    out.push({ from: s.time.current.from, to: s.time.current.to, inside: s.time.inside.nodes });
                }
                return { field: s.time.field, steps: out, byYear };
            });
            assert.equal(steps.field.nodes.start.replace(/^data\./, ""), "year");
            // the window's bounds are instants (epoch milliseconds, or text Date.parse reads): a year
            // is read back from its first millisecond
            const yearOf = (instant) => new Date(instant).getUTCFullYear();
            for (let k = 1; k < steps.steps.length; k++) {
                const [a, b] = [steps.steps[k - 1], steps.steps[k]];
                assert.equal(yearOf(b.from), 1995, `the window grows from 1995: ${JSON.stringify(steps.steps)}`);
                assert.equal(yearOf(b.to), yearOf(a.to) + 1, `each step adds one year: ${JSON.stringify(steps.steps)}`);
                const added = steps.byYear[yearOf(a.to)] ?? 0;
                assert.equal(
                    b.inside - a.inside,
                    added,
                    `the step to ${yearOf(b.to)} takes in the ${added} papers of ${yearOf(a.to)}`,
                );
            }
        },
        "every shown paper is cited 3 or more times and has a Louvain group and a Betweenness value": async (g) => {
            const rows = await g.session((s) => {
                const lv = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "louvain").id;
                const bt = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "betweenness").id;
                const cited = new Map();
                // a degree card counts citations over the whole graph, not only among the shown papers
                for (const e of s.data.edges({ scope: "graph" })) cited.set(e.target, (cited.get(e.target) ?? 0) + 1);
                return s.data.nodes({ scope: "visible" }).map((n) => ({
                    id: n.id,
                    cited: cited.get(n.id) ?? 0,
                    group: s.results.get(lv).node(n.id)?.group,
                    betweenness: s.results.get(bt).node(n.id)?.value,
                }));
            });
            assert.ok(rows.length > 0);
            for (const r of rows) {
                assert.ok(r.cited >= 3, JSON.stringify(r));
                assert.equal(typeof r.group, "number", JSON.stringify(r));
                assert.equal(typeof r.betweenness, "number", JSON.stringify(r));
            }
        },
        "papers of one year share a column, and x increases with year": async (g) => {
            const byYear = await g.session((s) => {
                const out = {};
                for (const n of s.data.nodes()) {
                    out[n.year] ??= new Set();
                    out[n.year].add(Math.round(s.positions.get(n.id).x * 1000));
                }
                return Object.entries(out).map(([year, xs]) => [Number(year), [...xs]]);
            });
            for (const [year, xs] of byYear) assert.equal(xs.length, 1, `year ${year}: ${xs}`);
            const sorted = byYear.sort((a, b) => a[0] - b[0]).map(([, xs]) => xs[0]);
            assert.ok(
                sorted.every((x, i) => i === 0 || x > sorted[i - 1]),
                `columns left to right by year: ${JSON.stringify(sorted)}`,
            );
        },
    },

    pending: [
        {
            step: 1,
            action: "Load Web of Science / Scopus export files (many batch files) and deduplicate",
            reason: "missing: no Web of Science or Scopus reader and no deduplication",
        },
        {
            step: 10,
            action: "One row per cluster with x by year (timeline view)",
            reason: "missing: no cluster-per-row timeline layout (x by year, one row per cluster)",
        },
        { step: 11, action: "Detect citation bursts", reason: "missing: no citation burst detection" },
    ],
    knownBugs: [{ check: "7. Group 1's profile shows its size and lists its over-represented values", bug: 11089 }],
};
