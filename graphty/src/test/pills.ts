/**
 * The pills a surface shows (owner, 2026-11-17: "you are using pills too much in ways that don't add any value"): a
 * name, a count or a label is text, never a Mantine Badge or Pill. The lint rule graphty/no-value-free-pills guards
 * the source; this reads what a reader sees.
 */

import { assert } from "vitest";

/**
 * Asserts that no Badge or Pill shows inside a surface.
 * @param root - the dialog, pop-over or panel.
 * @param where - what it shows, for the message.
 */
export function assertNoPills(root: Element, where: string): void {
    const pills = [...root.querySelectorAll(".mantine-Badge-root, .mantine-Pill-root")];
    assert.lengthOf(pills, 0, `no pill or badge in ${where}: ${pills.map((p) => p.textContent).join(", ")}`);
}
