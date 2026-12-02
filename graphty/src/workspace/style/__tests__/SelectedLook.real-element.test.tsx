/**
 * The Selected look of a new project, on the REAL graphty-element: a node the reader clicks wears
 * a yellow halo (owner, 2026-10-13: "the highlight for the selected node is grey instead of
 * yellow"), and the Style panel's Highlight color shows the same yellow.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { openBy } from "../../../test/open";
import { pickSample } from "../../../test/samples-dialog";
import { render, waitFor } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/**
 * The halo color the style layers give a node now.
 * @param session - the element's session.
 * @param node - the node.
 * @returns the color in lower case, or undefined when no layer gives it a halo.
 */
function halo(session: GraphSession, node: string | number): string | undefined {
    return session.styles.explain({ node }).merged["node.haloColor"]?.hex.toLowerCase();
}

/**
 * Whether a hex color is a bright yellow: hue 45 to 65 degrees, saturated and light.
 * @param hex - "#rrggbb".
 * @returns True for a yellow.
 */
function isYellow(hex: string): boolean {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b);
    const chroma = max - Math.min(r, g, b);
    if (chroma === 0 || max !== r) {
        return false;
    }
    const hue = 60 * ((g - b) / chroma);
    return hue >= 45 && hue <= 65 && chroma / max >= 0.8 && max >= 0.85;
}

beforeAll(async () => {
    await page.viewport(1366, 768);
});

describe("the Selected look of a new project", () => {
    it("draws a yellow halo on a node the reader clicks", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        await openBy(store, () => pickSample("Florentine families"));
        const found = document.querySelector("graphty-element");
        if (found === null) {
            throw new Error("the element never came up");
        }
        const element: HTMLElementTagNameMap["graphty-element"] = found;
        const { session } = element;
        await waitFor(() => {
            assert.isTrue(session.config.startingRows, "a new project has its starting rows");
        });
        await element.waitForStableFrame();
        const [clicked] = session.data.nodes().map((node) => node.id);
        const at = element.nodeScreenPosition(String(clicked));
        assert.isTrue(at?.visible, "the node is on screen");
        await userEvent.click(page.getByCss("graphty-element").first(), {
            position: { x: at?.x ?? 0, y: at?.y ?? 0 },
        });
        // Off the drawing, so the Hovered row (above Selected) does not draw instead.
        await userEvent.hover(page.getByRole("tree", { name: "Style layers", exact: true }));
        await waitFor(() => {
            assert.deepEqual([...session.selection.nodes], [clicked], "the click selected the node");
            assert.isNull(session.selection.hovered, "the pointer left the drawing");
            const color = halo(session, clicked);
            assert.isTrue(color !== undefined && isYellow(color), `the selected node's halo ${color} is yellow`);
        });
    });
});
