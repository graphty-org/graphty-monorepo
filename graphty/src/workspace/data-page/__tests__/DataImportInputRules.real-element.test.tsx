/**
 * The owner's input rules (design/ui/input-rules.md) on the data loading surfaces, on the REAL
 * graphty-element: the Data page, the join screen, the table dock and the source issues list. Each
 * surface is opened by real input and measured from the DOM (rows of controls, labels beside
 * inputs, unnamed icon buttons, open pop-over levels), and each keeps what it does: the Data page
 * loads a network, the join joins, the table's fixes and its group rows still act.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { act } from "react";
import { assert, beforeAll, describe, it } from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import { withoutFeatures } from "../../../test/features";
import { measureSurface, openPopoverDepth, untippedButtons } from "../../../test/input-rules";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { openDataPage } from "../request";

// A second source opens the join screen only with sources and steps off: on, it is staged.
withoutFeatures(["source-steps"]);

declare module "vitest/browser" {
    interface BrowserCommands {
        /** Answers the next file picker with this file (graphty/vitest.config.ts). */
        chooseNextFile: (name: string, mimeType: string, text: string) => Promise<void>;
    }
}

const PEOPLE = "id,name,team\na,Ann,red\nb,Bo,blue\nc,Cy,red\n";
const TIES = "source,target,weight\na,b,2\nb,c,5\n";
/** A second file for the join: one key differs only in case, one is not in the graph. */
const EXTRA = "id,score\na,1\nB,2\nq,3\n";
/** People with an age that is not a number on one row of five: one data issue. */
const AGES = "id,age\np1,31\np2,47\np3,x\np4,52\np5,60\n";

/** The Popout header controls and a grid's own cells are no line of settings. */
const IGNORE = ".cm-popout-close, .cm-popout-actions, [role='grid'], .dp-tables";

/**
 * The project's element's session once it is up.
 * @returns the session.
 */
async function elementSession(): Promise<GraphSession> {
    let session: GraphSession | undefined;
    await waitFor(() => {
        session = document.querySelector<HTMLElementTagNameMap["graphty-element"]>(
            "graphty-element:not([data-start-page])",
        )?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    return session;
}

/**
 * Asserts a surface meets the measured rules.
 * @param surface - the surface.
 * @param what - its name, for the messages.
 * @param mayBeEmpty - fields that may show only their default as a placeholder.
 */
async function assertRules(surface: HTMLElement, what: string, mayBeEmpty?: string): Promise<void> {
    const measure = measureSurface(surface, { ignore: IGNORE, ...(mayBeEmpty === undefined ? {} : { mayBeEmpty }) });
    assert.isAtMost(measure.rows, 6, `${what}: at most six rows`);
    assert.deepEqual(
        measure.labelsLeftOfInput.map((each) => each.getAttribute("aria-label") ?? each.id),
        [],
        `${what}: no label left of an input`,
    );
    assert.deepEqual(measure.unnamedIconButtons, [], `${what}: every icon button named`);
    assert.deepEqual(
        await untippedButtons(surface, { ignore: IGNORE }),
        [],
        `${what}: every icon button and button-group option shows a tooltip`,
    );
}

/**
 * Drops a file as the browser does, on the window. A synthetic DragEvent, the one exception to
 * real input here: a page cannot start a drag of a file from the operating system.
 * @param file - the file.
 */
function drop(file: File): void {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    for (const type of ["dragover", "drop"]) {
        globalThis.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
}

describe("the input rules on the data loading surfaces", () => {
    beforeAll(async () => {
        await page.viewport(1440, 900);
    });

    it("the Data page is six rows at most, its settings beside its '...', and it loads the network", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        act(() => {
            openDataPage(store, { intent: "new" });
        });
        await screen.findByRole("heading", { name: "Open as a new graph" });
        const session = await elementSession();

        // The empty page's drop area is the one way to a file: "+" only pastes.
        await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
        await screen.findByRole("menuitem", { name: "Paste" });
        assert.isNull(screen.queryByRole("menuitem", { name: "File..." }), "no second way to a file");
        await userEvent.keyboard("{Escape}");

        await commands.chooseNextFile("people.csv", "text/csv", PEOPLE);
        const main = screen.getByRole("region", { name: "Table" });
        await userEvent.click(page.elementLocator(main).getByRole("button", { name: "Choose file", exact: true }));
        await screen.findByRole("grid", { name: "Rows of people.csv" });
        await commands.chooseNextFile("ties.csv", "text/csv", TIES);
        await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "File...", exact: true }));
        await screen.findByRole("grid", { name: "Rows of ties.csv" });

        const dataPage = screen.getByRole("region", { name: "Data page" });
        await assertRules(dataPage, "Data page");
        // The table's kind is the tab strip at the top of its pane.
        const kinds = within(main).getByRole("tablist", { name: "Each row is" });
        assert.isTrue(within(kinds).getByRole("tab", { name: "Edges" }).matches('[aria-selected="true"]'));

        // "..." opens a menu of two groups; each opens its own pop-over, one level, beside it.
        await userEvent.click(page.elementLocator(main).getByRole("button", { name: "More", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Load options", exact: true }));
        const options = await screen.findByRole("dialog", { name: "Load options" });
        assert.strictEqual(openPopoverDepth(), 1);
        await assertRules(options, "Load options");
        within(options).getByRole("radiogroup", { name: "Higher means" });
        await userEvent.click(page.elementLocator(options).getByText("Undirected", { exact: true }));
        await waitFor(() => {
            assert.include(screen.getByTestId("model-strip").textContent, "each edge goes both ways");
        });
        await userEvent.click(page.getByRole("button", { name: "Close Load options", exact: true }));

        await userEvent.click(page.elementLocator(main).getByRole("button", { name: "More", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "File settings", exact: true }));
        const file = await screen.findByRole("dialog", { name: "File settings" });
        assert.strictEqual(openPopoverDepth(), 1);
        // The error limit shows its default, 100, until one is typed.
        await assertRules(file, "File settings", '[placeholder="100"]');
        within(file).getByRole("radiogroup", { name: "Separator" });
        await userEvent.click(page.getByRole("button", { name: "Close File settings", exact: true }));

        await userEvent.click(page.getByRole("button", { name: "Load", exact: true }));
        // The page goes once the load is done.
        await waitFor(() => {
            assert.isNull(screen.queryByRole("region", { name: "Data page" }));
        });
        const { nodeCount, edgeCount } = session.data.statistics();
        assert.deepEqual([nodeCount, edgeCount], [3, 2]);
    });

    it("the join screen's acts are a tab strip with one button, its options beside the Match row, and it joins", async () => {
        const store = createWorkspaceStore({ project: { name: "Untitled", id: 1 }, place: "data" });
        render(<Workspace store={store} />);
        const session = await elementSession();
        drop(new File([PEOPLE], "people.csv"));
        await waitFor(() => {
            assert.strictEqual(session.data.nodes().length, 3);
        });
        store.set({ dockOpen: false, dockMaximized: false });
        drop(new File([EXTRA], "extra.csv"));
        const join = await screen.findByRole("region", { name: "Join extra.csv" });

        const bar = join.querySelector<HTMLElement>("header");
        if (bar === null) {
            throw new Error("the join screen has no bar");
        }
        await assertRules(join, "Join screen");
        const acts = within(bar).getByRole("tablist", { name: "Join as" });
        assert.isAtLeast(within(acts).getAllByRole("tab").length, 2);
        assert.isNull(within(join).queryByRole("button", { name: "Join choices" }), "no caret menu");
        within(join).getByRole("radiogroup", { name: "Rows are" });

        await userEvent.click(page.elementLocator(join).getByRole("button", { name: "Match options", exact: true }));
        const options = await screen.findByRole("dialog", { name: "Match options" });
        assert.strictEqual(openPopoverDepth(), 1);
        await assertRules(options, "Match options");
        await userEvent.click(
            page.elementLocator(options).getByRole("checkbox", { name: "Ignore case +1", exact: true }),
        );
        // Esc in the pop-over closes the pop-over, not the join screen.
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("dialog", { name: "Match options" }));
        });
        assert.isNotNull(screen.queryByRole("region", { name: "Join extra.csv" }), "the join screen stays");

        // Rows not in the graph is a labeled choice, not a button that opens a menu.
        within(join).getByRole("radiogroup", { name: "Rows not in graph" });
        await userEvent.click(page.elementLocator(join).getByRole("button", { name: "Join", exact: true }));
        await waitFor(() => {
            assert.isTrue(session.data.attributes().some((each) => each.name === "score"));
        });
        assert.strictEqual(String(session.data.node("b")?.score), "2", "B matched b with Ignore case");
    });

    it("the table's header menu has headings of six or fewer, its warning is a mark, and the issue is fixed from its list", async () => {
        const store = createWorkspaceStore({ project: { name: "Untitled", id: 1 }, place: "data" });
        render(<Workspace store={store} />);
        const session = await elementSession();
        drop(new File([AGES], "ages.csv"));
        await waitFor(() => {
            assert.strictEqual(session.data.issues().length, 1);
        });
        // A load with an issue opens the table on it.
        const dock = await screen.findByRole("region", { name: "Table" });
        await assertRules(dock, "Table dock");
        assert.isNull(within(dock).queryByRole("button", { name: "Table options" }), "no one-entry menu");

        // The warning is a mark: no buttons in a hover card.
        await within(dock).findByRole("img", { name: "Issues in age" });
        await userEvent.hover(page.elementLocator(dock).getByRole("img", { name: "Issues in age", exact: true }));
        const tip = await screen.findByRole("tooltip");
        assert.lengthOf(within(tip).queryAllByRole("button"), 0);

        await userEvent.click(page.elementLocator(dock).getByRole("button", { name: "Options for age", exact: true }));
        const menu = await screen.findByRole("menu");
        // Each heading holds six entries at most; showing and hiding columns is the Columns menu's.
        const items = [...menu.querySelectorAll(".mantine-Menu-label, [role='menuitem'], [role='menuitemradio']")];
        let run = 0;
        for (const item of items) {
            run = item.classList.contains("mantine-Menu-label") ? 0 : run + 1;
            assert.isAtMost(run, 6, "six entries a heading at most");
        }
        assert.isNull(within(menu).queryByRole("menuitem", { name: "Hide" }));
        await userEvent.keyboard("{Escape}");

        // The source's issues list: the fixes are one choice, and a fix acts.
        await userEvent.click(page.getByRole("button", { name: /^1 issue in / }));
        const issues = await screen.findByRole("dialog", { name: /^Issues in / });
        const list = within(issues).getByRole("list", { name: "Issues" });
        const fixes = within(list).getByRole("radiogroup", { name: /^Fix: / });
        await assertRules(list, "Issues list");
        const other = within(fixes)
            .getAllByRole<HTMLInputElement>("radio")
            .find((radio) => !radio.checked)?.labels?.[0]?.textContent;
        if (other === undefined || other === null) {
            throw new Error("no other fix offered");
        }
        await userEvent.click(page.elementLocator(fixes).getByText(other, { exact: true }));
        await waitFor(() => {
            assert.lengthOf(session.data.issues(), 0);
        });
    });
});
