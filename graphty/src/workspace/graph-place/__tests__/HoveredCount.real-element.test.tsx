/**
 * The Hovered row counts and draws the node under the pointer, on the REAL graphty-element with
 * the real pointer: pointing at a node makes it count one and draws the row's halo on it, and
 * moving off the drawing onto the panel makes it count none and takes the halo away again.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { openSampleFromStart } from "../../../test/open";
import { panelsCaughtUp, screen, waitFor, within } from "../../../test/test-utils";

/**
 * The halo color the element draws a node with, read through its public API.
 * @param session - the session.
 * @param node - the node.
 * @returns the color, or undefined when no layer draws a halo on it.
 */
function haloOf(session: GraphSession, node: string): string | undefined {
    return session.styles.explain({ node }).merged["node.haloColor"]?.hex;
}

/**
 * Whether the Hovered row's name, which carries its count, says it counts one node.
 * @returns true while it counts one.
 */
function countsOne(): boolean {
    const tree = screen.getByRole("tree", { name: "Style layers" });
    within(tree).getByRole("treeitem", { name: /^Hovered, / });
    return within(tree).queryByRole("treeitem", { name: /^Hovered, .*\b1 node\b/ }) !== null;
}

describe("the Hovered row", () => {
    beforeAll(async () => {
        await page.viewport(1440, 900);
    });

    it("counts and draws the node under the pointer, and neither once the pointer leaves the drawing", async () => {
        const { session } = await openSampleFromStart("Les Miserables");
        const element = document.querySelector("graphty-element");
        assert.isNotNull(element);
        if (element === null) {
            return;
        }
        await element.waitForSettled();
        await element.waitForStableFrame();
        const at = await waitFor(() => {
            assert.isFalse(countsOne(), "nothing is hovered yet");
            assert.isUndefined(haloOf(session, "Valjean"), "no halo before the pointer arrives");
            const drawn = element.nodeScreenPosition("Valjean");
            assert.isDefined(drawn, "the node is drawn");
            return drawn;
        });
        await panelsCaughtUp(session);

        await userEvent.hover(page.getByCss("graphty-element").first(), { position: { x: at?.x ?? 0, y: at?.y ?? 0 } });
        await waitFor(() => {
            assert.strictEqual(session.selection.hovered, "Valjean", "the element hovers the node");
            assert.isTrue(countsOne(), "the row counts it");
            assert.isDefined(haloOf(session, "Valjean"), "the Hovered row draws a halo on it");
        });

        await userEvent.hover(page.getByRole("tree", { name: "Style layers", exact: true }));
        await waitFor(() => {
            assert.isNull(session.selection.hovered, "the pointer left the drawing");
            assert.isFalse(countsOne(), "the row counts nothing");
            assert.isUndefined(haloOf(session, "Valjean"), "and draws nothing");
        });
    });
});
