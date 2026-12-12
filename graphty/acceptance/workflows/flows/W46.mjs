/**
 * W46 Multilayer Networks Analyzed as Multilayer: a neighborhood network whose edge column "kind"
 * (family, neighbors, ...) stands for its layers. Edges are colored by kind, a card keeps the family
 * layer, Louvain runs on it (seeded, and re-executed to show it is reproducible), nodes are placed in
 * columns by their Louvain group, and "years_known" is the time field, stepped ten years at a time.
 * Every runnable step is a shared step, so the prepare builds it and the walk shows the legend;
 * multilayer modularity, coupling sweeps and per-layer comparison are pending.
 *
 * Against the plan: the time window never hides anything (graphty-element/src/session/visibility/
 * VisibilityApi.ts), so moving it is read from the timeline's count of what is inside the window
 * (session.time.inside), not from the visible edges.
 *
 * Data: design/ui/studio/tool/files/neighbors.csv (source, target, kind, years_known, close; 30 rows).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W46.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { legend } from "../steps.mjs";

// the Louvain groups before the re-execution, recorded by the prepare
let groupsBefore = null;

// the design studio's data files (a test may not import the runner, which imports it)
const studioFile = (name) => fileURLToPath(new URL(`../../../../design/ui/studio/tool/files/${name}`, import.meta.url));

export default {
    id: "W46",
    name: "Multilayer Networks Analyzed as Multilayer",
    data: "design/ui/studio/tool/files/neighbors.csv (source, target, kind, years_known, close; 30 rows)",

    async prepare(p) {
        await p.openFile("neighbors.csv");
        groupsBefore = await p.session(
            async (s, text) => {
                // load-tables-with-column-roles: From, To and Kind
                const draft = await s.data.prepare(
                    {
                        config: { file: new File([text], "neighbors.csv", { type: "text/csv" }) },
                        name: "neighbors.csv",
                    },
                    { guess: "values" },
                );
                await draft.load({
                    mapping: { rowsAre: "edges", source: "source", target: "target", kind: "kind" },
                    mode: "replace",
                });
                // bind-an-edge-style-to-a-column: edge color by kind, into the Everything edge layer
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
                const proposal = s.styles.proposeEncoding({
                    column: { kind: "edge", name: "kind" },
                    channel: "edge.color",
                });
                if (!proposal.ok) throw new Error(`no color binding for kind: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.color"));
                await s.styles.update(own.id, { set, encode: { ...own.encode, "edge.color": proposal.binding } });
                // add-a-filter-card: the family layer
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "edges", where: "data.kind == 'family'" },
                    name: "Family layer",
                });
                // run-an-algorithm: Louvain, seeded, with the style the app's Run passes, then re-executed
                const louvain = s.runs.start(
                    "louvain",
                    {},
                    {
                        seed: 1,
                        style: {
                            name: "Louvain",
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
                    },
                );
                await louvain;
                const before = Object.fromEntries(
                    s.data.nodes().map((n) => [n.id, s.results.get(louvain.id).node(n.id)?.group]),
                );
                await s.runs.get(louvain.id).rerun();
                // apply-a-layout: Columns by group, on the Louvain groups
                await s.layout.set("layers", { options: { groupBy: s.results.path(louvain.id, "group") } });
                await s.layout.settle();
                // declare-a-field-role and move-the-timeline-window: years known, ten at a time
                await s.time.setField({ edges: { start: "data.years_known" } });
                await s.time.setSettings({ step: 10 });
                await s.time.window({ from: 0, to: 10 });
                return before;
            },
            readFileSync(studioFile("neighbors.csv"), "utf8"),
        );
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "edges are drawn in one color per kind": async (g) => {
            const [colors, edges] = [await g.edgeLook("edge.color"), await g.edges()];
            assert.deepEqual(
                Object.keys(colors).filter((id) => colors[id] === null),
                [],
                "every edge has a color",
            );
            const byKind = {};
            for (const e of edges) {
                byKind[e.kind] ??= new Set();
                byKind[e.kind].add(colors[e.id]);
            }
            for (const [kind, set] of Object.entries(byKind)) assert.equal(set.size, 1, kind);
            assert.equal(new Set(Object.values(byKind).map((set) => [...set][0])).size, Object.keys(byKind).length);
        },
        "with the Family layer card on, every shown edge is a family tie": async (g) => {
            const shown = await g.session((s) => s.data.edges({ scope: "visible" }).map((e) => e.kind));
            assert.ok(shown.length > 0);
            assert.deepEqual([...new Set(shown)], ["family"]);
        },
        "the seeded Louvain groups are the same after it is re-executed": async (g) => {
            const after = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "louvain");
                return Object.fromEntries(s.data.nodes().map((n) => [n.id, s.results.get(run.id).node(n.id)?.group]));
            });
            assert.ok(Object.values(groupsBefore).some((v) => typeof v === "number"));
            assert.deepEqual(after, groupsBefore);
        },
        "the nodes of one Louvain group share a column": async (g) => {
            const byGroup = await g.session((s) => {
                const run = s.runs.list().find((r) => s.runs.get(r.id).record.algorithm === "louvain");
                const out = {};
                for (const n of s.data.nodes()) {
                    const group = s.results.get(run.id).node(n.id)?.group;
                    if (typeof group !== "number") continue;
                    out[group] ??= new Set();
                    out[group].add(Math.round(s.positions.get(n.id).x * 1000));
                }
                return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
            });
            for (const [group, xs] of Object.entries(byGroup)) assert.equal(xs.length, 1, `group ${group}: ${xs}`);
            assert.equal(new Set(Object.values(byGroup).map((xs) => xs[0])).size, Object.keys(byGroup).length);
        },
        "moving the window ten years on changes what is inside it": async (g) => {
            const steps = await g.session(async (s) => {
                await s.time.window({ from: 0, to: 10 });
                const out = [{ from: s.time.current.from, inside: s.time.inside.edges }];
                await s.time.stepBy(1);
                out.push({ from: s.time.current.from, inside: s.time.inside.edges });
                return out;
            });
            assert.deepEqual(
                steps.map((x) => x.from),
                [0, 10],
            );
            assert.notEqual(steps[0].inside, steps[1].inside, JSON.stringify(steps));
        },
        "the legend lists the kinds": async (g) => {
            const kinds = await g.session((s) => [...new Set(s.data.edges().map((e) => e.kind))]);
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const text = await region.innerText();
            for (const kind of kinds) assert.match(text, new RegExp(kind));
        },
    },

    pending: [
        {
            step: 9,
            action: "Multilayer modularity with coupling omega and interlayer links",
            reason: "missing: no layer model, interlayer links or multilayer modularity with coupling omega",
        },
        {
            step: 10,
            action: "Sweep resolution and coupling",
            reason: "pending shared step check-result-stability (element-only: no app control for a resolution or coupling sweep)",
        },
        {
            step: 11,
            action: "Compare per-layer partitions",
            reason: "pending shared step compare-networks-side-by-side (missing: no agreement across per-layer partitions)",
        },
    ],
    knownBugs: [],
};
