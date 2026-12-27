/**
 * W253 GNPS Molecular Networking, Job to Annotated Figure: a molecular network of 40 spectra in 4
 * families and 5 singletons (fixtures/gnps-network.graphml), library hits joined on
 * (fixtures/gnps-library-hits.csv), families found as components, methylation edges marked, sized,
 * colored and laid out, with the lab's saved style (fixtures/gnps.style.json) applied. The walk
 * keeps well-annotated features and selects one compound's family.
 *
 * Against the plan: the plan selects the family by Shift-clicking each member on the canvas; a
 * walk cannot know where a node is drawn, so it selects the compound with the Find box and then its
 * family with Neighborhood (G) at enough hops to reach the whole family, the other selection the
 * app offers for "these connected nodes".
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-09.json, W253.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { hideRunLayers } from "../prepare-analysis.mjs";
import {
    applyLayout,
    bindStyle,
    fixturePath,
    joinOntoNodes,
    look,
    runAlgorithm,
    shownIds,
    styleLayer,
} from "../prepare-data.mjs";
import { filterDone, filterRange, filterStep, find, neighborhood, newFilter, setHops } from "../steps.mjs";

const FAMILY_OF_S03 = new Set(Array.from({ length: 15 }, (_, i) => `S${String(i + 1).padStart(2, "0")}`));
const HITS = ["S01", "S03", "S05", "S08", "S16", "S18", "S26", "S29", "S32", "S36"];

export default {
    id: "W253",
    name: "GNPS Molecular Networking, Job to Annotated Figure",
    data: "fixtures/gnps-network.graphml (40 spectra: families of 15, 10, 6 and 4, and 5 singletons), fixtures/gnps-library-hits.csv and fixtures/gnps.style.json",

    async prepare(p) {
        await p.openFile("gnps-network.graphml");
        await joinOntoNodes(p, "gnps-library-hits.csv", "scan_id", ["library_name"]);
        const components = await runAlgorithm(p, "components", "Connected components");
        // the run's group layers sit above the Everything layer and paint each family its own
        // color (the legend read "Color: Connected components"), so the analyst switches them off
        // to keep color by chemical class (the families stay in the result)
        await hideRunLayers(p, [components]);
        await styleLayer(p, {
            name: "Methylation (14.016)",
            target: "edge",
            selector: { match: "expression", where: "mass_diff == `14.016`" },
            set: { "edge.color": "#C62828" },
        });
        await bindStyle(p, "node.size", "summed_intensity");
        await bindStyle(p, "node.color", "chemical_class");
        await bindStyle(p, "edge.width", "cosine");
        await p.session(
            async (s, doc) => {
                await s.styles.applyTemplate(doc);
            },
            JSON.parse(readFileSync(fixturePath("gnps.style.json"), "utf8")),
        );
        await applyLayout(p, "force", { engine: "forceatlas2", options: { seed: 1 } });
    },

    async walk(u) {
        await u.step("13. Keep annotated features with a small ppm error", async () => {
            // the graph's own Filters (every source), not the first source's: after the join the
            // gnps-library-hits.csv source is the one open, and a card there filters only its 10 rows
            await newFilter(u, "nodes", "All", null);
            await filterStep(u, "ppm_error", "Keep");
            await filterRange(u, "ppm_error", { to: 5 });
            await filterDone(u);
        });
        await u.step("14. Search a compound by name and select its family", async () => {
            // the compound's name is a value of S03, which the inspector then names by its id
            await find(u, "Kaempferol");
            await u.page.getByRole("heading", { name: "S03", level: 2 }).waitFor();
            await neighborhood(u, "S03");
            await setHops(u, 14);
        });
    },

    checks: {
        "the card keeps the features with ppm_error at most 5, and only them": async (g) => {
            const shown = await shownIds(g);
            const want = (await g.session((s) => s.data.nodes({ scope: "graph" }).filter((n) => n.ppm_error <= 5)))
                .map((n) => String(n.id))
                .sort();
            assert.deepEqual(shown, want);
            assert.equal(want.length, 24, "the fixture has 24 such features");
        },
        "the selection is S03 and members of its family, and the inspector counts them": async (g) => {
            const selected = await g.session((s) => [...s.selection.nodes].map(String));
            assert.ok(selected.includes("S03"));
            assert.ok(selected.length > 1, "the family is selected, not only S03");
            for (const id of selected) assert.ok(FAMILY_OF_S03.has(id), `${id} is in S03's family`);
            const summary = await g.page.getByRole("complementary", { name: "Inspector" }).innerText();
            // the neighborhood's heading names the center and counts the rest: "S03 and 8 connections"
            const around = selected.length - 1;
            assert.ok(summary.includes(`S03 and ${around} connection${around === 1 ? "" : "s"}`), summary);
        },
        "Components finds 9 components (4 families and 5 singletons)": async (g) => {
            const count = await g.session((s) => {
                const r = s.results.get(s.runs.list().find((x) => x.algorithm === "components").id);
                return new Set(s.data.nodes({ scope: "graph" }).map((n) => JSON.stringify(r.node(n.id)))).size;
            });
            assert.equal(count, 9);
        },
        "library_name is on the 10 matched scans and S99 is not a node": async (g) => {
            const { named, s99 } = await g.session((s) => ({
                named: s.data
                    .nodes({ scope: "graph" })
                    .filter((n) => n.library_name)
                    .map((n) => String(n.id))
                    .sort(),
                s99: s.data.node("S99") !== undefined,
            }));
            assert.deepEqual(named, HITS);
            assert.equal(s99, false);
        },
        "exactly the 6 methylation edges are styled in the methylation color": async (g) => {
            // over the whole graph: the ppm_error card hides some of them
            const red = await g.session((s) =>
                s.data
                    .edges({ scope: "graph" })
                    .filter(
                        (e) => s.styles.explain({ edge: e.id }).merged["edge.color"]?.hex?.toUpperCase() === "#C62828",
                    )
                    .map((e) => e.mass_diff),
            );
            assert.deepEqual(
                red,
                Array.from({ length: 6 }, () => 14.016),
            );
        },
        "node size follows intensity, node color follows class, edge width follows cosine": async (g) => {
            const [nodes, sizes, colors] = [
                await g.session((s) => s.data.nodes()),
                await look(g, "node", "node.size"),
                await look(g, "node", "node.color"),
            ];
            const n = [...nodes].sort((a, b) => a.summed_intensity - b.summed_intensity);
            for (let i = 1; i < n.length; i++) assert.ok(sizes[n[i].id] >= sizes[n[i - 1].id]);
            const per = new Map();
            for (const x of nodes)
                per.set(x.chemical_class, (per.get(x.chemical_class) ?? new Set()).add(colors[x.id]));
            for (const c of per.values()) assert.equal(c.size, 1);
            const [edges, widths] = [await g.session((s) => s.data.edges()), await look(g, "edge", "edge.width")];
            const e = [...edges].sort((a, b) => a.cosine - b.cosine);
            for (let i = 1; i < e.length; i++) assert.ok(widths[e[i].id] >= widths[e[i - 1].id]);
        },
        "the lab's GNPS default layer is applied": async (g) =>
            assert.ok((await g.session((s) => s.styles.list().map((l) => l.name))).includes("GNPS default")),
    },

    pending: [
        {
            step: 4,
            action: "List every molecular family, not only the largest 10",
            reason: "partial: the components result shows a sizes histogram and the largest 10 only",
        },
        {
            step: 7,
            action: "Pies per sample group",
            reason: "draw-node-pie-charts (pending: experiment and open PR): Needs the file-styles experiment and open PR 10588 (a node chart replaces the node's shape), not on master.",
        },
        {
            step: 11,
            action: "Draw structures from SMILES on nodes",
            reason: "missing: capability molecule-structure-glyphs: no SMILES rendering",
        },
        {
            step: 16,
            action: "Link out to the spectrum page",
            reason: "missing: capability item-link-out: no URL template link-out",
        },
        {
            step: 17,
            action: "Build the network from spectra (similarity graph)",
            reason: "missing: capability similarity-graph-construction: no similarity graph builder",
        },
    ],
    knownBugs: [],
};
