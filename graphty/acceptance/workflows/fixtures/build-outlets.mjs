#!/usr/bin/env node
/**
 * Builds outlets.graphty.json for W214 (Media Ecosystem Map of Outlets): outlet-links.csv loaded
 * with its roles (source and target, links as the weight, period as the time), outlets.csv joined
 * onto the outlets, and the two outlets written two ways ('www.nytimes.com', 'www.foxnews.com')
 * merged into their plain names. The merge is made here, with the source-steps experiment off,
 * because graphty-element refuses mergeNodes under it, and the test opens this project with it on.
 *
 *   node graphty/acceptance/workflows/fixtures/build-outlets.mjs
 */
import { buildFixture } from "../run.mjs";
import { joinOntoNodes, loadTables } from "../prepare-data.mjs";

await buildFixture({
    output: "outlets.graphty.json",
    async build(p) {
        await loadTables(p, {
            edges: "outlet-links.csv",
            roles: { edges: { source: "source", target: "target", weight: "links", time: "period" } },
            directed: true,
        });
        await joinOntoNodes(p, "outlets.csv", "id", ["partisanship", "inlinks"]);
        await p.session(async (s) => {
            await s.data.mergeNodes(["www.nytimes.com", "nytimes.com"], { into: "nytimes.com" });
            await s.data.mergeNodes(["www.foxnews.com", "foxnews.com"], { into: "foxnews.com" });
        });
    },
});
