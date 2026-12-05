/**
 * The pills a surface shows (owner, 2026-11-17: "you are using pills too much in ways that don't add any value"): a
 * name, a count or a label is text, never a pill. The lint rule graphty/no-value-free-pills guards Mantine's Badge
 * and Pill in the source and test/no-css-pills.test.ts the stylesheets; this reads what a reader sees, whatever drew
 * it: a Badge, a Pill, a Chip, or a class that rounds a small piece of text and gives it an edge or a fill.
 */

import { assert } from "vitest";

/** What a reader presses, types into or picks: a pill on one of these is the control, not decoration. */
const CONTROL =
    "button, a[href], input, select, textarea, label, [role='button'], [role='tab'], [role='option'], [role='menuitem'], [role='checkbox'], [role='radio'], [role='switch'], [role='combobox'], [role='textbox'], [contenteditable='true']";

/**
 * Whether a CSS color draws anything.
 * @param color - the computed color.
 * @returns whether it is not transparent.
 */
function drawn(color: string): boolean {
    return color !== "transparent" && !/rgba\([^)]*,\s*0\)$/.test(color);
}

/**
 * Whether an element is drawn as a pill around text: one rounded line of text with an edge or a fill, that is
 * no control and holds none.
 * @param element - the element.
 * @returns whether it is.
 */
function looksLikePill(element: Element): boolean {
    if (element.matches(CONTROL) || element.closest(CONTROL) !== null || element.querySelector(CONTROL) !== null) {
        return false;
    }
    // compact-mantine's entity chip names a node or an edge: Figma's reference to a graph item, not decoration.
    if (element.closest(".cm-entity-chip") !== null || (element.textContent ?? "").trim() === "") {
        return false;
    }
    const style = getComputedStyle(element);
    const { height } = element.getBoundingClientRect();
    // Rounded, one line of small text: a block of text or a square cell is no pill.
    if (!(Number.parseFloat(style.borderTopLeftRadius) > 0) || height === 0 || height > 28) {
        return false;
    }
    return edged(style);
}

/**
 * Whether a computed style draws an edge or a fill.
 * @param style - the computed style.
 * @returns whether it does.
 */
function edged(style: CSSStyleDeclaration): boolean {
    const border = Number.parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== "none";
    return (border && drawn(style.borderTopColor)) || style.boxShadow.includes("inset") || drawn(style.backgroundColor);
}

/**
 * Asserts that no pill shows inside a surface: no Badge, Pill or Chip that is not a control, and nothing drawn to
 * look like one.
 * @param root - the dialog, pop-over or panel.
 * @param where - what it shows, for the message.
 */
export function assertNoPills(root: Element, where: string): void {
    const pills = [
        ...root.querySelectorAll(".mantine-Badge-root, .mantine-Pill-root"),
        ...[...root.querySelectorAll("*")].filter(looksLikePill),
    ];
    assert.lengthOf(
        pills,
        0,
        `no pill or badge in ${where}: ${pills.map((p) => `${p.className}: ${p.textContent}`).join(", ")}`,
    );
}
