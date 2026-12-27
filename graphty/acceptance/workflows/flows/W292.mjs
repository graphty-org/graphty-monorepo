/**
 * W292 Network and Attribute Import with Key-Column Joins: an interaction table becomes a network and
 * an attribute table is joined onto its nodes by the id column, with the match counted; the repeated
 * edge is merged, the self-loop hidden, and a filter on a joined column proves the join is usable.
 * Data: fixtures/messages-dirty.csv (the studio's messages.csv plus a repeated p01,p02,14 and a self-loop
 * p04,p04,1: 25 rows; its p11->p13 names a person people.csv does not list) and the studio's people.csv
 * (p01-p12 with name and team).
 *
 * The plan's add-a-second-source and join-columns-onto-nodes are one call here: the attribute table
 * is added as a join onto the nodes (a join is how a second table's columns reach the nodes; a plain
 * second source would not change them, and s.data.editJoin edits only a join that exists). The
 * join's card in the Data place (step 1) is drawn only by the source-steps experiment, which a run
 * turns on with `--features source-steps`; in a run without it that step is reported pending.
 * graphty-element raises no data issue for a self-loop, so it is hidden with an "Except self-loops"
 * card, as the plan says.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-10.json, W292.
 */
import assert from "node:assert/strict";

import { addFile } from "../fixtures/prepared-state.mjs";
import { filterDone, filterStep, filterValues, newFilter, place } from "../steps.mjs";

// The experiments this run opened the app with (run.mjs passes --features to every browser it starts).
const FEATURES = process.argv.includes("--features") ? process.argv[process.argv.indexOf("--features") + 1] : "";
const SOURCE_STEPS = FEATURES.split(",").includes("source-steps");

const PEOPLE = Array.from({ length: 12 }, (_, i) => `p${String(i + 1).padStart(2, "0")}`);

/**
 * Step 2: a filter card on the joined team column.
 * @param u the user's hands
 */
async function filterByTeam(u) {
    await u.step("2. Filter by a joined attribute", async () => {
        // a card of every source (the Filters section under Data sources): the first Add filter belongs to the
        // expanded people.csv card, whose own filter reads only its 12 rows and leaves p13 shown
        await newFilter(u, "nodes", "No", null);
        await filterStep(u, "team");
        await filterValues(u, "team", ["Outreach"]);
        await filterDone(u);
    });
}

/**
 * Step 1, the join's card in the Data place (source-steps only), then step 2.
 * @param u the user's hands
 */
async function walkWithCard(u) {
    await u.step("1. Check matched and unmatched keys on the join", async () => {
        await place(u, "Data");
        await u.page
            .getByText(/\b12 of 12 rows matched\b/)
            .first()
            .waitFor();
    });
    await filterByTeam(u);
}

const test = {
    id: "W292",
    name: "Network and Attribute Import with Key-Column Joins",
    data: "fixtures/messages-dirty.csv (From: from, To: to, Weight: emails) joined with design/ui/studio/tool/files/people.csv by id",

    async prepare(p) {
        // load-tables-with-column-roles: "Open a file" guesses these roles; the check below holds it to them
        await p.openFile("messages-dirty.csv");
        const mapping = await p.session((s) => s.data.sources()[0].mapping.tables.rows);
        assert.deepEqual(
            [mapping.rowsAre, mapping.source.column, mapping.target.column, mapping.weight],
            ["edges", "from", "to", "emails"],
            "the file loads with the plan's roles",
        );
        // add-a-second-source and join-columns-onto-nodes: name and team by id
        await addFile(p, "people.csv", { join: { keys: [{ file: "id", graph: "id" }], columns: ["name", "team"] } });
        await p.session(async (s) => {
            // fix-a-data-issue: the repeated edge, merged
            for (const issue of s.data.issues().filter((i) => i.code === "repeated-edge"))
                await s.data.fix(issue, "merge");
            // add-a-filter-card: except self-loops
            await s.visibility.addCondition({
                effect: "exclude",
                rule: { kind: "self-loop" },
                name: "Except self-loops",
            });
        });
    },

    walk: filterByTeam,

    checks: {
        ...(SOURCE_STEPS
            ? {
                  "the join card counts 12 matched rows and 1 unmatched node, as the element does": async (g) => {
                      const text = await g.page.getByRole("region", { name: /Data place/ }).innerText();
                      assert.match(text, /\b12 of 12 rows matched\b/);
                      assert.match(text, /\b1 unmatched node\b/);
                  },
              }
            : {}),
        "p01-p12 carry name and team from people.csv, p13 none": async (g) => {
            const rows = await g.session((s) =>
                s.data.nodes({ scope: "graph" }).map((n) => [String(n.id), n.name ?? null, n.team ?? null]),
            );
            const byId = Object.fromEntries(rows.map(([id, ...rest]) => [id, rest]));
            for (const id of PEOPLE) assert.ok(byId[id]?.[0] && byId[id]?.[1], `${id}: ${JSON.stringify(byId[id])}`);
            assert.deepEqual(byId.p13, [null, null]);
            assert.equal(rows.length, 13);
        },
        "the repeated edge is merged: 24 edges, the self-loop among them": async (g) => {
            const { edges, loops } = await g.session((s) => ({
                edges: s.data.edges({ scope: "graph" }).length,
                loops: s.data
                    .edges({ scope: "graph" })
                    .filter((e) => String(e.source) === "p04" && String(e.target) === "p04").length,
            }));
            assert.equal(edges, 24);
            assert.equal(loops, 1);
        },
        "the self-loop card matches the one self-loop and leaves 23 of 24 edges shown": async (g) => {
            // read the card's own counts: by the end of the walk the Outreach card hides p04 anyway
            const { matched, step } = await g.session((s) => {
                const card = s.visibility.conditions.find((c) => c.name === "Except self-loops");
                const counts = s.visibility.conditionCounts().find((c) => c.id === card.id);
                const steps = s.visibility.stepCounts().find((c) => c.id === card.id);
                return { matched: counts.edges?.matched, step: [steps.before.edges, steps.after.edges] };
            });
            assert.equal(matched, 1);
            assert.deepEqual(step, [24, 23]);
        },
        "the Outreach filter keeps exactly p06, p07 and p08": async (g) =>
            assert.deepEqual(await g.session((s) => [...s.visibility.nodes].map(String).sort()), ["p06", "p07", "p08"]),
    },

    pending: SOURCE_STEPS
        ? []
        : [
              {
                  step: 1,
                  action: "Check matched and unmatched keys on the join",
                  reason: "the join card is drawn only by the source-steps experiment: run with --features source-steps",
              },
          ],
    knownBugs: [],
};

// With the source-steps experiment on, the walk first reads the join's card.
export default SOURCE_STEPS ? { ...test, walk: walkWithCard } : test;
