/**
 * W252 Genetic Interaction Networks and Spatial Functional Enrichment (SAFE): a gene similarity
 * network of 60 genes in 3 dense blocks (fixtures/gi-similarity.csv), thresholded, laid out,
 * annotated (fixtures/gi-annotations.csv) and grouped with Louvain. The walk reads which annotation
 * is over-represented in a group, labels the ribosome domain with a note and locates one gene.
 *
 * Against the plan: the plan locates Y42 and expects its neighbors in the dna_repair group, but
 * its own fixture puts dna_repair on Y21-Y40 and Y42 in the third, unannotated block; the test
 * locates Y32, a dna_repair gene, instead. Step 7 is walked last and its profile read by a check,
 * since steps 9 and 10 show other things in the inspector.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W252.
 */
import assert from "node:assert/strict";

import {
    applyLayout,
    bindStyle,
    cardCount,
    filterCard,
    joinOntoNodes,
    layoutOf,
    oneNoteOn,
    runAlgorithm,
} from "../prepare-data.mjs";
import { addNote, filterToNeighbors, findNode, neighborhood, openGroupProfile, setHops } from "../steps.mjs";

let y01Group = null;

const block = (id) => Math.ceil(Number(id.slice(1)) / 20);

export default {
    id: "W252",
    name: "Genetic Interaction Networks and Spatial Functional Enrichment (SAFE)",
    data: "fixtures/gi-similarity.csv (60 genes, 300 pairs; 180 at pcc >= 0.2) and fixtures/gi-annotations.csv",

    async prepare(p) {
        await p.openFile("gi-similarity.csv");
        await filterCard(p, {
            name: "PCC 0.2",
            side: "edges",
            steps: [{ op: "keep", rule: { kind: "range", attribute: "data.pcc", min: 0.2 } }],
        });
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
        await joinOntoNodes(p, "gi-annotations.csv", "id", ["go_ribosome", "go_dna_repair", "go_term", "screen_score"]);
        const louvain = await runAlgorithm(p, "louvain", "Louvain");
        // the row the Louvain result lists Y01's group under: "Group <rank by size>"
        y01Group = await p.session((s, id) => {
            const r = s.results.get(id);
            const group = r.node("Y01").group;
            return `Group ${r.summary().groups.find((x) => x.group === group).rank}`;
        }, louvain);
        await bindStyle(p, "node.color", "go_ribosome");
    },

    async walk(u) {
        await u.step("9. Label the ribosome domain with a note", async () => {
            await findNode(u, "Y01");
            await addNote(u, "Ribosome domain", ["domain"]);
        });
        await u.step("10. Find the gene of interest and show where it sits", async () => {
            await findNode(u, "Y32");
            await neighborhood(u, "Y32");
            await setHops(u, 1);
            await filterToNeighbors(u);
        });
        // last, though the plan has it first: steps 9 and 10 show other things in the inspector
        await u.step("7. Profile the domains: open Y01's group under the Louvain result", () =>
            openGroupProfile(u, "Louvain", y01Group),
        );
    },

    checks: {
        "7. Y01's group profile lists go_term: ribosome under Over-represented": async (g) => {
            // counted first: reading a section that is not there would wait for it
            const section = g.page
                .getByRole("complementary", { name: "Inspector" })
                .getByRole("group", { name: "Over-represented", exact: true });
            assert.ok((await section.count()) > 0, "the profile has an Over-represented section");
            assert.match(await section.innerText(), /go_term: ribosome/i);
        },
        "the note sits on Y01 with the tag domain": async (g) => {
            await oneNoteOn(g, "Y01", ["domain"], "Ribosome domain");
        },
        "Y32 is selected and only it and its pcc >= 0.2 neighbors are shown, all in its block": async (g) => {
            const { selected, shown, neighbors } = await g.session((s) => ({
                selected: [...s.selection.nodes].map(String),
                shown: s.data.nodes({ scope: "visible" }).map((n) => String(n.id)),
                neighbors: s.data
                    .edges({ scope: "graph" })
                    .filter((e) => (e.source === "Y32" || e.target === "Y32") && e.pcc >= 0.2)
                    .map((e) => String(e.source === "Y32" ? e.target : e.source)),
            }));
            assert.ok(selected.includes("Y32"));
            assert.deepEqual(shown.sort(), ["Y32", ...neighbors].sort());
            assert.ok(
                shown.every((id) => block(id) === 2),
                "all in the dna_repair block",
            );
        },
        "the Louvain groups never mix Y01-Y20 with Y21-Y40": async (g) => {
            const groups = await g.session((s) => {
                const r = s.results.get(s.runs.list().find((x) => x.algorithm === "louvain").id);
                return s.data.nodes({ scope: "graph" }).map((n) => [String(n.id), JSON.stringify(r.node(n.id))]);
            });
            const of = new Map();
            for (const [id, gr] of groups) of.set(gr, (of.get(gr) ?? new Set()).add(block(id)));
            for (const blocks of of.values()) assert.equal(blocks.size, 1, "one block per group");
        },
        "180 of 300 pairs are kept and the layout is force with seed 1": async (g) => {
            assert.deepEqual(await cardCount(g, "edges"), { shown: 180, total: 300 });
            assert.deepEqual(await layoutOf(g), {
                id: "force",
                seed: 1,
            });
        },

        "Y01's group is over-represented in go_term ribosome and Y21's in go_term dna_repair": async (g) => {
            // data.overRepresented counts only shown nodes, and step 10's Filter to neighbors leaves
            // only Y32's neighborhood shown. The plan profiles the domains before that filter, so the
            // card is switched off for the read and back on after (this check is last, so the others
            // read the walk's end)
            const terms = await g.session(async (s) => {
                const near = s.visibility.conditions.filter((c) => c.on && c.rule.kind === "neighborhood");
                for (const c of near) await s.visibility.updateCondition(c.id, { on: false });
                const run = s.runs.list().find((x) => x.algorithm === "louvain").id;
                const path = s.results.path(run, "group");
                const r = s.results.get(run);
                const { groups } = s.data.overRepresented(path);
                const termsOf = (id) =>
                    (groups.find((x) => x.group === r.node(id).group)?.values ?? [])
                        .filter((v) => String(v.path).endsWith("go_term"))
                        .map((v) => String(v.value));
                const read = { y01: termsOf("Y01"), y21: termsOf("Y21") };
                for (const c of near) await s.visibility.updateCondition(c.id, { on: true });
                return read;
            });
            assert.ok(terms.y01.includes("ribosome"), JSON.stringify(terms));
            assert.ok(terms.y21.includes("dna_repair"), JSON.stringify(terms));
        },
    },

    pending: [
        {
            step: 6,
            action: "Neighborhood enrichment on the layout (SAFE)",
            reason: "missing: capability layout-neighborhood-enrichment: no layout-based enrichment",
        },
        {
            step: 9,
            action: "Draw domain labels as text on the canvas",
            reason: "partial: a note is saved on the node but no label text is drawn over a region",
        },
    ],
    knownBugs: [
        {
            // Filter to neighbors writes a neighborhood rule, which walks the whole graph's edges,
            // so Y32's neighbors through links the PCC 0.2 card hides (Y21, Y22, ...) stay shown
            check: "Y32 is selected and only it and its pcc >= 0.2 neighbors are shown, all in its block",
            bug: 11627,
        },
        {
            // a group that Analyze's Run paints with a layer opens its layer's inspector, which has
            // no Over-represented section
            check: "7. Y01's group profile lists go_term: ribosome under Over-represented",
            bug: 11089,
        },
    ],
};
