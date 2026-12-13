#!/usr/bin/env node
/**
 * Builds florentine-saved-state.graphty.json: the Florentine families sample with one of each thing a
 * project file keeps, for the "Open a saved project" test: a Degree run, a style layer named "Medici
 * circle" that colors the Medici and their three partners, a filter condition "Degree 2 or more", a
 * saved camera "Overview" and a note on the Medici.
 *
 *   node graphty/acceptance/workflows/fixtures/build-florentine-saved-state.mjs [--dist <dir>]
 */
import { buildFixture } from "../run.mjs";

await buildFixture({
    output: "florentine-saved-state.graphty.json",
    async build(p) {
        await p.openSample("Florentine families");
        await p.session(async (s) => {
            await s.runs.start("degree", {}, { style: { name: "Degree" } });
            await s.styles.add({
                name: "Medici circle",
                target: "node",
                selector: { match: "ids", nodes: ["Medici", "Albizzi", "Tornabuoni", "Ridolfi"], edges: [] },
                set: { "node.color": "#d55e00" },
            });
            await s.visibility.addCondition({
                effect: "keep",
                rule: { kind: "degree", min: 2 },
                name: "Degree 2 or more",
            });
            s.notes.add({ text: "The Medici broker every marriage", targets: [{ node: "Medici" }] });
        });
        await p.element(async (element) => {
            await element.session.views.save([{ name: "Overview", camera: element.getCameraState() }]);
        });
    },
});
