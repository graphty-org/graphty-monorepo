/**
 * W118 From Alert to SAR Decision: an investigator folds an alerted account's transactions into one
 * flow per account pair, attaches the free-text counterparty names and a screening hit, reads the
 * alerted account's two-hop neighborhood, marks the alert and prior SAR apart, keeps the flows near
 * the reporting threshold and saves the case view. The accounts and the transactions, folded per
 * pair, are a project fixture (fixtures/build-table-projects.mjs); every runnable step is a shared
 * step, prepared through graphty-element. Typology search and period comparison are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W118.
 * Corrections to the plan, from the source: the names and the screening hit name B200 by its
 * account id, so each is joined onto it as node values (the names kept as a list under "aliases",
 * beside the account's own name);
 * the prepared selection ends on the transactions source, so the two-hop neighborhood is read
 * through its rule.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export default {
    id: "W118",
    name: "From Alert to SAR Decision",
    data: "fixtures/w118-aml.graphty.json (w118-accounts.csv and w118-transactions.csv folded per pair), w118-names.csv, w118-screening.csv",

    async prepare(p) {
        await p.openProject("w118-aml.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [6, 5],
            "the fixture is 6 accounts and 5 flows, A100->B200's three transfers folded into one",
        );
        const files = Object.fromEntries(
            ["w118-names.csv", "w118-screening.csv"].map((n) => [n, readFileSync(p.u.file(n), "utf8")]),
        );
        await p.session(async (s, files) => {
            const join = async (name, choices) => {
                const file = new File([files[name]], name, { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file }, name }, { onto: "graph" });
                await draft.load({
                    join: { keys: [{ file: "account", graph: "id" }], shape: "node-values", ...choices },
                });
            };
            // the accounts already hold a name column, so the incoming names clash with it: "both" keeps
            // the account's own name and writes the incoming ones beside it as "name (<table name>)",
            // which `names` renames to aliases (graphty-element JoinChoices.clash and names)
            await join("w118-names.csv", {
                repeated: "both",
                clash: { name: "both" },
                names: { "name (w118-names.csv)": "aliases" },
            });
            await join("w118-screening.csv", {});
            const hit = s.find("A100").records.find((r) => r.kind === "node");
            await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
            await s.selection.apply({ neighborsOf: ["A100"], depth: 1 }, "replace", { cause: "user" });
            await s.selection.apply({ neighborsOf: ["A100"], depth: 2 }, "replace", { cause: "user" });
            const bind = async (target, entries) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                const encode = { ...own.encode };
                for (const [channel, column] of entries) {
                    const proposal = s.styles.proposeEncoding({ column: { kind: target, name: column }, channel });
                    if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                    encode[channel] = proposal.binding;
                }
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => !(c in encode)));
                await s.styles.update(own.id, { set, encode });
            };
            await bind("node", [
                ["node.color", "open_alert"],
                ["node.shape", "prior_sar"],
            ]);
            await bind("edge", [["edge.width", "amount"]]);
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "range", attribute: "data.amount", min: 9000 },
                name: "Near threshold",
            });
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
            await s.time.window({ from: "2026-06-01", to: "2026-06-30" });
            s.notes.add({ text: "Research: B200 director listed in a 2025 leak", targets: [{ node: "B200" }] });
            await s.runs.start(
                "degree",
                {},
                {
                    style: {
                        name: "Degree",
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
            await s.views.save([{ name: "Case view" }]);
            const transactions = s.data.sources().find((x) => x.name === "w118-transactions.csv");
            await s.selection.apply(
                {
                    scope: {
                        define: {
                            kind: "rule",
                            where: { kind: "source", sources: [transactions.key], side: "nodes" },
                            reading: "clipped",
                        },
                    },
                },
                "replace",
                { cause: "user" },
            );
        }, files);
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "A100's two-hop neighborhood is A100, B200, F600 and C300": async (g) => {
            const near = await g.session(async (s) => {
                const r = await s.scope.resolve({
                    define: {
                        kind: "rule",
                        where: { kind: "neighborhood", seeds: ["A100"], depth: 2 },
                        reading: "clipped",
                    },
                });
                return [...r.nodes].map(String).sort();
            });
            assert.deepEqual(near, ["A100", "B200", "C300", "F600"]);
        },
        "the folded A100->B200 flow counts 3 transfers summing 28,500": async (g) => {
            const flow = await g.session((s) => {
                const e = s.data.edges().find((x) => String(x.source) === "A100" && String(x.target) === "B200");
                return { count: e?.count, amount: e?.amount };
            });
            assert.deepEqual(flow, { count: 3, amount: 28500 });
        },
        "'Near threshold' hides F600->A100 (500)": async (g) => {
            const shown = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => `${e.source}->${e.target}`),
            );
            assert.ok(!shown.includes("F600->A100"), JSON.stringify(shown));
        },
        "B200 carries the PEP-match hit and both counterparty names": async (g) => {
            const b = await g.session((s) => {
                const n = s.data.node("B200");
                return { hit: n?.hit, aliases: n?.aliases };
            });
            assert.equal(b.hit, "PEP-match");
            assert.deepEqual([...(b.aliases ?? [])].sort(), ["Bea Shell", "Bea Shell Ltd"]);
        },
        "the alerted A100 and the prior-SAR B200 are styled apart from C300": async (g) => {
            const look = await g.session((s) =>
                Object.fromEntries(["A100", "B200", "C300"].map((id) => [id, s.styles.explain({ node: id }).merged])),
            );
            assert.notDeepEqual(look.A100["node.color"], look.C300["node.color"]);
            assert.notDeepEqual(look.B200["node.shape"], look.C300["node.shape"]);
        },
        "the research note is on B200 and 'Case view' is saved": async (g) => {
            const facts = await g.session((s) => ({
                note: s.notes.list().find((n) => n.text === "Research: B200 director listed in a 2025 leak")?.targets,
                view: s.views.has("Case view"),
            }));
            assert.deepEqual(facts, { note: [{ node: "B200" }], view: true });
        },
        "the amount histogram counts every flow and spans the lowest to the highest amount": async (g) => {
            const facts = await g.session((s) => {
                const h = s.data.histogram({ kind: "edge", name: "amount" });
                const amounts = s.data
                    .edges()
                    .map((e) => e.amount)
                    .filter((v) => typeof v === "number");
                return {
                    counted: h.bins.reduce((n, b) => n + b.count, 0),
                    range: [h.min, h.max],
                    want: [amounts.length, Math.min(...amounts), Math.max(...amounts)],
                };
            });
            assert.deepEqual([facts.counted, ...facts.range], facts.want);
        },
    },

    pending: [
        {
            step: 16,
            action: "Typology pattern search",
            reason: "shared step search-for-a-pattern is pending (missing): Only Every route exists. Prepare it from that shared step once it lands.",
        },
        {
            step: 17,
            action: "Compare the reported period with the new period",
            reason: "shared step compare-networks-side-by-side is pending (missing): Missing in the app and graphty-element. Prepare it from that shared step once it lands.",
        },
    ],
    knownBugs: [],
};
