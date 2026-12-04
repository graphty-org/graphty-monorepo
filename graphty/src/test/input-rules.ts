/**
 * Measures an open input surface (a pop-over, dialog, panel or form) against the owner's input
 * rules (design/ui/input-rules.md) from the DOM alone: element boxes, roles and classes. A test
 * opens the surface by real input, then asserts on what this returns.
 */

import { compactThemeOverride } from "@graphty/compact-mantine";
import { vi } from "vitest";
import { userEvent } from "vitest/browser";

import { act } from "./test-utils";

/** What a control is, for the rules: anything a reader types in, picks or presses. */
const CONTROL_SELECTOR = [
    "input:not([type=hidden])",
    "select",
    "textarea",
    "button",
    '[role="button"]',
    '[role="slider"]',
    '[role="combobox"]',
    '[role="switch"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="tab"]',
    '[role="radiogroup"]',
    '[role="tablist"]',
].join(", ");

/** A group read as one control: its parts are not counted again. */
const GROUP_SELECTOR = '[role="radiogroup"], [role="tablist"], .mantine-SegmentedControl-root';

/**
 * Header parts that are no line (the rules: the "..." sits in the header and is no line; the close
 * button, a Popout's or a Modal's, is chrome). A Popout header's tab strip is a line, so it is not here.
 */
const DEFAULT_IGNORE = ".cm-popout-close, .cm-popout-actions, .mantine-Modal-close";

/**
 * Open pickers that are not a pop-over level (the owner, 2026-11-24: dedicated components may open
 * third): a drop-down's list, a menu, a Mantine popover dropdown (color and file pickers), a tooltip.
 */
const DEFAULT_DEDICATED = '[role="listbox"], [role="menu"], .mantine-Popover-dropdown, .mantine-Combobox-dropdown';

/** Mantine's input components. One the compact-mantine theme does not style is raw Mantine. */
const MANTINE_INPUTS = [
    "AngleSlider",
    "Autocomplete",
    "Checkbox",
    "Chip",
    "ColorInput",
    "ColorPicker",
    "FileInput",
    "JsonInput",
    "MultiSelect",
    "NativeSelect",
    "NumberInput",
    "PasswordInput",
    "PillsInput",
    "PinInput",
    "Radio",
    "RangeSlider",
    "Rating",
    "SegmentedControl",
    "Select",
    "Slider",
    "Switch",
    "TagsInput",
    "Textarea",
    "TextInput",
];

const THEMED = new Set(Object.keys(compactThemeOverride.components ?? {}));

/** The Mantine inputs compact-mantine's theme leaves unstyled, so a surface must not use them. */
export const RAW_MANTINE_INPUTS: readonly string[] = MANTINE_INPUTS.filter((name) => !THEMED.has(name));

/** Options for {@link measureSurface}. */
export interface MeasureOptions {
    /** Controls matching this are not counted as rows (default: the Popout close and header actions). */
    readonly ignore?: string;
    /** Empty fields matching this may start empty (default: search boxes). */
    readonly mayBeEmpty?: string;
}

/** What {@link measureSurface} found. Every list holds the offending elements, empty when none. */
export interface SurfaceMeasure {
    /** Lines from top to bottom: controls whose boxes overlap vertically count once. */
    readonly rows: number;
    /** Inputs whose name sits to the left of their box instead of above it. */
    readonly labelsLeftOfInput: readonly HTMLElement[];
    /** Buttons with no words and no accessible name. */
    readonly unnamedIconButtons: readonly HTMLElement[];
    /** Text and number fields with no value that show only a placeholder, and one-of groups with none chosen. */
    readonly emptyInputs: readonly HTMLElement[];
    /** Unthemed Mantine inputs, by component name (see {@link RAW_MANTINE_INPUTS}). */
    readonly rawMantine: readonly string[];
}

/**
 * @param element - an element.
 * @returns whether the reader sees it: it has a box and is not hidden.
 */
function isShown(element: Element): boolean {
    const box = element.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) {
        return false;
    }
    const style = getComputedStyle(element);
    return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0;
}

/**
 * @param surface - the surface.
 * @param ignore - controls to leave out.
 * @returns the controls the reader sees, a group counted once.
 */
function controlsOf(surface: HTMLElement, ignore: string): HTMLElement[] {
    return [...surface.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)].filter((control) => {
        if (control.closest(ignore) !== null || !isShown(control)) {
            return false;
        }
        const group = control.parentElement?.closest(GROUP_SELECTOR);
        return group === null || group === undefined || !surface.contains(group);
    });
}

/**
 * Counts lines: a control whose vertical middle falls inside the current line joins it.
 * @param controls - the controls.
 * @returns the number of lines.
 */
function countRows(controls: readonly HTMLElement[]): number {
    const boxes = controls.map((control) => control.getBoundingClientRect()).sort((a, b) => a.top - b.top);
    let rows = 0;
    let bottom = Number.NEGATIVE_INFINITY;
    for (const box of boxes) {
        const middle = box.top + box.height / 2;
        if (middle > bottom) {
            rows += 1;
            ({ bottom } = box);
        } else {
            bottom = Math.max(bottom, box.bottom);
        }
    }
    return rows;
}

/**
 * @param control - a control.
 * @returns the elements that name it on screen: its labels and the elements aria-labelledby names.
 */
function namesOf(control: HTMLElement): HTMLElement[] {
    const labels =
        control instanceof HTMLInputElement ||
        control instanceof HTMLTextAreaElement ||
        control instanceof HTMLSelectElement
            ? [...(control.labels ?? [])]
            : [];
    const ids = (control.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter((id) => id !== "");
    const byId = ids.map((id) => document.getElementById(id)).filter((name): name is HTMLElement => name !== null);
    return [...labels, ...byId].filter((name) => !name.contains(control) && isShown(name));
}

/**
 * @param control - a control.
 * @returns whether one of its names sits left of its box, on the same line.
 */
function isLabelledFromLeft(control: HTMLElement): boolean {
    const box = control.getBoundingClientRect();
    return namesOf(control).some((name) => {
        const label = name.getBoundingClientRect();
        const sameLine = label.bottom > box.top + 1 && label.top < box.bottom - 1;
        return sameLine && label.right <= box.left + 1;
    });
}

/**
 * @param button - a button.
 * @returns whether it has no words and no accessible name.
 */
function isUnnamed(button: HTMLElement): boolean {
    if (button.textContent.trim() !== "") {
        return false;
    }
    if ((button.getAttribute("aria-label") ?? "").trim() !== "" || (button.getAttribute("title") ?? "").trim() !== "") {
        return false;
    }
    return namesOf(button).every((name) => name.textContent.trim() === "");
}

/**
 * @param control - a control.
 * @param mayBeEmpty - fields allowed to start empty.
 * @returns whether it shows nothing where a value belongs.
 */
function isEmpty(control: HTMLElement, mayBeEmpty: string): boolean {
    if (control.matches(mayBeEmpty)) {
        return false;
    }
    if (control.matches('[role="radiogroup"]')) {
        return control.querySelector('input:checked, [aria-checked="true"]') === null;
    }
    if (control.classList.contains("mantine-SegmentedControl-root")) {
        return control.querySelector("input:checked") === null;
    }
    const field = control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement ? control : null;
    if (field === null || (field instanceof HTMLInputElement && !["text", "number", ""].includes(field.type))) {
        return false;
    }
    return field.value === "" && field.placeholder !== "";
}

/**
 * Measures an open surface against the input rules.
 * @param surface - the open pop-over, dialog or panel.
 * @param options - what to leave out.
 * @returns the measurements.
 */
export function measureSurface(surface: HTMLElement, options: MeasureOptions = {}): SurfaceMeasure {
    const ignore = options.ignore ?? DEFAULT_IGNORE;
    const mayBeEmpty = options.mayBeEmpty ?? '[type="search"], [role="searchbox"]';
    const controls = controlsOf(surface, ignore);
    const groups = [...surface.querySelectorAll<HTMLElement>(GROUP_SELECTOR)].filter(isShown);
    const rawMantine = new Set<string>();
    for (const name of RAW_MANTINE_INPUTS) {
        if (surface.querySelector(`.mantine-${name}-root`) !== null) {
            rawMantine.add(name);
        }
    }
    return {
        rows: countRows(controls),
        labelsLeftOfInput: controls.filter(isLabelledFromLeft),
        unnamedIconButtons: controls.filter(
            (control) => control.matches('button, [role="button"]') && isUnnamed(control),
        ),
        emptyInputs: [...controls, ...groups.filter((group) => !controls.includes(group))].filter((control) =>
            isEmpty(control, mayBeEmpty),
        ),
        rawMantine: [...rawMantine],
    };
}

/**
 * Counts the pop-over levels open on the page: every shown dialog that is not a dedicated picker.
 * The page, sidebar or modal the surface sits on is level 0 and not counted unless it is a dialog
 * that is not modal (a Popout).
 * @param dedicated - open pickers that are no level (default: lists, menus and popover dropdowns).
 * @returns the number of pop-over levels open.
 */
export function openPopoverDepth(dedicated: string = DEFAULT_DEDICATED): number {
    return [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].filter(
        (dialog) => dialog.getAttribute("aria-modal") !== "true" && !dialog.matches(dedicated) && isShown(dialog),
    ).length;
}

// ------------------------------------------------------------------------------------------------
// The Style panel's layout rules (owner, 2026-12-03; design/ui/style-panel-v2/design.md, "Layout rules"). Each reads
// one open surface (the panel, a pop-over, the link dialog, Graph settings) from its DOM alone and returns what breaks
// its rule, one entry per offending line, empty when none.
// ------------------------------------------------------------------------------------------------

/** A Style panel line: a rubric line, a kind line, or a pop-over's strip. */
const LINE_SELECTOR = ".ws-row, .ws-member, [data-strip], .ws-line-pair";

/** A compact-mantine caption: a field's label above it, a group legend. */
const CAPTIONS = ".cm-legend-text, .cm-field-label, .cm-caption, .mantine-InputWrapper-label";

/** A line's buttons that are no link, settings or minus: a list's "+". */
const ADD_BUTTON = ".cm-section-add, .ws-row-add, [aria-label^='Add ']";

/**
 * @param element - an element.
 * @returns whether it has a box on the page.
 */
function laidOut(element: Element): boolean {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
}

/**
 * The lines of a surface, outermost only: a line inside another line is part of it.
 * @param surface - the surface.
 * @returns the lines that hold a control.
 */
export function layoutLines(surface: HTMLElement): HTMLElement[] {
    return [...surface.querySelectorAll<HTMLElement>(LINE_SELECTOR)].filter(
        (line) =>
            laidOut(line) && outerLineOf(line.parentElement) === null && line.querySelector(CONTROL_SELECTOR) !== null,
    );
}

/**
 * The line an element sits in: its nearest ancestor (or itself) that is a line drawn as a box. A pair's half draws no
 * box (display: contents), so what sits in it sits in the pair.
 * @param element - the element.
 * @returns the line, or null.
 */
function outerLineOf(element: Element | null): HTMLElement | null {
    for (let at = element?.closest<HTMLElement>(LINE_SELECTOR) ?? null; at !== null;) {
        if (laidOut(at)) {
            return at;
        }
        at = at.parentElement?.closest<HTMLElement>(LINE_SELECTOR) ?? null;
    }
    return null;
}

/**
 * A line's name for a finding: its data-line, else its first control's name.
 * @param line - the line.
 * @returns the name.
 */
export function lineName(line: HTMLElement): string {
    const control = line.querySelector(CONTROL_SELECTOR);
    return line.dataset.line ?? control?.getAttribute("aria-label") ?? line.textContent.trim().slice(0, 40);
}

/**
 * @param line - a line.
 * @returns its link, settings and minus buttons: the buttons in its 24 px slots, a list's "+" aside.
 */
export function slotButtons(line: HTMLElement): HTMLElement[] {
    return [...line.querySelectorAll<HTMLElement>(".ws-slot button")].filter(
        (button) =>
            laidOut(button) &&
            !button.matches(ADD_BUTTON) &&
            button.closest(".ws-slot")?.querySelector(ADD_BUTTON) === null,
    );
}

/**
 * Whether a reader sees an element: it and every ancestor up to the line are opaque and not hidden.
 * @param element - the element.
 * @param line - the line it sits in.
 * @returns whether it shows.
 */
export function seen(element: HTMLElement, line: HTMLElement): boolean {
    for (let at: HTMLElement | null = element; at !== null && at !== line.parentElement; at = at.parentElement) {
        const style = getComputedStyle(at);
        if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) {
            return false;
        }
    }
    return true;
}

/**
 * Rule 1, quiet at rest: with the pointer elsewhere and no focus or open pop-over in the line, its link, "..." and
 * minus are not seen, and each keeps its 24 px slot. A calculated line's link (`data-linked`) stays shown.
 * @param lines - the lines, read at rest.
 * @returns the lines that show a button at rest.
 */
export function loudAtRest(lines: readonly HTMLElement[]): string[] {
    return lines.flatMap((line) => {
        if (line.contains(document.activeElement) || line.querySelector('[aria-expanded="true"]') !== null) {
            return [];
        }
        const loud = slotButtons(line).filter(
            (button) =>
                button.closest("[data-linked]") === null && !button.hasAttribute("data-linked") && seen(button, line),
        );
        const narrow = [...line.querySelectorAll<HTMLElement>(".ws-slot")].filter(
            (slot) => laidOut(slot) && Math.round(slot.getBoundingClientRect().width) < 24,
        );
        return [
            ...loud.map((button) => `${lineName(line)}: "${button.getAttribute("aria-label") ?? ""}" shows at rest`),
            ...narrow.map(() => `${lineName(line)}: a slot narrower than 24 px`),
        ];
    });
}

/**
 * Rule 1, the other half: hovered, a line shows its link, "..." and minus.
 * @param line - the line, hovered.
 * @returns what stays hidden.
 */
export function quietOnHover(line: HTMLElement): string[] {
    return (
        slotButtons(line)
            // In a pair, the half hovered shows its buttons (rule 8): the other half's stay hidden.
            .filter((button) => button.closest(".ws-line-pair > .ws-row")?.matches(":hover") ?? true)
            .filter((button) => !seen(button, line))
            .map((button) => `${lineName(line)}: "${button.getAttribute("aria-label") ?? ""}" hidden on hover`)
    );
}

/**
 * The color a CSS color expression resolves to in a surface, as computed styles report it.
 * @param surface - where it is read.
 * @param color - the expression ("var(--cm-bg-selected)").
 * @returns its rgb() form.
 */
export function resolvedColor(surface: HTMLElement, color: string): string {
    const probe = document.createElement("span");
    probe.style.background = color;
    surface.append(probe);
    const resolved = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return resolved;
}

/**
 * Rule 2: the row whose pop-over is open looks selected: the line holding the button that opened it is drawn in the
 * selected-row fill.
 * @param opener - the button whose pop-over is open.
 * @param selected - the selected-row fill, resolved.
 * @returns what is not drawn selected.
 */
export function notSelected(opener: HTMLElement, selected: string): string[] {
    const line = opener.closest<HTMLElement>(LINE_SELECTOR);
    if (line === null) {
        return [`"${opener.getAttribute("aria-label") ?? ""}" sits in no line`];
    }
    // The box a reader sees: a pair's half draws no box of its own (display: contents), so its pair is the row.
    let drawn: HTMLElement = line;
    while (getComputedStyle(drawn).display === "contents" && drawn.parentElement !== null) {
        drawn = drawn.parentElement;
    }
    const fill = getComputedStyle(drawn).backgroundColor;
    return fill === selected
        ? []
        : [
              `${lineName(line)}: its row is ${fill} while "${opener.getAttribute("aria-label") ?? ""}" is open, not ${selected}`,
          ];
}

/**
 * Two boxes side by side on one line.
 * @param a - the first.
 * @param b - the second.
 * @returns whether b starts right of a and they share their line.
 */
function sideBySide(a: DOMRect, b: DOMRect): boolean {
    return b.left >= a.right - 1 && b.top < a.bottom && b.bottom > a.top;
}

/** Rule 3's column: the 152 px control area is two 72 px columns with an 8 px gap. */
export const COLUMN = 72;

/** Rule 3's gap between the two columns. */
const COLUMN_GAP = 8;

/**
 * Rule 3, the two-column grid: two controls sharing a line (a pair, a slider and its number) take the two 72 px columns,
 * 8 px apart, and an icon group starts on a column and ends inside one.
 * @param lines - the lines.
 * @returns the lines whose two controls are not the two columns, and the icon groups off them.
 */
export function offGrid(lines: readonly HTMLElement[]): string[] {
    return lines.flatMap((line) => {
        const halves = [...line.querySelectorAll<HTMLElement>(".ws-line-pair > .ws-row .ws-field-control")].filter(
            laidOut,
        );
        const slider = line.querySelector<HTMLElement>('[role="slider"]');
        const number = slider === null ? null : line.querySelector<HTMLElement>('input:not([type="hidden"])');
        const sliderRoot = slider?.closest<HTMLElement>(".mantine-Slider-root") ?? null;
        const number_ = number?.closest<HTMLElement>(
            ".mantine-NumberInput-root, .mantine-InputWrapper-root, .mantine-TextInput-root",
        );
        let pair: HTMLElement[] = [];
        if (halves.length === 2) {
            pair = halves;
        } else if (sliderRoot !== null && number !== null && laidOut(sliderRoot) && laidOut(number)) {
            pair = [sliderRoot, number_ ?? number];
        }
        if (pair.length !== 2) {
            return [];
        }
        const [a, b] = pair.map((each) => each.getBoundingClientRect());
        const gap = b.left - a.right;
        const columns = Math.abs(a.width - COLUMN) <= 0.5 && Math.abs(b.width - COLUMN) <= 0.5;
        return sideBySide(a, b) && columns && Math.abs(gap - COLUMN_GAP) <= 0.5
            ? []
            : [
                  `${lineName(line)}: ${String(Math.round(a.width))} and ${String(Math.round(b.width))} px, ${String(Math.round(gap))} apart`,
              ];
    });
}

/**
 * Rule 3 in the link dialog: two choices on one line (a number's Operation and its Scale) are the two 72 px columns,
 * 8 px apart.
 * @param surface - the surface.
 * @returns the pairs off the columns.
 */
export function pairsOffGrid(surface: HTMLElement): string[] {
    return [...surface.querySelectorAll<HTMLElement>("[data-pair]")].filter(laidOut).flatMap((pair) => {
        const halves = [...pair.children].filter(
            (each): each is HTMLElement => each instanceof HTMLElement && laidOut(each),
        );
        if (halves.length !== 2) {
            return [];
        }
        const [a, b] = halves.map((each) => each.getBoundingClientRect());
        const gap = b.left - a.right;
        const name = halves[0].querySelector(CAPTIONS)?.textContent.trim() ?? "a pair";
        return Math.abs(a.width - COLUMN) <= 0.5 &&
            Math.abs(b.width - COLUMN) <= 0.5 &&
            Math.abs(gap - COLUMN_GAP) <= 0.5
            ? []
            : [
                  `${name}: ${String(Math.round(a.width))} and ${String(Math.round(b.width))} px, ${String(Math.round(gap))} apart`,
              ];
    });
}

/**
 * Rule 3, icon groups use the columns: a line's group of icon segments starts at the left of the first or the second
 * 72 px column of its control area and ends inside the area.
 * @param lines - the lines.
 * @returns the icon groups off the columns.
 */
export function iconGroupsOffGrid(lines: readonly HTMLElement[]): string[] {
    return lines.flatMap((line) =>
        [...line.querySelectorAll<HTMLElement>(".mantine-SegmentedControl-root")]
            .filter((root) => laidOut(root) && root.closest(".ws-field-control") !== null)
            .flatMap((root) => {
                const area = root.closest<HTMLElement>(".ws-field-control")?.getBoundingClientRect();
                if (area === undefined) {
                    return [];
                }
                const box = root.getBoundingClientRect();
                const at = box.left - area.left;
                const onColumn = Math.abs(at) <= 0.5 || Math.abs(at - (COLUMN + COLUMN_GAP)) <= 0.5;
                const inside = box.right <= area.right + 0.5;
                return onColumn && inside
                    ? []
                    : [
                          `${lineName(line)}: icon group at ${String(Math.round(at))} px in a ${String(Math.round(area.width))} px area, ${String(Math.round(box.width))} wide`,
                      ];
            }),
    );
}

/**
 * Rule 4: grouped buttons are one row of icons; outside a pop-over's tab strip, a choice whose options are not icons
 * is a drop-down.
 * @param surface - the surface.
 * @returns the grouped-button lines that stack or show words.
 */
export function groupsNotOneRow(surface: HTMLElement): string[] {
    return [...surface.querySelectorAll<HTMLElement>(".mantine-SegmentedControl-root")]
        .filter((root) => laidOut(root) && root.closest("[data-strip]") === null)
        .flatMap((root) => {
            const controls = [...root.querySelectorAll<HTMLElement>(".mantine-SegmentedControl-control")].filter(
                laidOut,
            );
            const tops = new Set(controls.map((each) => Math.round(each.getBoundingClientRect().top)));
            const worded = controls.filter((each) => visibleWords(each) !== "");
            const iconless = controls.filter((each) => each.querySelector("svg") === null);
            const name = root.getAttribute("aria-label") ?? root.querySelector("input")?.name ?? "segments";
            // Its share: the line's control area (or, outside a line, its parent).
            const share = (root.closest(".ws-field-control") ?? root.parentElement)?.getBoundingClientRect();
            const over = share !== undefined && root.getBoundingClientRect().right > share.right + 0.5;
            return [
                ...(tops.size > 1 ? [`${name}: its buttons stack on ${String(tops.size)} rows`] : []),
                ...(worded.length > 0 ? [`${name}: buttons show words (${worded.map(visibleWords).join(", ")})`] : []),
                ...(iconless.length > 0 ? [`${name}: ${String(iconless.length)} buttons have no icon`] : []),
                ...(over ? [`${name}: its buttons do not fit their share`] : []),
            ];
        });
}

/**
 * @param element - an element.
 * @returns the words a reader sees in it, a visually hidden name aside.
 */
export function visibleWords(element: HTMLElement): string {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const words: string[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const parent = node.parentElement;
        const text = node.textContent?.trim() ?? "";
        if (parent === null || text === "" || !laidOut(parent)) {
            continue;
        }
        const box = parent.getBoundingClientRect();
        const style = getComputedStyle(parent);
        // Mantine's VisuallyHidden is a 1 px clipped box.
        if (box.width <= 1 || box.height <= 1 || style.clipPath !== "none" || style.clip.startsWith("rect")) {
            continue;
        }
        words.push(text);
    }
    return words.join(" ");
}

/** Rule 5's line: 32 px, and 16 more for a caption over the control. */
const LINE = 32;

/** Rule 5's caption band. */
const CAPTION = 16;

/** Rule 5's space under a section's last line. */
const SECTION_END = 12;

/**
 * The box around a line's own controls (fields, buttons, a checkbox's box, a slider), its captions and slots aside.
 * @param line - the line.
 * @returns the box, or undefined for a line with no control laid out.
 */
function controlBox(line: HTMLElement): DOMRect | undefined {
    const elements = [...line.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)].filter(
        (each) => laidOut(each) && each.closest(".ws-slot") === null && each.getBoundingClientRect().height >= 8,
    );
    // A checkbox is its body: its box and its words, whose input reaches past them for a finger. A field is its drawn
    // box, around an input inset by its border.
    const boxes = elements.map((each) =>
        (each.closest(".mantine-Checkbox-body, .mantine-Input-wrapper") ?? each).getBoundingClientRect(),
    );
    if (boxes.length === 0) {
        return undefined;
    }
    const top = Math.min(...boxes.map((box) => box.top));
    const bottom = Math.max(...boxes.map((box) => box.bottom));
    return new DOMRect(0, top, 1, bottom - top);
}

/**
 * The caption over a line's control, if it has one.
 * @param line - the line.
 * @param box - its controls' box.
 * @returns the caption's box, or undefined.
 */
function captionOver(line: HTMLElement, box: DOMRect): DOMRect | undefined {
    return [...line.querySelectorAll<HTMLElement>(CAPTIONS)]
        .filter((caption) => laidOut(caption) && caption.getBoundingClientRect().bottom <= box.top + 0.5)
        .map((caption) => caption.getBoundingClientRect())
        .at(0);
}

/**
 * Rule 5, one spacing beat: a line is 32 px tall, its 24 px control 4 px from its top and bottom; with a caption it is
 * 48, the caption's 16 px band at its top, 4 px, the control, 4 px. Stacked lines abut, so stacked controls are 8 px
 * apart (the beat), and a caption's band starts 4 px under the control above.
 * @param lines - the lines, top to bottom.
 * @returns the lines that are another height, hold their control elsewhere, or stand apart from the line above.
 */
export function offBeat(lines: readonly HTMLElement[]): string[] {
    const found: string[] = [];
    const px = (n: number): string => String(Math.round(n));
    let before: HTMLElement | undefined;
    for (const line of lines) {
        const box = controlBox(line);
        if (box === undefined) {
            continue;
        }
        const lineBox = line.getBoundingClientRect();
        const caption = captionOver(line, box) !== undefined;
        // A label's Location grid (compact-mantine's AlignmentMatrix, 3 x 3 places) is the one control taller than
        // 24 px: its line is its height and the same 4 px above and below.
        const grid = [...line.querySelectorAll<HTMLElement>(".cm-align")].find(laidOut)?.getBoundingClientRect().height;
        const tall = (grid === undefined ? LINE : grid + 8) + (caption ? CAPTION : 0);
        const above = box.top - lineBox.top;
        const under = lineBox.bottom - box.bottom;
        const name = lineName(line);
        if (Math.abs(lineBox.height - tall) > 0.5) {
            found.push(`${name}: ${px(lineBox.height)} px tall, not ${String(tall)}`);
        } else if (Math.abs(above - (caption ? CAPTION + 4 : 4)) > 0.5 || Math.abs(under - 4) > 0.5) {
            found.push(`${name}: its control is ${px(above)} px under its top and ${px(under)} over its bottom`);
        }
        if (before !== undefined && line.parentElement === before.parentElement) {
            const gap = lineBox.top - before.getBoundingClientRect().bottom;
            if (gap > -0.5 && Math.abs(gap) > 0.5) {
                found.push(`${name}: ${px(gap)} px under ${lineName(before)}, not on the beat`);
            }
        }
        before = line;
    }
    return found;
}

/** A section of a surface (compact-mantine's ControlSection): a Style panel section, a Graph settings section. */
const SECTION_SELECTOR = "[data-testid='control-section']";

/**
 * Rule 5, the end of a section: 12 px under its last line, to the section's edge.
 * @param surface - the surface.
 * @returns the sections that end another distance under their last line.
 */
export function sectionEndsOff(surface: HTMLElement): string[] {
    return [surface, ...surface.querySelectorAll<HTMLElement>(SECTION_SELECTOR)]
        .filter(
            (section) =>
                section.matches(SECTION_SELECTOR) &&
                laidOut(section) &&
                section.parentElement?.closest(SECTION_SELECTOR) === null,
        )
        .flatMap((section) => {
            const last = layoutLines(section).at(-1);
            if (last === undefined) {
                return [];
            }
            const edge =
                section.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(section).borderBottomWidth);
            const under = edge - last.getBoundingClientRect().bottom;
            const name =
                section.closest<HTMLElement>("[data-section]")?.dataset.section ??
                section.querySelector(CAPTIONS)?.textContent.trim() ??
                "section";
            return Math.abs(under - SECTION_END) <= 0.5
                ? []
                : [`${name}: ${String(Math.round(under))} px under its last line (${lineName(last)}), not 12`];
        });
}

/**
 * Rule 6, Graph settings' sections: one level of names (no group heading over captioned lines), checkboxes last in
 * their section, and Smallest node beside Smallest edge.
 * @param panel - Graph settings.
 * @returns what breaks it.
 */
export function graphSectionsOff(panel: HTMLElement): string[] {
    const found: string[] = [];
    for (const group of panel.querySelectorAll<HTMLElement>('[data-testid="control-group"]')) {
        const inner = group.querySelector('[data-testid="control-group-content"] [data-testid="control-group-label"]');
        const label = group.querySelector('[data-testid="control-group-label"]');
        if (inner !== null && laidOut(group) && label !== null && label.textContent.trim() !== "") {
            found.push(`"${label.textContent.trim()}" is a heading over captioned lines`);
        }
    }
    const sections = [...panel.querySelectorAll<HTMLElement>("section, [data-testid='control-section']")].filter(
        (each) => each.parentElement?.closest("section, [data-testid='control-section']") === null,
    );
    for (const section of sections) {
        let checkboxSeen = false;
        for (const line of layoutLines(section)) {
            const box = line.querySelector('input[type="checkbox"]') !== null;
            if (checkboxSeen && !box) {
                found.push(`${lineName(line)} comes after a checkbox`);
            }
            checkboxSeen ||= box;
        }
    }
    const node = panel.querySelector<HTMLElement>('input[aria-label="Smallest node"]');
    const edge = panel.querySelector<HTMLElement>('input[aria-label="Smallest edge"]');
    if (node === null || edge === null || !sideBySide(node.getBoundingClientRect(), edge.getBoundingClientRect())) {
        found.push("Smallest node and Smallest edge are not a pair on one line");
    }
    return found;
}

/**
 * Rule 7, captions name things: each control of a pair has its own caption naming it, never one caption naming both
 * ("W / H", "X / Y").
 * @param surface - the surface.
 * @returns the captions that name two things.
 */
export function captionsNamingTwo(surface: HTMLElement): string[] {
    return [...surface.querySelectorAll<HTMLElement>(CAPTIONS)]
        .filter((caption) => laidOut(caption) && / \/ /.test(caption.textContent))
        .map((caption) => `"${caption.textContent.trim()}"`);
}

/**
 * Rule 8's split list: pairs of settings a layer sets, links and removes apart, by their controls' names. Each pair
 * sharing one line breaks the rule.
 */
const SPLIT: readonly (readonly [RegExp, RegExp])[] = [
    [/(^|\s)(w|width)$/i, /(^|\s)(h|height)$/i],
    [/\bshape$/i, /\bsize$/i],
    [/\bwidth$/i, /\bpattern$/i],
    [/\bsize$/i, /\bweight$/i],
    [/\bunit$/i, /\brun align$/i],
    [/\bopacity$/i, /\bline height$/i],
    [/\bbox$/i, /\balign$/i],
    [/\bshift of$/i, /\bgap of$/i],
    [/\bmin size$/i, /\bmin node$/i],
    [/\bwidth$/i, /\bopacity$/i],
    [/\bwidth$/i, /\bstyle$/i],
    [/\bup$/i, /\bturn$/i],
    [/\blight$/i, /\bwireframe$/i],
];

/**
 * Rule 8, one inheritance per line: two settings a layer holds apart never share a line, and a line has one minus.
 * @param lines - the lines.
 * @returns the lines that hold two settings.
 */
export function twoSettingsShared(lines: readonly HTMLElement[]): string[] {
    return lines.flatMap((line) => {
        const own = (each: Element): boolean => (outerLineOf(each) ?? line) === line;
        const names = [
            ...line.querySelectorAll<HTMLElement>("input, [role='combobox'], [role='radiogroup'], [role='slider']"),
        ]
            .filter((each) => own(each) && laidOut(each.closest(".mantine-SegmentedControl-root") ?? each))
            .map((each) => each.getAttribute("aria-label") ?? "")
            .filter((name) => name !== "");
        const minus = [...line.querySelectorAll<HTMLElement>("button[aria-label^='Remove ']")].filter(
            (each) => own(each) && laidOut(each),
        );
        // A number's Unit picks which value the number writes, so it is part of the number's setting and shares its line.
        const unitAlone =
            names.length > 0 &&
            names.every((name) => / unit$/i.test(name)) &&
            line.closest(".ws-line-pair") === null &&
            line.parentElement?.closest(".ws-line-pair") === null;
        const shared = SPLIT.filter(
            ([a, b]) => names.some((n) => a.test(n)) && names.some((n) => b.test(n)) && new Set(names).size > 1,
        );
        // A color and its opacity are two lines: the color's own opacity box off, no opacity control beside it.
        const color = [...line.querySelectorAll<HTMLElement>(".cm-paint-hex")].some(
            (each) => own(each) && laidOut(each),
        );
        const opacity = [
            ...line.querySelectorAll<HTMLElement>(
                "[data-testid='compact-color-input-opacity'], input[aria-label], [role='slider'][aria-label]",
            ),
        ].some(
            (each) =>
                own(each) &&
                laidOut(each) &&
                (each.dataset.testid === "compact-color-input-opacity" ||
                    /opacity$/i.test(each.getAttribute("aria-label") ?? "")),
        );
        return [
            ...(color && opacity ? [`${lineName(line)}: a color and its opacity on one line`] : []),
            ...shared.map(
                ([a, b]) => `${lineName(line)}: ${names.filter((n) => a.test(n) || b.test(n)).join(" | ")} on one line`,
            ),
            ...(minus.length > 1 ? [`${lineName(line)}: ${String(minus.length)} minus buttons`] : []),
            ...(unitAlone ? [`${lineName(line)}: a Unit on a line of its own, apart from its number`] : []),
        ];
    });
}

/**
 * Rule 9: a link's list holds where a value can come from, never a "Fixed ..." row (unlink returns a value to fixed).
 * @param list - the open link list.
 * @returns its "Fixed ..." rows.
 */
export function fixedRows(list: HTMLElement): string[] {
    return [...list.querySelectorAll<HTMLElement>('[role="option"], [role="menuitem"], [role="menuitemradio"], button')]
        .filter(
            (row) =>
                laidOut(row) &&
                /^(Fixed\b|Calculate(\.\.\.|\u2026)$)/.test(
                    visibleWords(row) || (row.getAttribute("aria-label") ?? ""),
                ),
        )
        .map((row) => `"${visibleWords(row) || (row.getAttribute("aria-label") ?? "")}"`);
}

/**
 * Rule 9 on a "+" menu: it adds things, never a kind of value: no "Fixed ...", "Calculated" or "Formatted string" item.
 * @param menu - the open menu.
 * @returns the items that pick fixed or calculated.
 */
export function valueKindItems(menu: HTMLElement): string[] {
    return [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .filter((item) => laidOut(item) && /^(Fixed\b|Calculated?\b|Formatted string\b)/.test(visibleWords(item)))
        .map((item) => `"${visibleWords(item)}" is a menu item`);
}

/**
 * Rule 9 on a data entry: its value is its line with a link, never Field / Graph / Value tabs or grouped buttons.
 * @param surface - the surface.
 * @returns the Field, Graph or Value choices it shows.
 */
export function entryTabs(surface: HTMLElement): string[] {
    return [
        ...surface.querySelectorAll<HTMLElement>(
            '[role="tab"], [role="radio"], .mantine-SegmentedControl-control, .mantine-SegmentedControl-input',
        ),
    ]
        .filter((each) => {
            const name = (each.getAttribute("aria-label") ?? visibleWords(each)) || (each.getAttribute("value") ?? "");
            return /^(Field|Graph|Value)$/.test(name.trim());
        })
        .map(
            (each) =>
                `a "${(each.getAttribute("aria-label") ?? visibleWords(each)) || (each.getAttribute("value") ?? "")}" tab`,
        );
}

/** The words a dialog's commit buttons keep (rule 10's exception). */
const COMMIT_WORDS = new Set(["Done", "OK", "Cancel", "Apply", "Save", "Close"]);

/**
 * Rule 10, buttons are icons: no button shows words, and each is named for its tooltip and a screen reader. A drop-down
 * or menu entry, a field-like button showing a value (it opens a list), a tile or a tab is no button here.
 * @param surface - the surface.
 * @returns the buttons that show words.
 */
export function wordedButtonsIn(surface: HTMLElement): string[] {
    return [...surface.querySelectorAll<HTMLElement>("button, [role='button']")]
        .filter(
            (button) =>
                laidOut(button) &&
                button.closest(
                    '[role="menu"], [role="listbox"], [role="tablist"], [data-strip], .mantine-SegmentedControl-root',
                ) === null &&
                button.getAttribute("role") !== "tab" &&
                button.getAttribute("aria-haspopup") !== "listbox" &&
                !button.matches(
                    ".ws-value-listbox, .ws-gradient-button, .cm-tile-button, [data-tile], .mantine-Input-input, [class*='Combobox'], [class*='Pill'], [class*='Accordion'], [class*='Chip']",
                ),
        )
        .map((button) => ({ button, words: visibleWords(button) }))
        .filter(({ words }) => words !== "" && !COMMIT_WORDS.has(words))
        .map(({ button, words }) => `"${words}" (${button.getAttribute("aria-label") ?? "no name"})`);
}

/**
 * Rule 10's icon buttons: each button a reader sees with no words of its own, which must carry a hover tooltip and a
 * name. A drop-down's or menu's entries, a tab and a dialog's commit buttons are no icon button.
 * @param surface - the surface.
 * @returns the icon buttons, and those with no name.
 */
export function iconButtonsIn(surface: HTMLElement): { readonly buttons: HTMLElement[]; readonly unnamed: string[] } {
    const buttons = [...surface.querySelectorAll<HTMLElement>("button, [role='button']")].filter(
        (button) =>
            laidOut(button) &&
            !(button as HTMLButtonElement).disabled &&
            button.closest('[role="menu"], [role="listbox"], [role="tablist"], .mantine-SegmentedControl-root') ===
                null &&
            button.getAttribute("role") !== "tab" &&
            // A pop-out header's own buttons (its actions and close) are compact-mantine's PopoutHeader, which draws
            // them without a tooltip; adding one changes compact-mantine, which waits on the owner's Figma approval.
            button.closest('[data-testid="popout-header"]') === null &&
            button.querySelector("svg") !== null &&
            visibleWords(button) === "",
    );
    return {
        buttons,
        unnamed: buttons
            .filter((button) => (button.getAttribute("aria-label") ?? "").trim() === "")
            .map((button) => `a ${button.className.split(" ")[0] ?? "button"} with no aria-label`),
    };
}

/** A color's hex code, as a list or summary would print it. */
const HEX = /#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/i;

/**
 * Rule 11, colors are shown as colors: no list, summary, chip or menu entry prints a hex code, or is named by one;
 * only a color picker's own entry field (an input) holds one.
 * @param surface - the surface.
 * @returns the hex codes shown as words.
 */
export function hexShown(surface: HTMLElement): string[] {
    const shown = visibleWords(surface).split(/\s+/);
    // A swatch's or summary's name is how a screen reader shows it: a color's word, not its code.
    const named = [...surface.querySelectorAll<HTMLElement>("button[aria-label], [role='button'][aria-label]")]
        .filter(laidOut)
        .map((button) => button.getAttribute("aria-label") ?? "");
    return [...new Set([...shown, ...named].filter((words) => HEX.test(words)))];
}

/**
 * Rule 12, buttons beside inputs: a line's link or settings button sits in its own slot after its control, never over
 * it, and the control is as wide hovered as at rest.
 * @param lines - the lines.
 * @param restWidths - each line's control width at rest, by line.
 * @returns the lines whose button covers the control or whose control changes width.
 */
export function buttonsOverInputs(
    lines: readonly HTMLElement[],
    restWidths?: ReadonlyMap<HTMLElement, number>,
): string[] {
    return lines.flatMap((line) => {
        const control = [...line.querySelectorAll<HTMLElement>(".ws-field-control")].find(
            (each) => laidOut(each) && (outerLineOf(each) ?? line) === line,
        );
        if (control === undefined) {
            return [];
        }
        const c = control.getBoundingClientRect();
        const over = slotButtons(line)
            .filter((button) => !control.contains(button))
            .filter((button) => {
                const b = button.getBoundingClientRect();
                return b.left < c.right - 1 && b.right > c.left + 1 && b.top < c.bottom && b.bottom > c.top;
            });
        const width = restWidths?.get(line);
        return [
            ...over.map((button) => `${lineName(line)}: "${button.getAttribute("aria-label") ?? ""}" over its input`),
            ...(width !== undefined && Math.abs(width - c.width) > 1
                ? [
                      `${lineName(line)}: its control is ${String(Math.round(width))} px at rest, ${String(Math.round(c.width))} hovered`,
                  ]
                : []),
        ];
    });
}

/**
 * Each line's control width, read at rest for {@link buttonsOverInputs}.
 * @param lines - the lines.
 * @returns the widths.
 */
export function controlWidths(lines: readonly HTMLElement[]): Map<HTMLElement, number> {
    return new Map(
        lines.flatMap((line) => {
            const control = [...line.querySelectorAll<HTMLElement>(".ws-field-control")].find(laidOut);
            return control === undefined ? [] : [[line, control.getBoundingClientRect().width] as const];
        }),
    );
}

/** compact-mantine's cold tooltip delay (design/figma-spec.md 8), stepped on a fake clock. */
const TOOLTIP_DELAY = 1000;

/**
 * The input rule that every button shows a hover tooltip (owner, 2026-11-27: "none of the button
 * groups have tool tips"): rests the pointer on every icon button (no words on its face) and every
 * option of a button group in the open surface, and lists those that open no tooltip. A button
 * whose face is its words is named by them and is not checked.
 *
 * The whole sweep runs on a fake setTimeout, so every open and close delay is stepped, never waited
 * out.
 * @param surface - the open pop-over, dialog or panel.
 * @param options - what to leave out (default: the Popout and Modal close and header actions).
 * @returns each button or option that opened no tooltip, by its name.
 */
export async function untippedButtons(surface: HTMLElement, options: MeasureOptions = {}): Promise<string[]> {
    const ignore = options.ignore ?? DEFAULT_IGNORE;
    const icons = [...surface.querySelectorAll<HTMLElement>('button, [role="button"]')].filter(
        (button) =>
            button.closest(ignore) === null &&
            button.closest(GROUP_SELECTOR) === null &&
            isShown(button) &&
            button.textContent.trim() === "" &&
            // A native title is the browser's own hover tooltip (compact-mantine's AdvancedButton).
            (button.getAttribute("title") ?? "").trim() === "" &&
            // The x on a value it removes (a pill's) is chrome, as a close button is.
            !button.matches(".mantine-Pill-remove"),
    );
    const segments = [...surface.querySelectorAll<HTMLElement>(".mantine-SegmentedControl-label")].filter(
        (option) => option.closest(ignore) === null && isShown(option),
    );
    const untipped: string[] = [];
    const step = async (): Promise<void> => {
        // Inside act, so the render a delay starts is committed, effects and all, when it returns.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(TOOLTIP_DELAY);
        });
    };
    // The surface's corner, where the pointer rests between controls.
    const rest = async (): Promise<void> => {
        // Forced: a tooltip still open may cover the corner until the step closes it.
        await userEvent.hover(surface, { position: { x: 1, y: 1 }, force: true });
        await step();
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
        for (const control of [...icons, ...segments]) {
            // From the corner, each time: the last tooltip closes, so it never covers this control
            // (the pointer would wait on it), and a tooltip mounted next is this control's. The pointer
            // enters the control even if an unhover left it inside (on the page's middle).
            await rest();
            // An option's label holds its words or icon: the pointer rests on them, where its tooltip sits.
            const target = control.querySelector(".cm-sc-tip, .mantine-SegmentedControl-innerLabel > *") ?? control;
            await userEvent.hover(target);
            await step();
            if (document.querySelector('[role="tooltip"]') === null) {
                untipped.push(control.getAttribute("aria-label") ?? control.textContent.trim());
            }
        }
        await rest();
    } finally {
        vi.useRealTimers();
    }
    return untipped;
}
