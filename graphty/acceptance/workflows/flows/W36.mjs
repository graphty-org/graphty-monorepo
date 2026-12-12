/**
 * W36 Digital-Trace Networks in Communication and Political Science (Summary): a retweet network of
 * 615 accounts and 8,142 timed retweets, cut to the giant component and the active accounts,
 * laid out, grouped by Louvain and measured by in-degree, with the retweet times as the time field.
 * The walk opens Settings > Performance to read where GPU acceleration stands for the large graph,
 * then shows the legend.
 *
 * Fixture: fixtures/retweets.csv (source, target, time), one row per edge of
 * graphty/public/samples/campus-contacts.json, read as directed (source retweets target).
 *
 * Against the plan: the app's Run of Degree adds a layer that paints node color above the
 * Everything layer and the Louvain groups, so the prepare switches that layer off, as a reader
 * would, for color by group to show.
 *
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W36.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { legend } from "../steps.mjs";

// the data files beside the tests (a test may not import the runner, which imports it)
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));

export default {
    id: "W36",
    name: "Digital-Trace Networks in Communication and Political Science (Summary)",
    data: "fixtures/retweets.csv: 8,142 timed retweets among 615 accounts, directed",

    async prepare(p) {
        await p.openFile("retweets.csv");
        await p.session(
            async (s, edges) => {
                // load-tables-with-column-roles: From, To and Time, directed
                const draft = await s.data.prepare(
                    { config: { file: new File([edges], "retweets.csv", { type: "text/csv" }) }, name: "retweets.csv" },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: { rowsAre: "edges", source: "source", target: "target", time: "time" },
                    directed: true,
                    mode: "replace",
                });
                // add-a-filter-card, twice: the giant component, then the accounts of degree 3 or more
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "member", of: "largest-component" },
                    name: "Giant component",
                });
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "degree", min: 3 },
                    name: "Active accounts",
                });
                // apply-a-layout: force, ForceAtlas2, the app's starting seed
                await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
                await s.layout.settle();
                // run-an-algorithm: Louvain (seeded) and Degree (in), with the style the app's Run passes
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
                const degree = s.runs.start("degree", { direction: "in" }, { style: style("Degree") });
                await degree;
                // the Degree run's own layer paints node color above the Everything layer (the app's Run
                // suggests it), so the reader switches it off for the binding to show
                for (const id of s.runs.layers(degree.id)?.present ?? []) await s.styles.update(id, { enabled: false });
                // bind-a-node-style-to-a-column: color by the Louvain group, size by in-degree
                for (const [channel, run, field] of [
                    ["node.color", louvain.id, "group"],
                    ["node.size", degree.id, "value"],
                ]) {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                    const proposal = s.styles.proposeEncoding({ run, field, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding for ${run}: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
                }
                // declare-a-field-role: the retweet times
                await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
            },
            readFileSync(`${FIXTURES}retweets.csv`, "utf8"),
        );
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
        // left open: the check reads the section's words
        await u.step("2. Render the large graph and keep it responsive: Settings, Performance", async () => {
            await u.key("Control+Comma");
            const dialog = u.page.getByRole("dialog", { name: "Settings" });
            await dialog.getByText("Performance", { exact: true }).first().click();
            await dialog.getByRole("region", { name: "Performance" }).getByText("GPU acceleration").waitFor();
        });
    },

    checks: {
        "the graph is 615 accounts and 8,142 retweets, with no too-large card": async (g) => {
            // the whole graph: with the filter cards on, the element's readers count only what is shown
            assert.deepEqual(await g.session((s) => s.data.count({ scope: "graph" })), { nodes: 615, edges: 8142 });
            assert.equal(await g.page.getByText(/too large/i).count(), 0);
        },
        "Settings > Performance showed where acceleration stands, as the element reports it": async (g) => {
            const state = await g.element((element) => element.session.capabilities.acceleration?.state ?? null);
            const line = await g.page
                .getByRole("dialog", { name: "Settings" })
                .getByRole("region", { name: "Performance" })
                .getByText(/^Now: /)
                .innerText();
            // the words graphty/src/workspace/settings/SettingsDialog.tsx writes for each state
            if (state === "active" || state === "idle") assert.match(line, /^Now: on\b/);
            else if (state === "off") assert.equal(line, "Now: off");
            else assert.match(line, /^Now: off\. /, `state ${state}: ${line}`);
        },
        "what is shown is one component of accounts with degree 3 or more": async (g) => {
            const facts = await g.session((s) => {
                const shown = s.data.nodes({ scope: "visible" }).map((n) => n.id);
                const degree = new Map(shown.map((id) => [id, 0]));
                // the Degree card counts a node's edges in the whole graph, not only the shown ones
                for (const e of s.data.edges({ scope: "graph" })) {
                    if (degree.has(e.source)) degree.set(e.source, degree.get(e.source) + 1);
                    if (degree.has(e.target)) degree.set(e.target, degree.get(e.target) + 1);
                }
                return {
                    count: shown.length,
                    components: s.data.statistics({ scope: "visible" }).components.count,
                    low: [...degree].filter(([, d]) => d < 3).map(([id]) => id),
                };
            });
            assert.ok(facts.count > 0);
            assert.equal(facts.components, 1);
            assert.deepEqual(facts.low, []);
        },
        "every shown account has a Louvain group and an in-degree": async (g) => {
            const missing = await g.session((s) => {
                const louvain = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "louvain");
                const degree = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "degree");
                return s.data
                    .nodes({ scope: "visible" })
                    .filter(
                        (n) =>
                            typeof s.results.get(louvain.id).node(n.id)?.group !== "number" ||
                            typeof s.results.get(degree.id).node(n.id)?.value !== "number",
                    )
                    .map((n) => n.id);
            });
            assert.deepEqual(missing, []);
        },
        "color is one per group and size grows with in-degree": async (g) => {
            const facts = await g.session((s) => {
                const louvain = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "louvain");
                const degree = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "degree");
                return s.data.nodes({ scope: "visible" }).map((n) => {
                    const merged = s.styles.explain({ node: n.id }).merged;
                    const color = merged["node.color"];
                    return {
                        group: s.results.get(louvain.id).node(n.id).group,
                        degree: s.results.get(degree.id).node(n.id).value,
                        color: color && typeof color === "object" && "hex" in color ? color.hex : (color ?? null),
                        size: merged["node.size"] ?? null,
                    };
                });
            });
            assert.deepEqual(
                facts.filter((f) => f.color === null || f.size === null),
                [],
                "every node has a look",
            );
            const byGroup = {};
            for (const f of facts) {
                byGroup[f.group] ??= new Set();
                byGroup[f.group].add(f.color);
            }
            for (const [group, set] of Object.entries(byGroup))
                assert.equal(set.size, 1, `group ${group} has one color`);
            const sorted = [...facts].sort((a, b) => a.degree - b.degree);
            for (let i = 1; i < sorted.length; i++)
                assert.ok(sorted[i].size >= sorted[i - 1].size, "size follows in-degree");
        },
        "the Degree run is in-degree, and its Top 10 names the most retweeted accounts": async (g) => {
            const facts = await g.session((s) => {
                const degree = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "degree");
                const result = s.results.get(degree.id);
                const shown = s.data.nodes({ scope: "visible" }).map((n) => n.id);
                // in-degree worked out from the shown retweets: how many accounts retweeted each one. Every
                // run counts a group of parallel edges once (graphty-element/src/algorithms/DegreeAlgorithm.ts),
                // so repeated retweets between the same two accounts count once
                const retweeters = new Map(shown.map((id) => [id, new Set()]));
                for (const e of s.data.edges({ scope: "visible" })) retweeters.get(e.target)?.add(e.source);
                const inDegree = new Map([...retweeters].map(([id, from]) => [id, from.size]));
                return {
                    wrong: shown
                        .filter((id) => result.node(id)?.value !== inDegree.get(id))
                        .slice(0, 5)
                        .map((id) => [id, result.node(id)?.value, inDegree.get(id)]),
                    top: result.top("value", 10).entries.map((e) => [e.id, e.value]),
                    inDegree: [...inDegree],
                };
            });
            assert.deepEqual(facts.wrong, [], "the Degree value of each shown account is its in-degree");
            const inDegree = new Map(facts.inDegree);
            const best = [...inDegree.values()].sort((a, b) => b - a).slice(0, 10);
            assert.ok(facts.top.length > 0, "the Top 10 lists accounts");
            // a tie group is taken whole only when it fits, so the Top 10 can be shorter than 10
            assert.deepEqual(
                facts.top.map(([, v]) => v),
                best.slice(0, facts.top.length),
            );
            for (const [id, value] of facts.top) assert.equal(inDegree.get(id), value, `${id} in the Top 10`);
        },
        "the time field is the retweet time, and a narrower window holds fewer retweets": async (g) => {
            const facts = await g.session(async (s) => {
                const extent = s.time.extent();
                await s.time.window({ from: extent.from, to: extent.from + (extent.to - extent.from) / 4 });
                return { field: s.time.field, inside: s.time.inside.edges, timed: extent.edges.timed };
            });
            assert.equal(facts.field.edges.start.replace(/^data\./, ""), "time");
            assert.ok(facts.inside > 0 && facts.inside < facts.timed, JSON.stringify(facts));
        },
        "the legend lists the groups": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            assert.match(await region.innerText(), /Group 1/);
        },
    },

    pending: [
        {
            step: 12,
            action: "Project account-by-hashtag two-mode data to co-hashtag account links",
            reason: "missing capability bipartite-projection of a loaded graph: projection only through a join from a table",
        },
    ],
    knownBugs: [],
};
