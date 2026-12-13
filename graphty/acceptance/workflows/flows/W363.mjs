/**
 * W363 People Graph as a Facet of the Document List: who wrote to whom, sized by how many people
 * each person is linked to, edges as wide as their email counts, with a "Frequent" card keeping
 * the people with 4 or more links and a tooltip of name, team and degree. The walk rests the real
 * pointer on Lars Nilsen (p12) to read his tooltip and reads the card's shown-of-total count in
 * Data place > Filters, the deliverable's stated cap. Handing the selection to a document list is
 * missing.
 *
 * Data: the design studio's people.csv (12 people) and messages.csv (23 rows; p11 -> p13 names a
 * person not in people.csv and is left out, so 12 people and 22 edges).
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-12.json, W363.
 */
import assert from "node:assert/strict";

import { runFor } from "../prepare-analysis.mjs";
import { bindStyle } from "../prepare-data.mjs";
import { filterCard, place } from "../steps.mjs";
import { card, listenForHovers, looks, neverFalls, nodePoint, shown, tooltip } from "../fixtures/process-map-state.mjs";
import { loadWithRoles } from "../fixtures/process-map-state.mjs";

let lars = null;

export default {
    id: "W363",
    name: "People Graph as a Facet of the Document List",
    data: "design/ui/studio/tool/files/people.csv (Key id) and messages.csv (From from, To to, Weight emails), directed, unmatched ends left out",

    async prepare(p) {
        await p.openFile("messages.csv");
        await loadWithRoles(p, {
            nodes: "people.csv",
            edges: "messages.csv",
            node: { key: "id", label: "name" },
            edge: { source: "from", target: "to", weight: "emails" },
            directed: true,
            unmatched: "leave-out",
        });
        const degree = await runFor(p, "degree", "Degree");
        await bindStyle(p, "node.size", { run: degree, field: "value" });
        await bindStyle(p, "edge.width", "emails");
        await runFor(p, "louvain", "Louvain");
        await card(p, "Frequent", "nodes", [{ op: "keep", rule: { kind: "degree", min: 4 } }]);
        await tooltip(p, "node", ["name", "team", { run: "degree", as: "degree" }]);
        assert.deepEqual(
            await p.session((s) => s.data.count({ scope: "graph" })),
            { nodes: 12, edges: 22 },
            "12 people and 22 edges",
        );
        await listenForHovers(p);
        lars = await nodePoint(p, "p12");
    },

    async walk(u) {
        await u.step("5. Hover a person for their totals", async () => {
            await u.page.mouse.move(lars.x - 6, lars.y - 6);
            await u.page.mouse.move(lars.x, lars.y);
        });
        await u.step("8. Read how many people and links are shown of the total", async () => {
            await place(u, "Data");
            await filterCard(u, "Frequent").waitFor();
        });
    },

    checks: {
        "the people with 4 or more links are shown: p01, p03, p06, p09, p10 and p12": async (g) =>
            assert.deepEqual(await shown(g), ["p01", "p03", "p06", "p09", "p10", "p12"]),
        "the Frequent card reads 6 of 12, as the visibility summary counts": async (g) => {
            const summary = await g.session((s) => s.visibility.summary);
            assert.deepEqual([summary.visibleNodes, summary.totalNodes], [6, 12]);
            assert.match(await filterCard(g, "Frequent").innerText(), /\b6 of 12\b/);
        },
        "the shown edge count is the edges between the shown people": async (g) => {
            const r = await g.session((s) => ({
                summary: s.visibility.summary.visibleEdges,
                edges: s.data.edges({ scope: "visible" }).length,
            }));
            assert.equal(r.summary, r.edges);
        },
        "resting on Lars Nilsen shows his name, team and degree": async (g) => {
            const { heard, degree } = await g.session((s) => {
                const run = s.runs.list().find((r) => r.algorithm === "degree");
                return {
                    heard: globalThis.heardHovers ?? [],
                    degree: s.styles.valueAt({ node: "p12" }, s.results.path(run.id)),
                };
            });
            const hover = heard.find((h) => h.kind === "node" && h.id === "p12");
            assert.ok(hover, JSON.stringify(heard));
            for (const word of ["Lars Nilsen", "Director", `degree: ${degree}`])
                assert.ok(String(hover.tooltip).includes(word), `${word} in ${hover.tooltip}`);
        },
        "edge width never falls as emails rise": async (g) => {
            const width = await looks(g, "edge", "edge.width");
            const emails = await g.session((s) => s.data.edges().map((e) => [e.id, e.emails]));
            neverFalls(
                emails.map(([id, n]) => [n, width[id]]),
                "edge width by emails",
            );
        },
    },

    pending: [
        {
            step: 7,
            action: "Apply the selection to the document list",
            reason: "external-record-facet missing: no selection-to-record-query hand-off",
        },
    ],
    knownBugs: [],
};
