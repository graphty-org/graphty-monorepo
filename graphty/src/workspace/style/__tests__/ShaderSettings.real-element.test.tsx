/**
 * A shader's settings on the REAL graphty-element, driven by real input: each kind of parameter
 * writes the layer's use (a picture grid, On/Off buttons, a choice list, a number's slider) --
 * Sticker's in the Shape row's pop-over, as it draws instead of the node -- the minus takes a value
 * back to its default, and a parameter of an Effects shader row that varies binds to data and its
 * unlink stops it. Every assertion reads the element's layer, or what the panel shows.
 */

import type { ShaderParamAddress } from "@graphty/graphty-element/schema";
import { afterEach, assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { dragAcross } from "../../../test/real-pointer";
import { waitFor, within } from "../../../test/test-utils";
import {
    addNodeLayer,
    idOf,
    type Mounted,
    mountElement,
    removeElement,
    renderPanel,
    section,
    shaderRows,
    usesOn,
} from "./shaderHarness";
import { openGroup } from "./v2Harness";

afterEach(removeElement);

/**
 * A layer with one shader on it, its Style tab drawn and that shader's settings open: an Effects
 * shader row's "...", or the Shape row's for a shader drawn instead of the node.
 * @param name - the shader's catalog name.
 * @param nodes - more nodes to add first.
 * @returns the element, the layer, the shader's id and the open settings.
 */
async function openSettings(
    name: string,
    nodes: readonly Record<string, unknown>[] = [],
): Promise<Mounted & { layer: string; shader: string; popout: HTMLElement }> {
    const mounted = await mountElement();
    await mounted.session.data.addNodes(nodes);
    const shader = idOf(mounted.session, name);
    const layer = await addNodeLayer(mounted.session, { "node.shaders": [{ shader }] });
    renderPanel(mounted, [layer]);
    const replaces = mounted.session.catalog.shaders().find((each) => each.id === shader)?.place === "replace";
    if (replaces) {
        await userEvent.click(
            page
                .elementLocator(section("node", "shape"))
                .getByRole("button", { name: "Node shape settings", exact: true }),
        );
    } else {
        const [row] = await waitFor(() => {
            const rows = shaderRows();
            assert.lengthOf(rows, 1);
            return rows;
        });
        await userEvent.click(
            page.elementLocator(row).getByRole("button", { name: `Node ${name.toLowerCase()} settings`, exact: true }),
        );
    }
    const popout = await waitFor(() => {
        const found = document.querySelector<HTMLElement>("[data-thing-popover]");
        assert.isNotNull(found, "the settings are open");
        assert.isNotNull(found.querySelector(".ws-shader-params"), "with the shader's parameters");
        return found;
    });
    return { ...mounted, layer, shader, popout };
}

/**
 * The parameter values the layer's one use sets.
 * @param mounted - the element.
 * @param layer - the layer.
 * @returns its params, or undefined.
 */
function paramsOn(mounted: Mounted, layer: string): Readonly<Record<string, unknown>> | undefined {
    return usesOn(mounted.session, layer)[0]?.params;
}

/**
 * One parameter's row in the open pop-out.
 * @param popout - the pop-out.
 * @param name - the parameter's id.
 * @returns the row.
 */
function paramRow(popout: HTMLElement, name: string): HTMLElement {
    const found = popout.querySelector<HTMLElement>(`[data-option="${name}"]`);
    assert.isNotNull(found, `a ${name} row`);
    return found;
}

describe("a shader row's settings", () => {
    beforeAll(async () => {
        await page.viewport(1024, 768);
    });

    it("Sticker's icon pictures, Outline and Foil each write the use; the minus resets Outline", async () => {
        const mounted = await openSettings("Sticker");
        const { popout, layer } = mounted;

        // The Icon line's pictures: its toggle buttons, the one in force pressed.
        const pictures = (): HTMLElement[] => [
            ...(
                document.querySelector<HTMLElement>('[data-thing-popover] [data-option="icon"]') ?? popout
            ).querySelectorAll<HTMLElement>("button[aria-pressed]"),
        ];
        const [first, second] = pictures();
        assert.strictEqual(first.getAttribute("aria-pressed"), "true", "the default picture is pressed");
        await userEvent.click(second);
        await waitFor(() => {
            assert.strictEqual(paramsOn(mounted, layer)?.icon, Number(second.getAttribute("data-choice")));
        });
        await waitFor(() => {
            assert.strictEqual(pictures()[1]?.getAttribute("aria-pressed"), "true");
        });

        // A segment is picked by its label, as a reader clicks it.
        const on = within(paramRow(popout, "outline")).getByRole("radio", { name: "On" });
        await userEvent.click(
            page.elementLocator(paramRow(popout, "outline")).getByCss(`label[for="${CSS.escape(on.id)}"]`),
        );
        // The settings redraw after the frame that shows the value (`afterFrame`): its row reads as set.
        await waitFor(() => {
            assert.strictEqual(paramsOn(mounted, layer)?.outline, true);
            assert.isNotNull(paramRow(popout, "outline").getAttribute("data-set"));
        });

        const shiny = within(paramRow(popout, "finish")).getByRole("radio", { name: "Shiny" });
        await userEvent.click(
            page.elementLocator(paramRow(popout, "finish")).getByCss(`label[for="${CSS.escape(shiny.id)}"]`),
        );
        await waitFor(() => {
            assert.strictEqual(paramsOn(mounted, layer)?.finish, "shiny");
            assert.isNotNull(paramRow(popout, "finish").getAttribute("data-set"));
        });

        await userEvent.click(
            page
                .elementLocator(paramRow(popout, "outline"))
                .getByRole("button", { name: "Remove outline", exact: true }),
        );
        await waitFor(() => {
            assert.notProperty(paramsOn(mounted, layer) ?? {}, "outline", "Outline is back to its default");
        });
        assert.strictEqual(paramsOn(mounted, layer)?.finish, "shiny", "the other values stay");
        await waitFor(() => {
            assert.isNull(paramRow(popout, "outline").getAttribute("data-set"), "the row no longer reads as set");
        });
    });

    it("dragging Foil strength's slider writes once on release, inside its range", async () => {
        const mounted = await openSettings("Sticker");
        const { popout, layer, session } = mounted;
        // Foil strength is past the pop-over's main lines, in its "..." group.
        const group = await openGroup(popout, "More parameters");
        const thumb = within(paramRow(group, "foil")).getByRole("slider", { name: "Foil strength" });
        const steps = session.history.position;

        await dragAcross(thumb, -60);
        await waitFor(() => {
            const foil = paramsOn(mounted, layer)?.foil;
            assert.isNumber(foil);
            assert.isBelow(foil as number, 0.85, "dragged left lowers it");
            assert.isAtLeast(foil as number, 0, "inside its range");
        });
        assert.strictEqual(session.history.position, steps + 1, "one undo step for the whole drag");
    });

    it("a number typed in Cel shade's Bands lands on its whole-number grid inside its range; a typed Ink color is written", async () => {
        const mounted = await openSettings("Cel shade");
        const { layer } = mounted;
        // Locators by role and exact name: an element handed to userEvent becomes a label selector,
        // which also matches the row's "Reset bands" once a value is set.

        await userEvent.click(page.getByRole("spinbutton", { name: "Bands", exact: true }));
        await userEvent.keyboard("{Control>}a{/Control}9{Enter}");
        await waitFor(() => {
            assert.strictEqual(paramsOn(mounted, layer)?.bands, 6, "held to its largest value");
        });

        await userEvent.click(page.getByRole("spinbutton", { name: "Bands", exact: true }));
        await userEvent.keyboard("{Control>}a{/Control}4.6{Enter}");
        await waitFor(() => {
            assert.strictEqual(paramsOn(mounted, layer)?.bands, 5, "rounded to a whole number");
        });

        await userEvent.click(page.getByRole("textbox", { name: /^Ink color/ }));
        await userEvent.keyboard("{Control>}a{/Control}112233{Enter}");
        await waitFor(() => {
            assert.strictEqual(paramsOn(mounted, layer)?.inkColor, "#112233");
        });
        assert.strictEqual(paramsOn(mounted, layer)?.bands, 5, "the other value stays");
    });

    it("a varying parameter binds to an attribute; its unlink stops the varying", async () => {
        // Two more nodes carrying a number, so the vary list has an amount to offer.
        const mounted = await openSettings("Patterns", [
            { id: "4", group: "b", weight: 2 },
            { id: "5", group: "b", weight: 5 },
        ]);
        const { popout, layer, shader, session } = mounted;
        const key = `node.shaders.${shader}.pattern` as ShaderParamAddress;

        await userEvent.hover(paramRow(popout, "pattern"));
        await userEvent.click(
            page
                .elementLocator(paramRow(popout, "pattern"))
                .getByRole("button", { name: "Pattern by attribute", exact: true }),
        );
        await userEvent.click(page.getByRole("option", { name: /^weight/i }));
        await waitFor(() => {
            const binding = session.styles.get(layer)?.encode?.[key];
            assert.isDefined(binding, "the parameter is bound");
        });

        const bound = await waitFor(() => {
            const row = document.querySelector<HTMLElement>('[data-thing-popover] [data-option="pattern"]');
            assert.isNotNull(row);
            assert.isNotNull(row.querySelector("[data-param-bound]"), "the row names its source");
            return row;
        });
        assert.isNull(within(bound).queryByRole("button", { name: "Remove pattern" }), "no minus while bound");
        await userEvent.click(
            page.elementLocator(bound).getByRole("button", { name: "Stop varying pattern by data", exact: true }),
        );
        await waitFor(() => {
            assert.isUndefined(session.styles.get(layer)?.encode?.[key], "the binding is gone");
        });
        assert.deepEqual(usesOn(session, layer), [{ shader }], "the use itself is unchanged");
    });
});
