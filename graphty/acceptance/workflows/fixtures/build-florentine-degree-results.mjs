#!/usr/bin/env node
/**
 * Builds florentine-degree-results.graphty.json: the Florentine families sample with a finished Degree
 * run, saved as a version 2 project file with its stored results, for the "Open a saved project"
 * test's version 2 case (the app asks before it opens one).
 *
 *   node graphty/acceptance/workflows/fixtures/build-florentine-degree-results.mjs [--dist <dir>]
 */
import { buildFixture } from "../run.mjs";

await buildFixture({
    output: "florentine-degree-results.graphty.json",
    save: { format: 2, results: true },
    async build(p) {
        await p.openSample("Florentine families");
        await p.session(async (s) => {
            await s.runs.start("degree", {}, { style: { name: "Degree" } });
        });
    },
});
