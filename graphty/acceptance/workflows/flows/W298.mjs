/**
 * W298 Saved Import Mappings and the First Minutes After Loading: next month's file replaces last
 * month's under the same mapping, the renamed weight column is reported as unbound, and the reader
 * keeps the largest component under a named filter that survives a save and reopen.
 * Data: the studio's team.csv (16 rows) as last month's file and fixtures/team-v3.csv as next month's:
 * the studio's team-v2.csv (21 rows) with its weight column renamed to strength.
 *
 * The receipt is a notice, so the walk waits for its words right after the replace, while it shows;
 * the checks read the element.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W298.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { bind, run } from "../fixtures/prepared-state.mjs";
import { filterCard, filterDone, filterStep, newFilter, place, replaceSource } from "../steps.mjs";

// next month's people: every source and target named in team-v3.csv, by the name the file gives
const NEXT_IDS = [
    ...new Set(
        readFileSync(new URL("../fixtures/team-v3.csv", import.meta.url), "utf8")
            .trim()
            .split("\n")
            .slice(1)
            .flatMap((line) => line.split(",").slice(0, 2)),
    ),
].sort();

/**
 * Save (Control+S) under a name, Main menu > Back to start, then the project's tile in Recent
 * projects (shared/save-and-reopen-a-project.mjs walks the same controls).
 * @param u the user's hands
 * @param name the name the project is saved under
 */
async function saveAndReopen(u, name) {
    await u.key("Control+s");
    const dialog = u.page.getByRole("dialog", { name: /^Save .* as$/ });
    await dialog.getByRole("textbox", { name: "Name", exact: true }).click();
    await u.key("Control+a");
    await u.type(name);
    await u.click(dialog.getByRole("button", { name: "Save", exact: true }));
    await dialog.waitFor({ state: "hidden" });
    await u.click("Main menu");
    await u.page.getByRole("menuitem", { name: "Back to start", exact: true }).click();
    await u.page.getByRole("gridcell", { name: new RegExp(`^${name}`) }).click();
    await u.page.getByRole("button", { name: `Project: ${name}` }).waitFor();
}

/**
 * A filter card's branch as the check compares it: where it starts and its steps that are on.
 * @param branch a branch of the card's union rule
 * @returns its start and its steps' verbs and rules
 */
function branchShape(branch) {
    return {
        start: branch.start,
        steps: branch.steps.filter((st) => st.on !== false).map((st) => ({ op: st.op, rule: st.rule })),
    };
}

export default {
    id: "W298",
    name: "Saved Import Mappings and the First Minutes After Loading",
    data: "design/ui/studio/tool/files/team.csv (From: source, To: target, Weight: weight), then fixtures/team-v3.csv",

    async prepare(p) {
        // load-tables-with-column-roles: "Open a file" guesses these roles; the check below holds it to them
        await p.openFile("team.csv");
        const mapping = await p.session((s) => s.data.sources()[0].mapping.tables.rows);
        assert.deepEqual(
            [mapping.rowsAre, mapping.source.column, mapping.target.column, mapping.weight],
            ["edges", "source", "target", "weight"],
            "the file loads with the plan's roles",
        );
        await run(p, "degree", "Degree");
        // apply-a-layout: ForceAtlas2 with the app's starting seed, settled
        await p.session(async (s) => {
            await s.layout.set("force", { engine: "forceatlas2", options: { seed: 1 } });
            await s.layout.settle();
        });
        await bind(p, { channel: "edge.width", column: "weight" });
    },

    async walk(u) {
        await u.step("1. Replace the source with next month's file whose weight column was renamed", async () => {
            await replaceSource(u, "team-v3.csv");
            await u.page
                .getByText(/Replaced team\.csv with team-v3\.csv/)
                .first()
                .waitFor();
            await u.page
                .getByText(/\b1 style unbound\b/)
                .first()
                .waitFor();
        });
        await u.step("2. Keep the largest component and save the filter under a name", async () => {
            // a card that starts with all nodes and keeps the largest component (the check reads that shape)
            await newFilter(u, "nodes", "All");
            await filterStep(u, "Largest component");
            await filterDone(u);
            await u.click(
                u.page
                    .getByRole("list", { name: "Filters" })
                    .getByRole("button", { name: /^More for / })
                    .last(),
            );
            await u.page.getByRole("menuitem", { name: /^Rename/ }).click();
            await u.key("Control+a");
            await u.type("Main cluster");
            await u.key("Enter");
            await filterCard(u, "Main cluster").waitFor();
            await saveAndReopen(u, "Team monthly");
            await u.page.getByRole("treeitem", { name: /^Everything, .*\bnodes?\b/ }).waitFor();
            // the reopen lands on the Graph place: the reader looks for the card where it was made
            await place(u, "Data");
            await u.page.getByRole("tab", { name: "Sources", exact: true }).click();
            await filterCard(u, "Main cluster").waitFor();
        });
    },

    checks: {
        "the reopened project holds next month's 21 edges": async (g) =>
            assert.equal(await g.session((s) => s.data.edges({ scope: "graph" }).length), 21),
        "the card named Main cluster is listed and on after the reopen": async (g) => {
            // a card made in the Filters list holds its steps as a union leaf (UnionLeaf in
            // graphty-element/src/catalog/types.ts): one node branch that starts with All and keeps
            // the largest component (newFilterSelection in graphty/src/workspace/data-place/Filters.tsx)
            const conditions = await g.session((s) =>
                s.visibility.conditions.map((c) => ({ name: c.name, on: c.on, effect: c.effect, rule: c.rule })),
            );
            const cards = conditions.map(({ name, on, effect, rule }) => ({
                name,
                on,
                effect,
                side: rule.side,
                branches: (rule.branches ?? []).filter((b) => b.on !== false).map((b) => branchShape(b)),
            }));
            assert.deepEqual(cards, [
                {
                    name: "Main cluster",
                    on: true,
                    effect: "keep",
                    side: "nodes",
                    branches: [
                        { start: "all", steps: [{ op: "keep", rule: { kind: "member", of: "largest-component" } }] },
                    ],
                },
            ]);
            assert.ok(
                await g.page.getByRole("list", { name: "Filters" }).getByText("Main cluster").first().isVisible(),
            );
        },
        "the edge width style bound to weight is left unbound: no edge has weight, and width no longer varies": async (
            g,
        ) => {
            const { encode, columns, widths } = await g.session((s) => ({
                encode: JSON.stringify(
                    s.styles.list().find((l) => l.name === "Everything" && l.target === "edge")?.encode?.[
                        "edge.width"
                    ] ?? null,
                ),
                columns: [
                    ...new Set(s.data.edges().flatMap((e) => ["weight", "strength"].filter((c) => e[c] != null))),
                ],
                widths: [
                    ...new Set(
                        s.data
                            .edges()
                            .map((e) => JSON.stringify(s.styles.explain({ edge: e.id }).merged["edge.width"])),
                    ),
                ],
            }));
            assert.ok(!encode.includes('"strength"'), `not silently rebound to another column: ${encode}`);
            assert.deepEqual(columns, ["strength"]);
            assert.equal(widths.length, 1, `edge widths still vary: ${widths}`);
        },
        "the node ids are next month's names, unchanged": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes({ scope: "graph" })
                        .map((n) => String(n.id))
                        .sort(),
                ),
                NEXT_IDS,
            ),
        "the degree result is marked stale, or was rerun on next month's 21 edges": async (g) => {
            const run = await g.session((s) => {
                const r = s.runs.list().findLast((x) => x.algorithm === "degree");
                return r && { stale: r.stale?.reason ?? null, edges: r.scope.edgeCount, status: r.status };
            });
            assert.ok(run, "a degree run is listed");
            assert.ok(run.stale !== null || run.edges === 21, JSON.stringify(run));
        },
        "the recipe names the mapping reused for the new file": async (g) => {
            const recipe = JSON.stringify(await g.session((s) => s.recipe()));
            assert.match(recipe, /team-v3\.csv/);
        },
    },

    pending: [],
    knownBugs: [
        {
            // replaceSourceNow patches the kept edges' records (update-rows without replace), so the 16
            // edges team.csv also held keep last month's weight beside the copy's strength
            check: "the edge width style bound to weight is left unbound: no edge has weight, and width no longer varies",
            bug: 11685,
        },
    ],
};
