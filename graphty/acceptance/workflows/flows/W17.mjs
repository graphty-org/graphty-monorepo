/**
 * W17 Hub Investigation: the ten highest-Betweenness characters kept, Valjean's neighborhood
 * selected and drawn in rings around him, then the reads a reader classifies the top hub from: the
 * selection summary and Valjean's values. The within-module z-score and participation coefficient
 * that would make the classification formal are pending.
 *
 * Step 11 says "click Valjean on the canvas"; a walk cannot read where the element drew him, so the
 * walk reaches his values the other way a reader does, by typing his name into the Graph place's
 * Find box and choosing him.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W17.
 */
import assert from "node:assert/strict";

/**
 * run-an-algorithm's prepared form, in the page: the algorithm started as the app's Analyze Run
 * starts it (graphty/src/workspace/analyze/run.ts), its layers named for it.
 * @param s the workspace element's session
 * @param run the algorithm's key, the app's name for it and its seed
 * @returns the run's id
 */
async function runAs(s, run) {
    const { key, name, seed } = run;
    const style = {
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
    };
    return (await s.runs.start(key, {}, seed === undefined ? { style } : { seed, style })).runId;
}

/**
 * What the inspector should show, read through the public API at the end of prepare: the selection
 * summary (session.selection.statistics()) and Valjean's value in each run, each number written as
 * the app writes a measured value (four significant digits in the browser's locale, a whole number
 * from 1000 up: graphty/src/workspace/settings/numberFormat.ts).
 */
let shown;

/**
 * The prepare's read, in the page.
 * @param s the workspace element's session
 * @returns the facts the walk and the checks compare with the inspector
 */
async function inspectorFacts(s) {
    const format = (value) =>
        Math.abs(value) >= 1000
            ? new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value)
            : new Intl.NumberFormat(undefined, { maximumSignificantDigits: 4 }).format(value);
    const st = await s.selection.statistics();
    const louvain = s.results.get("louvain");
    const group = louvain.node("Valjean").group;
    const rank = louvain.summary().groups.find((g) => g.group === group)?.rank;
    return {
        nodes: String(st.nodes),
        induced: String(st.inducedEdges),
        degree:
            st.degree.min === st.degree.max
                ? format(st.degree.min)
                : `${format(st.degree.min)} to ${format(st.degree.max)}`,
        values: Object.fromEntries(
            [
                ["Degree", "degree"],
                ["Betweenness", "betweenness"],
                ["PageRank", "pagerank"],
            ].map(([name, id]) => [name, format(s.results.get(id).node("Valjean").value)]),
        ),
        group: rank === undefined ? String(group) : `Group ${rank}`,
    };
}

/** A period, escaped for a regular expression. */
const DOT = String.raw`\.`;

/**
 * A stat row of the inspector by its name, once it reads the value (as a whole word or number).
 * @param inspector the Inspector region
 * @param name the row's name (a string or a pattern)
 * @param value the text it should show
 * @returns the row
 */
const rowReading = (inspector, name, value) =>
    inspector.getByRole("group", { name, exact: true }).filter({
        hasText: new RegExp(String.raw`(?<![\d.]|\d,)${value.replaceAll(".", DOT)}(?!\d|[.,]\d)`),
    });

export default {
    id: "W17",
    name: "Hub Investigation",
    data: "Sample 'Les Miserables' (77 nodes, 254 edges)",

    async prepare(p) {
        await p.openSample("Les Miserables");
        await p.session(runAs, { key: "degree", name: "Degree" });
        await p.session(runAs, { key: "betweenness", name: "Betweenness" });
        await p.session(runAs, { key: "pagerank", name: "PageRank" });
        await p.session(runAs, { key: "louvain", name: "Louvain", seed: 1 });
        await p.session(async (s) => {
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "threshold", path: s.results.path("betweenness", "value"), top: 10 },
                name: "Top hubs",
            });
            await s.selection.apply({ neighborsOf: ["Valjean"], depth: 1 }, "replace", { cause: "user" });
            await s.layout.set("radial", { options: { root: "Valjean" } });
            await s.layout.settle();
        });
        shown = await p.session(inspectorFacts);
    },

    async walk(u) {
        const inspector = u.page.getByRole("complementary", { name: "Inspector" });
        await u.step("10. Read the selection summary", async () => {
            // the rows read what session.selection.statistics() gives
            const summary = inspector.getByRole("group", { name: "Summary", exact: true });
            await rowReading(summary, "Nodes", shown.nodes).waitFor();
            await rowReading(summary, "Edges joining these nodes", shown.induced).waitFor();
            await summary
                .getByRole("group", { name: /^Degree( showing)?$/ })
                .filter({ hasText: shown.degree })
                .waitFor();
        });
        await u.step("11. Read the top hub's values in the inspector", async () => {
            await u.page.getByRole("combobox", { name: "Find" }).click();
            await u.type("Valjean");
            await u.key("Enter");
            await inspector.getByRole("heading", { name: /^Valjean/, level: 2 }).waitFor();
            await inspector.getByRole("tab", { name: "Values", exact: true }).click();
        });
    },

    checks: {
        "Valjean's inspector values show his Degree, Betweenness and PageRank, and his Louvain group": async (g) => {
            const inspector = g.page.getByRole("complementary", { name: "Inspector" });
            const results = inspector.getByRole("group", { name: "Results", exact: true });
            for (const [name, value] of Object.entries(shown.values))
                assert.equal(await rowReading(results, name, value).count(), 1, `${name} reads ${value}`);
            const memberships = await inspector.getByRole("group", { name: "Memberships", exact: true }).innerText();
            assert.match(memberships, new RegExp(String.raw`Louvain\s+${shown.group}\b`), memberships);
        },
        "the 'Top hubs' card keeps the 10 highest-Betweenness nodes, Valjean first": async (g) => {
            const facts = await g.session((s) => {
                const top = s.results
                    .get("betweenness")
                    .ranking("value", 10)
                    .map((r) => String(r.id));
                return {
                    top,
                    visible: s.data
                        .nodes({ scope: "visible" })
                        .map((n) => String(n.id))
                        .sort(),
                };
            });
            assert.equal(facts.top[0], "Valjean");
            assert.deepEqual(facts.visible, [...facts.top].sort());
        },
        "Valjean's neighbors span more than one Louvain group": async (g) => {
            const groups = await g.session((s) => {
                const louvain = s.results.get("louvain");
                const out = new Set();
                for (const e of s.data.edges()) {
                    if (e.source === "Valjean") out.add(louvain.node(e.target).group);
                    if (e.target === "Valjean") out.add(louvain.node(e.source).group);
                }
                return out.size;
            });
            assert.ok(groups > 1, `${groups} groups`);
        },
        "the layout is radial around Valjean: every other node on a ring that grows with its hop distance": async (
            g,
        ) => {
            const facts = await g.session((s) => {
                const shown = s.data.nodes({ scope: "visible" }).map((n) => n.id);
                const near = new Map(shown.map((id) => [id, []]));
                for (const e of s.data.edges({ scope: "visible" })) {
                    near.get(e.source)?.push(e.target);
                    near.get(e.target)?.push(e.source);
                }
                const hops = new Map([["Valjean", 0]]);
                const queue = ["Valjean"];
                while (queue.length) {
                    const at = queue.shift();
                    for (const next of near.get(at) ?? [])
                        if (!hops.has(next)) {
                            hops.set(next, hops.get(at) + 1);
                            queue.push(next);
                        }
                }
                const center = s.positions.get("Valjean");
                const radius = (id) => {
                    const at = s.positions.get(id);
                    return Math.hypot(at.x - center.x, at.y - center.y, (at.z ?? 0) - (center.z ?? 0));
                };
                return {
                    id: s.layout.id,
                    rings: [...hops.entries()].filter(([id]) => id !== "Valjean").map(([id, hop]) => [hop, radius(id)]),
                };
            });
            assert.equal(facts.id, "radial");
            const byHop = new Map();
            for (const [hop, r] of facts.rings) byHop.set(hop, [...(byHop.get(hop) ?? []), r]);
            const hopsSorted = [...byHop.keys()].sort((a, b) => a - b);
            let last = 0;
            for (const hop of hopsSorted) {
                const radii = byHop.get(hop);
                const low = Math.min(...radii);
                const high = Math.max(...radii);
                assert.ok(high - low < 1e-3 * Math.max(1, high), `hop ${hop} is one ring: ${radii.join(", ")}`);
                assert.ok(low > last, `hop ${hop}'s ring is outside the one before`);
                last = high;
            }
        },
    },

    pending: [
        {
            step: 12,
            action: "Compute within-module z-score and participation coefficient",
            reason: "capability hub-role-analysis is missing in the app: no module role measures",
        },
    ],
    knownBugs: [],
};
