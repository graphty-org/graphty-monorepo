/**
 * The decluttered Style panel (v2, issue #8880) on the sites the owner reviews: with canary's and nightly's
 * site configuration (read from sites/*.json, so a later edit to either file is tested here too), a click on a
 * style layer opens the Style tab drawn as v2's sections, not the old panel by part of the drawing. Production
 * is left out on purpose: switching it on there ships the panel to every reader, the owner's call.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";

import canary from "../../../../sites/canary.json";
import nightly from "../../../../sites/nightly.json";
import { withFeatures } from "../../../test/features";
import { openProject, openStyle } from "./v2Harness";

for (const site of [canary, nightly]) {
    describe(`the Style tab on ${site.site}`, () => {
        withFeatures(site.features);

        it("is Style panel v2", async () => {
            await openProject();
            const tab = await openStyle("Key people");
            assert.isNotNull(tab.querySelector("[data-style-panel-v2]"), `${site.site} draws the old Style panel`);
        });
    });
}
