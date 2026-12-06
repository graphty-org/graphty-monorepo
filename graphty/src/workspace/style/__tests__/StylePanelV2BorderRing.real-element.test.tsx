/**
 * Style panel v2's node Border on the REAL graphty-element and real input (owner, 2026-12-05: "ring is a kind of
 * border. if the only difference is that the ring has a gap outside the node, that could easily be a setting in
 * border"): Effects' "+" has no Ring of its own; a Border row's settings pick its kind, Border (`node.border*`, on
 * the node's edge) or Ring (`node.outerBorder*`, standing off the node by its Gap), and the canvas draws the ring.
 * A layer setting both keeps both as rows, and the starting rows, which draw a ring, draw exactly as before.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor, within } from "../../../test/test-utils";
import {
    closeSettings,
    layersNow,
    openGraph,
    openStyle,
    pickKind,
    picture,
    pixelsApart,
    sectionOf,
    switchView,
    written,
} from "./v2Harness";

/**
 * The node Effects section's "+" items, by real clicks.
 * @param effects - the section.
 * @returns the items' words.
 */
async function effectsItems(): Promise<string[]> {
    await addToEffects();
    const menu = await screen.findByRole("menu");
    const items = within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent.trim());
    await userEvent.keyboard("{Escape}");
    return items;
}

/** Opens the node Effects section's "+" menu by a real click. */
async function addToEffects(): Promise<void> {
    await userEvent.click(page.getByRole("button", { name: "Add to node effects", exact: true }));
    await screen.findByRole("menu");
}

/** Adds a Border from the node Effects section's "+" by real clicks. */
async function plusBorder(): Promise<void> {
    await addToEffects();
    await userEvent.click(page.getByRole("menuitem", { name: "Border", exact: true }));
    await userEvent.keyboard("{Escape}");
}

/**
 * The Border rows of the Effects section.
 * @param effects - the section.
 * @returns the rows.
 */
function borderRows(effects: HTMLElement): HTMLElement[] {
    return [...effects.querySelectorAll<HTMLElement>('[data-thing="border"]')];
}

describe("Style panel v2's node Border and its Ring kind", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("Effects' '+' offers Border and no Ring of its own, in 2D and 3D", async () => {
        await openGraph();
        // 2D first: a project opens in 3D, and the Mode menu closes only on a change.
        for (const view of ["2D", "3D"] as const) {
            await switchView(view);
            const tab = await openStyle("Key people");
            await waitFor(() => sectionOf(tab, "node-effects"));
            const items = await effectsItems();
            assert.include(items, "Border", view);
            assert.notInclude(items, "Ring", `${view}: a ring is a kind of Border`);
        }
    });

    it("a Border switched to Ring in its settings, with a Gap typed, writes the ring and the canvas draws it", async () => {
        const { session, element, nodes } = await openGraph();
        await switchView("2D");
        const tab = await openStyle("Key people");
        const effects = sectionOf(tab, "node-effects");
        const plain = await picture(element);

        await plusBorder();
        const [row] = await waitFor(() => {
            const rows = borderRows(effects);
            assert.lengthOf(rows, 1);
            assert.isDefined(written(session, nodes, "node.borderColor"), "'+' Border starts on the edge");
            return rows;
        });
        const color = written(session, nodes, "node.borderColor");
        const onEdge = await picture(element);

        // The Border's settings offer its kinds, Ring among them.
        await userEvent.click(page.getByRole("button", { name: /^Node border settings/ }));
        const pop = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-thing-popover]");
            assert.isNotNull(found);
            return found;
        });
        assert.isTrue(
            within(pop).queryByRole("combobox", { name: "Kind" }) !== null ||
                pop.querySelector("[data-strip]") !== null,
            "a Kind line in Border's settings",
        );
        await closeSettings();
        await pickKind(row, /^Node border settings/i, "Ring");
        await waitFor(() => {
            assert.isUndefined(written(session, nodes, "node.borderColor"), "the edge stroke comes off");
            assert.equal(written(session, nodes, "node.outerBorderColor"), color, "its color moves to the ring");
            assert.isAbove(Number(written(session, nodes, "node.outerBorderWidth")), 0, "with a width");
        });
        const gap = '[data-thing-popover] .ws-row[data-line="node.outerBorderOffset"] input';
        await waitFor(() => {
            assert.isNotNull(document.querySelector(gap), "the Ring's Gap line");
        });
        await userEvent.click(page.getByCss(gap));
        await userEvent.keyboard("{Control>}a{/Control}0.5{Enter}");
        await waitFor(() => {
            assert.equal(written(session, nodes, "node.outerBorderOffset"), 0.5, "the typed gap");
        });
        await closeSettings();
        await waitFor(() => {
            const [ring] = borderRows(effects);
            assert.include(ring?.textContent, "Ring", "the row names its kind");
        });

        const ringed = await picture(element);
        assert.isAbove(pixelsApart(plain, ringed), 50, "the canvas draws the ring");
        assert.isAbove(pixelsApart(onEdge, ringed), 50, "standing off the node, not on its edge");
    });

    it("a layer drawing a border and a ring keeps both rows, and '+' Border again adds the free kind", async () => {
        const { session, nodes } = await openGraph();
        const tab = await openStyle("Key people");
        const effects = sectionOf(tab, "node-effects");
        await plusBorder();
        await waitFor(() => {
            assert.lengthOf(borderRows(effects), 1);
        });
        assert.include(await effectsItems(), "Border", "a free kind is left to add");
        await plusBorder();
        await waitFor(() => {
            assert.isDefined(written(session, nodes, "node.borderColor"), "the border on the edge stays");
            assert.isDefined(written(session, nodes, "node.outerBorderColor"), "beside a ring");
            assert.isAbove(Number(written(session, nodes, "node.outerBorderOffset")), 0, "standing off the rim");
            assert.lengthOf(borderRows(effects), 2);
        });
    });

    it("the starting rows' rings show as a Ring row of Border and draw exactly as before", async () => {
        const { session, element } = await openGraph();
        await switchView("2D");
        await session.config.set({ startingRows: true, editableBase: true });
        await session.styles.settled();
        const ringed = session.styles
            .list()
            .filter((layer) => layer.set?.["node.outerBorderColor"] !== undefined)
            .map((layer) => layer.name);
        assert.isNotEmpty(ringed, "a starting row draws a ring");
        const before = layersNow(session);
        const drawn = await picture(element);

        for (const name of ringed) {
            const tab = await openStyle(name);
            const effects = sectionOf(tab, "node-effects");
            const rows = await waitFor(() => {
                const found = borderRows(effects);
                assert.lengthOf(found, 1, name);
                return found;
            });
            assert.include(rows[0]?.textContent, "Ring", `${name}: its ring is Border's Ring kind`);
            await userEvent.click(page.getByRole("button", { name: /^Node ring settings/ }));
            await waitFor(() => {
                assert.isNotNull(
                    document.querySelector('[data-thing-popover] .ws-row[data-line="node.outerBorderWidth"]'),
                    "its Width",
                );
            });
            await closeSettings();
        }
        assert.equal(layersNow(session), before, "opening them wrote nothing");
        assert.equal(pixelsApart(drawn, await picture(element)), 0, "and the canvas draws the same");
    });
});
