/**
 * The Style panel's twelve layout rules (owner, 2026-12-03; design/ui/style-panel-v2/design.md, "Layout rules"), on
 * the REAL graphty-element and real input. One sweep opens every surface a reader meets -- every thing of v2's
 * section table added to a layer from its section's "+", its row, its settings pop-over and each group of its "...",
 * the link dialog of a bound line, the Models and Shader galleries, and Graph settings -- and measures each surface's
 * DOM geometry and structure with `src/test/input-rules.ts`, at rest and with each line hovered. Each rule is then one
 * test over what the sweep found, so a new surface that breaks a rule fails its rule's test.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { type Channel, channelDescriptor, type ChannelValue } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import {
    buttonsOverInputs,
    captionsNamingTwo,
    controlWidths,
    fixedRows,
    entryTabs,
    graphSectionsOff,
    groupsNotOneRow,
    hexShown,
    iconButtonsIn,
    iconGroupsOffGrid,
    layoutLines,
    loudAtRest,
    notSelected,
    offBeat,
    offGrid,
    pairsOffGrid,
    quietOnHover,
    resolvedColor,
    sectionEndsOff,
    seen,
    slotButtons,
    twoSettingsShared,
    valueKindItems,
    wordedButtonsIn,
} from "../../../test/input-rules";
import { findValuePicker, render, screen, waitFor, within } from "../../../test/test-utils";
import { tooltipOf } from "../../../test/tooltip";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { TEXT_THINGS } from "../v2/labelRubric";
import { SECTIONS, type ThingSpec } from "../v2/things";
import { showKind } from "./kindTab";
import { entryName, moreButton, openGraph, openShaderList, openStyle, sectionOf, switchView } from "./v2Harness";

type Side = "node" | "edge";

/** The twelve rules, by number, each with what its test checks. */
const RULES: Readonly<Record<number, string>> = {
    1: "quiet at rest: a line's link, ... and minus show only on hover, focus or an open pop-over",
    2: "the row being edited looks selected while its pop-over is open",
    3: "two-column grid: two controls on a line are the two 72 px columns 8 px apart; icon groups start on a column",
    4: "button groups are one row of icons fitting their share; Lighting, Quality and Motion are drop-downs",
    5: "one spacing beat: lines 32 px (48 with a caption), stacked controls 8 px apart, 12 px under a section",
    6: "Graph settings: one level of names, checkboxes last, Smallest node and edge a pair",
    7: "captions name things: no caption names two",
    8: "one inheritance per line: settings held apart never share a line; a color and its opacity are two lines",
    9: "calculated is the link icon: no Fixed or Calculate choice in a picker, link list, entry or + menu; linked is brand ink",
    10: "buttons are icons, each with a hover tooltip and a name",
    11: "colors are shown as colors, never as hex codes",
    12: "buttons beside inputs: never over the control, which keeps its width",
};

/** What each rule's sweep found, by rule number: `<surface>: <what>`. */
const FOUND = new Map<number, string[]>(Object.keys(RULES).map((rule) => [Number(rule), []]));

/**
 * Records what a rule's measure found on a surface.
 * @param rule - the rule's number.
 * @param where - the surface.
 * @param found - what breaks the rule there.
 */
function note(rule: number, where: string, found: readonly string[]): void {
    FOUND.get(rule)?.push(...found.map((each) => `${where}: ${each}`));
}

/** A picture, for things whose "+" waits on a picker. */
const PICTURE = `data:image/svg+xml;utf8,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#00f"/></svg>',
)}`;

/**
 * What the layer must hold for a thing whose "+" waits on a picker, or undefined to add it from "+".
 * @param side - nodes or edges.
 * @param thing - the thing.
 * @returns the values to write.
 */
function written(side: Side, thing: ThingSpec): Readonly<Partial<Record<Channel, ChannelValue>>> | undefined {
    if (thing.id === "image") {
        return { "node.image": PICTURE };
    }
    // Seven stripes: a list's legend and its row summarize seven colors (rule 11).
    if (thing.id === "stripes") {
        return { "node.stripeColors": "#e41a1c #377eb8 #4daf4a #984ea3 #ff7f00 #ffff33 #a65628" };
    }
    const text = TEXT_THINGS[side][thing.id];
    if (text !== undefined) {
        return side === "edge" && thing.id === "endCaption"
            ? { "edge.arrowHead": "normal", "edge.arrowHeadText": "Hello" }
            : { [text.words]: "Hello" };
    }
    return undefined;
}

/**
 * Whether graphty-element draws a thing only in the 2D view, where the panel shows it.
 * @param thing - the thing.
 * @returns true for a 2D-only thing.
 */
function only2d(thing: ThingSpec): boolean {
    return thing.main.every(
        (channel) =>
            channelDescriptor(channel)?.drawnWhen?.some((each) => "dimension" in each && each.dimension === "2d") ===
            true,
    );
}

/** The surfaces and lines the sweep measured, so a rule's test knows it read something. */
const MEASURED = { surfaces: 0, lines: 0 };

/** Things walked per sweep test. */
const CHUNK = 6;

/** Waits for the page's running transitions (a slot fading in or out) to finish, so styles read their end state. */
async function settled(): Promise<void> {
    // Transitions only: a looping animation (a loading spinner) never finishes.
    const fading = document.getAnimations().filter((animation) => animation instanceof CSSTransition);
    await Promise.all(fading.map(async (animation) => animation.finished.catch(() => undefined)));
}

/**
 * Hovers an element the sweep found, as a reader's pointer does, and waits for the fades it starts.
 * @param element - the element.
 */
async function hover(element: HTMLElement): Promise<void> {
    await userEvent.hover(element);
    await settled();
}

/** Moves the pointer away from every line: onto the Style tab's own tab. */
async function rest(): Promise<void> {
    await userEvent.hover(page.getByRole("tab", { name: "Style", exact: true }).first());
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
        document.activeElement.blur();
    }
    await settled();
}

/**
 * Measures one open surface against rules 1, 3, 4, 5, 7, 8, 10, 11 and 12: at rest, then each line hovered.
 * @param where - its name in findings.
 * @param surface - the surface.
 */
async function measure(where: string, surface: HTMLElement): Promise<void> {
    await rest();
    const lines = layoutLines(surface);
    MEASURED.surfaces += 1;
    MEASURED.lines += lines.length;
    note(1, where, loudAtRest(lines));
    const widths = controlWidths(lines);
    note(3, where, offGrid(lines));
    note(3, where, iconGroupsOffGrid(lines));
    note(3, where, pairsOffGrid(surface));
    note(4, where, groupsNotOneRow(surface));
    note(5, where, offBeat(lines));
    note(5, where, sectionEndsOff(surface));
    note(7, where, captionsNamingTwo(surface));
    note(8, where, twoSettingsShared(lines));
    note(9, where, entryTabs(surface));
    note(10, where, wordedButtonsIn(surface));
    note(11, where, hexShown(surface));
    note(12, where, buttonsOverInputs(lines));
    for (const line of lines.filter((each) => slotButtons(each).length > 0)) {
        if (!line.isConnected) {
            continue;
        }
        await hover(line);
        note(1, where, quietOnHover(line));
        note(12, where, buttonsOverInputs([line], widths));
    }
    await tooltipsIn(where, surface);
}

/** The icon buttons whose tooltip was read, by name: one read per name across the sweep. */
const TIPPED = new Set<string>();

/**
 * Whether an element is drawn, though perhaps transparent: neither it nor an ancestor in the surface is hidden.
 * @param element - the element.
 * @param surface - the surface.
 * @returns true when it is.
 */
function drawnIn(element: HTMLElement, surface: HTMLElement): boolean {
    for (let at: HTMLElement | null = element; at !== null && at !== surface.parentElement; at = at.parentElement) {
        const style = getComputedStyle(at);
        if (style.visibility === "hidden" || style.display === "none") {
            return false;
        }
    }
    return true;
}

/**
 * Whether a pointer that moves to an element's middle lands on it, so hovering it hovers it and nothing over it.
 * @param element - the element.
 * @returns true when it does.
 */
function reachable(element: HTMLElement): boolean {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && (element === hit || element.contains(hit));
}

/**
 * Rule 10: rests the pointer on each icon button of a surface, as a reader does, and reads its tooltip.
 * @param where - the surface's name in findings.
 * @param surface - the surface.
 */
async function tooltipsIn(where: string, surface: HTMLElement): Promise<void> {
    const { buttons, unnamed } = iconButtonsIn(surface);
    note(10, where, unnamed);
    for (const button of buttons) {
        const name = button.getAttribute("aria-label") ?? "";
        if (name === "" || TIPPED.has(name) || !button.isConnected) {
            continue;
        }
        // From off the button, so resting on it starts its tooltip's delay; a slot button transparent at rest shows
        // once the pointer is on it, as its line is then hovered.
        await userEvent.unhover(button);
        if (!drawnIn(button, surface) || !reachable(button)) {
            continue;
        }
        TIPPED.add(name);
        try {
            const words = await tooltipOf(button);
            if (words === "") {
                note(10, where, [`"${name}" has an empty tooltip`]);
            }
        } catch {
            note(10, where, [`"${name}" has no hover tooltip`]);
        }
    }
}

/**
 * The pop-out a button opened, once it says it is open.
 * @param trigger - the button.
 * @returns the pop-out.
 */
async function openedBy(trigger: HTMLElement): Promise<HTMLElement> {
    return waitFor(() => {
        assert.strictEqual(trigger.getAttribute("aria-expanded"), "true");
        const id = trigger.getAttribute("aria-controls");
        const found = id === null ? null : document.getElementById(id);
        assert.isNotNull(found, `${trigger.getAttribute("aria-label") ?? ""} names the pop-out it opens`);
        return found;
    });
}

/** Closes every open pop-out and menu, as a reader does: Escape, then each header's close. */
async function closeAll(): Promise<void> {
    if (screen.queryAllByRole("menu").length > 0 || screen.queryAllByRole("listbox").length > 0) {
        await userEvent.keyboard("{Escape}");
    }
    for (const panel of [...document.querySelectorAll<HTMLElement>("[data-popout-id]")].reverse()) {
        const close = [...panel.querySelectorAll<HTMLElement>('[data-testid="popout-header"] button')].at(-1);
        if (panel.isConnected && close !== undefined) {
            await press(close);
        }
    }
    await waitFor(() => {
        assert.isNull(document.querySelector("[data-popout-id]"), "every pop-out closed");
    });
}

/**
 * Clicks an element the sweep found, through a locator.
 * @param element - the element.
 */
async function press(element: HTMLElement): Promise<void> {
    await hover(element);
    await userEvent.click(element);
}

/**
 * Adds a thing to the layer from its section's "+" (or through the session, where "+" waits on a picker).
 * @param session - the session.
 * @param layer - the layer.
 * @param tab - the Style tab.
 * @param side - nodes or edges.
 * @param part - its section.
 * @param thing - the thing.
 * @returns its row, or null where the "+" offers it not.
 */
async function addThing(
    session: GraphSession,
    layer: string,
    tab: HTMLElement,
    side: Side,
    part: string,
    thing: ThingSpec,
): Promise<HTMLElement | null> {
    const section = sectionOf(tab, `${side}-${part}`);
    const rowOf = (): HTMLElement | null => section.querySelector<HTMLElement>(`[data-thing="${thing.id}"]`);
    const values = written(side, thing);
    if (values !== undefined) {
        await session.styles.update(layer, { set: { ...session.styles.get(layer)?.set, ...values } });
        await session.styles.settled();
    } else if (rowOf() === null || rowOf()?.querySelector(".ws-row[data-set]") === null) {
        const plus = section.querySelector<HTMLElement>("[data-plus]");
        assert.isNotNull(plus, `${part}'s "+"`);
        await press(plus);
        const item = screen.queryByRole("menuitem", { name: thing.name });
        if (item === null) {
            await userEvent.keyboard("{Escape}");
            return rowOf();
        }
        await userEvent.click(page.getByRole("menuitem", { name: thing.name, exact: true }).first());
    }
    return waitFor(() => {
        const row = rowOf();
        assert.isNotNull(row, `${side}.${thing.id} has a row`);
        return row;
    });
}

/**
 * Closes what opened since a set of open pop-outs and lists was read, leaving those open: Escape for a list or menu,
 * the header's close for a pop-out.
 * @param before - what was open.
 */
async function closeSince(before: ReadonlySet<Element>): Promise<void> {
    const fresh = (): HTMLElement[] =>
        [...document.querySelectorAll<HTMLElement>("[data-popout-id], [role='menu'], [role='listbox']")].filter(
            (each) => !before.has(each),
        );
    for (const each of fresh().reverse()) {
        if (!each.isConnected) {
            continue;
        }
        const close = each.matches("[data-popout-id]")
            ? [...each.querySelectorAll<HTMLElement>('[data-testid="popout-header"] button')].at(-1)
            : undefined;
        if (close === undefined) {
            await userEvent.keyboard("{Escape}");
        } else {
            await press(close);
        }
    }
    await waitFor(() => {
        assert.deepEqual(
            fresh().map((each) => each.getAttribute("aria-label") ?? each.tagName),
            [],
            "what opened is closed",
        );
    });
}

/**
 * Rules 2 and 9 on a surface: each link its lines carry (and, on a row, each picker its row shows) opens a list with
 * no "Fixed ..." or "Calculate..." choice, its line drawn selected while it is open; a text thing's words carry a link.
 * @param where - the surface's name.
 * @param surface - a thing's row, its pop-over or a group pop-over.
 * @param selected - the selected-row fill.
 * @param options - what else to check.
 * @param options.text - whether it is a text thing's row (a label, a tooltip, a caption), whose words carry a link.
 * @param options.pickers - whether to open the row's own pickers too.
 */
async function linksOf(
    where: string,
    surface: HTMLElement,
    selected: string,
    options: { readonly text?: boolean; readonly pickers?: boolean } = {},
): Promise<void> {
    const links = (): HTMLElement[] =>
        [...surface.querySelectorAll<HTMLElement>(".ws-vary button, .ws-linked-control .ws-slot button")].filter(
            (button) => / by (attribute|data)$/.test(button.getAttribute("aria-label") ?? ""),
        );
    const pickers = (): HTMLElement[] =>
        options.pickers === true
            ? [...surface.querySelectorAll<HTMLElement>(".ws-value-listbox")].filter(
                  (each) => each.getBoundingClientRect().width > 0,
              )
            : [];
    if (options.text === true && links().length === 0) {
        note(9, where, ["its words have no link icon"]);
    }
    for (const opener of [...links(), ...pickers()]) {
        if (!opener.isConnected) {
            continue;
        }
        const line = opener.closest<HTMLElement>(".ws-row, .ws-member") ?? surface;
        await hover(line);
        const before = new Set(document.querySelectorAll("[data-popout-id], [role='menu'], [role='listbox']"));
        await press(opener);
        // Its list: the pop-out, menu or list the click drew.
        const list = await waitFor(() => {
            const found = [
                ...document.querySelectorAll<HTMLElement>("[data-popout-id], [role='menu'], [role='listbox']"),
            ].find((each) => !before.has(each));
            assert.isDefined(found, `${opener.getAttribute("aria-label") ?? ""} opens its list`);
            return found;
        });
        const name = `${where} ${opener.getAttribute("aria-label") ?? ""}`;
        note(9, name, fixedRows(list));
        if (opener.getAttribute("aria-expanded") === "true") {
            note(2, name, notSelected(opener, selected));
        }
        await closeSince(before);
    }
}

/**
 * Rule 9 on a side's "+" menus: each section's "+" adds things, never a kind of value.
 * @param tab - the Style tab.
 * @param side - nodes or edges.
 */
async function plusMenus(tab: HTMLElement, side: Side): Promise<void> {
    for (const section of tab.querySelectorAll<HTMLElement>(`[data-section^="${side}-"]`)) {
        const plus = section.querySelector<HTMLElement>("[data-plus]");
        if (plus === null || plus.getAttribute("aria-haspopup") !== "menu") {
            continue;
        }
        await press(plus);
        const menu = await screen.findByRole("menu");
        note(9, `${section.dataset.section ?? side} "+"`, valueKindItems(menu));
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(document.querySelector("[role='menu']"), "the menu closed");
        });
    }
}

/**
 * Walks one side: every thing added to the layer, its row, its pop-over and each group pop-over measured.
 * @param session - the session.
 * @param side - nodes or edges.
 * @param layer - the layer's id.
 * @param layerName - its name in the tree.
 * @param things - the things to walk.
 */
async function walkSide(
    session: GraphSession,
    side: Side,
    layer: string,
    layerName: string,
    things: readonly { readonly part: string; readonly thing: ThingSpec }[],
): Promise<void> {
    const start = session.styles.get(layer)?.set ?? {};
    const tab = await openStyle(layerName);
    await showKind(side);
    const selected = resolvedColor(tab, "var(--cm-bg-selected)");
    for (const { part, thing } of things) {
        const where = `${side}.${thing.id}`;
        console.info(`layout rules: sweeping ${where} at ${new Date().toISOString()}`);
        const row = await addThing(session, layer, tab, side, part, thing);
        await userEvent.keyboard("{Escape}");
        if (row === null) {
            continue;
        }
        const live = (): HTMLElement =>
            row.isConnected ? row : (tab.querySelector<HTMLElement>(`[data-thing="${thing.id}"]`) ?? row);
        await measure(`${where} row`, live());
        const section = live().closest<HTMLElement>("[data-testid='control-section']");
        if (section !== null) {
            note(5, `${where} section`, sectionEndsOff(section));
        }
        await linksOf(`${where} row`, live(), selected, {
            text: TEXT_THINGS[side][thing.id] !== undefined,
            pickers: true,
        });
        const settings = [...live().querySelectorAll<HTMLElement>("button[aria-label]")].find((each) =>
            / settings( has configured values)?$/.test(each.getAttribute("aria-label") ?? ""),
        );
        if (settings !== undefined) {
            await hover(settings.closest<HTMLElement>(".ws-row, .ws-member") ?? live());
            await press(settings);
            const pop = await openedBy(settings);
            note(2, `${where} row`, notSelected(settings, selected));
            await measure(`${where} pop-over`, pop);
            await linksOf(`${where} pop-over`, pop, selected);
            await walkLists(where, pop);
            await walkGroups(where, pop, selected);
        }
        await closeAll();
        // The next thing starts from the layer as it was.
        await session.styles.update(layer, { set: start });
        await session.styles.settled();
    }
}

/**
 * Opens each list a pop-over's lines show (a pie's slices, stripes, strands) beside it, and measures it.
 * @param where - the thing.
 * @param pop - its pop-over.
 */
async function walkLists(where: string, pop: HTMLElement): Promise<void> {
    for (const opener of [...pop.querySelectorAll<HTMLElement>(".ws-gradient-button")]) {
        if (!opener.isConnected) {
            continue;
        }
        const before = new Set(document.querySelectorAll("[data-popout-id]"));
        await press(opener);
        const list = await waitFor(() => {
            const found = [...document.querySelectorAll<HTMLElement>("[data-popout-id]")].find(
                (each) => !before.has(each),
            );
            assert.isDefined(found, `${opener.getAttribute("aria-label") ?? ""} opens its list`);
            return found;
        });
        await measure(`${where} ${opener.getAttribute("aria-label") ?? "list"}`, list);
        await press(opener);
        await waitFor(() => {
            assert.isFalse(list.isConnected, "the list closed");
        });
    }
}

/**
 * Opens each group of a pop-over's "..." beside it, one at a time, and measures it.
 * @param where - the thing.
 * @param pop - its pop-over.
 * @param selected - the selected-row fill.
 */
async function walkGroups(where: string, pop: HTMLElement, selected: string): Promise<void> {
    const more = moreButton(pop);
    if (more === null) {
        return;
    }
    if (more.getAttribute("aria-haspopup") === "dialog") {
        await press(more);
        const group = await waitFor(() => {
            const found = document.querySelector<HTMLElement>("[data-group-pop]");
            assert.isNotNull(found, "its group pop-over");
            return found;
        });
        await measure(`${where} ${group.dataset.groupPop ?? "group"}`, group);
        await linksOf(`${where} ${group.dataset.groupPop ?? "group"}`, group, selected);
        return;
    }
    await press(more);
    const names = (await screen.findAllByRole("menuitem")).map((item) => entryName(item));
    await userEvent.keyboard("{Escape}");
    for (const name of names) {
        const button = moreButton(pop);
        if (button === null || !pop.isConnected) {
            return;
        }
        await press(button);
        const item = (await screen.findAllByRole("menuitem")).find((each) => entryName(each) === name);
        if (item === undefined) {
            await userEvent.keyboard("{Escape}");
            continue;
        }
        await press(item);
        const group = await waitFor(() => {
            const found = document.querySelector<HTMLElement>(`[data-group-pop="${name}"]`);
            assert.isNotNull(found, `the ${name} group pop-over`);
            return found;
        });
        await measure(`${where} ${name}`, group);
        await linksOf(`${where} ${name}`, group, selected);
    }
}

/** The things of a side's section table the sweep walks: all but the shader gallery's uses. */
function thingsOf(side: Side): { readonly part: string; readonly thing: ThingSpec }[] {
    return SECTIONS[side].flatMap((section) =>
        section.groups
            .flat()
            .filter((thing) => thing.shader !== true)
            .map((thing) => ({ part: section.id ?? section.part, thing })),
    );
}

/** A bound line whose link dialog the sweep opens: a thing's line linked to a data field. */
interface LinkCase {
    /** What the layer sets first, so the thing has a row. */
    readonly set: Readonly<Partial<Record<Channel, ChannelValue>>>;
    /** The thing. */
    readonly thing: string;
    /** The line's link. */
    readonly link: string;
    /** The field it is linked to. */
    readonly field: RegExp;
    /** The channel it binds. */
    readonly channel: Channel;
    /** Whether its dialog lists the field's groups, each with its own value (a category). */
    readonly groups?: boolean;
}

/** The link dialogs swept: a color by a number (a ramp) and by a category (the group table), a size, a shape. */
const LINK_CASES: readonly LinkCase[] = [
    { set: {}, thing: "fill", link: "Node color by attribute", field: /^Degree(,|$)/, channel: "node.color" },
    {
        set: {},
        thing: "fill",
        link: "Node color by attribute",
        field: /^Node id(,|$)/,
        channel: "node.color",
        groups: true,
    },
    {
        set: { "node.size": 2 },
        thing: "size",
        link: "Node size by attribute",
        field: /^Degree(,|$)/,
        channel: "node.size",
    },
    {
        set: { "node.shape": "box" },
        thing: "shape",
        link: "Node shape by attribute",
        field: /^Node id(,|$)/,
        channel: "node.shape",
        groups: true,
    },
];

/**
 * A link button on a thing's row, or else in its settings pop-over, which it opens.
 * @param row - the thing's row.
 * @param name - the link's name.
 * @returns the line holding the link, and the link.
 */
async function findLink(row: HTMLElement, name: string): Promise<{ line: HTMLElement; link: HTMLElement }> {
    const inside = (root: ParentNode): HTMLElement | undefined =>
        [...root.querySelectorAll<HTMLElement>("button[aria-label]")].find(
            (each) => each.getAttribute("aria-label") === name,
        );
    let link = inside(row);
    if (link === undefined) {
        const settings = [...row.querySelectorAll<HTMLElement>("button[aria-label]")].find((each) =>
            / settings( has configured values)?$/.test(each.getAttribute("aria-label") ?? ""),
        );
        assert.isDefined(settings, `${name}: the row's settings`);
        await hover(row);
        await press(settings);
        const pop = await openedBy(settings);
        link = inside(pop);
    }
    assert.isDefined(link, name);
    const line = link.closest<HTMLElement>(".ws-row, .ws-member");
    assert.isNotNull(line, `${name}'s line`);
    return { line, link };
}

/**
 * The link dialog of a bound line: a thing's line linked to a field from its link, its pill clicked. Measures the
 * dialog, checks that the linked line draws its link in the brand ink at rest (rule 9), and that the dialog unlinks.
 * @param linked - the bound line to open.
 */
async function sweepLinkDialog(linked: LinkCase): Promise<void> {
    const { session, nodes } = await openGraph();
    await session.runs.start("degree");
    await session.styles.update(nodes, { set: { ...session.styles.get(nodes)?.set, ...linked.set } });
    await session.styles.settled();
    const tab = await openStyle("Key people");
    const where = `link dialog (${linked.link}: ${linked.field.source})`;
    const row = await waitFor(() => {
        const found = tab.querySelector<HTMLElement>(`[data-thing="${linked.thing}"]`);
        assert.isNotNull(found, `the ${linked.thing} row`);
        return found;
    });
    const { line, link } = await findLink(row, linked.link);
    await hover(line);
    await press(link);
    await userEvent.click(page.elementLocator(await findValuePicker()).getByRole("option", { name: linked.field }));
    await waitFor(() => {
        const bound = session.styles.get(nodes)?.encode?.[linked.channel];
        assert.isTrue(bound !== undefined && "by" in bound, `${linked.channel} is bound`);
    });
    // The bound line, once drawn: its pill.
    const pill = await waitFor(() => {
        const found = [...document.querySelectorAll<HTMLElement>(".ws-varied button")].find((each) =>
            (each.closest(".ws-row") ?? each).querySelector(
                `[aria-label^="${linked.link.replace(/ by attribute$/, "")}"]`,
            ),
        );
        assert.isDefined(found, "the bound line's pill");
        return found;
    });
    const at = pill.closest<HTMLElement>(".ws-row, .ws-member") ?? pill;
    // Rule 9: the linked line's link, at rest, is shown and drawn in the brand ink.
    const brand = resolvedColor(tab, "var(--mantine-primary-color-filled)");
    await rest();
    const shown = at.querySelector<HTMLElement>("[data-linked]");
    if (shown === null) {
        note(9, where, ["the linked line draws no linked link"]);
    } else {
        const ink = getComputedStyle(shown).color;
        if (!seen(shown, at)) {
            note(9, where, ["the linked line's link is hidden at rest"]);
        }
        if (ink !== brand) {
            note(9, where, [`the linked line's link is ${ink}, not the brand ink ${brand}`]);
        }
    }
    await press(pill);
    const dialog = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[role="group"][aria-label$=" binding"]');
        assert.isNotNull(found, "the link dialog is open");
        return found.closest<HTMLElement>("[data-popout-id]") ?? found;
    });
    if (linked.groups === true) {
        await waitFor(() => {
            assert.isNotNull(dialog.querySelector("[data-group-row]"), `${where} lists its groups`);
        });
    }
    await measure(where, dialog);
    note(9, where, fixedRows(dialog));
    const unlink = [...dialog.querySelectorAll<HTMLElement>('[data-testid="popout-header"] button')].find((button) =>
        /^Stop varying /.test(button.getAttribute("aria-label") ?? ""),
    );
    if (unlink === undefined) {
        note(9, where, ["its header has no unlink icon"]);
    }
    await closeAll();
}

/** The Models gallery (from the Shape list's Model...) and the Shader gallery (Effects' "+" > Shader). */
async function sweepGalleries(): Promise<void> {
    const { session, nodes } = await openGraph();
    // A Shape row, whose drop-down lists the Models.
    await session.styles.update(nodes, { set: { ...session.styles.get(nodes)?.set, "node.shape": "box" } });
    await session.styles.settled();
    const tab = await openStyle("Key people");
    await openShaderList(tab, "node");
    const shaders = await waitFor(() => {
        const found = document.querySelector<HTMLElement>("[data-popout-id]");
        assert.isNotNull(found, "the shader gallery");
        return found;
    });
    await measure("Shader gallery", shaders);
    await closeAll();
    const shape = await waitFor(() => {
        const found = tab.querySelector<HTMLElement>('[data-value-listbox="node.shape"]');
        assert.isNotNull(found, "the Shape drop-down");
        return found;
    });
    await press(shape);
    await userEvent.click(page.getByRole("combobox", { name: "Node shape section", exact: true }));
    await userEvent.click(page.getByRole("option", { name: "Models", exact: true }));
    await userEvent.click(
        page.getByRole("group", { name: "Node shape values" }).getByRole("option", { name: "Model..." }),
    );
    const models = await screen.findByRole("dialog", { name: "Models" });
    await measure("Models gallery", models);
    await closeAll();
}

/** Graph settings, beside a graph of two nodes. */
async function sweepGraphSettings(): Promise<void> {
    const store = createWorkspaceStore({ project: { name: "Pair", id: 1 }, inspected: { kind: "graph" } });
    render(<Workspace store={store} />);
    const element = await waitFor(() => {
        const found = document.querySelector("graphty-element");
        assert.isDefined(found?.session);
        return found;
    });
    await element?.session.data.addNodes([{ id: "a" }, { id: "b" }]);
    await userEvent.click(page.getByRole("tab", { name: "Style", exact: true }).first());
    const panel = await waitFor(() => {
        const found = document.querySelector<HTMLElement>("[data-graph-settings-v2]");
        assert.isNotNull(found);
        return found;
    });
    await measure("Graph settings", panel);
    note(6, "Graph settings", graphSectionsOff(panel));
    // Rule 4: choices whose options have no common-knowledge icon are drop-downs.
    for (const name of ["Lighting", "Quality", "Motion"]) {
        if (within(panel).queryByRole("radiogroup", { name }) !== null) {
            note(4, "Graph settings", [`${name} is grouped buttons, not a drop-down`]);
        }
        if (within(panel).queryByRole("combobox", { name }) === null) {
            note(4, "Graph settings", [`${name} is no drop-down`]);
        }
    }
}

describe("Style panel v2's layout rules (owner, 2026-12-03)", () => {
    withFeatures(["file-styles", "style-panel-v2"]);

    // The sweep measures every surface, a few things to a test so a part can be run alone (`-t "sweep node"`); each
    // rule's test below reads what the sweep found. (Not a beforeAll: the file's experiments switch on per test.)
    for (const side of ["node", "edge"] as const) {
        const things = thingsOf(side);
        for (let at = 0; at < things.length; at += CHUNK) {
            const chunk = things.slice(at, at + CHUNK);
            it(`sweep ${side}: ${chunk.map(({ thing }) => thing.id).join(", ")}`, async () => {
                const { session, nodes, edges } = await openGraph();
                const layer = side === "node" ? nodes : edges;
                const name = side === "node" ? "Key people" : "Links";
                await walkSide(
                    session,
                    side,
                    layer,
                    name,
                    chunk.filter(({ thing }) => !only2d(thing)),
                );
                // The things graphty-element draws only in 2D, which the panel shows only there.
                const flat = chunk.filter(({ thing }) => only2d(thing));
                if (flat.length > 0) {
                    await switchView("2D");
                    await walkSide(session, side, layer, name, flat);
                }
            });
        }
    }

    for (const linked of LINK_CASES) {
        it(`sweep the link dialog: ${linked.link} by ${linked.field.source}`, async () => {
            await sweepLinkDialog(linked);
        });
    }

    it("sweep the + menus", async () => {
        await openGraph();
        const tab = await openStyle("Key people");
        for (const side of ["node", "edge"] as const) {
            await showKind(side);
            await plusMenus(tab, side);
        }
    });

    it("sweep the Models and Shader galleries", async () => {
        await sweepGalleries();
    });

    it("sweep Graph settings", async () => {
        await sweepGraphSettings();
    });

    for (const [rule, text] of Object.entries(RULES)) {
        it(`rule ${rule}, ${text}`, () => {
            assert.isAbove(MEASURED.lines, 0, "the sweep tests above ran and read lines");
            if (rule === "10") {
                assert.isAbove(TIPPED.size, 0, "the sweep read icon buttons' tooltips");
            }
            const found = FOUND.get(Number(rule)) ?? [];
            assert.deepEqual(found, [], `rule ${rule} broken in ${String(found.length)} places:\n${found.join("\n")}`);
        });
    }
});
