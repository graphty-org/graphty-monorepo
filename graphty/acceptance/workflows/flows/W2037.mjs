/**
 * W2037 Find and Group the Case Law on One Provision: 60 decisions and 123 citations (weighted by
 * how often one decision cites another), the topic scores joined onto the decisions, kept to the
 * largest component, grouped twice with Leiden (weighted by the citation count and unweighted,
 * seed 1), the seed decision D07 found and selected, its weighted group's layer renamed "Privacy
 * cases" and node color bound to the weighted grouping. The walk profiles D07's group from the
 * weighted result: its Sizes row opens the group's layer (Privacy cases), whose Values tab lists its
 * Members; the layer's "Select what it paints" selects every member, and the Table dock shows them.
 * It then shows the legend. Weighting citations by topic similarity is pending.
 *
 * Data: fixtures/case-law-decisions.csv, fixtures/case-law-topics.csv and
 * fixtures/case-law-citations.csv (three citation clusters D01-D18, D19-D36, D37-D54, 40 citations
 * inside each and 3 between; D55-D60 cite nothing), built into fixtures/case-law.graphty.json by
 * fixtures/build-law-genealogy-evidence-projects.mjs.
 * Correction to the plan, from the source (graphty-element/src/session/runs/RunsApi.ts mintId): a run's
 * id stands for its algorithm over its scope, not its settings, so a second Leiden start over the
 * same filter re-runs the first in place (as the app's Analyze Run does) instead of keeping two
 * results. The prepare runs the unweighted grouping first and keeps its group count, then the
 * weighted one, which is the result the rest of the workflow reads; both counts are checked.
 *
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-16.json, W2037.
 */
import assert from "node:assert/strict";

import { bind, run } from "../fixtures/prepared-state.mjs";
import { legendNames } from "../prepare-analysis.mjs";
import { inspectorAction, legend, place, table } from "../steps.mjs";

/** The Leiden run's id, the unweighted grouping's group count and the rank of D07's group, set in the prepare. */
const RUNS = {};

export default {
    id: "W2037",
    name: "Find and Group the Case Law on One Provision",
    data: "fixtures/case-law.graphty.json: 60 decisions (date, title, topic_1-3) and 123 weighted citations",

    async prepare(p) {
        await p.openProject("case-law.graphty.json");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [60, 123]);
        assert.equal(await p.session((s) => typeof s.data.node("D07").topic_2), "number", "the topics are joined");
        await p.session((s) =>
            s.visibility.addCondition({
                effect: "keep",
                name: "Largest component",
                rule: { kind: "member", of: "largest-component" },
            }),
        );
        const unweighted = await run(p, "leiden", "Leiden", { weight: null }, { seed: 1 });
        RUNS.unweighted = await p.session((s, id) => {
            const r = s.results.get(id);
            return {
                groups: s.runs.get(id).result.summary().groupCount,
                grouped: s.data.nodes({ scope: "visible" }).filter((n) => r.node(n.id)?.group !== undefined).length,
            };
        }, unweighted);
        RUNS.weighted = await run(p, "leiden", "Leiden", { weight: "count" }, { seed: 1 });
        RUNS.rank = await p.session(async (s, id) => {
            await s.selection.apply({ nodes: ["D07"] }, "replace", { cause: "user" });
            // rename-a-style-layer: the weighted run's group layer that paints D07
            const own = new Set(
                s.styles
                    .list()
                    .filter((l) => l.source?.runId === id)
                    .map((l) => l.id),
            );
            const layer = s.styles
                .explain({ node: "D07" })
                .contributions.map((c) => s.styles.get(c.layerId))
                .find((l) => own.has(l?.id) && /^Group \d+$/.test(l.name));
            await s.styles.renameRow(layer.row ?? layer.id, "Privacy cases");
            const group = s.results.get(id).node("D07").group;
            return s.runs
                .get(id)
                .result.summary()
                .groups.find((g) => g.group === group).rank;
        }, RUNS.weighted);
        await bind(p, { channel: "node.color", run: RUNS.weighted, field: "group" });
    },

    async walk(u) {
        const inspector = u.page.getByRole("complementary", { name: "Inspector" });
        // a group that has its own layer opens that layer's row (graphty/src/workspace/inspector/
        // inspected.ts groupInspected), on its Style tab
        const openGroup = async () => {
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Calculated", exact: true }).click();
            await u.page
                .getByRole("list", { name: "Results" })
                .getByRole("button", { name: /^Leiden/ })
                .click();
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            await inspector.getByRole("heading", { name: "Sizes", level: 3 }).waitFor();
            await inspector.getByRole("button", { name: new RegExp(String.raw`^Group ${RUNS.rank}\b`) }).click();
            await inspector.getByRole("heading", { name: /^Privacy cases/, level: 2 }).waitFor();
        };
        await u.step("2. List the members of D07's community with date and title", async () => {
            // the layer's "Select what it paints" selects every member; it turns the inspector to the
            // selection, so the group's layer is opened again for its Members, on its Values tab
            await openGroup();
            await inspectorAction(u, "Select what it paints", "Layer actions");
            await openGroup();
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
            await inspector.getByRole("heading", { name: "Members", level: 3 }).waitFor();
            await table(u, "Nodes");
        });
        await u.step("3. Show the legend for the figure", () => legend(u));
    },

    checks: {
        "the group's Members lists its first 8, and Select what it paints selected every member, D07 among them":
            async (g) => {
                const members = await g.session((s, id) => {
                    const r = s.results.get(id);
                    const group = r.node("D07").group;
                    return s.data
                        .nodes({ scope: "visible" })
                        .filter((n) => r.node(n.id)?.group === group)
                        .map((n) => String(n.id))
                        .sort();
                }, RUNS.weighted);
                // the layer's Members list shows the first 8, then "N more" (LayerValues.tsx FirstRows)
                const text = await g.page.getByRole("group", { name: "Members" }).innerText();
                if (members.length > 8)
                    assert.match(text, new RegExp(String.raw`\b${members.length - 8} more\b`), text);
                const listed = text.match(/\bD\d\d\b/g) ?? [];
                assert.ok(listed.length >= Math.min(8, members.length), text);
                for (const id of listed) assert.ok(members.includes(id), `${id} is in D07's group`);
                const selected = await g.session((s) => s.selection.nodes.map(String).sort());
                assert.deepEqual(selected, members);
                assert.ok(selected.includes("D07"));
            },
        "the Table dock's selected rows are the group's members, each with its date and title": async (g) => {
            const members = new Set(await g.session((s) => s.selection.nodes.map(String)));
            const grid = g.page.getByRole("region", { name: "Table" }).getByRole("grid", { name: "Nodes" });
            const rows = await grid
                .getByRole("row")
                .evaluateAll((els) =>
                    els.slice(1).map((el) => ({ text: el.innerText, selected: el.getAttribute("aria-selected") })),
                );
            const picked = rows.filter((r) => r.selected === "true");
            assert.ok(picked.length > 0, "selected rows are shown");
            for (const r of rows) {
                const id = r.text.match(/\bD\d\d\b/)?.[0];
                assert.equal(r.selected === "true", members.has(id), `${id}'s row selection`);
            }
            for (const r of picked)
                assert.match(r.text, /\d{4}-\d\d-\d\d[\s\S]*Decision D\d\d|Decision D\d\d[\s\S]*\d{4}-\d\d-\d\d/);
        },
        "the key card lists the weighted groups, one named Privacy cases": async (g) => {
            const r = await g.session(
                (s, id) => ({
                    groups: s.runs.get(id).result.summary().groupCount,
                    names: s.styles
                        .list()
                        .filter((l) => l.target === "node" && l.source?.runId === id && l.name !== "Everything")
                        .map((l) => l.name),
                }),
                RUNS.weighted,
            );
            assert.equal(r.names.length, r.groups, JSON.stringify(r.names));
            assert.ok(r.names.includes("Privacy cases"), JSON.stringify(r.names));
            await legendNames(g, r.names);
        },
        "the largest component's 54 decisions are shown, each with a group in the unweighted and the weighted grouping":
            async (g) => {
                const r = await g.session((s, id) => {
                    const visible = s.data.nodes({ scope: "visible" });
                    const run = s.runs.get(id);
                    return {
                        visible: visible.length,
                        status: run.status,
                        groups: run.result.summary().groupCount,
                        grouped: visible.filter((n) => s.results.get(id).node(n.id)?.group !== undefined).length,
                    };
                }, RUNS.weighted);
                assert.deepEqual([r.visible, r.status, r.grouped], [54, "succeeded", 54]);
                assert.equal(RUNS.unweighted.grouped, 54);
                // both counts are read and reported: they may differ or match
                assert.ok(
                    r.groups >= 1 && RUNS.unweighted.groups >= 1,
                    `weighted ${r.groups}, unweighted ${RUNS.unweighted.groups}`,
                );
            },
        "D07's weighted group layer is named Privacy cases, and node color follows the weighted run": async (g) => {
            const r = await g.session((s, id) => {
                const names = s.styles.explain({ node: "D07" }).contributions.map((c) => s.styles.get(c.layerId)?.name);
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                return { names, color: JSON.stringify(own.encode["node.color"] ?? null), id };
            }, RUNS.weighted);
            assert.ok(r.names.includes("Privacy cases"), JSON.stringify(r.names));
            assert.ok(r.color.includes(r.id), r.color);
        },
        "the weighted run's record names Leiden, its resolution, seed 1 and the weight column count": async (g) => {
            const record = await g.session((s, id) => JSON.stringify(s.runs.get(id).record), RUNS.weighted);
            assert.match(record, /"algorithm":"leiden"/);
            assert.match(record, /"resolution":/);
            assert.match(record, /"seed":1\b/);
            assert.match(record, /"weight":"count"/);
        },
    },

    pending: [
        {
            step: 1,
            action: "Weight each citation by the cosine similarity of the two decisions' topic vectors",
            reason: "missing capability vector-similarity-edge-weights",
        },
    ],
    knownBugs: [],
};
