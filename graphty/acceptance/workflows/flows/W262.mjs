/**
 * W262 Literature-Mined Knowledge Graphs and LLM Question Answering: predications mined from
 * abstracts (fixtures/predications.graphml), colored by predicate and laid out left to right. The
 * walk lists every route from DRUG-2 to Disease-5, keeps INHIBITS and CAUSES edges, reads the
 * supporting sentence of DRUG-2 -> GENE-9 and notes the accepted hypothesis.
 *
 * Against the plan: the plan names the layout "hierarchical" (Layered, Graphviz); graphty-element's
 * "hierarchical" is the Tree layout and the dialog's "Layered" is "graphviz-dot", which is prepared.
 * The plan clicks the edge on the canvas; a walk cannot know where it is drawn, so it finds the
 * edge with the Find box by a word of its sentence and picks it among the edge matches. The
 * inspector's predicate, sentence and pmid are read inside step 8, since step 10 then shows DRUG-2.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W262.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { applyLayout, bindStyle, fixturePath, latestRoutes, oneNoteOn, simpleRoutes } from "../prepare-data.mjs";
import {
    addNote,
    everyRoute,
    filterDone,
    filterStep,
    filterValues,
    findAndPick,
    findNode,
    newFilter,
} from "../steps.mjs";

// the fixture's edges, read here to know every route
const EDGES = [
    ...readFileSync(fixturePath("predications.graphml"), "utf8").matchAll(/source="([^"]+)" target="([^"]+)"/g),
].map((m) => [m[1], m[2]]);

// DRUG-2 -> GENE-9's supporting sentence (its pmid is 30000000), as fixtures/predications.graphml holds it
const SENTENCE = "DRUG-2 inhibits GENE-9 in the studied cohort.";

export default {
    id: "W262",
    name: "Literature-Mined Knowledge Graphs and LLM Question Answering",
    data: "fixtures/predications.graphml (30 typed nodes, 50 directed predications with sentence and pmid)",

    async prepare(p) {
        await p.openFile("predications.graphml");
        await bindStyle(p, "edge.color", "predicate");
        await applyLayout(p, "graphviz-dot", { options: { rankdir: "LR" } });
    },

    async walk(u) {
        await u.step("3. Show every route from DRUG-2 to Disease-5 up to length 3", () =>
            everyRoute(u, "DRUG-2", "Disease-5", 3),
        );
        await u.step("7. Keep only INHIBITS and CAUSES edges", async () => {
            await newFilter(u, "edges", "All");
            await filterStep(u, "predicate", "Keep");
            await filterValues(u, "predicate", ["INHIBITS", "CAUSES"]);
            await filterDone(u);
        });
        await u.step("8. Read the supporting sentence of DRUG-2 -> GENE-9", async () => {
            await findAndPick(u, "DRUG-2 inhibits GENE-9", "Edges");
            await u.page.getByRole("tab", { name: "Values", exact: true }).click();
            // read here: step 10 picks DRUG-2, and the inspector then shows that node instead
            const inspector = u.page.getByRole("complementary", { name: "Inspector" });
            for (const shown of ["INHIBITS", SENTENCE, /^30,?000,?000$/])
                await inspector.getByText(shown, { exact: true }).first().waitFor();
        });
        await u.step("10. Note the judgment on the hypothesis", async () => {
            await findNode(u, "DRUG-2");
            await addNote(u, "accepted: INHIBITS GENE-9, which CAUSES Disease-5", ["accepted"]);
        });
    },

    checks: {
        "the routes include DRUG-2 -> GENE-9 -> Disease-5 and equal every route of at most 3 edges": async (g) => {
            const run = await latestRoutes(g);
            assert.ok(run.routes.includes("DRUG-2 GENE-9 Disease-5"), JSON.stringify(run.routes));
            assert.deepEqual(run.routes, simpleRoutes(EDGES, "DRUG-2", "Disease-5", 3, run.direction === "out"));
        },
        "only INHIBITS and CAUSES edges are shown, the hypothesis route among them": async (g) => {
            const shown = await g.session((s) =>
                s.data.edges({ scope: "visible" }).map((e) => [e.source, e.target, e.predicate]),
            );
            const all = await g.session(
                (s) =>
                    s.data.edges({ scope: "graph" }).filter((e) => ["INHIBITS", "CAUSES"].includes(e.predicate)).length,
            );
            assert.equal(shown.length, all, "every INHIBITS and CAUSES edge is shown");
            assert.ok(shown.every((e) => e[2] === "INHIBITS" || e[2] === "CAUSES"));
            assert.ok(shown.some((e) => e[0] === "DRUG-2" && e[1] === "GENE-9"));
            assert.ok(shown.some((e) => e[0] === "GENE-9" && e[1] === "Disease-5"));
        },
        "the note marks DRUG-2 accepted": async (g) => {
            await oneNoteOn(g, "DRUG-2", ["accepted"]);
        },
        "edge color has one value per predicate": async (g) => {
            // the Every route run's mark paints the route edges over the binding, so the colors are
            // read where the Everything layer is the topmost layer painting edge color
            const drawn = await g.session((s) => {
                const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "edge");
                return s.data.edges().flatMap((e) => {
                    const why = s.styles.explain({ edge: e.id });
                    return why.channels.find((c) => c.channel === "edge.color")?.layerId === own.id
                        ? [[e.predicate, JSON.stringify(why.merged["edge.color"])]]
                        : [];
                });
            });
            const per = new Map();
            for (const [predicate, color] of drawn) per.set(predicate, (per.get(predicate) ?? new Set()).add(color));
            // the card shows INHIBITS and CAUSES edges, each drawn off the routes too
            assert.deepEqual([...per.keys()].sort(), ["CAUSES", "INHIBITS"]);
            for (const c of per.values()) assert.equal(c.size, 1);
            assert.equal(new Set([...per.values()].map((c) => [...c][0])).size, per.size);
        },
    },

    pending: [
        {
            step: 2,
            action: "Discovery pattern (INHIBITS then CAUSES, not TREATS)",
            reason: "search-for-a-pattern (pending: missing): Only Every route exists.",
        },
        {
            step: 9,
            action: "Accept or reject each predication",
            reason: "missing: capability edge-evidence-review: no accept/reject marking; a note is the closest",
        },
        {
            step: 13,
            action: "LLM answer subgraph",
            reason: "ask-the-assistant (pending: assistant only): The Assistant needs a cloud provider key and sends data to that provider; acceptance tests run with no key. Testable only with a recorded or local provider.",
        },
    ],
    knownBugs: [],
};
