/**
 * W29 Ego Networks -- Extraction and Per-Ego Statistics: the Medici's ego network kept by a
 * 'Filter to neighbors' card, drawn in rings around them, two partners pinned, colored by name,
 * and its size and density read from the Overview. The test prepares the state and walks the read;
 * per-ego measures and the personal-network survey import are pending.
 *
 * The two partners are pinned where the rings put them: pinning them anywhere else would take them
 * off the first ring the deliverable checks.
 * Plan: design/user-research/app-coverage/acceptance/workflow-plans/batch-01.json, W29.
 */
import assert from "node:assert/strict";

import { graphValues } from "../steps.mjs";

export default {
    id: "W29",
    name: "Ego Networks -- Extraction and Per-Ego Statistics",
    data: "Sample 'Florentine families' (15 nodes, 20 edges; node column name)",

    async prepare(p) {
        await p.openSample("Florentine families");
        await p.session(async (s) => {
            const idOf = (name) => s.data.nodes().find((n) => n.name === name).id;
            const medici = idOf("Medici");
            await s.selection.apply({ nodes: [medici] }, "replace", { cause: "user" });
            await s.visibility.addCondition({
                effect: "keep",
                // the rule the inspector's "Filter to neighbors" writes (graphty/src/workspace/inspector/NodeValues.tsx);
                // a "hops" leaf is valid only inside a union step
                rule: { kind: "neighborhood", seeds: [medici], depth: 1 },
                name: "Medici ego network",
            });
            await s.layout.set("radial", { options: { root: medici } });
            await s.layout.settle();
            await s.positions.pin([idOf("Albizzi"), idOf("Salviati")]);
            const own = s.styles.list().find((l) => l.name === "Everything" && l.target === "node");
            const proposal = s.styles.proposeEncoding({
                column: { kind: "node", name: "name" },
                channel: "node.color",
                // 15 families: the default overflow ("other") colors the 8 largest groups and paints
                // the rest one gray, so each family gets a color of its own only with "extend"
                overflow: "extend",
            });
            if (!proposal.ok) throw new Error(`no color binding: ${JSON.stringify(proposal)}`);
            const set = Object.fromEntries(Object.entries(own.set ?? {}).filter(([c]) => c !== "node.color"));
            await s.styles.update(own.id, { set, encode: { ...own.encode, "node.color": proposal.binding } });
        });
    },

    async walk(u) {
        await u.step("6. Read the ego network's size and density", async () => {
            await graphValues(u);
            const overview = u.page.getByRole("group", { name: "Overview" });
            // while a filter is on, the Overview counts what is showing, "7 of 15"
            // (graphty/src/workspace/inspector/GraphValues.tsx). hasText reads the row's text content,
            // where the name and the value run together ("Nodes showing7 of 15"), so the number is
            // bounded by "not a digit" rather than a word boundary.
            await overview
                .getByRole("group", { name: "Nodes showing", exact: true })
                .filter({ hasText: /(?<!\d)7 of 15(?!\d)/ })
                .waitFor();
        });
    },

    checks: {
        "the ego network is 7 nodes, Medici and his 6 partners": async (g) =>
            assert.equal(await g.session((s) => s.data.statistics({ scope: "visible" }).nodeCount), 7),
        "the Overview shows the ego network's density": async (g) => {
            const st = await g.session((s) => s.data.statistics({ scope: "visible" }));
            const density = g.page
                .getByRole("group", { name: "Overview" })
                .getByRole("group", { name: "Density", exact: true });
            assert.equal(await density.count(), 1, "the Overview shows no Density while a filter is on");
            const shown = Number((await density.innerText()).replace("Density", "").trim());
            assert.ok(Math.abs(shown - st.density) < 1e-3, `Overview density ${shown} is ${st.density}`);
        },
        "the layout is radial: Medici at the center, his 6 partners on the first ring": async (g) => {
            const facts = await g.session((s) => {
                const medici = s.data.nodes().find((n) => n.name === "Medici").id;
                const center = s.positions.get(medici);
                const partners = s.data
                    .nodes({ scope: "visible" })
                    .filter((n) => n.id !== medici)
                    .map((n) => {
                        const at = s.positions.get(n.id);
                        return Math.hypot(at.x - center.x, at.y - center.y, (at.z ?? 0) - (center.z ?? 0));
                    });
                return { id: s.layout.id, partners };
            });
            assert.equal(facts.id, "radial");
            assert.equal(facts.partners.length, 6);
            const low = Math.min(...facts.partners);
            const high = Math.max(...facts.partners);
            assert.ok(low > 0 && high - low < 1e-3 * high, `one ring: ${facts.partners.join(", ")}`);
        },
        "Albizzi and Salviati are pinned": async (g) =>
            assert.deepEqual(
                await g.session((s) =>
                    [...s.positions.pinned].map((id) => s.data.nodes().find((n) => n.id === id)?.name).sort(),
                ),
                ["Albizzi", "Salviati"],
            ),
        "the visible nodes are the ego's rows, each colored by its name": async (g) => {
            const colors = await g.session((s) =>
                s.data
                    .nodes({ scope: "visible" })
                    .map((n) => JSON.stringify(s.styles.explain({ node: n.id }).merged["node.color"])),
            );
            assert.equal(colors.length, 7);
            assert.equal(new Set(colors).size, 7, "each family its own color");
        },
    },

    pending: [
        {
            step: 7,
            action: "Compute effective size, efficiency, constraint and EI index",
            reason: "capability ego-measures is missing in the app: no per-ego measures",
        },
        {
            step: 8,
            action: "Import a personal-network survey (egos, alters, alter-alter ties)",
            reason: "capability survey-network-import is missing in the app: no egor-style reader",
        },
    ],
    knownBugs: [{ check: "the Overview shows the ego network's density", bug: 11398 }],
};
