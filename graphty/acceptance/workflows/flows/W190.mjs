/**
 * W190 Finding Overloaded People and Change Agents from a Multiplex Survey: on the information
 * question, who is nominated most (in-degree), the people nominated at least twice selected, Ines
 * Castro's (p09) two-step reach as a filter, and a layer marking what Ines and Femi Adeyemi (p06)
 * reach in two steps. All of it is prepared through graphty-element; the walk shows the legend.
 * Access share, the formal-informal comparison, covering-set search, unknown ties, brokerage and the
 * transparency guard are missing in the app.
 *
 * The plan's rule "Degree (in) >= 2" is written with the Degree run's own query term
 * (session.results.term), as the selection's rule box writes it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-07.json, W190.
 */
import assert from "node:assert/strict";

import { toggleLegend } from "../steps.mjs";
import { fileText, legendMatches } from "../prepare-data.mjs";

export default {
    id: "W190",
    name: "Finding Overloaded People and Change Agents from a Multiplex Survey",
    data: "fixtures/nominations.csv (22 directed nominations) with fixtures/staff.csv (12 people) joined onto its nodes",

    async prepare(p) {
        await p.openFile("nominations.csv");
        await p.session(async (s, staff) => {
            const palettes = s.catalog
                .palettes()
                .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                .map((palette) => palette.id);
            const style = (name) => ({
                name,
                groups: "layers",
                groupName: ({ rank, taken }) => {
                    let n = rank;
                    while (taken.includes(`Group ${n}`)) n += 1;
                    return `Group ${n}`;
                },
                groupPalettes: palettes,
            });
            const bind = async (target, channel, spec) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const proposal = s.styles.proposeEncoding({ ...spec, channel });
                if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
            };
            await s.config.set({ data: { directed: true } });
            const file = new File([staff], "staff.csv", { type: "text/csv" });
            await (
                await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" })
            ).load({
                join: {
                    // node-values, as the join screen passes it: with id and manager both naming
                    // people, graphty-element's own guess for the staff list is a table of edges
                    shape: "node-values",
                    keys: [{ file: "id", graph: "id" }],
                    columns: ["name", "team", "manager", "level"],
                },
            });
            // add-a-filter-card: the information question only
            await s.visibility.addCondition({
                name: "Information question",
                effect: "keep",
                rule: { kind: "categories", attribute: "data.question", values: ["information"] },
            });
            const degree = await s.runs.start("degree", { direction: "in" }, { style: style("Degree") });
            // find-a-node: the rule "Degree (in) >= 2", selected
            await s.selection.apply({ where: `${s.results.term(degree.runId)} >= \`2\`` }, "replace", {
                cause: "user",
            });
            // filter-to-a-neighborhood: two steps around p09
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "neighborhood", seeds: ["p09"], depth: 2 },
            });
            // add-a-style-layer-with-a-condition: what p09 and p06 reach in two steps, orange
            await s.styles.add({
                name: "Change agents reach",
                target: "node",
                selector: { match: "rule", where: { kind: "neighborhood", seeds: ["p09", "p06"], depth: 2 } },
                set: { "node.color": "#FFA500" },
            });
            await bind("node", "node.size", { run: degree.runId, field: "value" });
            await bind("edge", "edge.color", { column: { kind: "edge", name: "question" } });
        }, fileText("staff.csv"));
    },

    async walk(u) {
        await u.step("17. Show the legend for the color and size encodings", async () => {
            await toggleLegend(u);
        });
    },

    checks: {
        "the Legend region is shown with edge color by question and node size by Degree": async (g) => {
            await legendMatches(g);
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const blocks = await g.session((s) =>
                s.styles.legend().map((b) => ({ channel: b.channel, path: JSON.stringify(b.field?.path ?? null) })),
            );
            assert.ok(
                blocks.some((b) => b.channel === "edge.color" && b.path.includes("question")),
                JSON.stringify(blocks),
            );
            assert.ok(
                blocks.some((b) => b.channel === "node.size" && b.path.includes("degree")),
                JSON.stringify(blocks),
            );
            // the Information question card hides every advice tie, and the legend lists only what
            // is drawn: information alone
            const question = await region.getByRole("group", { name: "Edge color: question", exact: true }).innerText();
            assert.ok(/\binformation\b/.test(question), `the legend lists information: ${question}`);
            assert.ok(!/\badvice\b/.test(question), `the legend lists no hidden advice tie: ${question}`);
        },
        "on the information question p09 is nominated 5 times, p03 and p06 twice": async (g) => {
            const inDegree = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                const result = s.results.get(run.id);
                return ["p09", "p03", "p06"].map((id) => result.node(id)?.value);
            });
            assert.deepEqual(inDegree, [5, 2, 2]);
        },
        "the rule selects exactly p03, p06 and p09": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.selection.nodes].sort()), ["p03", "p06", "p09"]),
        "the filter shows what p09 reaches in two steps": async (g) => {
            const { shown, reached } = await g.session(async (s) => ({
                shown: [...s.visibility.nodes].sort(),
                reached: [...(await s.selection.members({ neighborsOf: ["p09"], depth: 2 })).nodes].sort(),
            }));
            assert.deepEqual(shown, reached);
        },
        "the Change agents reach layer covers what p09 and p06 reach: all 13 nodes": async (g) => {
            const { matched, reached } = await g.session(async (s) => {
                const layer = s.styles.list().find((l) => l.name === "Change agents reach");
                return {
                    matched: s.styles.counts(layer.id, { scope: "graph" }).matched,
                    reached: (await s.selection.members({ neighborsOf: ["p09", "p06"], depth: 2 })).nodes.length,
                };
            });
            assert.equal(matched, reached);
            assert.equal(matched, 13);
        },
        "p09 is drawn largest": async (g) => {
            const sizes = await g.session((s) =>
                Object.fromEntries(
                    s.data.nodes().map((n) => [n.id, Number(s.styles.explain({ node: n.id }).merged["node.size"])]),
                ),
            );
            assert.equal(sizes.p09, Math.max(...Object.values(sizes)), JSON.stringify(sizes));
        },
    },

    pending: [
        {
            step: 6,
            action: "Compute each leader's share of nominators who want more access",
            reason: "missing capability: no access-share measure",
        },
        {
            step: 10,
            action: "Compare informal load with span of control on the reporting tree",
            reason: "missing capability: no formal-versus-informal comparison",
        },
        {
            step: 14,
            action: "Find the smallest set whose two-step reach covers a target share",
            reason: "missing capability: no covering-set search",
        },
        {
            step: 19,
            action: "Treat non-respondents as unknown ties",
            reason: "missing capability: no unknown-tie handling",
        },
        { step: 20, action: "Compute brokerage across units", reason: "missing capability: no brokerage measure" },
        {
            step: 21,
            action: "Show only what the agreed transparency level allows",
            reason: "missing capability: no audience-based transparency levels",
        },
    ],
    knownBugs: [],
};
