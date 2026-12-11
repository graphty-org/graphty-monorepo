/**
 * Node models in the app, on the real element, with no experiment switched on: the Style tab's
 * Shape list holds Model... in its Models section, which opens the Models pop-over, and Fill's "+" offers Image.
 */

import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";

import { within } from "../../test/test-utils";
import { openModels, openShapes, plusMenu } from "../style/__tests__/modelHarness";

describe("node models in the app", () => {
    it("offers Model... in the Shape list's Models section, which opens Models, and Image in Fill", async () => {
        const { tab } = await openShapes();
        assert.include(await plusMenu(tab, "node fill"), "Image");
        const models = await openModels(tab);
        assert.isNotNull(within(models).getByRole("group", { name: "Samples" }));
    });
});
