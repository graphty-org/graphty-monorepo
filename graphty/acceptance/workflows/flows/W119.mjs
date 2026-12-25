/**
 * W119 Ring Detection Through Shared Identifiers: a fraud analyst drops the identifier so many
 * users share it says nothing, links users who share a device, card or address, finds the rings
 * and scores each user. The user-identifier table is a project fixture
 * (fixtures/build-table-projects.mjs); every step is a shared step, prepared through
 * graphty-element.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W119.
 * Corrections to the plan, from the source: graphty-element's degree takes no weight (its only
 * option is direction, graphty-element/src/algorithms/DegreeAlgorithm.ts) and it has no weighted
 * degree (strength) algorithm, so the "Weighted degree" run is pending and Ring risk is derived
 * from the Degree result alone. The link join writes how many identifiers a pair shares as the
 * edge's "shared" value, the plan's projection weight. The identifier rule reads whole-graph
 * degree, which only ip-shared passes.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const USERS = Array.from({ length: 12 }, (_, i) => `u${i + 1}`);

export default {
    id: "W119",
    name: "Ring Detection Through Shared Identifiers",
    data: "fixtures/w119-identifiers.graphty.json (w119-identifiers.csv and w119-users.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w119-identifiers.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [17, 15],
            "the fixture is 12 users and 5 identifiers with 15 rows, one repeated",
        );
        const repeats = await p.session((s) =>
            s.data
                .issues()
                .filter((issue) => issue.code === "repeated-edge")
                .map((issue) => issue.count),
        );
        assert.deepEqual(repeats, [1], "before the fix, one repeated-edge issue counts the one repeated row");
        const identifiers = readFileSync(p.u.file("w119-identifiers.csv"), "utf8");
        await p.session(async (s, identifiers) => {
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
            for (const issue of s.data.issues()) if (issue.code === "repeated-edge") await s.data.fix(issue, "merge");
            const degree = await s.runs.start("degree", {}, { style: style("Degree") });
            await s.visibility.addCondition({
                effect: "exclude",
                rule: { kind: "degree", min: 6 },
                name: "No super-connected identifiers",
            });
            const file = new File([identifiers], "w119-identifiers.csv", { type: "text/csv" });
            const draft = await s.data.prepare({ config: { file }, name: "w119-identifiers.csv" }, { onto: "graph" });
            await draft.load({
                join: {
                    keys: [{ file: "user", graph: "id" }],
                    shape: "link",
                    link: { columns: ["identifier"], maxShared: 5, kind: "shares" },
                },
            });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "range", attribute: "data.shared", min: 1 },
                name: "Projection rule",
            });
            await s.runs.start("components", {}, { style: style("Connected components") });
            await s.data.deriveScore("Ring risk", [{ path: s.results.path(degree.runId), weight: 1 }], {
                kind: "node",
            });
            await s.runs.start("link-prediction", {}, { style: style("Link prediction") });
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "node", name: "flagged" },
                channel: "node.color",
            });
            if (!proposal.ok) throw new Error(`no node.color binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
        }, identifiers);
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "Merge rows leaves the repeated u1,dup-row row as one edge": async (g) => {
            // 'Projection rule' shows only the link edges, so the user-identifier rows are read
            // from the whole graph
            const facts = await g.session((s) => ({
                pair: s.data
                    .edges({ scope: "graph" })
                    .filter((e) => [e.source, e.target].map(String).sort().join() === "dup-row,u1").length,
                repeats: s.data.issues().filter((issue) => issue.code === "repeated-edge").length,
            }));
            assert.deepEqual(facts, { pair: 1, repeats: 0 });
        },
        "ip-shared is hidden": async (g) =>
            assert.equal(await g.session((s) => s.visibility.isVisible("ip-shared")), false),
        "the rings are u1 to u4 and u11 with u12; u5 to u10 share no ring": async (g) => {
            const c = await g.session((s, users) => {
                const r = s.results.get(s.runs.list().find((x) => x.algorithm === "components").id);
                return Object.fromEntries(users.map((id) => [id, r.node(id)?.group ?? null]));
            }, USERS);
            assert.ok(c.u1 !== null && [c.u2, c.u3, c.u4].every((x) => x === c.u1), JSON.stringify(c));
            assert.ok(c.u11 !== null && c.u11 === c.u12 && c.u11 !== c.u1, JSON.stringify(c));
            const others = ["u5", "u6", "u7", "u8", "u9", "u10"].map((id) => c[id]).filter((x) => x !== null);
            assert.ok(
                others.every((x) => x !== c.u1 && x !== c.u11 && others.filter((y) => y === x).length === 1),
                JSON.stringify(c),
            );
        },
        // a score rescales each term to 0..1 before weighting it (session.data.deriveScore), so a
        // one-term score ranks the users exactly as their Degree does
        "each user's Ring risk ranks the users as their Degree result does": async (g) => {
            const rows = await g.session((s, users) => {
                const dg = s.results.get(s.runs.list().find((x) => x.algorithm === "degree").id);
                return users.map((id) => [id, s.data.node(id)?.["Ring risk"], dg.node(id)?.value]);
            }, USERS);
            const facts = JSON.stringify(rows);
            assert.ok(new Set(rows.map(([, , degree]) => degree)).size > 1, facts);
            for (const [, risk, degree] of rows) {
                assert.ok(typeof risk === "number" && risk >= 0 && risk <= 1, facts);
                assert.equal(typeof degree, "number", facts);
            }
            for (const [, ra, da] of rows)
                for (const [, rb, db] of rows) assert.equal(Math.sign(ra - rb), Math.sign(da - db), facts);
        },
        // the runs' group layers paint the nodes above the Everything layer: read the color the
        // reader's own layers give, which is the flagged binding's
        "the flagged u1 and u11 share a color the others do not": async (g) => {
            const c = await g.session((s) => {
                const byRun = new Set(
                    s.styles
                        .list()
                        .filter((l) => l.source?.by === "run")
                        .map((l) => l.id),
                );
                return ["u1", "u11", "u2"].map((id) => {
                    const own = s.styles
                        .explain({ node: id })
                        .contributions.filter((x) => !byRun.has(x.layerId) && x.values["node.color"] !== undefined);
                    return JSON.stringify(own.at(-1)?.values["node.color"] ?? null);
                });
            });
            assert.notEqual(c[0], "null");
            assert.equal(c[0], c[1]);
            assert.notEqual(c[0], c[2]);
        },
    },

    pending: [
        {
            step: "prepared: run-an-algorithm",
            action: "Weighted degree",
            reason: "graphty-element's degree takes no weight (DegreeAlgorithm.ts: its one option is direction) and no weighted degree (strength) algorithm exists, so the run is refused with E_UNKNOWN_OPTION",
        },
    ],
    knownBugs: [],
};
