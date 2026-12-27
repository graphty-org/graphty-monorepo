/**
 * W92 Fact-Check, Legal Review and the Evidence Trail for a Network Story: a fact-checker opens the
 * working copy of a story's network (a project fixture with two notes, built by
 * fixtures/build-table-projects.mjs), cites a tie's source document, keeps only the verified ties,
 * marks unconfirmed ones apart, saves the published camera and records the method. Every runnable
 * step is a shared step; the per-item verification status, right-of-reply tracking and captions
 * that travel with exports are missing and pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W92.
 */
import assert from "node:assert/strict";

export default {
    id: "W92",
    name: "Fact-Check, Legal Review and the Evidence Trail for a Network Story",
    data: "fixtures/w92-fact-check.graphty.json (w92-people.csv and w92-ties.csv with two notes, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w92-fact-check.graphty.json");
        const facts = await p.session((s) => [s.data.nodes().length, s.data.edges().length, s.notes.list().length]);
        assert.deepEqual(facts, [6, 8, 2], "the fixture is 6 people, 8 ties and 2 notes");
        await p.session(async (s) => {
            const tie = s.data.edges().find((e) => String(e.source) === "a1" && String(e.target) === "v1");
            s.notes.add({ text: "Source doc-103, captured 2026-03-05", targets: [{ edge: tie.id }] });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "categories", attribute: "data.status", values: ["verified"] },
                name: "Verified only",
            });
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "edge", name: "status" },
                channel: "edge.style",
            });
            if (!proposal.ok) throw new Error(`no edge.style binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.style"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "edge.style": proposal.binding } });
            await s.views.save([{ name: "Published chart" }]);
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
        });
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "'Verified only' is on and shows exactly the 5 verified ties, doc-101 to doc-105": async (g) => {
            const { on, docs } = await g.session((s) => ({
                on: s.visibility.conditions.find((c) => c.name === "Verified only")?.on,
                docs: s.data
                    .edges({ scope: "visible" })
                    .map((e) => e.data?.source_doc ?? e.source_doc)
                    .sort(),
            }));
            assert.notEqual(on, false, "the card is on");
            assert.deepEqual(docs, ["doc-101", "doc-102", "doc-103", "doc-104", "doc-105"]);
        },
        "verified and unconfirmed ties are drawn with different edge styles": async (g) => {
            const styles = await g.session((s) => {
                const by = {};
                // the whole graph: 'Verified only' hides the unconfirmed ties from the working graph
                for (const e of s.data.edges({ scope: "graph" })) {
                    const status = e.data?.status ?? e.status;
                    by[status] ??= new Set();
                    by[status].add(JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.style"]));
                }
                return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, [...v]]));
            });
            assert.equal(styles.verified.length, 1, JSON.stringify(styles));
            assert.equal(styles.unconfirmed.length, 1, JSON.stringify(styles));
            assert.notEqual(styles.verified[0], styles.unconfirmed[0]);
        },
        "the notes are the two from the fixture and the a1-v1 source note": async (g) => {
            const texts = await g.session((s) =>
                s.notes
                    .list()
                    .map((n) => n.text)
                    .sort(),
            );
            assert.deepEqual(texts, [
                "Right of reply sent 2026-03-12",
                "Source doc-103, captured 2026-03-05",
                "Working copy: do not publish",
            ]);
        },
        "the view 'Published chart' is saved and the Degree run records its method": async (g) => {
            const facts = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                return {
                    view: s.views.has("Published chart"),
                    algorithm: run?.record.algorithm,
                    params: typeof run?.record.params,
                    status: run?.record.status,
                };
            });
            assert.deepEqual(facts, { view: true, algorithm: "degree", params: "object", status: "succeeded" });
        },
    },

    pending: [
        {
            step: 4,
            action: "Mark verification status on each item",
            reason: "missing capability provenance-tracking: no app or package feature: per-item verification status, citation and hash fields",
        },
        {
            step: 5,
            action: "Track right-of-reply letters per subject",
            reason: "missing capability right-of-reply-tracking: no app or package feature: per-entity response tracking (letter sent, date, status)",
        },
        {
            step: 15,
            action: "Attach the disclaimer and captions to every export",
            reason: "missing capability guided-presentation: no app or package feature: caption and disclaimer that travel with exports",
        },
    ],
    knownBugs: [],
};
