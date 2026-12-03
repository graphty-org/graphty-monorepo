/**
 * W93 Account Linking and Coordination Networks from Seed Accounts: an analyst links accounts that
 * share an email, phone, address or device, and accounts that co-shared the same post, then reads
 * the clusters around the seeds. The accounts are a project fixture (fixtures/build-table-projects.mjs);
 * the two projections are the element's shared-value link join (the app's join workspace for it
 * is the source-steps experiment). Weighting hard links above soft ones and a time-bounded
 * co-share window are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W93.
 * Corrections to the plan, from the source: a link join writes only how many values a pair shares
 * (the edge's "shared" value, graphty-element/docs/guide/joins.md), not which value or when, so
 * the acc1-acc2 check reads that count, and the co-share links carry no time for the time field.
 * The plan's "edge weight" rule is that "shared" value.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export default {
    id: "W93",
    name: "Account Linking and Coordination Networks from Seed Accounts",
    data: "fixtures/w93-accounts.graphty.json (w93-accounts.csv), then w93-attributes.csv and w93-coshares.csv linked on shared values",

    async prepare(p) {
        await p.openProject("w93-accounts.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [7, 0],
            "the fixture is the 7 accounts",
        );
        const tables = Object.fromEntries(
            ["w93-attributes.csv", "w93-coshares.csv"].map((name) => [name, readFileSync(p.u.file(name), "utf8")]),
        );
        await p.session(async (s, tables) => {
            // project-shared-value-edges, twice: accounts sharing an attribute value, then a post
            const link = async (name, column) => {
                const file = new File([tables[name]], name, { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file }, name }, { onto: "graph" });
                await draft.load({
                    join: {
                        keys: [{ file: "account", graph: "id" }],
                        shape: "link",
                        link: { columns: [column], minShared: 1 },
                    },
                });
            };
            await link("w93-attributes.csv", "value");
            await link("w93-coshares.csv", "content");
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "range", attribute: "data.shared", min: 1 },
                name: "Linked accounts",
            });
            await s.runs.start(
                "components",
                {},
                {
                    style: {
                        name: "Connected components",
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
            await s.selection.apply({ neighborsOf: ["acc1"], depth: 1 }, "replace", { cause: "user" });
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
            await s.time.window({ from: "2026-05-01", to: "2026-05-03" });
            s.notes.add({
                text: "Reviewed: coordinated cluster, escalate",
                targets: [{ node: "acc5" }, { node: "acc6" }],
            });
        }, tables);
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "acc1 to acc4 are one component and acc5 with acc6 another": async (g) => {
            const c = await g.session((s) => {
                const r = s.results.get("components");
                return Object.fromEntries(s.data.nodes().map((n) => [String(n.id), r.node(n.id)?.group]));
            });
            assert.ok(
                ["acc2", "acc3", "acc4"].every((id) => c[id] === c.acc1),
                JSON.stringify(c),
            );
            assert.equal(c.acc5, c.acc6);
            assert.notEqual(c.acc5, c.acc1);
        },
        "the time window is 2026-05-01 to 2026-05-03": async (g) => {
            const window = await g.session((s) => s.time.current && [s.time.current.from, s.time.current.to]);
            assert.deepEqual(
                window?.map((t) => new Date(t).toISOString().slice(0, 10)),
                ["2026-05-01", "2026-05-03"],
            );
        },
        "the acc1-acc2 link is there, made by the shared value": async (g) => {
            const linked = await g.session((s) =>
                s.data
                    .edges()
                    .filter((e) => [e.source, e.target].map(String).sort().join("-") === "acc1-acc2")
                    .map((e) => e.data ?? e),
            );
            assert.ok(linked.length > 0, "acc1 and acc2 are linked");
            assert.ok(
                linked.some((e) => Number(e.shared) >= 1),
                JSON.stringify(linked),
            );
        },
        "the selected neighborhood of acc1 is acc1, acc2 and acc3": async (g) => {
            const nodes = await g.session((s) => s.selection.nodes.map(String).sort());
            assert.deepEqual(nodes, ["acc1", "acc2", "acc3"]);
        },
        "the review note names acc5 and acc6": async (g) => {
            const note = await g.session((s) =>
                s.notes.list().find((n) => n.text === "Reviewed: coordinated cluster, escalate"),
            );
            assert.deepEqual(note?.targets.map((t) => t.node).sort(), ["acc5", "acc6"]);
        },
    },

    pending: [
        {
            step: 3,
            action: "Weight hard links above soft links",
            reason: "missing capability computed-attributes: no app or package feature: hard and soft link weights in the projection",
        },
        {
            step: 4,
            action: "Build a co-sharing network within a time window",
            reason: "partial capability coordination-detection: the shared-value join has no time window, so co-shares a week apart still link (the untimed projection is prepared)",
        },
    ],
    knownBugs: [],
};
