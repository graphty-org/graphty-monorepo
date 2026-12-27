/**
 * W101 Co-location and Convoy Analysis from License Plate Reads: an analyst links plates read at the
 * same cameras and keeps the target's companions seen two or more times. The reads and the
 * cameras' coordinates are a project fixture (fixtures/build-table-projects.mjs); every step is a
 * shared step, prepared through graphty-element.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W101.
 * Corrections to the plan, from the source: the link join writes how many values a linked pair
 * shares as the edge's "shared" value (graphty-element/docs/guide/joins.md), so "weight" in the
 * plan's rule and binding is that column; the time window never hides anything, so RAND1's read
 * is checked as outside the window, its time span read against the window in force.
 * The map layout takes no seed (graphty-element/src/layout/LocationMapLayoutEngine.ts), so it gets
 * the app's other starting values, mapScale 6 and flatNodeScale 2 (graphty/src/workspace/layout/methods.ts).
 * It is applied before the filter card, not last as the plan orders it (see the comment there).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * The plate-to-plate links of TGT1, by the other plate.
 * @param g the readers
 * @param scope "graph" or "visible"
 * @returns plate to { shared, width }
 */
const companions = (g, scope) =>
    g.session((s, scope) => {
        const out = {};
        for (const e of s.data.edges({ scope })) {
            const ends = [String(e.source), String(e.target)];
            const shared = e.data?.shared ?? e.shared;
            if (!ends.includes("TGT1") || shared === undefined) continue;
            const other = ends.find((id) => id !== "TGT1");
            out[other] = { shared, width: s.styles.explain({ edge: e.id }).merged["edge.width"] };
        }
        return out;
    }, scope);

export default {
    id: "W101",
    name: "Co-location and Convoy Analysis from License Plate Reads",
    data: "fixtures/w101-reads.graphty.json (w101-reads.csv and w101-cameras.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w101-reads.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [7, 9],
            "the fixture is 4 plates and 3 cameras with 9 reads",
        );
        await p.session(
            async (s, reads) => {
                const file = new File([reads], "w101-reads.csv", { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file }, name: "w101-reads.csv" }, { onto: "graph" });
                await draft.load({
                    join: {
                        keys: [{ file: "plate", graph: "id" }],
                        shape: "link",
                        link: { columns: ["camera"], minShared: 1, kind: "co-location" },
                    },
                });
                // the map before the filter card: 'Two or more encounters' keeps only plate-to-plate
                // links and their plates, which carry no coordinates, and a map over what is shown
                // with no location in it is refused (layout.needs-location). Laid out first, the
                // cameras are placed, and the filter's relayout leaves that map drawn.
                await s.layout.set("location-map", { options: { mapScale: 6, flatNodeScale: 2 } });
                await s.layout.settle();
                await s.selection.apply({ neighborsOf: ["TGT1"], depth: 1 }, "replace", { cause: "user" });
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "range", attribute: "data.shared", min: 2 },
                    name: "Two or more encounters",
                });
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
                const proposal = s.styles.proposeEncoding({
                    column: { kind: "edge", name: "shared" },
                    channel: "edge.width",
                });
                if (!proposal.ok) throw new Error(`no edge.width binding: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "edge.width"));
                await s.styles.update(own.id, { set, encode: { ...own.encode, "edge.width": proposal.binding } });
                await s.time.setField({ edges: { start: "data.time" } }, { asDates: true });
                await s.time.window({ from: "2026-08-01T07:00", to: "2026-08-01T12:00" });
            },
            readFileSync(p.u.file("w101-reads.csv"), "utf8"),
        );
    },

    // every step of this workflow is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "TGT1's companions seen two or more times are COMP1 (3 cameras) and COMP2 (2)": async (g) => {
            const shown = await companions(g, "visible");
            assert.deepEqual(Object.fromEntries(Object.entries(shown).map(([k, v]) => [k, v.shared])), {
                COMP1: 3,
                COMP2: 2,
            });
        },
        "the TGT1-RAND1 link (one camera) is hidden and RAND1's read is outside the window": async (g) => {
            const all = await companions(g, "graph");
            assert.equal(all.RAND1?.shared, 1, JSON.stringify(all));
            // the read is hidden by 'Two or more encounters', and the element's outsideWindow state
            // holds only what the filters pass, so its time is read against the window itself
            const read = await g.session((s) => {
                const e = s.data
                    .edges({ scope: "graph" })
                    .find((x) => [x.source, x.target].map(String).sort().join() === "RAND1,camC");
                const at = (v) => (typeof v === "number" ? v : s.time.parse(v));
                const w = s.time.current;
                return { span: e && s.time.spanOf({ edges: [e.id] }), window: w && { from: at(w.from), to: at(w.to) } };
            });
            assert.ok(
                read.span && read.window && (read.span.from >= read.window.to || read.span.to <= read.window.from),
                JSON.stringify(read),
            );
        },
        "the TGT1-COMP1 link is drawn wider than TGT1-COMP2": async (g) => {
            const shown = await companions(g, "visible");
            assert.ok(shown.COMP1.width > shown.COMP2.width, JSON.stringify(shown));
        },
    },

    pending: [],
    knownBugs: [],
};
