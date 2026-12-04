/**
 * W102 Multi-Device Communication Analysis from Phone Extractions: an examiner combines the message
 * logs of three seized phones, matches the contacts they share, links people in one group chat and
 * reads who is on several devices. The first device and the people are a project fixture
 * (fixtures/build-table-projects.mjs); the other devices and the chat membership are added through
 * graphty-element. Finding contacts on three or more devices is pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W102.
 * Corrections to the plan, from the source: the second and third devices merge onto the contacts
 * already there by id (a merge-mode import with overlap "merge"); the edge's sources are read with
 * session.data.sourcesOf. Degree runs after the 'Outgoing texts' filter, over what it shows, where
 * owner1 ties with alice at 3, so alice is checked as holding the highest Degree. The app keeps
 * graphty-element's working graph on, so session.data.edges() with no scope lists only what that
 * filter shows; the artifact and source checks read the whole graph (scope "graph"), since the
 * incoming and Signal messages are in the graph though the filter hides them.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export default {
    id: "W102",
    name: "Multi-Device Communication Analysis from Phone Extractions",
    data: "fixtures/w102-device1.graphty.json (w102-people.csv, then w102-device1.csv), then w102-device2.csv, w102-device3.csv and w102-chats.csv",

    async prepare(p) {
        await p.openProject("w102-device1.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length, s.data.sources().length]),
            [6, 4, 2],
            "the fixture is 6 people and device 1's 4 messages, in two sources",
        );
        const files = Object.fromEntries(
            ["w102-device2.csv", "w102-device3.csv", "w102-chats.csv"].map((n) => [
                n,
                readFileSync(p.u.file(n), "utf8"),
            ]),
        );
        await p.session(async (s, files) => {
            const file = (name) => new File([files[name]], name, { type: "text/csv" });
            for (const name of ["w102-device2.csv", "w102-device3.csv"])
                await s.data.import(
                    { config: { file: file(name) }, name },
                    {
                        mode: "merge",
                        overlap: "merge",
                        mapping: { rowsAre: "edges", source: "from", target: "to", time: "time" },
                    },
                );
            const draft = await s.data.prepare(
                { config: { file: file("w102-chats.csv") }, name: "w102-chats.csv" },
                { onto: "graph" },
            );
            await draft.load({
                join: {
                    keys: [{ file: "person", graph: "id" }],
                    shape: "link",
                    link: { columns: ["chat"], kind: "chat" },
                },
            });
            await s.visibility.addCondition({
                effect: "keep",
                rule: {
                    kind: "edges",
                    where: "(data.app == 'sms' || data.app == 'whatsapp') && data.direction == 'out'",
                },
                name: "Outgoing texts",
            });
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
            s.find("alice");
            await s.selection.apply({ nodes: ["alice"] }, "replace", { cause: "user" });
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
            await s.time.window({ from: "2026-09-01", to: "2026-09-05" });
            const device2 = s.data.sources().find((x) => x.name === "w102-device2.csv");
            await s.selection.apply(
                {
                    scope: {
                        define: {
                            kind: "rule",
                            where: { kind: "source", sources: [device2.key], side: "nodes" },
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
        "alice holds the highest Degree": async (g) => {
            const { alice, top } = await g.session((s) => {
                const r = s.results.get("degree");
                const values = s.data.nodes().map((n) => r.node(n.id)?.value ?? 0);
                return { alice: r.node("alice")?.value, top: Math.max(...values) };
            });
            assert.equal(alice, top);
        },
        "the alice-owner1 messages carry the artifacts d1-msg-1 and d1-msg-2": async (g) => {
            const artifacts = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .filter((e) => [e.source, e.target].map(String).sort().join() === "alice,owner1")
                    .map((e) => e.data?.artifact ?? e.artifact)
                    .filter(Boolean)
                    .sort(),
            );
            assert.deepEqual(artifacts, ["d1-msg-1", "d1-msg-2"]);
        },
        "owner2->bob came from w102-device2.csv": async (g) => {
            const facts = await g.session((s) => {
                const e = s.data
                    .edges({ scope: "graph" })
                    .find((x) => String(x.source) === "owner2" && String(x.target) === "bob");
                return {
                    from: s.data.sourcesOf(e.id, { kind: "edge" }),
                    device2: s.data.sources().find((x) => x.name === "w102-device2.csv")?.key,
                };
            });
            assert.ok(facts.from.includes(facts.device2), JSON.stringify(facts));
        },
        "selecting by source w102-device2.csv selects owner2, alice and bob": async (g) =>
            assert.deepEqual(await g.session((s) => s.selection.nodes.map(String).sort()), ["alice", "bob", "owner2"]),
        "every message's artifact is in the graph": async (g) => {
            const artifacts = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .map((e) => e.data?.artifact ?? e.artifact)
                    .filter(Boolean)
                    .sort(),
            );
            assert.deepEqual(artifacts, [
                "d1-msg-1",
                "d1-msg-2",
                "d1-msg-3",
                "d1-msg-4",
                "d2-msg-1",
                "d2-msg-2",
                "d2-msg-3",
                "d3-msg-1",
            ]);
        },
    },

    pending: [
        {
            step: 6,
            action: "Find contacts on three or more devices",
            reason: "partial capability common-neighbor-finder: graphty-element's hops rule has no minimum count, so 'joined to N or more of the owners' cannot be written; a degree test counts edges, not distinct owners (bob has three edges to two owners)",
        },
    ],
    knownBugs: [],
};
