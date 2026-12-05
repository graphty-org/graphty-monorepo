/**
 * Style panel v2's Stripes on the REAL graphty-element, by real clicks and keys (stripes design): a typed share is
 * written as typed while the later shares give way, Equal makes every share automatic, a reorder carries an item's
 * binding with it, each stripe's color, share and opacity are lines of their own with their own minus, a color's own
 * alpha is kept as the stripe's opacity, and a
 * column of words picked in the row's entries picker draws one band per category in the same color on every node.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { locate } from "../../../test/locate";
import { findValuePicker, screen, waitFor, within } from "../../../test/test-utils";
import { colorName } from "../words";
import {
    clickOption,
    groupNames,
    linkTo,
    moreButton,
    openGroup,
    openProject,
    openStyle,
    sectionOf,
    written,
} from "./v2Harness";

/**
 * Opens the project with fixed stripes on its layer, and the Stripes pop-over.
 * @param set - what the layer sets beside its color.
 * @param encode - what it binds.
 * @returns the session, the layer and the pop-over.
 */
async function openStripes(
    set: Readonly<Record<string, unknown>>,
    encode: Readonly<Record<string, unknown>> = {},
): Promise<{ session: GraphSession; layer: string; pop: HTMLElement }> {
    const { session, id } = await openProject();
    await session.data.updateNodes([
        { id: "a", values: { tint: "#00FF00", sets: ["setA", "setC"] } },
        { id: "b", values: { tint: "#0000FF", sets: ["setC"] } },
    ]);
    await session.styles.update(id, { set: { "node.color": "#E8590C", ...set }, encode } as never);
    await session.styles.settled();
    const tab = await openStyle("Key people");
    const row = await waitFor(() => {
        const found = sectionOf(tab, "node-fill").querySelector<HTMLElement>('[data-thing="stripes"]');
        assert.isNotNull(found);
        return found;
    });
    await userEvent.click(locate(row).getByRole("button", { name: /^Node stripes settings/, exact: true }));
    await waitFor(() => {
        assert.isNotNull(document.querySelector("[data-thing-popover]"));
    });
    // The stripes are one line of the pop-over, opening their list beside it (design "Lists in pop-overs").
    await userEvent.click(page.getByRole("button", { name: /^Edit stripes/, exact: true }));
    const pop = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-beside-pop="Stripes"]');
        assert.isNotNull(found);
        return found;
    });
    return { session, layer: id, pop };
}

/**
 * Types a number into a field, replacing what it holds.
 * @param field - the field.
 * @param text - the number.
 */
async function typeInto(field: HTMLElement, text: string): Promise<void> {
    await userEvent.click(field);
    await userEvent.keyboard(`{Control>}a{/Control}${text}{Enter}`);
}

/**
 * Opens the project with stripes from data on its layer.
 * @param spec - the stripes' data spec.
 * @returns the session, the layer and the Style tab.
 */
async function openDataStripes(
    spec: Readonly<Record<string, unknown>>,
): Promise<{ session: GraphSession; layer: string; tab: HTMLElement }> {
    const { session, id } = await openProject();
    await session.data.updateNodes([
        { id: "a", values: { x1: 3, x2: 5, sets: ["setA", "setC"] } },
        { id: "b", values: { x1: 1, x2: 2, sets: ["setC"] } },
    ]);
    await session.styles.update(id, { set: { "node.color": "#E8590C", "node.stripeData": spec } });
    await session.styles.settled();
    const tab = await openStyle("Key people");
    return { session, layer: id, tab };
}

/**
 * Opens a pop-over from its settings button, hovering its line first as a reader does.
 * @param name - the button's name, which says "has configured values" after it when the thing is set.
 * @returns the pop-over.
 */
async function openSettings(name: string): Promise<HTMLElement> {
    const button = await screen.findByRole("button", { name: new RegExp(`^${name}( has configured values)?$`) });
    await userEvent.hover(button.closest<HTMLElement>(".ws-row") ?? button);
    await userEvent.click(
        page.getByRole("button", { name: new RegExp(`^${name}( has configured values)?$`), exact: true }),
    );
    return waitFor(() => {
        assert.strictEqual(button.getAttribute("aria-expanded"), "true", `${name} is open`);
        const pop = document.getElementById(button.getAttribute("aria-controls") ?? "");
        assert.isNotNull(pop);
        return pop;
    });
}

/**
 * A pop-over opened beside another, by its title.
 * @param title - its title.
 * @returns its content.
 */
async function beside(title: string): Promise<HTMLElement> {
    return waitFor(() => {
        const found = document.querySelector<HTMLElement>(`[data-beside-pop="${title}"]`);
        assert.isNotNull(found, `${title} is open`);
        return found;
    });
}

/**
 * Opens an entry's Format pop-over from its Entry pop-over's Format line, the one way to it.
 * @param entry - the entry's name.
 * @returns the Format pop-over.
 */
async function openFormat(entry: string): Promise<HTMLElement> {
    const pop = await openSettings(`${entry} settings`);
    assert.isNull(within(pop).queryByRole("combobox", { name: "Format" }), "no second set of format presets");
    await userEvent.click(locate(pop).getByRole("button", { name: new RegExp(`^${entry} format(, |$)`), exact: true }));
    return beside("Format");
}

describe("Style panel v2's Stripes", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    it("writes a typed share as typed, the later shares giving way, and Equal makes every share automatic", async () => {
        const { session, layer, pop } = await openStripes({
            "node.stripeColors": "#E69F00 #56B4E9 #009E73",
            "node.stripeSizes": "0.3 0.3 0.3",
        });
        await typeInto(await within(pop).findByRole("spinbutton", { name: "Stripe 1 share" }), "60");
        await waitFor(() => {
            assert.strictEqual(written(session, layer, "node.stripeSizes"), "0.6 0.3 0.1", "stripe 3 gives way first");
        });
        await typeInto(within(pop).getByRole("spinbutton", { name: "Stripe 3 share" }), "50");
        await waitFor(() => {
            assert.strictEqual(
                written(session, layer, "node.stripeSizes"),
                "0.5 0 0.5",
                "with nothing after it, the nearest earlier share gives way next, then the one before",
            );
        });
        await userEvent.click(locate(pop).getByRole("button", { name: "Equal shares", exact: true }));
        await waitFor(() => {
            assert.isUndefined(written(session, layer, "node.stripeSizes"), "every share automatic");
        });
        const merged = session.styles.explain({ node: "a" }).merged as Record<string, unknown>;
        assert.strictEqual(merged["node.stripeColors"], "#E69F00 #56B4E9 #009E73", "the colors stay");
    });

    it("moves a stripe with Alt+ArrowUp, its item binding moving with it, in one undo step", async () => {
        const { session, layer, pop } = await openStripes(
            { "node.stripeColors": "#E69F00 #56B4E9 #009E73" },
            { "node.stripeColors.2": { by: "data.tint" } },
        );
        // The bound item shows its sub-line under its stripe.
        await waitFor(() => {
            assert.isNotNull(pop.querySelector('[data-line="node.stripeColors.2:bound"]'), "Color from data");
        });
        const before = session.history.position;
        const grip = within(pop).getByRole("button", { name: /^Stripe 3 of 3/ });
        grip.focus();
        await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");
        await waitFor(() => {
            assert.strictEqual(written(session, layer, "node.stripeColors"), "#E69F00 #009E73 #56B4E9");
            const encode = session.styles.get(layer)?.encode ?? {};
            assert.deepEqual(
                Object.keys(encode).filter((key) => key.startsWith("node.stripeColors")),
                ["node.stripeColors.1"],
                "the binding moved with its stripe",
            );
        });
        assert.strictEqual(session.history.position, before + 1, "one undo step");
        await waitFor(() => {
            assert.match(
                document.activeElement?.getAttribute("aria-label") ?? "",
                /^Stripe 2 of 3/,
                "focus follows the moved stripe",
            );
        });
    });

    it("writes a dragged share once, on release, the later shares giving way", async () => {
        const { session, layer, pop } = await openStripes({ "node.stripeColors": "#E69F00 #56B4E9" });
        const before = session.history.position;
        const line = within(pop).getByRole("slider", { name: "Stripe 1 share" });
        const track = line.closest<HTMLElement>(".mantine-Slider-root");
        assert.isNotNull(track);
        const { width } = track.getBoundingClientRect();
        await userEvent.dragAndDrop(
            locate(pop).getByRole("slider", { name: "Stripe 1 share", exact: true }),
            page
                .elementLocator(pop)
                .getByCss(".mantine-Slider-root")
                .filter({ has: page.getByRole("slider", { name: "Stripe 1 share", exact: true }) }),
            { targetPosition: { x: width * 0.8, y: 6 } },
        );
        await waitFor(() => {
            const sizes = String(written(session, layer, "node.stripeSizes"))
                .split(" ")
                .map(Number);
            assert.isAbove(sizes[0], 0.6, "stripe 1 takes what it was dragged to");
        });
        assert.strictEqual(session.history.position, before + 1, "one undo step");
        const share = within(pop).getByRole<HTMLInputElement>("spinbutton", { name: "Stripe 2 share" });
        assert.notInclude(share.value, "S", "no letter before the number");
        assert.isAtMost(share.value.split(".")[1]?.length ?? 0, 1, "one decimal at most");
    });

    it("adds Stripes from Fill drawing two stripes with its add list open, and a stripe from + scrolls into view", async () => {
        const { session, id } = await openProject();
        const tab = await openStyle("Key people");
        await userEvent.click(
            locate(sectionOf(tab, "node-fill")).getByRole("button", { name: /^Add to node fill/, exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: "Stripes", exact: true }));
        await waitFor(() => {
            assert.isDefined(written(session, id, "node.stripeColors"), "two stripes written");
        });
        // Started as a pie is (design 5.1): the link's add list opens at once; Escape keeps the two stripes.
        await screen.findByRole("listbox", { name: "Node stripes data" });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("listbox", { name: "Node stripes data" }));
        });
        assert.isDefined(written(session, id, "node.stripeColors"), "the two stripes stay");
        assert.isNull(document.querySelector("[data-thing-popover]"), "no pop-over opened");
        const row = sectionOf(tab, "node-fill").querySelector<HTMLElement>('[data-thing="stripes"]');
        assert.isNotNull(row);
        await userEvent.click(locate(row).getByRole("button", { name: /^Node stripes settings/, exact: true }));
        await userEvent.click(page.getByRole("button", { name: /^Edit stripes/, exact: true }));
        for (let added = 0; added < 4; added++) {
            await userEvent.click(page.getByRole("button", { name: "Add stripe", exact: true }));
        }
        const last = await waitFor(() => {
            const found = document.querySelector<HTMLElement>('[data-item-line="5"]');
            assert.isNotNull(found);
            return found;
        });
        const region = last.closest<HTMLElement>(".mantine-ScrollArea-viewport");
        assert.isNotNull(region);
        await waitFor(() => {
            const box = region.getBoundingClientRect();
            const line = last.getBoundingClientRect();
            assert.isAtLeast(line.top, box.top - 1, "stripe 6 is in view");
            assert.isAtMost(line.bottom, box.bottom + 1, "stripe 6 is in view");
        });
        assert.strictEqual(region.scrollWidth, region.clientWidth, "the list never scrolls sideways");
    });

    it("writes one side of a frame a lower layer draws by its own address", async () => {
        const { session, layer } = await openStripes({ "node.stripeColors": "#E69F00 #56B4E9" });
        await session.styles.add(
            {
                name: "Frame",
                target: "node",
                selector: { match: "everything" },
                set: { "node.stripeFrame": "0.1 0.1 0.1 0.1" },
            },
            { below: layer },
        );
        await session.styles.settled();
        await userEvent.keyboard("{Escape}");
        const fixed = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-thing-popover]");
            assert.isNotNull(found);
            return found;
        });
        // Fixed has one group: the header "..." opens Stripe area directly.
        await openGroup(fixed, "Stripe area");
        await typeInto(await screen.findByRole("spinbutton", { name: "Band frame right" }), "30");
        await waitFor(() => {
            const held = session.styles.get(layer);
            const at = { ...(held?.set ?? {}), ...(held?.encode ?? {}) } as Record<string, unknown>;
            assert.isDefined(at["node.stripeFrame.1"], "the right side's own address");
            assert.isUndefined(at["node.stripeFrame"], "the frame stays the lower layer's");
        });
        const merged = session.styles.explain({ node: "a" }).merged as Record<string, unknown>;
        assert.strictEqual(merged["node.stripeFrame"], "0.1 0.3 0.1 0.1");
    });

    it("keeps a color's own alpha as the stripe's opacity when a new color is picked, shown on its Opacity line", async () => {
        const { session, layer, pop } = await openStripes({ "node.stripeColors": "#FFAAAA80 #56B4E9" });
        await within(pop).findByRole("button", { name: /^Stripe 1 color,/ });
        await userEvent.click(locate(pop).getByRole("button", { name: /^Stripe 1 color,/, exact: true }));
        assert.isNull(screen.queryByRole("textbox", { name: "Opacity" }), "the picker carries no opacity");
        await screen.findByRole("textbox", { name: "Color value" });
        await userEvent.click(page.getByRole("textbox", { name: "Color value", exact: true }));
        await userEvent.keyboard("{Control>}a{/Control}00FF00{Enter}");
        await waitFor(() => {
            assert.strictEqual(
                written(session, layer, "node.stripeColors"),
                "#00FF00 #56B4E9",
                "no alpha in the color",
            );
            // 128 / 255 of the color drawn.
            assert.closeTo(
                Number(written(session, layer, "node.stripeOpacities")),
                0.502,
                0.001,
                "the drawn opacity kept",
            );
            const opacity = within(pop).getByRole<HTMLInputElement>("spinbutton", { name: "Stripe 1 opacity" });
            assert.closeTo(Number.parseFloat(opacity.value), 50.2, 0.05, "its Opacity line reads it");
        });
    });

    it("puts each stripe's color, share and opacity on lines of their own, each with its own minus", async () => {
        const { session, layer, pop } = await openStripes({
            "node.stripeColors": "#E69F00 #56B4E9",
            "node.stripeSizes": "0.7 0.3",
            "node.stripeOpacities": "0.5 0.8",
        });
        const lineOf = (control: HTMLElement): HTMLElement => {
            const line = control.closest<HTMLElement>(".ws-row");
            assert.isNotNull(line);
            return line;
        };
        const color = lineOf(await within(pop).findByRole("button", { name: /^Stripe 1 color,/ }));
        const share = lineOf(within(pop).getByRole("spinbutton", { name: "Stripe 1 share" }));
        const opacity = lineOf(within(pop).getByRole("spinbutton", { name: "Stripe 1 opacity" }));
        assert.strictEqual(new Set([color, share, opacity]).size, 3, "three lines");
        for (const [line, minus] of [
            [color, "Remove stripe 1"],
            [share, "Remove stripe 1 share"],
            [opacity, "Remove stripe 1 opacity"],
        ] as const) {
            const removes = [...line.querySelectorAll("button")].filter((button) =>
                (button.getAttribute("aria-label") ?? "").startsWith("Remove "),
            );
            assert.deepEqual(
                removes.map((button) => button.getAttribute("aria-label")),
                [minus],
                "one minus, its own",
            );
        }
        const items = locate(pop);
        await userEvent.hover(items.getByRole("spinbutton", { name: "Stripe 1 opacity", exact: true }));
        await userEvent.click(items.getByRole("button", { name: "Remove stripe 1 opacity", exact: true }));
        await waitFor(() => {
            assert.strictEqual(written(session, layer, "node.stripeOpacities"), "auto 0.8");
        });
        assert.strictEqual(written(session, layer, "node.stripeColors"), "#E69F00 #56B4E9", "the color stays");
        assert.strictEqual(written(session, layer, "node.stripeSizes"), "0.7 0.3", "the share stays");
        await userEvent.hover(items.getByRole("spinbutton", { name: "Stripe 1 share", exact: true }));
        await userEvent.click(items.getByRole("button", { name: "Remove stripe 1 share", exact: true }));
        await waitFor(() => {
            assert.notStrictEqual(written(session, layer, "node.stripeSizes"), "0.7 0.3", "the share unset");
        });
        assert.strictEqual(written(session, layer, "node.stripeColors"), "#E69F00 #56B4E9", "the color stays");
    });

    it("draws one band per category of a column of words, each category the same color on every node", async () => {
        const { session, layer } = await openStripes({ "node.stripeColors": "#E69F00 #56B4E9" });
        await userEvent.keyboard("{Escape}");
        await linkTo("Node stripes by data", "sets");
        await waitFor(() => {
            assert.deepEqual(written(session, layer, "node.stripeData"), { entries: [{ field: "data.sets" }] });
        });
        assert.isUndefined(written(session, layer, "node.stripeColors"), "the fixed stripes go in the same write");
        await session.styles.settled();
        const bands = (node: string): string[] =>
            String((session.styles.explain({ node }).merged as Record<string, unknown>)["node.stripeColors"]).split(
                " ",
            );
        assert.lengthOf(bands("a"), 2, "setA and setC");
        assert.deepEqual(bands("b"), [bands("a")[1]], "setC is one color on a and on b");
    });
    it("shows a plain entry's drawn color on its chip once an existing layer's stripes are changed to data", async () => {
        const { session, id } = await openProject();
        await session.data.updateNodes([
            { id: "a", values: { x1: 3, x2: 5 } },
            { id: "b", values: { x1: 1, x2: 2 } },
        ]);
        await session.styles.update(id, { set: { "node.color": "#E8590C", "node.stripeColors": "#123456" } });
        await session.styles.settled();
        await openStyle("Key people");
        // The link reads one field; the link's add list adds the next.
        await linkTo("Node stripes by data", "x1");
        await linkTo("Node stripes by data", "x2");
        await waitFor(() => {
            assert.deepEqual(written(session, id, "node.stripeData"), {
                entries: [{ field: "data.x1" }, { field: "data.x2" }],
            });
        });
        await session.styles.settled();
        const drawn = String(
            (session.styles.explain({ node: "a" }).merged as Record<string, unknown>)["node.stripeColors"],
        ).split(" ")[0];
        // A part's color is its line of the Stripes list, the one place a part is edited.
        await openSettings("Node stripes settings");
        await screen.findByRole("button", { name: /^Edit stripes/ });
        await userEvent.click(page.getByRole("button", { name: /^Edit stripes/ }));
        const pop = await waitFor(() => {
            const found = document.querySelector<HTMLElement>('[data-beside-pop="Stripes"]');
            assert.isNotNull(found);
            return found;
        });
        // The chip names the color graphty-element draws the stripe in, never the stand-in gray, by its word (layout
        // rule 11: colors are shown as colors, never as hex codes).
        await waitFor(() => {
            assert.strictEqual(
                within(pop)
                    .getByRole("button", { name: /^x1 color/ })
                    .getAttribute("aria-label"),
                `x1 color, ${colorName(drawn.slice(0, 7))}`,
            );
        });
    });

    it("takes the list off only from the row's minus, and keeps no caption row of its own", async () => {
        const { pop } = await openStripes({ "node.stripeColors": "#E69F00 #56B4E9" });
        const line = document.querySelector<HTMLElement>('[data-thing-popover] [data-line="node.stripeColors"]');
        assert.isNotNull(line, "the pop-over's Stripes line");
        assert.isNull(within(line).queryByRole("button", { name: /^Remove/ }), "the row's minus is the one path");
        assert.isNotNull(within(pop).queryByRole("button", { name: "Remove stripe 1" }), "each stripe keeps its own");
        assert.isNull(pop.querySelector(".ws-list-caption"), "no caption row of the app's own");
    });

    it("names each frame side's link for its side, and a side's link binds that side alone", async () => {
        const { session, layer } = await openStripes({ "node.stripeColors": "#E69F00 #56B4E9" });
        await session.data.updateNodes([
            { id: "a", values: { depth: 0.1 } },
            { id: "b", values: { depth: 0.2 } },
        ]);
        await userEvent.keyboard("{Escape}");
        const fixed = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-thing-popover]");
            assert.isNotNull(found);
            return found;
        });
        const area = await openGroup(fixed, "Stripe area");
        await clickOption(area, "Rim");
        for (const side of ["top", "right", "bottom", "left"]) {
            await within(area).findByRole("button", { name: `Band frame ${side} by attribute` });
        }
        const link = within(area).getByRole("button", { name: "Band frame right by attribute" });
        await userEvent.hover(link.closest<HTMLElement>(".ws-row") ?? link);
        await userEvent.click(locate(area).getByRole("button", { name: "Band frame right by attribute", exact: true }));
        await userEvent.click(locate(await findValuePicker()).getByRole("option", { name: /^depth\b/, exact: true }));
        await waitFor(() => {
            const encode = session.styles.get(layer)?.encode ?? {};
            assert.deepEqual(
                Object.keys(encode).filter((key) => key.startsWith("node.stripeFrame")),
                ["node.stripeFrame.1"],
                "the right side alone is bound",
            );
        });
    });

    it("opens an entry's Format from one button, and the Colors group lists no part", async () => {
        const { tab } = await openDataStripes({ entries: [{ field: "data.x1" }, { field: "data.x2" }] });
        const section = sectionOf(tab, "node-fill");
        // The entry's line holds its source; its "..." is the one way to its Entry pop-over.
        await waitFor(() => {
            assert.lengthOf(within(section).getAllByRole("combobox", { name: "Field" }), 2);
        });
        assert.isNull(within(section).queryByRole("button", { name: /^x1,/ }), "no value button opening it again");
        const format = await openFormat("x1");
        assert.isNotEmpty(within(format).queryAllByText("Decimals"));
        await userEvent.keyboard("{Escape}");
        await userEvent.keyboard("{Escape}");
        const pop = await openSettings("Node stripes settings");
        // A part's color and name are the Stripes list's; its palette heads that list, so no Colors group is left.
        assert.notInclude(await groupNames(pop), "Colors");
        await userEvent.click(page.elementLocator(pop).getByRole("button", { name: /^Edit stripes/ }));
        await screen.findByRole("textbox", { name: "x1 name" });
        await screen.findByRole("combobox", { name: /palette/i });
    });

    it("shows a category's drawn name as its unset Name, and the menu of three groups has no headings", async () => {
        await openDataStripes({ entries: [{ field: "data.sets" }], keep: 5 });
        const pop = await openSettings("Node stripes settings");
        const more = moreButton(pop);
        assert.isNotNull(more);
        await userEvent.click(more);
        const items = await screen.findAllByRole("menuitem");
        assert.isAtMost(items.length, 6);
        assert.isNull(document.querySelector(".mantine-Menu-label"), "a short menu needs no headings");
        await userEvent.keyboard("{Escape}");
        await userEvent.click(page.elementLocator(pop).getByRole("button", { name: /^Edit stripes/ }));
        const name = await screen.findByRole<HTMLInputElement>("textbox", { name: "setA name" });
        assert.strictEqual(name.value, "setA", "the name the category is drawn under");
    });

    it("picks a currency from a drop-down and gives Notation its own line, of icons", async () => {
        const { session, layer } = await openDataStripes({ entries: [{ field: "data.x1" }] });
        const format = await openFormat("x1");
        await userEvent.click(locate(format).getByText("Money", { exact: true }));
        await userEvent.click(locate(format).getByRole("combobox", { name: "Currency", exact: true }));
        await userEvent.click(page.getByRole("option", { name: /^EUR\b/, exact: true }));
        await waitFor(() => {
            const spec = written(session, layer, "node.stripeData") as {
                entries: { format?: { currency?: string } }[];
            };
            assert.strictEqual(spec.entries[0].format?.currency, "EUR");
        });
        await userEvent.click(locate(format).getByText("Number", { exact: true }));
        const notation = await waitFor(() => {
            const found = format.querySelector<HTMLElement>('[data-line="format.notation"]');
            assert.isNotNull(found, "Notation's own line");
            return found;
        });
        assert.isNull(within(notation).queryByRole("combobox", { name: "Decimals" }), "Decimals is on its own line");
        // Buttons are icons, each named by its tooltip (owner, 2026-11-28), so no word is cut.
        for (const word of ["Plain", "Compact", "Scientific"]) {
            const radio = within(notation).getByRole("radio", { name: word });
            const label = notation.querySelector<HTMLElement>(`label[for="${CSS.escape(radio.id)}"]`);
            assert.isNotNull(label?.querySelector("svg"), `${word} is an icon`);
        }
    });

    it("names the Max and How many fields beside Set max and Top N, and No values is a line of the pop-over", async () => {
        const { session, layer } = await openDataStripes({ entries: [{ field: "data.x1" }, { field: "data.x2" }] });
        const pop = await openSettings("Node stripes settings");
        const empty = pop.querySelector<HTMLElement>('[data-line="data.empty"]');
        assert.isNotNull(empty, "No values joins the main pop-over: a group of one line is not a menu entry");
        await clickOption(empty, "Full band");
        await waitFor(() => {
            assert.strictEqual((written(session, layer, "node.stripeData") as { empty?: string }).empty, "band");
        });
        await clickOption(pop, "Set max");
        await waitFor(() => {
            // Each half of the pair names itself (layout rule 7): Whole, then Max beside it.
            assert.include(pop.querySelector('[data-line="data.wholeMax"]')?.textContent, "Max");
        });
        await clickOption(pop, "Top N");
        await waitFor(() => {
            assert.include(pop.querySelector('[data-line="data.keepCount"]')?.textContent, "How many");
        });
    });
});
