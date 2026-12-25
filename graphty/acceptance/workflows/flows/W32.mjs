/**
 * W32 Discourse Network Analysis of a Policy Debate: a two-mode actor-concept network with agreeing
 * and disagreeing statements styled apart, actors and concepts in two columns, coalitions found by
 * Louvain on the agreeing statements only, and a yearly time window over the statement dates. Every
 * runnable step is a shared step, so the prepare builds it and the walk shows the legend.
 *
 * Against the plan: the time window never hides anything (graphty-element's visibility leaves
 * elements outside the window drawn; graphty-element/src/session/visibility/VisibilityApi.ts), so the
 * per-year count is read from the timeline's own count of what is inside the window
 * (session.time.inside), not from the visible edges.
 *
 * Also against the plan: the key card lists only paint a reader can see (graphty-element's legend
 * blocks carry a `painted` count, and the app leaves out a block that paints nothing), and the "Agree
 * only" card hides every disagreeing statement, so the key lists Agree and the coalitions, not
 * Disagree.
 *
 * Fixture: fixtures/dna-debate.graphml, directed: actors A01-A12 and concepts C1-C6 (node column
 * kind), 40 actor-to-concept statements with agreement (+1 on 24, -1 on 16) and a date, 10 a year
 * from 2019 to 2022. A01-A06 back C1-C3 and reject C4-C6; A07-A12 the reverse.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-02.json, W32.
 */
import assert from "node:assert/strict";

import { legend } from "../steps.mjs";

const AGREE = "#2E7D32";
const DISAGREE = "#C62828";

export default {
    id: "W32",
    name: "Discourse Network Analysis of a Policy Debate",
    data: "fixtures/dna-debate.graphml: 12 actors and 6 concepts, 40 directed statements (agreement +1/-1, date)",

    async prepare(p) {
        await p.openFile("dna-debate.graphml");
        await p.session(
            async (s, { agree, disagree }) => {
                // add-a-style-layer-with-a-condition, twice: agreeing and disagreeing statements
                await s.styles.add({
                    name: "Agree",
                    target: "edge",
                    selector: { match: "expression", where: "data.agreement >= `1`" },
                    set: { "edge.color": agree },
                });
                await s.styles.add({
                    name: "Disagree",
                    target: "edge",
                    selector: { match: "expression", where: "data.agreement < `0`" },
                    set: { "edge.color": disagree },
                });
                // bind-a-node-style-to-a-column: node shape by kind, into the Everything node layer
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
                const proposal = s.styles.proposeEncoding({
                    column: { kind: "node", name: "kind" },
                    channel: "node.shape",
                });
                if (!proposal.ok) throw new Error(`no shape binding for kind: ${JSON.stringify(proposal)}`);
                const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.shape"));
                await s.styles.update(own.id, { set, encode: { ...own.encode, "node.shape": proposal.binding } });
                // apply-a-layout: Two columns by kind
                await s.layout.set("bipartite", { options: { groupBy: "kind" } });
                await s.layout.settle();
                // add-a-filter-card: only the agreeing statements, so Louvain reads them alone
                await s.visibility.addCondition({
                    effect: "keep",
                    rule: { kind: "edges", where: "data.agreement == `1`" },
                    name: "Agree only",
                });
                // run-an-algorithm: Louvain, seeded, with the style the app's Run passes
                await s.runs.start(
                    "louvain",
                    {},
                    {
                        seed: 1,
                        style: {
                            name: "Louvain",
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
                // declare-a-field-role and move-the-timeline-window: the statement dates, one year at a time
                await s.time.setField({ edges: { start: "data.date" } }, { asDates: true });
                await s.time.setSettings({ step: "year" });
                await s.time.window({ from: "2019-01-01", to: "2020-01-01" });
            },
            { agree: AGREE, disagree: DISAGREE },
        );
    },

    async walk(u) {
        await u.step("show the legend (L)", () => legend(u));
    },

    checks: {
        "agreeing statements are green and disagreeing ones red": async (g) => {
            const [colors, edges] = [await g.edgeLook("edge.color"), await g.edges()];
            for (const e of edges) assert.equal(colors[e.id], e.agreement >= 1 ? AGREE : DISAGREE, `edge ${e.id}`);
        },
        "actors and concepts are drawn in two shapes": async (g) => {
            const [shapes, nodes] = [await g.nodeLook("node.shape"), await g.nodes()];
            assert.deepEqual(
                Object.keys(shapes).filter((id) => shapes[id] === null),
                [],
                "every node has a shape",
            );
            const byKind = {};
            for (const n of nodes) {
                byKind[n.kind] ??= new Set();
                byKind[n.kind].add(shapes[n.id]);
            }
            assert.equal(byKind.actor.size, 1);
            assert.equal(byKind.concept.size, 1);
            assert.notEqual([...byKind.actor][0], [...byKind.concept][0]);
        },
        "actors share one column and concepts another": async (g) => {
            const xs = await g.session((s) => {
                const out = { actor: new Set(), concept: new Set() };
                for (const n of s.data.nodes()) out[n.kind].add(Math.round(s.positions.get(n.id).x * 1000) / 1000);
                return { actor: [...out.actor], concept: [...out.concept] };
            });
            assert.equal(xs.actor.length, 1, `actor x: ${JSON.stringify(xs.actor)}`);
            assert.equal(xs.concept.length, 1, `concept x: ${JSON.stringify(xs.concept)}`);
            assert.notEqual(xs.actor[0], xs.concept[0]);
        },
        "the agreeing statements give two coalitions, A01-A06 and A07-A12": async (g) => {
            const groups = await g.session((s) => {
                const result = s.results.get("louvain");
                return Object.fromEntries(s.data.nodes().map((n) => [n.id, result.node(n.id)?.group]));
            });
            assert.ok(
                Object.values(groups).every((v) => typeof v === "number"),
                `every node has a group: ${JSON.stringify(groups)}`,
            );
            const first = new Set(["A01", "A02", "A03", "A04", "A05", "A06"].map((id) => groups[id]));
            const second = new Set(["A07", "A08", "A09", "A10", "A11", "A12"].map((id) => groups[id]));
            assert.equal(first.size, 1, "A01-A06 share a group");
            assert.equal(second.size, 1, "A07-A12 share a group");
            assert.notEqual([...first][0], [...second][0]);
        },
        "each yearly window holds that year's 10 statements, and counts its agreeing ones inside": async (g) => {
            const windows = await g.session(async (s) => {
                await s.time.window({ from: "2019-01-01", to: "2020-01-01" });
                const out = [];
                for (let year = 2019; year <= 2022; year++) {
                    if (year > 2019) await s.time.stepBy(1);
                    const { from, to } = s.time.current;
                    // every statement, the ones the "Agree only" card hides included
                    const dated = s.data.edges({ scope: "graph" }).filter((e) => {
                        const t = Date.parse(e.date);
                        return t >= from && t < to;
                    });
                    out.push({
                        year,
                        from: new Date(from).toISOString().slice(0, 10),
                        inside: s.time.inside.edges,
                        inData: dated.length,
                        // the "Agree only" card keeps the agreeing statements: inside counts what every filter keeps
                        expected: dated.filter((e) => e.agreement === 1).length,
                    });
                }
                return out;
            });
            for (const w of windows) {
                assert.equal(w.from, `${w.year}-01-01`, JSON.stringify(windows));
                assert.equal(w.inData, 10, `10 statements dated ${w.year}`);
                assert.equal(
                    w.inside,
                    w.expected,
                    `the ${w.year} window counts its agreeing statements: ${JSON.stringify(windows)}`,
                );
            }
        },
        "the legend lists Agree and the coalition groups, and not Disagree, which the card hides": async (g) => {
            const region = g.page.getByRole("region", { name: "Legend" });
            assert.ok(await region.isVisible(), "the Legend region is visible");
            const text = await region.innerText();
            for (const name of ["Agree", "Group 1", "Group 2"]) assert.match(text, new RegExp(String.raw`\b${name}\b`));
            assert.doesNotMatch(text, /Disagree/, "no disagreeing statement is shown, so the key has no row for it");
        },
    },

    pending: [
        {
            step: 6,
            action: "Project to an actor congruence network (actors linked by shared concept stance, normalized)",
            reason: "missing capability bipartite-projection of a loaded graph: the app projects only from a table through a join ('Edge between items sharing ...'); no projection of a loaded two-mode graph and no stance-aware normalization",
        },
        {
            step: 12,
            action: "Compare two periods side by side",
            reason: "pending shared step compare-networks-side-by-side (missing in the app and graphty-element)",
        },
    ],
    knownBugs: [],
};
