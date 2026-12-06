/**
 * W88 Seed-and-Pivot Expansion from One Selector: the graph stands in for lookups already done
 * outside the app (WHOIS, DNS, alias search, breach data), grown from the seed example-seed.org.
 * An investigator prunes disposable emails, finds the gatekeeper between the domain branch and
 * the phone branch, and notes which lookup added it.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-03.json, W88.
 */
import assert from "node:assert/strict";

import { notesOn } from "../prepare.mjs";

import { bindStyle, loadTables } from "../prepare-data.mjs";
import {
    analyze,
    filterDone,
    filterStep,
    find,
    newFilter,
    openResult,
    stepExcept,
    noteOnNode,
    yesOrNo,
} from "../steps.mjs";

const NOTE = "found by alias-search from example-seed.org";

export default {
    id: "W88",
    name: "Seed-and-Pivot Expansion from One Selector",
    data: "fixtures/osint-entities.csv (30 entities, 4 disposable emails) and fixtures/osint-pivots.csv (lookup edges)",

    async prepare(p) {
        await loadTables(p, {
            nodes: "osint-entities.csv",
            edges: "osint-pivots.csv",
            roles: { nodes: { key: "id" }, edges: { source: { column: "source" }, target: { column: "target" } } },
            directed: true,
        });
        await bindStyle(p, "node.shape", "kind");
        assert.deepEqual(await p.session((s) => [s.data.nodes().length, s.data.edges().length]), [30, 30]);
    },

    async walk(u) {
        await u.step("3. Prune disposable emails", async () => {
            await newFilter(u, "nodes");
            await filterStep(u, "disposable");
            await yesOrNo(u, "disposable", "Yes");
            await stepExcept(u, "nodes", "disposable");
            await filterDone(u);
        });
        await u.step("5. Find the gatekeeper between branches", async () => {
            await analyze(u, "Betweenness");
            await openResult(u, "Betweenness");
            // the Top 10's first row, read before the note step moves the inspector to al-3
            const first = u.page.getByRole("group", { name: "Top 10" }).getByRole("button").first();
            await first.and(u.page.getByRole("button", { name: /^al-3 / })).waitFor();
        });
        await u.step("6. Record which lookup added the gatekeeper", async () => {
            await find(u, "al-3");
            await noteOnNode(u, NOTE);
        });
    },

    checks: {
        "26 entities are shown, none of them disposable": async (g) =>
            assert.deepEqual(
                await g.session((s) => [
                    s.visibility.summary.visibleNodes,
                    s.data.nodes({ scope: "visible" }).filter((n) => String(n.disposable) === "true").length,
                ]),
                [26, 0],
            ),
        "the Betweenness result ranks al-3 first": async (g) =>
            assert.equal(
                await g.session((s) => {
                    const result = s.results.get(s.runs.list().find((r) => r.algorithm === "betweenness").id);
                    return s.data
                        .nodes({ scope: "visible" })
                        .map((n) => [n.id, result.node(n.id)?.value ?? -1])
                        .sort((a, b) => b[1] - a[1])[0][0];
                }),
                "al-3",
            ),
        "al-3 carries the pivot note": async (g) => {
            assert.deepEqual(await notesOn(g, "al-3"), [NOTE]);
        },
    },

    pending: [
        {
            step: 1,
            action: "Run lookups from the seed against outside services (WHOIS, DNS, breach data)",
            reason: "external-lookup-expansion (missing; it blocks this workflow)",
        },
        { step: 2, action: "Set a per-lookup result limit", reason: "external-lookup-expansion (missing)" },
        {
            step: 4,
            action: "Fold same-type leaves that share parents into one group",
            reason: "leaf-grouping (assistant only): shared step collapse-a-group is pending",
        },
        {
            step: 7,
            action: "Record the pivot chain (which lookup added which nodes) automatically",
            reason: "provenance-tracking (no per-node source row) and external-lookup-expansion",
        },
    ],
    knownBugs: [],
};
