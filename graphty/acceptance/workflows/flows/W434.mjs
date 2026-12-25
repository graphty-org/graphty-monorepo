/**
 * W434 Compare Herbs within a Formula and Reposition the Formula: three herbs, their compounds and
 * targets; a layer paints the targets two herbs share, the targets are linked by the pathways they
 * share, ranked by a Degree plus Betweenness score, and a disease table shows which diseases the
 * pathways reach most. Every runnable step is a shared step, so the test is the prepared state and
 * the deliverable check; the many-set (UpSet) overlap view is pending.
 *
 * w434-target-pathway.csv gives each of the 12 targets two of 5 pathways; linking targets that share
 * at least one pathway makes 44 target-target edges.
 *
 * Differences from the plan, from the source:
 *  - the tables are loaded through graphty-element after "Open a file" (load-tables-with-column-roles'
 *    own call), not from a saved project;
 *  - project-shared-value-edges is graphty-element's shared-value link join (shape "link"), which
 *    the app's join workspace reaches only under the source-steps experiment;
 *  - the disease table is a from,to edge list, so its pathway and disease nodes have no kind column:
 *    the 'Diseases in-degree >= 3' card picks diseases by their id ("Disease N") instead of
 *    "kind = disease";
 *  - Degree and Betweenness rank the projected target network, so they run on the 12 targets (a
 *    node scope holds the edges between its nodes);
 *  - the plan's checks each read one card, so each check turns the other cards off, reads, and
 *    puts them back.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-15.json, W434.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { addSource, applyLayout, bindStyle, fixturePath, loadTables } from "../prepare-data.mjs";
import { layerMembers, score, selectNodes } from "../prepare-analysis.mjs";

const TARGETS = Array.from({ length: 12 }, (_, i) => `T${i + 1}`);

/**
 * A run started with the style the app's Run passes, on a scope, waited for.
 * @param p the prepared-state helpers
 * @param o the run: key, the app's name, params and scope
 * @returns the run's id
 */
function runOn(p, o) {
    return p.session(async (s, a) => {
        const run = s.runs.start(a.key, a.params ?? {}, {
            ...(a.scope ? { scope: a.scope } : {}),
            style: {
                name: a.name,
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
            },
        });
        await run;
        if (run.status !== "succeeded") throw new Error(`${a.key} ended ${run.status}: ${run.error?.message}`);
        return run.id;
    }, o);
}

/**
 * For checks: the visible node ids with only one card on, the others turned off and back on.
 * @param g the readers
 * @param name the card
 * @returns the ids shown, sorted
 */
function shownWithOnly(g, name) {
    return g.session(async (s, card) => {
        const was = s.visibility.conditions.map((c) => [c.id, c.on !== false, c.name]);
        for (const [id, , n] of was) await s.visibility.updateCondition(id, { on: n === card });
        const ids = s.data
            .nodes({ scope: "visible" })
            .map((n) => String(n.id))
            .sort();
        for (const [id, on] of was) await s.visibility.updateCondition(id, { on });
        return ids;
    }, name);
}

export default {
    id: "W434",
    name: "Compare Herbs within a Formula and Reposition the Formula",
    data: "fixtures/w434-compounds.csv, w434-edges.csv, w434-target-pathway.csv and w434-disease.csv",

    async prepare(p) {
        await loadTables(p, {
            nodes: "w434-compounds.csv",
            edges: "w434-edges.csv",
            roles: { nodes: { key: "id", kind: "kind" }, edges: { source: "from", target: "to" } },
            directed: true,
        });
        await bindStyle(p, "node.color", "herb");
        await selectNodes(p, ["HQ1", "HQ2", "HQ3"]);
        const hq = { nodes: ["HQ1", "HQ2", "HQ3"] };
        const gc = { nodes: ["GC1", "GC2", "GC3"] };
        // one hop: a hops leaf with no max reaches everything downstream (pathways, then diseases)
        await p.session(
            async (s, o) => {
                const card = await s.visibility.addCondition({
                    effect: "keep",
                    name: "Huangqin and targets",
                    rule: {
                        kind: "union",
                        side: "nodes",
                        within: "graph",
                        branches: [
                            {
                                start: "none",
                                steps: [{ op: "add", rule: { kind: "hops", of: o.hq, max: 1, direction: "out" } }],
                            },
                        ],
                    },
                });
                await s.styles.add({
                    name: "Shared targets",
                    target: "node",
                    selector: {
                        match: "rule",
                        where: {
                            kind: "union",
                            side: "nodes",
                            within: "graph",
                            branches: [
                                {
                                    start: "none",
                                    steps: [
                                        { op: "add", rule: { kind: "hops", of: o.hq, max: 1, direction: "out" } },
                                        { op: "keep", rule: { kind: "hops", of: o.gc, max: 1, direction: "out" } },
                                    ],
                                },
                            ],
                        },
                    },
                    set: { "node.color": "#FFA500" },
                });
                // the herb card is switched off before the projection and the ranking, so they see every target
                await s.visibility.updateCondition(card.id, { on: false });
            },
            { hq, gc },
        );
        await p.session(
            async (s, f) => {
                const file = new File([f.text], f.name, { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file }, name: f.name }, { onto: "graph" });
                await draft.load({
                    join: {
                        keys: [{ file: "target", graph: "id" }],
                        shape: "link",
                        link: { columns: ["pathway"], minShared: 1 },
                    },
                });
            },
            { name: "w434-target-pathway.csv", text: readFileSync(fixturePath("w434-target-pathway.csv"), "utf8") },
        );
        const scope = { nodes: TARGETS };
        const degree = await runOn(p, { key: "degree", name: "Degree", scope });
        const betweenness = await runOn(p, { key: "betweenness", name: "Betweenness", scope });
        // simulate-removing-nodes: the 3 targets of highest degree, selected, then removal impact of
        // the selection (the cards added later hide the targets, and a filter drops what it hides
        // from the selection, so the selection is read here, when the run takes it)
        await p.session(
            async (s, o) => {
                const r = s.results.get(o.degree);
                const ids = o.targets
                    .sort((a, b) => r.node(b).value - r.node(a).value || a.localeCompare(b))
                    .slice(0, 3);
                await s.selection.apply({ nodes: ids }, "replace", { cause: "user" });
                await s.runs.start("removal-impact", { nodes: [...s.selection.nodes] });
            },
            { degree, targets: TARGETS },
        );
        await score(p, "Score", [degree, betweenness]);
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Top 10% by score",
                rule: {
                    kind: "union",
                    side: "nodes",
                    within: "graph",
                    branches: [
                        {
                            start: "all",
                            steps: [{ op: "keep", rule: { kind: "threshold", path: "data.Score", percentile: 10 } }],
                        },
                    ],
                },
            });
        });
        await applyLayout(p, "layers", { options: { groupBy: "kind" } });
        await addSource(p, "w434-disease.csv");
        // over the whole graph: a run with no scope reads only what the cards show (the top 2 targets)
        const inDegree = await runOn(p, {
            key: "degree",
            name: "Degree (in)",
            params: { direction: "in" },
            scope: "graph",
        });
        await p.session(async (s, run) => {
            await s.visibility.addCondition({
                effect: "keep",
                name: "Diseases in-degree >= 3",
                rule: {
                    kind: "union",
                    side: "nodes",
                    within: "graph",
                    branches: [
                        {
                            start: "all",
                            steps: [
                                {
                                    op: "keep",
                                    rule: { kind: "text", reads: "id", mode: "starts-with", text: "Disease" },
                                },
                                { op: "keep", rule: { kind: "range", attribute: s.results.path(run), min: 3 } },
                            ],
                        },
                    ],
                },
            });
        }, inDegree);
    },

    async walk() {},

    checks: {
        "the 'Shared targets' layer paints the 3 targets both Huangqin and Gancao reach": async (g) =>
            // over the whole graph: the cards left on at the end hide these targets
            assert.deepEqual(await layerMembers(g, "Shared targets", "graph"), ["T1", "T2", "T3"]),
        "the targets are linked by 44 shared-pathway edges": async (g) => {
            const n = await g.session(
                (s, t) =>
                    s.data
                        .edges({ scope: "graph" })
                        .filter((e) => t.includes(String(e.source)) && t.includes(String(e.target))).length,
                TARGETS,
            );
            assert.equal(n, 44);
        },
        // deriveScore rescales each term to 0..1 by its smallest and largest value over every node
        // that has one (a term whose values are all the same counts 0), then sums them
        "every target's Score is its rescaled Degree plus its rescaled Betweenness": async (g) => {
            const rows = await g.session((s, t) => {
                const run = (key) => s.runs.list().find((r) => r.algorithm === key && r.params?.direction !== "in");
                const all = s.data.nodes({ scope: "graph" }).map((n) => n.id);
                const rescaled = (key) => {
                    const r = s.results.get(run(key).id);
                    const values = all.map((id) => r.node(id)?.value).filter((v) => Number.isFinite(v));
                    const min = Math.min(...values);
                    const span = Math.max(...values) - min;
                    return (id) => (span > 0 ? (r.node(id).value - min) / span : 0);
                };
                const d = rescaled("degree");
                const b = rescaled("betweenness");
                return t.map((id) => [id, s.data.node(id).Score, d(id) + b(id)]);
            }, TARGETS);
            for (const [id, got, want] of rows) assert.ok(Math.abs(got - want) < 1e-9, `${id}: ${got} is ${want}`);
        },
        "the removal-impact run removed the 3 targets of highest degree, and succeeded": async (g) => {
            const out = await g.session((s, t) => {
                const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
                const degree = s.runs.list().find((r) => r.algorithm === "degree" && r.params?.direction !== "in");
                const d = s.results.get(degree.id);
                return {
                    status: run.status,
                    removedNodes: s.results.get(run.id)?.graph.removedNodes,
                    removed: [...run.params.nodes].map(String).sort(),
                    top3: [...t]
                        .sort((a, b) => d.node(b).value - d.node(a).value || a.localeCompare(b))
                        .slice(0, 3)
                        .sort(),
                };
            }, TARGETS);
            assert.equal(out.status, "succeeded", JSON.stringify(out));
            assert.equal(out.removedNodes, 3, JSON.stringify(out));
            // the run took its nodes from the selection, so this is also what was selected
            assert.deepEqual(out.removed, out.top3);
        },
        "'Top 10% by score' leaves the targets with the highest Score": async (g) => {
            const shown = await shownWithOnly(g, "Top 10% by score");
            const scores = await g.session(
                (s, t) => Object.fromEntries(t.map((id) => [id, s.data.node(id).Score])),
                TARGETS,
            );
            assert.ok(shown.length > 0 && shown.length <= 2, JSON.stringify(shown));
            const low = Math.min(...shown.map((id) => scores[id]));
            for (const id of TARGETS.filter((t) => !shown.includes(t)))
                assert.ok(scores[id] <= low, `${id} scores more`);
        },
        "'Diseases in-degree >= 3' leaves exactly the diseases with in-degree 3 and 4": async (g) =>
            assert.deepEqual(await shownWithOnly(g, "Diseases in-degree >= 3"), ["Disease 3", "Disease 4"]),
        // with Shown nodes only on (the default), Columns by group laid out only what the cards
        // showed then (the top 2 targets), and a hidden node keeps its place: with every card off,
        // the layout places the whole graph, which is read settled, then the cards go back. The
        // relayout a card change starts is queued, so the wait is the element's waitForSettled
        // (it waits for queued work); layout.settle() plays at once and can return before it starts
        "Columns by group draws one x band per kind": async (g) => {
            const bands = await g.element(async (e) => {
                const s = e.session;
                const was = s.visibility.conditions.map((c) => [c.id, c.on !== false]);
                for (const [id] of was) await s.visibility.updateCondition(id, { on: false });
                await e.waitForSettled();
                const out = {};
                for (const n of s.data.nodes({ scope: "graph" })) {
                    if (!n.kind) continue;
                    const at = s.positions.get(n.id);
                    out[n.kind] ??= new Set();
                    out[n.kind].add(Math.round(at.x));
                }
                for (const [id, on] of was) await s.visibility.updateCondition(id, { on });
                await e.waitForSettled();
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            assert.deepEqual(Object.keys(bands).sort(), ["compound", "herb", "target"]);
            for (const [kind, xs] of Object.entries(bands)) assert.equal(xs.length, 1, `${kind}: ${xs}`);
            assert.equal(new Set(Object.values(bands).map((xs) => xs[0])).size, 3);
        },
    },

    pending: [
        {
            step: 1,
            action: "See overlaps of eight to twelve herbs in one many-set (UpSet) view",
            reason: "comparison-view (missing): no Venn or UpSet view of set overlaps",
        },
    ],
    knownBugs: [],
};
