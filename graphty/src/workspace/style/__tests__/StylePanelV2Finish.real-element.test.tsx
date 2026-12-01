/**
 * Style panel v2's Finish (ia-design 2) on the REAL graphty-element, driven by real clicks: Finish is an Effects
 * option, never Fill's (owner, 2026-12-01); "+ Finish" in 3D draws a row whose Shading value list picks
 * Smooth, Flat or Unlit over `node.flat` and `node.unlit`, and each pick changes the picture; in 2D the "+"
 * item and the row are hidden, the layer keeping its Finish. The Shape's Mesh keeps Detail and Wireframe.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor, within } from "../../../test/test-utils";
import { openGraph, openStyle, picture, pixelsApart, plusItems, sectionOf, switchView, written } from "./v2Harness";

/**
 * The tooltip of a dimmed line or item (or of the dimmed row around it), or null when it is not dimmed.
 * @param element - the line or item.
 * @returns its tooltip words.
 */
function dimmed(element: Element): string | null {
    return element.closest("[data-dimmed]")?.getAttribute("title") ?? null;
}

/**
 * Picks a Shading choice on the Finish row by real clicks.
 * @param row - the Finish row.
 * @param name - the choice.
 */
async function pickShading(row: HTMLElement, name: string): Promise<void> {
    // Three choices: grouped buttons (design "Input rules": fewer than six options).
    const line = row.querySelector<HTMLElement>('.ws-row[data-line="node.flat"]');
    assert.isNotNull(line, "the Shading line");
    const choice = within(line).getByRole("radio", { name });
    await userEvent.click(line.querySelector<HTMLElement>(`label[for="${choice.id}"]`) ?? choice);
}

describe("Style panel v2's Finish", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("Effects' '+' lists Finish and Fill's does not; in 3D its Shading picks Flat and Unlit", async () => {
        const { session, element, nodes } = await openGraph();
        await session.styles.update(nodes, {
            set: { "node.color": "#E8590C", "node.shape": "sphere", "node.size": 3 },
        });
        await session.styles.settled();
        await switchView("3D");
        const tab = await openStyle("Key people");
        const fill = sectionOf(tab, "node-fill");
        const effects = sectionOf(tab, "node-effects");
        const fillItems = await plusItems(fill, /^Add to node fill/);
        assert.deepEqual(fillItems, ["Image", "Stripes", "Pie", "Chart"], "Fill is set, so the rest, without Finish");
        await userEvent.click(page.getByRole("button", { name: /^Add to node effects/ }));
        const item = await screen.findByRole("menuitem", { name: "Finish" });
        assert.isNull(dimmed(item), "not dimmed in 3D");
        await userEvent.click(page.getByRole("menuitem", { name: "Finish", exact: true }));
        const row = await waitFor(() => {
            const found = effects.querySelector<HTMLElement>('[data-thing="finish"]');
            assert.isNotNull(found);
            return found;
        });
        assert.isNull(fill.querySelector('[data-thing="finish"]'), "its row is in Effects, not Fill");
        await waitFor(() => {
            assert.strictEqual(written(session, nodes, "node.flat"), false, "+ starts Smooth");
        });
        const smooth = await picture(element);

        await pickShading(row, "Flat");
        await waitFor(() => {
            assert.strictEqual(written(session, nodes, "node.flat"), true);
            assert.strictEqual(written(session, nodes, "node.unlit"), false);
        });
        const flat = await picture(element);
        assert.isAbove(pixelsApart(smooth, flat), 0, "Flat changes the picture");

        await pickShading(row, "Unlit");
        await waitFor(() => {
            assert.strictEqual(written(session, nodes, "node.unlit"), true);
            assert.strictEqual(written(session, nodes, "node.flat"), false);
        });
        const unlit = await picture(element);
        assert.isAbove(pixelsApart(flat, unlit), 0, "Unlit changes the picture");

        // Wireframe is an Effects option (owner, 2026-11-23); Shading is no Shape setting.
        await userEvent.click(page.getByRole("button", { name: /^Add to node effects/ }));
        assert.isNotNull(await screen.findByRole("menuitem", { name: "Wireframe" }));
        await userEvent.keyboard("{Escape}");
        assert.isNull(sectionOf(tab, "node-shape").querySelector('[data-line="node.flat"], [data-line="node.unlit"]'));
    });

    it("in 2D the '+' item and the row are hidden, and the layer keeps its Finish", async () => {
        const { session, nodes } = await openGraph();
        await session.styles.update(nodes, { set: { "node.color": "#E8590C", "node.flat": true } });
        await session.styles.settled();
        await switchView("2D");
        const tab = await openStyle("Key people");
        const effects = sectionOf(tab, "node-effects");
        assert.notInclude(await plusItems(effects, /^Add to node effects/), "Finish", "no '+' item in 2D");
        assert.isNull(effects.querySelector('[data-thing="finish"]'), "no row in 2D");
        assert.strictEqual(written(session, nodes, "node.flat"), true, "the layer keeps it");
        await switchView("3D");
        await waitFor(() => {
            assert.isNotNull(effects.querySelector('[data-thing="finish"]'), "shown again in 3D");
        });
    });
});
