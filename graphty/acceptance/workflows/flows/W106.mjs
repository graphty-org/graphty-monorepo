/**
 * W106 Network Analysis for Military and Counter-Terrorism Targeting: an analyst merges two
 * spellings of one person, links people who attended the same activity, ranks them and simulates
 * removing the bridge between two cells. The person-activity table is a project fixture
 * (fixtures/build-table-projects.mjs); everything else is prepared through graphty-element.
 * Comparing density before and after side by side and an audit log are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W106.
 * Corrections to the plan, from the source: the alias pair names two nodes of the one loaded
 * source, so it is merged with session.data.mergeNodes (into the canonical name), as the shared
 * step does for duplicates inside one source.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export default {
    id: "W106",
    name: "Network Analysis for Military and Counter-Terrorism Targeting",
    data: "fixtures/w106-membership.graphty.json (w106-membership.csv and w106-entities.csv), w106-aliases.csv",

    async prepare(p) {
        await p.openProject("w106-membership.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [11, 10],
            "the fixture is 7 person spellings and 4 activities with 10 attendances",
        );
        const aliases = readFileSync(p.u.file("w106-aliases.csv"), "utf8")
            .trim()
            .split("\n")
            .slice(1)
            .map((line) => line.split(","));
        const membership = readFileSync(p.u.file("w106-membership.csv"), "utf8");
        await p.session(
            async (s, { aliases, membership }) => {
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
                for (const [alias, canonical] of aliases)
                    await s.data.mergeNodes([canonical, alias], { into: canonical });
                const file = new File([membership], "w106-membership.csv", { type: "text/csv" });
                const draft = await s.data.prepare(
                    { config: { file }, name: "w106-membership.csv" },
                    { onto: "graph" },
                );
                await draft.load({
                    join: {
                        keys: [{ file: "person", graph: "id" }],
                        shape: "link",
                        link: { columns: ["activity"], kind: "co-attended" },
                    },
                });
                const bind = async (target, channel, column) => {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const proposal = s.styles.proposeEncoding({ column: { kind: target, name: column }, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== channel));
                    await s.styles.update(own.id, { set, encode: { ...own.encode, [channel]: proposal.binding } });
                };
                await bind("node", "node.color", "type");
                await bind("edge", "edge.style", "grade");
                await s.runs.start("degree", {}, { style: style("Degree") });
                await s.runs.start("betweenness", {}, { style: style("Betweenness") });
                await s.selection.apply({ nodes: ["Bilal"] }, "replace", { cause: "user" });
                await s.runs.start("removal-impact", { nodes: ["Bilal"] });
                await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
                await s.time.window({ from: "2026-01-01", to: "2026-02-28" });
                await s.selection.apply({ nodes: ["Bilal"] }, "replace", { cause: "user" });
                s.notes.add({ text: "Nominated: Bilal (bridge between the two cells)", targets: [{ node: "Bilal" }] });
            },
            { aliases, membership },
        );
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "'Abu Karim' is merged away and 'Abu Kareem' attended meet-1 and meet-2": async (g) => {
            const facts = await g.session((s) => ({
                alias: s.data.node("Abu Karim") !== undefined,
                meetings: s.data
                    .edges()
                    .filter((e) => String(e.source) === "Abu Kareem" || String(e.target) === "Abu Kareem")
                    .map((e) => [e.source, e.target].map(String).find((id) => id.startsWith("meet-")))
                    .filter(Boolean)
                    .sort(),
            }));
            assert.deepEqual(facts, { alias: false, meetings: ["meet-1", "meet-2"] });
        },
        "among the people Betweenness ranks Bilal first": async (g) => {
            const top = await g.session((s) => {
                const r = s.results.get("betweenness");
                return s.data
                    .nodes()
                    .filter((n) => n.type === "person")
                    .map((n) => [String(n.id), r.node(n.id)?.value ?? -1])
                    .sort((a, b) => b[1] - a[1])[0][0];
            });
            assert.equal(top, "Bilal");
        },
        "removing Bilal would cut Abu Kareem and Hadi off from Dana, Emre and Faris": async (g) => {
            const cut = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "removal-impact");
                const r = s.results.get(run.id);
                return s.data
                    .nodes()
                    .filter((n) => r.node(n.id)?.in === true)
                    .map((n) => String(n.id));
            });
            const people = (ids) =>
                ids.filter((id) => ["Abu Kareem", "Hadi", "Dana", "Emre", "Faris"].includes(id)).sort();
            const side = people(cut);
            assert.ok(
                JSON.stringify(side) === JSON.stringify(["Abu Kareem", "Hadi"]) ||
                    JSON.stringify(side) === JSON.stringify(["Dana", "Emre", "Faris"]),
                `one cell is cut off from the other: ${JSON.stringify(cut)}`,
            );
        },
        "the graph's density is its edges over its possible pairs": async (g) => {
            const st = await g.session((s) => {
                const all = s.data.statistics({ scope: "all" });
                return { n: all.nodeCount, m: all.edgeCount, density: all.density };
            });
            assert.ok(Math.abs(st.density - st.m / ((st.n * (st.n - 1)) / 2)) < 1e-9, JSON.stringify(st));
        },
        "the nomination note is on Bilal": async (g) => {
            const note = await g.session((s) =>
                s.notes.list().find((n) => n.text === "Nominated: Bilal (bridge between the two cells)"),
            );
            assert.deepEqual(note?.targets, [{ node: "Bilal" }]);
        },
    },

    pending: [
        {
            step: 12,
            action: "Compare density before and after",
            reason: "shared step compare-networks-side-by-side is pending (missing): Missing in the app and graphty-element. Prepare it from that shared step once it lands.",
        },
        {
            step: 21,
            action: "Keep an audit log",
            reason: "missing capability offline-audit-log: no app or package feature: audit log",
        },
    ],
    knownBugs: [],
};
