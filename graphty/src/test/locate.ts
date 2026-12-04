/**
 * A locator for an element the test already holds, resolved by Playwright when it acts.
 *
 * vitest's `page.elementLocator(element)` turns the element into a selector at once, often the text it
 * shows (`div` with text "Opacity 0%"); a line whose value changes (a slider dragged, a label renamed) no
 * longer matches it, and the action waits forever. This marks the element with its own attribute instead,
 * so the same element is found however its words change. An element drawn anew (remounted) loses the mark,
 * as it would lose any reference to it.
 */
import { type Locator, page } from "vitest/browser";

let marks = 0;

/**
 * The locator of an element, by a mark set on it.
 * @param element - the element.
 * @returns its locator.
 */
export function locate(element: Element): Locator {
    let mark = element.getAttribute("data-test-locate");
    if (mark === null) {
        marks += 1;
        mark = String(marks);
        element.setAttribute("data-test-locate", mark);
    }
    return page.getByCss(`[data-test-locate="${mark}"]`);
}
