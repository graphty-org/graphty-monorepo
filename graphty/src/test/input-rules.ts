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
