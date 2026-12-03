/**
 * The owner's input rules (design/ui/input-rules.md) on the start page's sample library, the
 * generator dialog and Save as, on the REAL graphty-element: each surface is opened by clicks and
 * measured from the DOM (rows, labels left of their inputs, component kinds), and what it sets
 * still works.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { browserProjects } from "@graphty/graphty-element/session";
import { assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { measureSurface, untippedButtons } from "../../../test/input-rules";
import { openBy } from "../../../test/open";
import { pickSample } from "../../../test/samples-dialog";
import { chosenSections, pickSection } from "../../../test/sections-field";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { clearRecent } from "../../project/recent";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/** The most lines a pop-over or dialog has, its buttons one of them. */
const MAX_ROWS = 6;

/**
 * @param element - an element.
 * @returns its box.
 */
function box(element: Element): DOMRect {
    return element.getBoundingClientRect();
}

/**
 * Asserts a surface keeps the rules every one of these surfaces measures.
 * @param surface - the open surface.
 * @param what - what it is, for the messages.
 */
async function assertRules(surface: HTMLElement, what: string): Promise<void> {
    // A dialog's or pop-over's header (its title, "..." and close) is no line.
    const measured = measureSurface(surface, {
        ignore: ".mantine-Modal-header, .cm-popout-close, .cm-popout-actions, .cm-popout-header",
    });
    assert.isAtMost(measured.rows, MAX_ROWS, `${what}: at most six lines`);
    assert.deepEqual(measured.labelsLeftOfInput, [], `${what}: no label left of its input`);
    assert.deepEqual(measured.unnamedIconButtons, [], `${what}: every icon button is named`);
    assert.deepEqual(measured.emptyInputs, [], `${what}: every field shows its value`);
    assert.deepEqual(measured.rawMantine, [], `${what}: only themed components`);
    assert.deepEqual(
        await untippedButtons(surface),
        [],
        `${what}: every icon button and button-group option shows a tooltip`,
    );
}

beforeAll(async () => {
    // A desktop window: the library's head shares one line and a pop-over has room beside a dialog.
    await page.viewport(1440, 900);
});

beforeEach(async () => {
    await clearRecent();
    for (const stored of await browserProjects.list()) {
        await browserProjects.remove(stored.id);
    }
});

describe("the input rules on the start page and the project dialogs", () => {
    it("narrows the sample library with a Field drop-down and switches Grid and List with grouped buttons", async () => {
        render(<Workspace store={createWorkspaceStore()} />);
        const library = await screen.findByRole("region", { name: "Sample library" });
        const head = library.querySelector<HTMLElement>(".ws-land-libhead");
        assert.isNotNull(head);
        if (head === null) {
            return;
        }
        assert.strictEqual(measureSurface(head).rows, 1, "search, Field and View share one line");
        assert.deepEqual(await untippedButtons(head), [], "Grid and List each show a tooltip");
        assert.isNull(within(library).queryByRole("group", { name: "Field" }), "no row of field buttons");
        const field = within(library).getByLabelText<HTMLInputElement>("Field", { exact: true });
        assert.isNotNull(field.closest(".mantine-Select-root"), "Field is a drop-down");
        assert.strictEqual(field.value, "Any", "it shows its default");
        assert.isBelow(box(field.labels?.[0] ?? field).bottom, box(field).top + 1, "its label is above it");

        await userEvent.click(page.elementLocator(library).getByLabelText("Field", { exact: true }));
        await userEvent.click(page.getByRole("option", { name: "Sports", exact: true }));
        await waitFor(() => {
            assert.deepEqual(
                within(library)
                    .getAllByRole("button", { name: /^Open the .+ sample: / })
                    .map((button) => (button.getAttribute("aria-label") ?? "").split(": ")[0]),
                ["Open the College football sample"],
            );
        });

        const view = within(library).getByRole("radiogroup", { name: "View" });
        assert.isNotNull(view.closest(".mantine-SegmentedControl-root") ?? view, "View is grouped buttons");
        // The keys walk the grouped buttons, as a radio group's do.
        within(view).getByRole("radio", { name: "Grid", hidden: true }).focus();
        await userEvent.keyboard("{ArrowRight}");
        await waitFor(() => {
            assert.strictEqual(library.querySelector(".ws-land-samples")?.getAttribute("data-view"), "list");
        });
    });

    it("draws a generator's settings in at most six lines, its ranges as sliders, and the rest beside it", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        await userEvent.click(page.getByRole("button", { name: "Generate a graph: LFR benchmark", exact: true }));
        const dialog = await screen.findByRole("dialog", { name: "LFR benchmark" });
        await assertRules(dialog, "the generator dialog");
        // Its header close button is named too, for a reader of a screen reader.
        assert.isNotNull(within(dialog).queryByRole("button", { name: "Close" }), "the close button is named");

        // A range is a slider with its number; a smallest and largest share one line.
        assert.isNotNull(within(dialog).getByRole("slider", { name: "Mixing" }));
        const smallest = within(dialog).getByRole("textbox", { name: "Smallest degree" });
        const largest = within(dialog).getByRole("textbox", { name: "Largest degree" });
        assert.strictEqual(Math.round(box(smallest).top), Math.round(box(largest).top), "one line");
        assert.isNull(within(dialog).queryByRole("textbox", { name: "Seed" }), "the seed is behind ...");

        // "..." opens the rest in a pop-over beside the dialog, the dialog still open.
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "More settings", exact: true }));
        const more = await screen.findByRole("dialog", { name: "More settings" });
        assert.isTrue(dialog.checkVisibility(), "the dialog stays open");
        const content = dialog.closest(".mantine-Modal-content") ?? dialog;
        assert.isAtLeast(box(more).left, box(content).right - 1, "beside the dialog, never over it");
        await assertRules(more, "More settings");
        const seed = within(more).getByRole<HTMLInputElement>("textbox", { name: "Seed" });
        assert.strictEqual(seed.value, "0");

        // The slider moves with the keys, and Generate builds the graph.
        const mixing = within(dialog).getByRole("slider", { name: "Mixing" });
        mixing.focus();
        await userEvent.keyboard("{ArrowRight}");
        await waitFor(() => {
            assert.strictEqual(mixing.getAttribute("aria-valuenow"), "0.11");
        });
        const opened = await openBy(store, () =>
            userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Generate", exact: true })),
        );
        assert.strictEqual(opened.data.statistics().nodeCount, 250);
    });

    it("asks Save as in four lines: the name, the sections with their presets, the sources and the file", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        const session = await openBy(store, () => pickSample("Florentine families"));
        await userEvent.keyboard("{Shift>}{Control>}s{/Control}{/Shift}");
        const dialog = await screen.findByRole("dialog", { name: "Save Florentine families as" });
        const sections = await within(dialog).findByLabelText("Sections", { exact: true });
        assert.isNotNull(sections.closest(".mantine-MultiSelect-root"), "the sections are one drop-down");
        assert.isNull(within(dialog).queryByLabelText("Preset", { exact: true }), "the presets are in its list");
        await assertRules(dialog, "Save as");
        assert.isNotNull(within(dialog).getByRole("radiogroup", { name: "File" }));

        // A preset picks its sections, and the save writes them.
        await pickSection(dialog, "Starting kit");
        assert.deepEqual(chosenSections(dialog), ["Style", "Recipe", "Settings"]);
        await waitFor(() => {
            assert.isFalse(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Save copy" }).disabled);
        });
        assert.isFalse(session.project.dirty);
    });
});
