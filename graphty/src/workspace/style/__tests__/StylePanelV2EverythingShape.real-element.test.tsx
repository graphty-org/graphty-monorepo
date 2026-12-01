/**
 * Style panel v2's Shape on the project's default Everything layer, on the REAL graphty-element, by real clicks
 * (owner, 2026-11-24: "why can't I change the shape on the "Everything" layer?"). Everything is an ordinary layer
 * (no special layers): its Shape row picks a shape as any layer's does, the layer holds it, and the graph draws it.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor, within } from "../../../test/test-utils";
import { openGraph, openStyle, picture, pixelsApart, sectionOf } from "./v2Harness";

describe("Style panel v2's Shape on the Everything layer", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("picks Box from the Everything layer's Shape row: the layer holds it and every node draws it", async () => {
        const { session, element } = await openGraph();
        // The project's default rows, as a new project writes them once.
        await session.config.set({ startingRows: true, editableBase: true });
        await session.styles.settled();
        const before = await picture(element);
        const tab = await openStyle("Everything");
        const shape = sectionOf(tab, "node-shape");
        if (shape.querySelector('[data-value-listbox="node.shape"]') === null) {
            await userEvent.click(page.elementLocator(shape).getByRole("button", { name: /^Add to node shape/ }));
            await userEvent.click(page.getByRole("menuitem", { name: "Shape", exact: true }));
        }
        await waitFor(() => {
            const found = shape.querySelector<HTMLElement>('[data-value-listbox="node.shape"]');
            assert.isNotNull(found, "the Everything layer's Shape row");
            return found;
        });
        await userEvent.click(page.elementLocator(shape).getByRole("button", { name: /^Node shape,/ }));
        const values = await screen.findByRole("group", { name: "Node shape values" });
        assert.isNotNull(within(values).queryByRole("option", { name: /^Box\b/ }), "Box is offered");
        await userEvent.click(page.elementLocator(values).getByRole("option", { name: /^Box\b/ }));
        await waitFor(() => {
            const everything = session.styles
                .list()
                .filter((layer) => layer.name === "Everything" && layer.set?.["node.shape"] !== undefined);
            assert.lengthOf(everything, 1, "the Everything layer holds the shape");
            assert.strictEqual(everything[0].set?.["node.shape"], "box");
        });
        await session.styles.settled();
        for (const node of ["a", "b", "c"]) {
            const merged = session.styles.explain({ node }).merged as Record<string, unknown>;
            assert.strictEqual(merged["node.shape"], "box", `node ${node} draws a box`);
        }
        assert.isAbove(pixelsApart(before, await picture(element)), 0, "the graph's picture changes");
    });
});
