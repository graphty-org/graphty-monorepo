/**
 * The shader rows of the Node tab's Effects section on the REAL graphty-element, driven by real
 * input (Style panel v2 design, section 2): Effects' "+" > Shader opens the one gallery with focus
 * in its search, Enter adds the named shader at its own place with focus on the new row, choosing
 * asks no place and the gallery lists no shader drawn instead of the node (a Shape kind); the
 * settings show Minimum size only for a shader that declares it; the tiles are buttons the arrows
 * move through; and the panel never says Material, On top, On enter or On change. Every assertion
 * reads what the element reports: the layer stack, and what the panel shows.
 */

import { afterEach, assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { waitFor, within } from "../../../test/test-utils";
import {
    addByName,
    addNodeLayer,
    idOf,
    mountElement,
    openGallery,
    removeElement,
    renderPanel,
    shaderRows,
    usesOn,
} from "./shaderHarness";

afterEach(removeElement);

/**
 * The open settings pop-out's Minimum size row, if it has one.
 * @returns the row, or null.
 */
function minimumSize(): HTMLElement | null {
    return document.querySelector<HTMLElement>('.ws-shader-params [data-option="minSize"]');
}

describe("the Effects section's shader rows", () => {
    beforeAll(async () => {
        await page.viewport(1024, 768);
    });

    it("'+', typing glass and Enter adds a Glass row with no place choice, with focus on the row", async () => {
        const mounted = await mountElement();
        const layer = await addNodeLayer(mounted.session);
        renderPanel(mounted, [layer]);

        await addByName("glass");
        await waitFor(() => {
            assert.deepEqual(usesOn(mounted.session, layer), [{ shader: "glass" }]);
        });
        const [row] = shaderRows();
        assert.isDefined(row, "a Glass row");
        assert.include(row.textContent, "Glass");
        assert.isNotNull(within(row).queryByRole("button", { name: "Node glass settings" }), "its settings");
        assert.isNull(within(row).queryByLabelText(/^Place of/), "one allowed place is a static label, not a dropdown");
        await waitFor(() => {
            assert.isTrue(row.contains(document.activeElement), "focus is on the new row");
        });
    });

    it("choosing a shader asks no place: the gallery has no place filter and lists no shader drawn instead of the node", async () => {
        const mounted = await mountElement();
        const layer = await addNodeLayer(mounted.session, { "node.shape": "box" });
        renderPanel(mounted, [layer]);

        const gallery = await openGallery();
        assert.isNull(within(gallery).queryByRole("radiogroup", { name: "Place" }), "no place filter");
        for (const words of ["Instead of the node", "Behind"]) {
            assert.isNull(within(gallery).queryByRole("radio", { name: words }), `no ${words} choice`);
        }
        // Sticker draws instead of the node: it is a kind of the Shape row, never an Effects shader.
        assert.isNull(within(gallery).queryByRole("button", { name: "Sticker" }), "Sticker is a Shape kind");
        await userEvent.click(page.elementLocator(gallery).getByRole("button", { name: "Reticle", exact: true }));
        await waitFor(() => {
            assert.deepEqual(usesOn(mounted.session, layer), [{ shader: idOf(mounted.session, "Reticle") }]);
        });
        const [row] = shaderRows();
        assert.isDefined(row, "a Reticle row");
        assert.isNull(within(row).queryByLabelText(/^Place of/), "no Place dropdown");
        assert.isNull(within(row).queryByRole("combobox"), "no place choice on the row");
        await waitFor(() => {
            assert.isTrue(row.contains(document.activeElement), "focus is on the new row");
        });
        assert.equal(mounted.session.styles.get(layer)?.set?.["node.shape"], "box", "the shape is unchanged");
    });
    it("Reticle's settings show Minimum size 40; Frost's have no such field", async () => {
        const mounted = await mountElement();
        const layer = await addNodeLayer(mounted.session, {
            "node.shaders": [{ shader: idOf(mounted.session, "Reticle") }, { shader: idOf(mounted.session, "Frost") }],
        });
        renderPanel(mounted, [layer]);
        const [reticle, frost] = await waitFor(() => {
            const rows = shaderRows();
            assert.lengthOf(rows, 2);
            return rows;
        });

        await userEvent.click(
            page.elementLocator(reticle).getByRole("button", { name: "Node reticle settings", exact: true }),
        );
        const minimum = await waitFor(() => minimumSize());
        assert.isNotNull(minimum, "Reticle has a Minimum size row");
        assert.include(minimum?.textContent, "Minimum size");
        assert.equal(minimum?.querySelector("input")?.value, "40");
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(document.querySelector(".ws-shader-params"));
        });

        await userEvent.click(
            page.elementLocator(frost).getByRole("button", { name: "Node frost settings", exact: true }),
        );
        await waitFor(() => {
            assert.isNotNull(document.querySelector(".ws-shader-params"));
        });
        assert.isNull(minimumSize(), "Frost declares no minimum size");
    });

    it("a shader added through the API shows a row like a built-in: its name, no Place dropdown, Minimum size", async () => {
        const mounted = await mountElement();
        const added = await mounted.session.shaders.add(`/* graphty-shader 1
{ "id": "acme/ring", "name": "Ring", "place": "around", "minSize": 40,
  "params": [{ "name": "tint", "type": "color", "default": "#ffcc00" }] }
*/
vec4 shade(NodeInput n) {
    float ring = 1.0 - smoothstep(0.0, 0.1, abs(length(n.uv) - 1.2));
    return vec4(tint, ring);
}
`);
        assert.isTrue(added.ok, JSON.stringify(added));
        const ring = added.ok ? added.descriptor.id : "";
        const layer = await addNodeLayer(mounted.session, { "node.shaders": [{ shader: ring }] }, "Ring on hover");
        renderPanel(mounted, [layer]);
        const [row] = await waitFor(() => {
            const rows = shaderRows();
            assert.lengthOf(rows, 1);
            return rows;
        });
        assert.include(row.textContent, "Ring");
        assert.isNull(within(row).queryByLabelText(/^Place of/), "no Place dropdown, as on a built-in");

        await userEvent.click(
            page.elementLocator(row).getByRole("button", { name: "Node ring settings", exact: true }),
        );
        const minimum = await waitFor(() => {
            const found = minimumSize();
            assert.isNotNull(found, "a declared minimum size is a setting");
            return found;
        });
        assert.equal(minimum.querySelector("input")?.value, "40");
    });

    it("the gallery's tiles are buttons the arrow keys move through, each describing what it shows", async () => {
        const mounted = await mountElement();
        const layer = await addNodeLayer(mounted.session, {
            "node.shaders": [{ shader: idOf(mounted.session, "Reticle") }],
        });
        renderPanel(mounted, [layer]);
        await waitFor(() => {
            assert.lengthOf(shaderRows(), 1);
        });
        const gallery = await openGallery();
        const tiles = within(gallery).getByRole("group", { name: "Shaders" });
        const buttons = within(tiles)
            .getAllByRole("button")
            .filter((tile) => !tile.hasAttribute("aria-disabled"));
        assert.isAbove(buttons.length, 2);
        await userEvent.keyboard("{ArrowDown}");
        await waitFor(() => {
            assert.include(buttons, document.activeElement);
        });
        const first = document.activeElement as HTMLElement;
        const at = buttons.indexOf(first);
        await userEvent.keyboard("{ArrowRight}");
        assert.strictEqual(document.activeElement, buttons[at + 1]);
        await userEvent.keyboard("{ArrowLeft}");
        assert.strictEqual(document.activeElement, first);

        // A screen reader hears the tile's facts and whether it is already in use; choosing names no place (E368).
        const described = (name: string): string => {
            const tile = within(tiles).getByRole("button", { name });
            return document.getElementById(tile.getAttribute("aria-describedby") ?? "")?.textContent ?? "";
        };
        const reticle = described("Reticle");
        assert.include(reticle, "In use");
        assert.notInclude(reticle, "Around");
        assert.include(reticle, "Animates");
        assert.notInclude(described("Pearl"), "In use");
    });

    it("no element of the panel says On enter, On change, Material or On top", async () => {
        const mounted = await mountElement();
        const layer = await addNodeLayer(mounted.session, {
            "node.shaders": [{ shader: idOf(mounted.session, "Reticle") }],
        });
        renderPanel(mounted, [layer]);
        await waitFor(() => {
            assert.lengthOf(shaderRows(), 1);
        });
        await userEvent.click(
            page.elementLocator(shaderRows()[0]).getByRole("button", { name: "Node reticle settings", exact: true }),
        );
        await waitFor(() => {
            assert.isNotNull(minimumSize());
        });
        const words = document.body.innerText;
        // Effects is a part of the drawing in the panel by part, so only the old words are banned.
        for (const banned of ["On enter", "On change", "Material", "On top"]) {
            assert.notInclude(words, banned);
        }
    });
});
