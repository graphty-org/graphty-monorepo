/**
 * W94 Social Media and Telegram Network Mapping for an Investigation: channels' forwards and
 * mentions are mapped, the query hub and channels that only mention it are dropped, and the two
 * language communities read apart. Every step is a shared step: the forwards and channels are a
 * project fixture (fixtures/build-table-projects.mjs) and the rest is prepared through
 * graphty-element. The 'Hide overlapping labels' switch is the app's per-project state and cannot
 * be seeded before the project opens, so it is listed as pending.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-04.json, W94.
 * Corrections to the plan, from the source: the co-share projection's target column is Target,
 * which every channel shares with #topic; it is prepared with its Minimum shared of 2 and a Max nodes
 * per value of 12, so #topic (held by all 12 channels) counts as a shared value: under graphty-element's
 * default cap of 10 (graphty-element/src/session/join.ts, MAX_SHARED) #topic links nothing, every pair
 * shares one value at most, and the projection adds no edge, which refuses the load. ForceAtlas2's
 * LinLog switch is its option `linlog` (graphty-element/src/layout/ForceAtlas2LayoutEngine.ts).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const FORWARDS = "w94-forwards.csv";

// the repeated-edge issues left right after Merge rows, before the co-share projection adds its edges
// (a co-share edge between two channels that also forward to each other is a second edge on that
// pair, which graphty-element rightly counts as a repeat of its own)
let repeatsAfterFix = null;

export default {
    id: "W94",
    name: "Social Media and Telegram Network Mapping for an Investigation",
    data: "fixtures/w94-forwards.graphty.json (w94-forwards.csv and w94-channels.csv, built by fixtures/build-table-projects.mjs)",

    async prepare(p) {
        await p.openProject("w94-forwards.graphty.json");
        assert.deepEqual(
            await p.session((s) => [s.data.nodes().length, s.data.edges().length]),
            [13, 23],
            "the fixture is 12 channels and #topic, 23 rows with the repeated forward",
        );
        const repeats = await p.session((s) =>
            s.data
                .issues()
                .filter((issue) => issue.code === "repeated-edge")
                .map((issue) => issue.count),
        );
        assert.deepEqual(repeats, [1], "before the fix, one repeated-edge issue counts the one repeated row");
        repeatsAfterFix = await p.session(
            async (s, forwards) => {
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
                // fix-a-data-issue: the repeated ch1->ch2 row, Merge rows (fix code "merge")
                for (const issue of s.data.issues())
                    if (issue.code === "repeated-edge") await s.data.fix(issue, "merge");
                const afterFix = s.data.issues().filter((issue) => issue.code === "repeated-edge").length;
                // project-shared-value-edges: channels co-sharing a forwarded post (the same Target)
                const file = new File([forwards], "w94-forwards.csv", { type: "text/csv" });
                const draft = await s.data.prepare({ config: { file }, name: "w94-forwards.csv" }, { onto: "graph" });
                await draft.load({
                    join: {
                        keys: [{ file: "Source", graph: "id" }],
                        shape: "link",
                        link: { columns: ["Target"], minShared: 2, maxShared: 12, kind: "co-share" },
                    },
                });
                await s.runs.start("degree", {}, { style: style("Degree") });
                await s.visibility.addCondition({
                    effect: "exclude",
                    rule: {
                        kind: "any",
                        of: [
                            { kind: "text", reads: "id", mode: "exact", text: "#topic" },
                            { kind: "degree", max: 1 },
                        ],
                    },
                    name: "Without hubs",
                });
                await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1, linlog: true } });
                await s.layout.settle();
                await s.runs.start("louvain", {}, { style: style("Louvain") });
                const bind = async (target, entries) => {
                    const own = s.styles.list().find((l) => l.name === "Everything" && l.target === target);
                    const encode = { ...own.encode };
                    for (const [channel, spec] of entries) {
                        const proposal = s.styles.proposeEncoding({ ...spec, channel });
                        if (!proposal.ok) throw new Error(`no ${channel} binding: ${JSON.stringify(proposal)}`);
                        encode[channel] = proposal.binding;
                    }
                    const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => !(c in encode)));
                    await s.styles.update(own.id, { set, encode });
                };
                await bind("node", [
                    ["node.size", { run: "degree", field: "value" }],
                    ["node.color", { run: "louvain", field: "group" }],
                ]);
                await bind("edge", [["edge.color", { column: { kind: "edge", name: "Type" } }]]);
                await s.time.setField({ edges: { start: "data.Timestamp" } }, { asDates: true });
                await s.time.window({ from: "2026-04-02", to: "2026-04-06" });
                s.notes.add({ text: "Bridge between the ru and en groups", targets: [{ node: "ch4" }] });
                return afterFix;
            },
            readFileSync(p.u.file(FORWARDS), "utf8"),
        );
    },

    // every step of this workflow is a shared step: nothing is walked here
    async walk() {},

    checks: {
        "Merge rows leaves the repeated ch1->ch2 forward as one edge": async (g) => {
            const pair = await g.session(
                (s) =>
                    s.data
                        .edges()
                        .filter(
                            (e) => [e.source, e.target].map(String).sort().join() === "ch1,ch2" && e.Type === "forward",
                        ).length,
            );
            assert.deepEqual({ pair, repeats: repeatsAfterFix }, { pair: 1, repeats: 0 });
        },
        "'Without hubs' hides #topic and ch9 to ch12, and ch1 to ch8 stay shown": async (g) => {
            const shown = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => String(n.id))
                    .sort(),
            );
            assert.deepEqual(shown, ["ch1", "ch2", "ch3", "ch4", "ch5", "ch6", "ch7", "ch8"]);
        },
        "Louvain finds the two groups ch1-ch4 and ch5-ch8": async (g) => {
            const c = await g.session((s) => {
                const r = s.results.get("louvain");
                return Object.fromEntries(
                    ["ch1", "ch2", "ch3", "ch4", "ch5", "ch6", "ch7", "ch8"].map((id) => [id, r.node(id)?.group]),
                );
            });
            assert.ok(
                ["ch2", "ch3", "ch4"].every((id) => c[id] === c.ch1),
                JSON.stringify(c),
            );
            assert.ok(
                ["ch6", "ch7", "ch8"].every((id) => c[id] === c.ch5),
                JSON.stringify(c),
            );
            assert.notEqual(c.ch1, c.ch5);
        },
        "the language over-represented in each group is ru for one and en for the other": async (g) => {
            const langs = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "louvain");
                const over = s.data.overRepresented(s.results.path(run.id, "group"));
                return JSON.stringify(over);
            });
            assert.match(langs, /"ru"/);
            assert.match(langs, /"en"/);
        },
        // Node size follows each channel's degree over the whole graph. The plan expected ch5 above
        // ch8, but the co-share projection links ch4 and ch8 (both send to #topic and to ch5, two
        // shared values), so ch8's degree is 4 like ch5's (ch4, ch6, ch8 and #topic); ch6 and ch7
        // have 3 each (their two group B neighbors and #topic), so ch5 is drawn larger than both.
        "ch5 (degree 4) is drawn larger than ch6 and ch7 (degree 3)": async (g) => {
            const size = await g.session((s) =>
                Object.fromEntries(
                    ["ch5", "ch6", "ch7"].map((id) => [id, s.styles.explain({ node: id }).merged["node.size"]]),
                ),
            );
            assert.ok(size.ch5 > size.ch6 && size.ch5 > size.ch7, JSON.stringify(size));
        },
        "forward and retweet edges get different colors": async (g) => {
            const colors = await g.session((s) => {
                const of = (type) => {
                    const e = s.data.edges().find((x) => (x.data?.Type ?? x.Type) === type);
                    return JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.color"]);
                };
                return [of("forward"), of("retweet")];
            });
            assert.notEqual(colors[0], colors[1]);
        },
        "the bridge note is on ch4 and the window is 2026-04-02 to 2026-04-06": async (g) => {
            const facts = await g.session((s) => ({
                note: s.notes.list().find((n) => n.text === "Bridge between the ru and en groups")?.targets,
                window: s.time.current && [s.time.current.from, s.time.current.to],
            }));
            assert.deepEqual(facts.note, [{ node: "ch4" }]);
            assert.deepEqual(
                facts.window?.map((t) => new Date(t).toISOString().slice(0, 10)),
                ["2026-04-02", "2026-04-06"],
            );
        },
    },

    pending: [
        {
            step: "prepared: set-graph-display-options",
            action: "Hide overlapping labels",
            reason: "the switch is the app's per-project state (allLabelsShown, kept in this tab's session storage with the open project, graphty/src/workspace/state/store.ts), so no browser storage can seed it before the project opens; the switch itself is proven by the set-graph-display-options shared step",
        },
    ],
    knownBugs: [],
};
