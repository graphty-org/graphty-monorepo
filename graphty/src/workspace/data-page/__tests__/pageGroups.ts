/**
 * Opens the Data page's "..." groups and picks in them as a reader does, for its tests.
 */

import { page, userEvent } from "vitest/browser";

import { screen, within } from "../../../test/test-utils";

/**
 * Opens one of the table pane's "..." groups, File settings or Load options, unless it is open.
 * @param group - the group's name.
 * @returns its pop-over.
 */
export async function openGroup(group: "File settings" | "Load options"): Promise<HTMLElement> {
    const open = screen.queryByRole("dialog", { name: group });
    if (open !== null) {
        return open;
    }
    const main = screen.getByRole("region", { name: "Table" });
    await userEvent.click(page.elementLocator(main).getByRole("button", { name: "More", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: group, exact: true }));
    return screen.findByRole("dialog", { name: group });
}

/**
 * Picks one option of a grouped-buttons choice in a "..." group, as a reader clicks its words.
 * @param group - the group.
 * @param label - the choice's name.
 * @param option - the option's words.
 */
export async function chooseIn(group: "File settings" | "Load options", label: string, option: string): Promise<void> {
    const panel = await openGroup(group);
    const choice = within(panel).getByRole("radiogroup", { name: label });
    await userEvent.click(page.elementLocator(choice).getByText(option, { exact: true }));
}

/** A sentence that describes the load ("people: 3 nodes, 2 edges", "Weight: none ..."). */
const LOAD_SENTENCE = [/\d[\d,]* nodes?\b.*\d[\d,]* edges?\b/, /\badds \d/, /^Weight:/, /each edge goes/];

/**
 * Asserts that nothing a reader sees on the Data page describes the load in a sentence: its counts
 * are stat rows and its weight a pick list (the owner, 2026-10-19: "why are we doing sentences to
 * describe data loading?"). It sweeps every visible text on the page, so a new line of prose fails
 * it too. Text drawn at 1px or less (an accessible name only) is not seen.
 */
export function assertNoLoadSentences(): void {
    const region = screen.getByRole("region", { name: "Data page" });
    const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
    const seen: string[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const parent = node.parentElement;
        const text = node.textContent?.trim() ?? "";
        if (parent === null || text === "") {
            continue;
        }
        const box = parent.getBoundingClientRect();
        if (box.width > 1 && box.height > 1 && LOAD_SENTENCE.some((sentence) => sentence.test(text))) {
            seen.push(text);
        }
    }
    if (seen.length > 0) {
        throw new Error(`the Data page describes the load in sentences: ${JSON.stringify(seen)}`);
    }
}

/**
 * The reading of one of the load's stat rows.
 * @param name - the row's name: Nodes, Edges or Direction.
 * @returns what the row reads, without its name.
 */
export function modelCount(name: string): string {
    const row = within(screen.getByTestId("model-counts")).getByRole("group", { name });
    return (row.textContent ?? "").replace(name, "").trim();
}
