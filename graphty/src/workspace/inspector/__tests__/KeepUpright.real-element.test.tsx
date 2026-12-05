/**
 * Graph settings, Canvas, Marks: "Keep pictures upright" is checked in a fresh workspace and hands the REAL
 * graphty-element `layoutBehavior.node.upright: true`, so a node's chart, picture and pie keep their up as the
 * 3D camera orbits; unchecking it with a real click hands the element false.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { render, screen, waitFor } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

describe("keep pictures upright", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("is on by default and its checkbox turns it off", async () => {
        const store = createWorkspaceStore({ project: { name: "Pair", id: 1 }, inspected: { kind: "graph" } });
        render(<Workspace store={store} />);
        const element = await waitFor(() => {
            const found = document.querySelector("graphty-element");
            assert.isDefined(found?.session);
            return found;
        });
        if (element === null) {
            throw new Error("the element never came up");
        }
        await waitFor(() => {
            assert.isTrue(element.layoutBehavior?.node?.upright, "the element keeps pictures upright");
        });

        await userEvent.click(page.getByRole("tab", { name: "Style", exact: true }));
        const box = await screen.findByRole("checkbox", { name: "Keep pictures upright" });
        assert.isTrue((box as HTMLInputElement).checked, "the checkbox shows it on");
        await userEvent.click(page.getByRole("checkbox", { name: "Keep pictures upright", exact: true }));
        await waitFor(() => {
            assert.isFalse(element.layoutBehavior?.node?.upright);
        });
        assert.isFalse((box as HTMLInputElement).checked);
    });
});
