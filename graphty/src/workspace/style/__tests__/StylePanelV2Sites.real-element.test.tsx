/**
 * The decluttered Style panel (v2, issue #8880) on every site: with canary's, nightly's and production's site
 * configuration (read from sites/*.json, so a later edit to any of them is tested here too), a click on a style
 * layer opens the Style tab drawn as v2's sections, not the old panel by part of the drawing. The owner turned it
 * on for production on 2026-12-03.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";

import canary from "../../../../sites/canary.json";
import nightly from "../../../../sites/nightly.json";
import production from "../../../../sites/production.json";
import { withFeatures } from "../../../test/features";
import { openProject, openStyle } from "./v2Harness";

for (const site of [canary, nightly, production]) {
    describe(`the Style tab on ${site.site}`, () => {
        withFeatures(site.features);

        it("is Style panel v2", async () => {
            await openProject();
            const tab = await openStyle("Key people");
            assert.isNotNull(tab.querySelector("[data-style-panel-v2]"), `${site.site} draws the old Style panel`);
        });
    });
}
