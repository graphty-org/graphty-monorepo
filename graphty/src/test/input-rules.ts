/**
 * Measures an open input surface (a pop-over, dialog, panel or form) against the owner's input
 * rules (design/ui/input-rules.md) from the DOM alone: element boxes, roles and classes. A test
 * opens the surface by real input, then asserts on what this returns.
 */

import { compactThemeOverride } from "@graphty/compact-mantine";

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
 * button is chrome). A Popout header's tab strip is a line, so it is not here.
 */
const DEFAULT_IGNORE = ".cm-popout-close, .cm-popout-actions";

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
const LINE_SELECTOR = ".ws-row, .ws-member, [data-strip]";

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
            line.parentElement?.closest(LINE_SELECTOR) === null &&
            laidOut(line) &&
            line.querySelector(CONTROL_SELECTOR) !== null,
    );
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
    return slotButtons(line)
        .filter((button) => !seen(button, line))
        .map((button) => `${lineName(line)}: "${button.getAttribute("aria-label") ?? ""}" hidden on hover`);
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
 * Rule 2: the row whose pop-over is open looks selected: the button that opened it is drawn in the selected-row fill.
 * @param opener - the button whose pop-over is open.
 * @param selected - the selected-row fill, resolved.
 * @returns what is not drawn selected.
 */
export function notSelected(opener: HTMLElement, selected: string): string[] {
    const fill = getComputedStyle(opener).backgroundColor;
    return fill === selected ? [] : [`"${opener.getAttribute("aria-label") ?? ""}" is ${fill}, not ${selected}`];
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

/**
 * Rule 3, the two-column grid: two controls sharing a line (a pair, a slider and its number) take two equal columns 8 px
 * apart.
 * @param lines - the lines.
 * @returns the lines whose two controls are not two equal columns 8 apart.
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
        const even = Math.abs(a.width - b.width) <= 2;
        return sideBySide(a, b) && even && Math.abs(gap - 8) <= 1
            ? []
            : [
                  `${lineName(line)}: ${String(Math.round(a.width))} and ${String(Math.round(b.width))} px, ${String(Math.round(gap))} apart`,
              ];
    });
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
            const name = root.getAttribute("aria-label") ?? root.querySelector("input")?.name ?? "segments";
            return [
                ...(tops.size > 1 ? [`${name}: its buttons stack on ${String(tops.size)} rows`] : []),
                ...(worded.length > 0 ? [`${name}: buttons show words (${worded.map(visibleWords).join(", ")})`] : []),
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

/**
 * Rule 5, one spacing beat: a line is at least 32 px tall, and stacked lines' controls are at least 8 px apart.
 * @param lines - the lines, top to bottom.
 * @returns the lines that are shorter or closer.
 */
export function offBeat(lines: readonly HTMLElement[]): string[] {
    const found: string[] = [];
    // The controls themselves (fields, buttons, a checkbox's box, a slider), their captions and slots aside: the box
    // around them all.
    const control = (line: HTMLElement): DOMRect | undefined => {
        const elements = [...line.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)].filter(
            (each) => laidOut(each) && each.closest(".ws-slot") === null && each.getBoundingClientRect().height >= 8,
        );
        // A checkbox is its body: its box and its words, whose input reaches past them for a finger.
        const boxes = elements.map((each) => (each.closest(".mantine-Checkbox-body") ?? each).getBoundingClientRect());
        if (boxes.length === 0) {
            return undefined;
        }
        const top = Math.min(...boxes.map((box) => box.top));
        const bottom = Math.max(...boxes.map((box) => box.bottom));
        return new DOMRect(0, top, 1, bottom - top);
    };
    let before: { line: HTMLElement; box: DOMRect } | undefined;
    for (const line of lines) {
        const field = line.querySelector<HTMLElement>(".ws-field") ?? line;
        const { height } = field.getBoundingClientRect();
        if (laidOut(field) && height < 31.5) {
            found.push(`${lineName(line)}: ${String(Math.round(height))} px tall`);
        }
        const box = control(line);
        if (box !== undefined && before !== undefined && box.top >= before.box.bottom - 1) {
            const gap = box.top - before.box.bottom;
            if (gap < 7.5 && line.parentElement === before.line.parentElement) {
                const at = (r: DOMRect): string => `${String(Math.round(r.top))}-${String(Math.round(r.bottom))}`;
                found.push(
                    `${lineName(line)}: ${String(Math.round(gap))} px under ${lineName(before.line)} (controls ${at(before.box)}, ${at(box)}; lines ${at(before.line.getBoundingClientRect())}, ${at(line.getBoundingClientRect())})`,
                );
            }
        }
        if (box !== undefined) {
            before = { line, box };
        }
    }
    return found;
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

/** A compact-mantine caption: a field's label above it, a group legend. */
const CAPTIONS = ".cm-legend-text, .cm-field-label, .cm-caption, .mantine-InputWrapper-label";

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
        const own = (each: Element): boolean => (each.parentElement?.closest(LINE_SELECTOR) ?? line) === line;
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
        return [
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
        .filter((row) => laidOut(row) && /^Fixed\b/.test(visibleWords(row) || (row.getAttribute("aria-label") ?? "")))
        .map((row) => `"${visibleWords(row) || (row.getAttribute("aria-label") ?? "")}"`);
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
            (each) => laidOut(each) && (each.parentElement?.closest(LINE_SELECTOR) ?? line) === line,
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
