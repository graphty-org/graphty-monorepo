/**
 * W98 Telephone Analysis and Appending Live Pen-Register Data: an analyst lays out three subjects'
 * calls by hand, appends a second carrier's records, replaces the first carrier's file with next
 * month's and ranks the contacts. Carrier A, folded per caller and callee, is the W97 project
 * fixture (fixtures/build-table-projects.mjs); the rest is prepared through graphty-element.
 * Finding numbers linked to two or more subjects and marking what is new are pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W98.
 * Corrections to the plan, from the source: the 'No one-off contacts' card is switched off in the
 * prepared state (the plan's own last filter step), so its check reads what its rule holds through
 * session.scope.resolve rather than switching it on; carrier B is merged onto the numbers already
 * there (overlap "merge"); the next month's file replaces carrier A's folded source read as calling
 * and called, and the replace keeps one edge for each pair the graph already held
 * (graphty-element/src/session/data.ts replaceSourceNow reads the new copy's rows, not a join).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SUBJECTS = ["+15550001", "+15550002", "+15550003"];
const ONE_OFF = { kind: "degree", min: 1, max: 1 };

/** The subjects' positions right after they were pinned, read in the prepare. */
let pinnedAt = null;

export default {
    id: "W98",
    name: "Telephone Analysis and Appending Live Pen-Register Data",
    data: "fixtures/w97-calls.graphty.json (cdr-carrier-a.csv folded per pair), cdr-carrier-b.csv, cdr-carrier-a-next.csv",

    async prepare(p) {
        await p.openProject("w97-calls.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [9, 9],
            "the fixture is carrier A's 9 numbers and 9 caller-callee links",
        );
        await p.session(async (s, subjects) => {
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "edge", name: "count" },
                channel: "edge.width",
            });
            if (!proposal.ok) throw new Error(`no edge.width binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.width"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "edge.width": proposal.binding } });
            await s.positions.pin(subjects);
        }, SUBJECTS);
        pinnedAt = await p.session((s, ids) => ids.map((id) => s.positions.get(id)), SUBJECTS);
        const files = Object.fromEntries(
            ["cdr-carrier-b.csv", "cdr-carrier-a-next.csv"].map((n) => [n, readFileSync(p.u.file(n), "utf8")]),
        );
        await p.session(
            async (s, { files, oneOff }) => {
                const file = (name) => new File([files[name]], name, { type: "text/csv" });
                await s.data.import(
                    { config: { file: file("cdr-carrier-b.csv") }, name: "cdr-carrier-b.csv" },
                    {
                        mode: "merge",
                        overlap: "merge",
                        mapping: { rowsAre: "edges", source: "calling", target: "called" },
                    },
                );
                // Known bug #11522: the fixture's one load is a folded
                // (joined) table, and the open lists no source for it, so there is no key to replace
                // and the replace's checks are marked; once the open lists it the replace runs again.
                const a = s.data.sources().find((x) => x.name === "cdr-carrier-a.csv");
                if (a !== undefined)
                    await s.data.replaceSource(
                        a.key,
                        { config: { file: file("cdr-carrier-a-next.csv") }, name: "cdr-carrier-a.csv" },
                        { mapping: { rowsAre: "edges", source: "calling", target: "called" } },
                    );
                await s.time.setField({ edges: { start: "data.date" } }, { asDates: true });
                await s.time.window({ from: "2026-02-01", to: "2026-02-10" });
                const { id } = await s.visibility.addCondition({
                    effect: "exclude",
                    rule: oneOff,
                    name: "No one-off contacts",
                });
                await s.visibility.updateCondition(id, { on: false });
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
                await s.runs.start("degree", {}, { style: style("Degree") });
                await s.runs.start("betweenness", {}, { style: style("Betweenness") });
                s.notes.add({ text: "Subscriber: Paul Ng (subpoena 44)", targets: [{ node: "+15550101" }] });
            },
            { files, oneOff: ONE_OFF },
        );
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "'No one-off contacts' would hide +15550103 to +15550106 and +15550301": async (g) => {
            const held = await g.session(async (s, where) => {
                const r = await s.scope.resolve({ define: { kind: "rule", where, reading: "clipped" } });
                return [...r.nodes].map(String).sort();
            }, ONE_OFF);
            assert.deepEqual(held, ["+15550103", "+15550104", "+15550105", "+15550106", "+15550301"]);
        },
        "Betweenness ranks +15550101 above every contact of one subject": async (g) => {
            const v = await g.session((s) => {
                const r = s.results.get(s.runs.list().find((run) => run.algorithm === "betweenness").id);
                return Object.fromEntries(
                    ["+15550101", "+15550103", "+15550104", "+15550105", "+15550106"].map((id) => [
                        id,
                        r.node(id)?.value,
                    ]),
                );
            });
            for (const id of ["+15550103", "+15550104", "+15550105", "+15550106"])
                assert.ok(v["+15550101"] > v[id], JSON.stringify(v));
        },
        "the three subjects stay pinned where they were after the append and the replace": async (g) => {
            const now = await g.session(
                (s, ids) => ({
                    pinned: ids.map((id) => s.positions.pinned.has(id)),
                    at: ids.map((id) => s.positions.get(id)),
                }),
                SUBJECTS,
            );
            assert.deepEqual(now.pinned, [true, true, true]);
            assert.deepEqual(now.at, pinnedAt);
        },
        "after the replace +15550301 exists and carrier A's source holds the next file's 10 links": async (g) => {
            const facts = await g.session((s) => ({
                added: s.data.node("+15550301") !== undefined,
                counts: s.data.sources().find((x) => x.name === "cdr-carrier-a.csv")?.counts,
            }));
            assert.deepEqual(facts, { added: true, counts: { nodes: 10, edges: 10 } });
        },
        "the subscriber note is on +15550101": async (g) => {
            const note = await g.session((s) =>
                s.notes.list().find((n) => n.text === "Subscriber: Paul Ng (subpoena 44)"),
            );
            assert.deepEqual(note?.targets, [{ node: "+15550101" }]);
        },
    },

    pending: [
        {
            step: 4,
            action: "Find numbers linked to two or more subjects",
            reason: "partial capability common-neighbor-finder: graphty-element's hops rule has no minimum count, so 'linked to 2 or more of the subjects' cannot be written",
        },
        {
            step: 16,
            action: "Highlight what is new since the last update",
            reason: "missing capability incremental-append: no app or package feature: a 'new since last update' mark",
        },
    ],
    knownBugs: [
        {
            check: "'No one-off contacts' would hide +15550103 to +15550106 and +15550301",
            bug: 11522,
        },
        {
            check: "after the replace +15550301 exists and carrier A's source holds the next file's 10 links",
            bug: 11522,
        },
    ],
};
