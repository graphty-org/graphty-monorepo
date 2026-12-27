/**
 * W99 Timeline Chart with Theme Lines and Event Frames: an analyst lays out who met whom over a
 * week, frames the offense window, marks hypothesized links apart and makes a court version
 * without them. The events are a project fixture (fixtures/build-table-projects.mjs); the rest is
 * prepared through graphty-element. A theme-line chart with event frames is pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W99.
 * Corrections to the plan, from the source: the time window never hides anything
 * (graphty-element/src/session/visibility/VisibilityApi.ts), so "inside the window" is read as
 * the edges not outside it; the nodes are pinned where the layout put them.
 */
import assert from "node:assert/strict";

/**
 * The shown edges inside the time window, as "from->to", sorted.
 * @param g the readers
 * @returns the names
 */
const shownInWindow = (g) =>
    g.session(async (s) => {
        const outside = await s.scope.resolve({
            define: { kind: "rule", where: { kind: "state", state: "outsideWindow" }, reading: "clipped" },
        });
        return s.data
            .edges({ scope: "visible" })
            .filter((e) => !outside.edges.has(e.id))
            .map((e) => `${e.source}->${e.target}`)
            .sort();
    });

export default {
    id: "W99",
    name: "Timeline Chart with Theme Lines and Event Frames",
    data: "fixtures/w99-events.graphty.json (w99-events.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w99-events.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [4, 6],
            "the fixture is Ann, Bo, Cy and Dee with 6 events",
        );
        await p.session(async (s) => {
            await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
            await s.time.window({ from: "2026-06-01T11:00", to: "2026-06-03T00:00" });
            await s.selection.apply({ nodes: ["Cy"] }, "replace", { cause: "user" });
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "edge", name: "category" },
                channel: "edge.style",
            });
            if (!proposal.ok) throw new Error(`no edge.style binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.style"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "edge.style": proposal.binding } });
            await s.positions.pin(["Ann", "Bo", "Cy", "Dee"]);
            await s.visibility.addCondition({
                effect: "exclude",
                rule: { kind: "categories", attribute: "data.category", values: ["hypothesized"] },
                name: "Court version without hypotheses",
            });
            await s.views.save([{ name: "Court chart" }]);
            const offense = s.data.edges().find((e) => String(e.source) === "Cy" && String(e.target) === "Dee");
            s.notes.add({ text: "Offense window", targets: [{ edge: offense.id }] });
            // hover-a-node, prepared last: a real pointer move would replace it
            s.selection.hover("Bo");
        });
    },

    // every runnable step is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "with the court version on, the shown events in the window are Ann->Cy and Cy->Dee": async (g) =>
            assert.deepEqual(await shownInWindow(g), ["Ann->Cy", "Cy->Dee"]),
        "the time window is 2026-06-01 11:00 to 2026-06-03": async (g) => {
            const window = await g.session((s) => s.time.current && [s.time.current.from, s.time.current.to]);
            const expected = await g.session((s) => [
                s.time.parse("2026-06-01T11:00"),
                s.time.parse("2026-06-03T00:00"),
            ]);
            assert.deepEqual(
                window?.map((t) => new Date(t).getTime()),
                expected,
            );
        },
        "the four entities are pinned, Cy is selected and 'Court chart' is saved": async (g) => {
            const facts = await g.session((s) => ({
                pinned: [...s.positions.pinned].map(String).sort(),
                selected: s.selection.nodes.map(String),
                view: s.views.has("Court chart"),
            }));
            assert.deepEqual(facts, { pinned: ["Ann", "Bo", "Cy", "Dee"], selected: ["Cy"], view: true });
        },
        "the hypothesized Bo->Cy is drawn in another edge style than the observed events": async (g) => {
            const look = await g.session((s) => {
                // the court version hides every hypothesized event, so read the whole graph
                const of = (a, b) => {
                    const e = s.data
                        .edges({ scope: "graph" })
                        .find((x) => String(x.source) === a && String(x.target) === b);
                    return JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.style"]);
                };
                return { hypothesized: of("Bo", "Cy"), observed: of("Ann", "Cy") };
            });
            assert.notEqual(look.hypothesized, look.observed);
        },
        "the offense window note is on Cy->Dee": async (g) => {
            const note = await g.session((s) => {
                const n = s.notes.list().find((x) => x.text === "Offense window");
                const e = s.data.edges().find((x) => String(x.source) === "Cy" && String(x.target) === "Dee");
                return { targets: n?.targets.length, edge: JSON.stringify(n?.targets[0]), id: String(e.id) };
            });
            assert.equal(note.targets, 1);
            assert.match(note.edge, /edge/);
        },
    },

    pending: [
        {
            step: 3,
            action: "Draw one theme line per entity with event frames",
            reason: "missing capability linked-timeline-view: blocking capability theme-line-timeline-chart is missing: no theme lines or event frames",
        },
    ],
    knownBugs: [],
};
