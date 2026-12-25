/**
 * W127 Insurance Claim Triage Through Link Analysis: a fraud analyst takes a referred claim,
 * hides the garage every claim shares, finds the ring of claims that share people, a phone and a
 * payout account, checks the parties against a watch list and refers the ring. The walk shows the
 * legend of node kinds and rests the real pointer on a party to preview it.
 *
 * Differences from the plan, each because of the app as built:
 *  - the plan opens a project fixture made from the two tables; the test loads the same tables
 *    through the element after opening the links file (load-tables-with-column-roles' own call);
 *  - the runner opens the app without the source-steps experiment, so the watch list is added as
 *    the join screen adds it: joined onto the nodes by id;
 *  - the walk cannot read the element, so the party's place on the screen is read at the end of
 *    the prepare and the pointer is moved there; a listener for graphty-node-hover is also
 *    installed in the prepare, and a check reads what it heard.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-05.json, W127.
 */
import assert from "node:assert/strict";

import { canvasTool } from "../steps.mjs";
import { addFile, bind, listenForHovers, loadTables, run, screenPoint } from "../fixtures/prepared-state.mjs";

/** The party the pointer rests on: a claimant of the referred claim. */
const PARTY = "PER-01";
/** Where PARTY is drawn on the page, read at the end of the prepare. */
let partyAt = null;

const RING = Array.from({ length: 9 }, (_, i) => `CLM-${String(42 + i).padStart(4, "0")}`);

export default {
    id: "W127",
    name: "Insurance Claim Triage Through Link Analysis",
    data: "fixtures/claims-nodes.csv (180), fixtures/claims-links.csv (420, undirected) and fixtures/claims-watchlist.csv (6)",

    async prepare(p) {
        await p.openFile("claims-links.csv");
        await loadTables(
            p,
            "claims-nodes.csv",
            "claims-links.csv",
            { key: "id", source: "from", target: "to" },
            { directed: false },
        );
        await p.session(async (s) => {
            await s.data.setRole({ kind: "node", name: "lat" }, "latitude");
            await s.data.setRole({ kind: "node", name: "lon" }, "longitude");
            // declare-a-field-role: the claims' dates
            await s.time.setField({ nodes: { start: "claim_date" } }, { asDates: true });
        });
        await run(p, "degree", "Degree");
        await bind(p, { channel: "node.size", run: "degree", field: "value" });
        await bind(p, { channel: "node.color", column: "kind" });
        // add-a-tooltip: the party's name
        await bind(p, { channel: "node.tooltip", column: "name" });
        // add-a-second-source and join-columns-onto-nodes: the watch list by id
        await addFile(p, "claims-watchlist.csv", {
            join: { keys: [{ file: "id", graph: "id" }], shape: "node-values" },
        });
        await p.session(async (s) => {
            // add-a-filter-card: without the hubs
            await s.visibility.addCondition({
                effect: "keep",
                name: "Without hubs",
                rule: { kind: "degree", min: 0, max: 49 },
            });
        });
        await run(p, "components", "Connected components");
        await p.session(async (s) => {
            // move-the-timeline-window: 2024, parties with no date kept inside
            await s.time.window({
                from: s.time.parse("2024-01-01"),
                to: s.time.parse("2024-12-31"),
                missing: "inside",
            });
            // find-a-node: the referred claim
            await s.selection.apply({ nodes: ["CLM-0042"] }, "replace", { cause: "user" });
            // filter-to-a-neighborhood: 2 hops around it
            await s.visibility.addCondition({
                effect: "keep",
                name: "Around CLM-0042",
                rule: { kind: "neighborhood", seeds: ["CLM-0042"], depth: 2 },
            });
            // add-a-note: the referral
            await s.notes.add({
                text: "Refer to special fraud processing: ring of 9 claims",
                tags: ["refer"],
                targets: [{ node: "CLM-0042" }],
            });
        });
        await listenForHovers(p);
        partyAt = await screenPoint(p, PARTY);
    },

    async walk(u) {
        await u.step("8. Show the legend of node kinds", async () => {
            const legend = canvasTool(u, "Legend");
            if ((await legend.getAttribute("aria-pressed")) !== "true") await u.click(legend);
        });
        await u.step("9. Rest the pointer on a party to preview its details", async () => {
            await u.page.mouse.move(partyAt.x - 4, partyAt.y - 4);
            await u.page.mouse.move(partyAt.x, partyAt.y);
        });
    },

    checks: {
        // The app keeps the element's working graph on, so a categorical legend keeps a row only for
        // a kind some shown node carries (graphty-element styles/legend.ts): with G-1 hidden and the
        // view cut to 2 hops of CLM-0042, the legend lists exactly the kinds of the shown nodes.
        "the legend lists the kinds of the shown nodes, and only those": async (g) => {
            assert.ok(await g.page.getByRole("region", { name: "Legend" }).isVisible(), "the Legend region is visible");
            const { values, shown } = await g.session((s) => ({
                values: s.styles
                    .legend()
                    .find((b) => b.channel === "node.color")
                    .swatches.map((w) => String(w.value ?? w.label))
                    .sort(),
                shown: [...new Set(s.data.nodes({ scope: "visible" }).map((n) => String(n.kind)))].sort(),
            }));
            assert.ok(shown.includes("claim") && shown.includes("person"), JSON.stringify(shown));
            assert.deepEqual(values, shown);
        },
        "resting on the party heard its hover, with its name as the tooltip": async (g) => {
            const { heard, hovered } = await g.session((s) => ({
                heard: globalThis.heardHovers ?? [],
                hovered: s.selection.hovered,
            }));
            assert.ok(
                heard.some((h) => h.node === PARTY && h.tooltip === "Person 01"),
                `a hover on ${PARTY} with its name: ${JSON.stringify(heard)}`,
            );
            assert.equal(String(hovered), PARTY);
        },
        "with G-1 hidden, the 9 ring claims and their 5 shared parties are one component": async (g) => {
            const group = await g.session((s) => {
                const result = s.results.get("components");
                const of = (id) => result.node(id)?.group;
                const ring = of("CLM-0042");
                // the whole graph: absent a scope, nodes() reads the working graph, which the filters cut
                return s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => of(n.id) === ring)
                    .map((n) => String(n.id))
                    .sort();
            });
            assert.deepEqual(group, [...RING, "PAY-1", "PER-01", "PER-02", "PER-03", "PH-1"].sort());
        },
        "the shown nodes are within 2 hops of CLM-0042, and its ring claims among them": async (g) => {
            const { shown, near } = await g.session((s) => {
                const seen = new Set(["CLM-0042"]);
                let frontier = ["CLM-0042"];
                for (let hop = 0; hop < 2; hop++) {
                    const next = [];
                    // the neighborhood condition reads the whole graph: conditions combine by AND,
                    // each over the graph, whatever their order (graphty-element VisibilityApi.conditions)
                    for (const e of s.data.edges({ scope: "graph" }))
                        for (const [a, b] of [
                            [e.source, e.target],
                            [e.target, e.source],
                        ])
                            if (frontier.includes(a) && !seen.has(b)) {
                                seen.add(b);
                                next.push(b);
                            }
                    frontier = next;
                }
                return { shown: [...s.visibility.nodes].map(String), near: [...seen].map(String) };
            });
            for (const id of shown) assert.ok(near.includes(id), `${id} is within 2 hops of CLM-0042`);
            for (const id of RING) assert.ok(shown.includes(id), `${id} is shown`);
        },
        // A time window never hides anything (graphty-element VisibilityApi.setWindow): what lies
        // outside it is in the element state outsideWindow, which style layers draw, while
        // s.visibility.nodes stays what the filters keep. So the check reads that state.
        "the 2024 window is set, and every shown node inside it is dated in 2024 or undated": async (g) => {
            const r = await g.session(async (s) => {
                const current = s.time.current;
                const from = s.time.parse("2024-01-01");
                const to = s.time.parse("2024-12-31");
                // undated, or a 2024 date (a column read as dates holds numbers, otherwise its text)
                const when = (id) => {
                    const v = s.data.node(id)?.claim_date;
                    if (v === undefined || v === null || v === "") return "undated";
                    const t = typeof v === "number" ? v : s.time.parse(String(v));
                    return t >= from && t <= to ? "inside" : "outside";
                };
                const outside = await s.scope.resolve({
                    define: { kind: "rule", where: { kind: "state", state: "outsideWindow" }, reading: "clipped" },
                });
                const out = new Set([...outside.nodes].map(String));
                return {
                    window: [current?.from, current?.to, current?.missing],
                    expected: [from, to, "inside"],
                    shown: [...s.visibility.nodes].map((id) => [String(id), when(id), out.has(String(id))]),
                    datedOutside: s.data.nodes({ scope: "graph" }).filter((n) => when(n.id) === "outside").length,
                };
            });
            assert.deepEqual(r.window, r.expected);
            assert.deepEqual(
                r.shown.filter(([, w, out]) => (w === "outside") !== out),
                [],
                "the window holds exactly the shown nodes dated in 2024 or undated",
            );
            assert.ok(r.datedOutside > 0, "the data holds claims dated outside 2024 for the window to leave out");
            assert.ok(
                r.shown.some(([, w, out]) => w === "undated" && !out),
                "undated parties stay inside the window",
            );
        },
        "G-1 has the largest degree and is drawn largest": async (g) => {
            const top = await g.session((s) => {
                const result = s.results.get("degree");
                const rows = s.data.nodes({ scope: "graph" }).map((n) => ({
                    id: String(n.id),
                    degree: result.node(n.id).value,
                    size: s.styles.explain({ node: n.id }).merged["node.size"],
                }));
                return {
                    byDegree: rows.reduce((a, b) => (b.degree > a.degree ? b : a)).id,
                    bySize: rows.reduce((a, b) => (b.size > a.size ? b : a)).id,
                };
            });
            assert.deepEqual(top, { byDegree: "G-1", bySize: "G-1" });
        },
        "the 4 watch-list parties in the graph carry their list name": async (g) => {
            const listed = await g.session((s) =>
                s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => n.list_name)
                    .map((n) => `${n.id}:${n.list_name}`)
                    .sort(),
            );
            assert.deepEqual(listed, [
                "PAY-1:mule accounts",
                "PER-02:fraud register",
                "PH-1:fraud register",
                "SOL-3:regulator alert",
            ]);
        },
        "the referral note sits on CLM-0042": async (g) => {
            const notes = await g.session((s) =>
                s.notes.list().map((n) => ({ tags: n.tags ?? [], targets: n.targets.map((t) => t.node) })),
            );
            assert.ok(
                notes.some((n) => n.tags.includes("refer") && n.targets.includes("CLM-0042")),
                JSON.stringify(notes),
            );
        },
        "the shown claims, paid ones included, are every ring claim": async (g) => {
            const claims = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .filter((n) => n.kind === "claim")
                    .map((n) => String(n.id)),
            );
            for (const id of RING) assert.ok(claims.includes(id), `${id} in the shown claims`);
        },
    },

    pending: [],
    knownBugs: [],
};
