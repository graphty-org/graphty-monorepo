/**
 * W06 Fraud Ring Investigation: an investigator starts from one company, takes its two-hop
 * neighborhood, marks the companies on record, hides the shared-identifier hubs, keeps the largest
 * component, narrows to February and joins a watchlist. Every walkable step is a shared step, so the
 * walk is empty and the checks read the combined state; the case list and the pattern search are
 * pending.
 *
 * Data: fixtures/sources-dated.graphml is design/ui/studio/tool/files/sources.graphml with an edge
 * column 'date' (2026-01-01 to 2026-03-31), and
 * fixtures/watchlist.csv lists s01, s05 and s09.
 *
 * Corrections to the plan, from the source: a filter that hides is the effect "exclude"
 * (graphty-element's FilterEffect is keep, exclude or select; the plan says "except"); "Degree above
 * 6" is the degree rule with min 7; and the time window never hides anything
 * (graphty-element/src/session/visibility/VisibilityApi.ts), so the February edges are read from
 * session.time, not from what is visible.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W06.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A data file's text, found as u.file finds it: fixtures/ first, then the design studio's files.
 * (The test cannot import the runner's own fileOf: the runner imports this file.)
 * @param name the file's name
 * @returns its text
 */
const textOf = (name) => {
    const own = join(here, "../fixtures", name);
    return readFileSync(existsSync(own) ? own : join(here, "../../../../design/ui/studio/tool/files", name), "utf8");
};

export default {
    id: "W06",
    name: "Fraud Ring Investigation",
    data: "fixtures/sources-dated.graphml (24 nodes, 59 edges, an edge column 'date') and fixtures/watchlist.csv (id,listed: s01, s05, s09)",

    async prepare(p) {
        await p.openFile("sources-dated.graphml");
        await p.session(async (s) => {
            // find-a-node, then select-a-neighborhood: s01 and everything two hops away
            const hit = s.find("Harlan Development").records.find((r) => r.kind === "node");
            await s.selection.apply({ nodes: [hit.id] }, "replace", { cause: "user" });
            await s.selection.apply({ neighborsOf: ["s01"], depth: 2 }, "replace", { cause: "user" });
            // add-a-style-layer-with-a-condition
            await s.styles.add({
                name: "Companies on record",
                target: "node",
                selector: { match: "expression", where: "data.kind == 'company' && data.on_record == `true`" },
                set: { "node.color": "#FFA500" },
            });
            await s.runs.start(
                "degree",
                {},
                {
                    style: {
                        name: "Degree",
                        groups: "layers",
                        groupPalettes: s.catalog
                            .palettes()
                            .filter((palette) => palette.kind === "categorical" && palette.colors.length > 2)
                            .map((palette) => palette.id),
                    },
                },
            );
            // add-a-filter-card, twice
            await s.visibility.addCondition({
                effect: "exclude",
                rule: { kind: "degree", min: 7 },
                name: "Shared identifiers",
            });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "member", of: "largest-component" },
                name: "Largest component",
            });
            // declare-a-field-role (time) and move-the-timeline-window
            await s.time.setField({ edges: { start: "data.date" } }, { asDates: true });
            await s.time.window({ from: "2026-02-01", to: "2026-02-28T23:59:59" });
        });
        // join-columns-onto-nodes: the watchlist's 'listed' joined by id
        await p.session(async (s, text) => {
            const file = new File([text], "watchlist.csv", { type: "text/csv" });
            // joined through a draft onto the graph: session.data.import drops a join choice
            // (issue #11096)
            const joined = await s.data.prepare({ config: { file }, name: file.name }, { onto: "graph" });
            await joined.load({ join: { keys: [{ file: "id", graph: "id" }], columns: ["listed"] } });
            s.notes.add({ text: "Decided: ring around Harlan Development", targets: [{ node: "s01" }] });
        }, textOf("watchlist.csv"));
    },

    // every runnable step of this workflow is a shared step, proven in its own test
    async walk() {},

    checks: {
        "the selection is s01 and its two-hop neighborhood": async (g) => {
            const { selected, expected } = await g.session((s) => {
                const near = new Map(s.data.nodes().map((n) => [n.id, []]));
                for (const e of s.data.edges()) {
                    near.get(e.source).push(e.target);
                    near.get(e.target).push(e.source);
                }
                const reached = new Set(["s01"]);
                let ring = ["s01"];
                for (let hop = 0; hop < 2; hop++) {
                    ring = ring.flatMap((id) => near.get(id)).filter((id) => !reached.has(id));
                    for (const id of ring) reached.add(id);
                }
                return { selected: [...s.selection.nodes].sort(), expected: [...reached].sort() };
            });
            assert.deepEqual(selected, expected);
        },
        "the 'Companies on record' layer colors exactly the companies on record": async (g) => {
            const { painted, companies } = await g.session((s) => ({
                painted: s.data
                    .nodes()
                    .filter((n) =>
                        s.styles.explain({ node: n.id }).contributions.some((c) => c.name === "Companies on record"),
                    )
                    .map((n) => n.id)
                    .sort(),
                companies: s.data
                    .nodes()
                    .filter((n) => n.kind === "company" && n.on_record === true)
                    .map((n) => n.id)
                    .sort(),
                layer: s.styles.list().some((l) => l.name === "Companies on record"),
            }));
            assert.ok(companies.length > 0);
            assert.deepEqual(painted, companies);
        },
        "the two filter cards are on and s18 and s23 (degree 7) are hidden": async (g) => {
            const facts = await g.session((s) => ({
                on: s.visibility.conditions.filter((c) => c.on).map((c) => c.name),
                visible: s.data.nodes({ scope: "visible" }).map((n) => n.id),
            }));
            assert.deepEqual(facts.on.sort(), ["Largest component", "Shared identifiers"]);
            assert.ok(!facts.visible.includes("s18") && !facts.visible.includes("s23"), facts.visible.join(" "));
            assert.ok(facts.visible.length > 0);
        },
        "the time window is February 2026 and holds the February edges both filters keep": async (g) => {
            // session.time.inside counts what every filter keeps inside the window (the edges the CSV
            // export of what is shown would write)
            const facts = await g.session((s) => ({
                current: s.time.current,
                inside: s.time.inside,
                february: s.data.edges().filter((e) => String(e.date).startsWith("2026-02")).length,
                kept: s.data.edges({ scope: "visible" }).filter((e) => String(e.date).startsWith("2026-02")).length,
            }));
            assert.equal(new Date(facts.current.from).toISOString().slice(0, 10), "2026-02-01");
            assert.equal(new Date(facts.current.to).toISOString().slice(0, 10), "2026-02-28");
            assert.equal(facts.february, 19, "the file dates 19 edges in February");
            assert.ok(facts.kept > 0);
            assert.equal(facts.inside.edges, facts.kept);
        },
        "s01, s05 and s09 carry listed = yes": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes()
                        .filter((n) => n.listed !== undefined && n.listed !== null)
                        .map((n) => [n.id, String(n.listed)])
                        .sort(),
                ),
                [
                    ["s01", "yes"],
                    ["s05", "yes"],
                    ["s09", "yes"],
                ],
            ),
        "the note is attached to s01": async (g) => {
            const notes = await g.session((s) => s.notes.list().map((n) => ({ text: n.text, targets: n.targets })));
            assert.ok(
                notes.some((n) => n.text.includes("Harlan") && n.targets.some((t) => t.node === "s01")),
                JSON.stringify(notes),
            );
        },
    },

    pending: [
        {
            step: 15,
            action: "Open the alert from a ranked case list",
            reason: "capability case-list-triage is missing in the app: no case list exists",
        },
        {
            step: 16,
            action: "Search for a saved fraud pattern (shared identifiers, cycles)",
            reason: "pending shared step search-for-a-pattern: missing; no pattern search",
        },
    ],
    knownBugs: [],
};
