/**
 * W90 Documents and Registries to an Entity Graph: who emailed whom, extracted from a mailbox, and a
 * company registry's officers. An investigator links the registry's officers onto the people and
 * finds who centralizes the information.
 *
 * Where the plan differs from the app:
 * - The plan merges the two spellings "John Smith" and "john smith" from the Table's sender column
 *   warning ("Merge case"). graphty-element's case-variant check skips a column whose values are
 *   the rows' own ids or ends, and the people are the edge list's node ids, so the Table offers no
 *   Merge case for them and the app has no other way to merge two nodes without the source-steps
 *   experiment. That is a known bug: the checks that need the merge keep asserting the merged
 *   graph. The plant (John Smith 7 contacts, john smith 8, nobody else more than 5) makes John
 *   Smith first by degree only once the spellings are one node.
 * - The plan prepares the registry as a staged source (the source-steps experiment) and joins it in
 *   the walk. The runner opens the app without experiments, so the walk adds the registry file and
 *   joins it on the join screen that opens: the same join, reached the default way.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W90.
 */
import assert from "node:assert/strict";

import { weightMeaning } from "../prepare.mjs";
import { loadTables } from "../prepare-data.mjs";
import { analyze, openResult, place } from "../steps.mjs";

export default {
    id: "W90",
    name: "Documents and Registries to an Entity Graph",
    data: "fixtures/email-edges.csv (sender, recipient, messages; 25 people) and fixtures/registry-officers.csv (person, company, role)",

    async prepare(p) {
        await loadTables(p, {
            edges: "email-edges.csv",
            roles: { edges: { source: { column: "sender" }, target: { column: "recipient" }, weight: "messages" } },
            directed: true,
        });
        await weightMeaning(p, "strength");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [25, 43]);
    },

    async walk(u) {
        await u.step("4. Link the registry's officers onto the people", async () => {
            await place(u, "Data");
            await u.click("Add source");
            await u.upload(u.page.getByRole("menuitem", { name: "File..." }), "registry-officers.csv");
            const join = u.page.getByRole("region", { name: "Join registry-officers.csv" });
            await join.getByRole("tab", { name: "Join", exact: true }).click();
            // person matched to the node ids, the join screen's first guess: 4 of the people
            await join.getByText("4 matched", { exact: true }).waitFor();
            await join.getByRole("button", { name: "Join", exact: true }).click();
        });
        await u.step("5. Find who centralizes information", async () => {
            await analyze(u, "Degree");
            await openResult(u, "Degree");
        });
    },

    checks: {
        "4 people carry the registry's company and role": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    s.data
                        .nodes()
                        .filter(
                            (n) =>
                                n.company !== undefined &&
                                n.company !== null &&
                                n.role !== undefined &&
                                n.role !== null,
                        )
                        .map((n) => n.id)
                        .sort(),
                ),
                ["Alice Wong", "Bob Diaz", "Carla Ruiz", "Dev Patel"],
            ),
        "after the merge John Smith is one node holding both spellings' 15 contacts": async (g) => {
            const st = await g.session((s) => ({
                nodes: s.data.nodes().length,
                lower: s.data.nodes().some((n) => n.id === "john smith"),
                contacts: s.data.edges().filter((e) => e.source === "John Smith" || e.target === "John Smith").length,
            }));
            assert.deepEqual(st, { nodes: 24, lower: false, contacts: 15 });
        },
        "John Smith is first in the Degree Top 10 and in the result": async (g) => {
            assert.match(
                await g.page.getByRole("group", { name: "Top 10" }).getByRole("button").first().innerText(),
                /^John Smith\b/,
            );
            const best = await g.session((s) => {
                const result = s.results.get(s.runs.list().find((r) => r.algorithm === "degree").id);
                return s.data.nodes().toSorted((a, b) => result.node(b.id).value - result.node(a.id).value)[0].id;
            });
            assert.equal(best, "John Smith");
        },
        "the privacy chip reads Local only": async (g) =>
            assert.ok(
                await g.page
                    .getByRole("contentinfo", { name: "Status" })
                    .getByRole("button", { name: "Local only" })
                    .isVisible(),
            ),
    },

    pending: [
        {
            step: 1,
            action: "Index documents with OCR and extract named entities",
            reason: "investigation-format-import (no document ingestion or entity extraction)",
        },
        {
            step: 2,
            action: "Open FollowTheMoney JSON lines or a Maltego .mtgx",
            reason: "investigation-format-import (missing readers)",
        },
        {
            step: 6,
            action: "Keep provenance per property value (dataset, first seen, last seen)",
            reason: "provenance-tracking (only per-load source, not per value)",
        },
        {
            step: 7,
            action: "Suggest likely duplicates for review",
            reason: "entity-resolution-review (no fuzzy duplicate detection)",
        },
        {
            step: 8,
            action: "Cross-reference against sanctions datasets",
            reason: "batch-name-matching (no dedicated lookup)",
        },
    ],
    knownBugs: [
        {
            check: "after the merge John Smith is one node holding both spellings' 15 contacts",
            bug: 11092,
        },
        {
            check: "John Smith is first in the Degree Top 10 and in the result",
            bug: 11092,
        },
    ],
};
