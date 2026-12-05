/**
 * W97 Importing Call Detail Records into a Link Chart: an analyst loads one carrier's call records,
 * folded into one link per caller and callee with the call count and total duration, appends a
 * second carrier's records onto the same numbers, sizes links by how often they called and ranks
 * the numbers. Carrier A, folded, is a project fixture (fixtures/build-table-projects.mjs); the rest
 * is prepared through graphty-element. Normalizing phone numbers and time zones is pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W97.
 * Corrections to the plan, from the source: carrier B's numbers are the same node ids, so it is
 * added as a second source with its nodes merged onto those already there (overlap "merge"); its
 * edges' sources are read with session.data.sourcesOf. The plan expects no data issue, but the one
 * number only carrier B has (+15550201) is an unknown end of the merge, the issue graphty-element raises
 * for an edge naming a node the graph did not hold.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const S1 = "+15550001";
const HUB = "+15550101";

export default {
    id: "W97",
    name: "Importing Call Detail Records into a Link Chart",
    data: "fixtures/w97-calls.graphty.json (cdr-carrier-a.csv folded per pair, built by fixtures/build-table-projects.mjs), cdr-carrier-b.csv",

    async prepare(p) {
        await p.openProject("w97-calls.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [9, 9],
            "the fixture is carrier A's 9 numbers and 9 caller-callee links",
        );
        const carrierB = readFileSync(p.u.file("cdr-carrier-b.csv"), "utf8");
        await p.session(async (s, carrierB) => {
            const file = new File([carrierB], "cdr-carrier-b.csv", { type: "text/csv" });
            await s.data.import(
                { config: { file }, name: "cdr-carrier-b.csv" },
                { mode: "merge", overlap: "merge", mapping: { rowsAre: "edges", source: "calling", target: "called" } },
            );
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "edge", name: "count" },
                channel: "edge.width",
            });
            if (!proposal.ok) throw new Error(`no edge.width binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.width"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "edge.width": proposal.binding } });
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
        }, carrierB);
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "the one data issue is carrier B's new number, and the numbers are 10": async (g) => {
            const facts = await g.session((s) => ({
                issues: s.data.issues().map((issue) => ({ code: issue.code, nodes: issue.params.examples })),
                nodes: s.data.nodes({ scope: "graph" }).length,
            }));
            // carrier B's edges name +15550201, which carrier A's graph does not hold, so graphty-element
            // reports it as an unknown end of a merge (graphty-element/src/session/project/ingest.ts,
            // isUnmatched); the analyst keeps it, and no other issue is raised
            assert.deepEqual(facts.issues, [{ code: "unknown-end", nodes: ["+15550201"] }]);
            assert.equal(facts.nodes, 10, "carrier A's 9 numbers and +15550201, the shared ones not repeated");
        },
        "both carriers' files are sources": async (g) => {
            const sources = await g.session((s) => s.data.sources().map((x) => x.name));
            for (const name of ["cdr-carrier-a.csv", "cdr-carrier-b.csv"])
                assert.ok(sources.includes(name), JSON.stringify(sources));
        },
        "S1's folded link to +15550101 counts 4 calls and 155 seconds": async (g) => {
            const link = await g.session(
                (s, [from, to]) => {
                    const e = s.data
                        .edges()
                        .find((x) => String(x.source) === from && String(x.target) === to && x.count !== undefined);
                    return { count: e?.count, duration: e?.duration };
                },
                [S1, HUB],
            );
            assert.deepEqual(link, { count: 4, duration: 155 });
        },
        "the Degree of +15550101 is 4": async (g) =>
            assert.equal(await g.session((s, id) => s.results.get("degree").node(id)?.value, HUB), 4),
        "S1's link to +15550101 is drawn wider than S2's single call to +15550104": async (g) => {
            const width = await g.session((s) => {
                const of = (a, b) => {
                    const e = s.data.edges().find((x) => String(x.source) === a && String(x.target) === b);
                    return s.styles.explain({ edge: e.id }).merged["edge.width"];
                };
                return [of("+15550001", "+15550101"), of("+15550002", "+15550104")];
            });
            assert.ok(width[0] > width[1], JSON.stringify(width));
        },
        "+15550201->+15550102 came from cdr-carrier-b.csv": async (g) => {
            const facts = await g.session((s) => {
                const e = s.data
                    .edges()
                    .find((x) => String(x.source) === "+15550201" && String(x.target) === "+15550102");
                return {
                    from: s.data.sourcesOf(e.id, { kind: "edge" }),
                    b: s.data.sources().find((x) => x.name === "cdr-carrier-b.csv")?.key,
                };
            });
            assert.ok(facts.from.includes(facts.b), JSON.stringify(facts));
        },
    },

    pending: [
        {
            step: 2,
            action: "Normalize phone numbers and time zones at import",
            reason: "missing capability identifier-normalization: no app or package feature: phone number normalization and per-column time zone at import",
        },
    ],
    // the fixture's only load is carrier A folded per pair, and a project like that reopens with no
    // entry for it in data.sources()
    knownBugs: [{ check: "both carriers' files are sources", bug: 11522 }],
};
