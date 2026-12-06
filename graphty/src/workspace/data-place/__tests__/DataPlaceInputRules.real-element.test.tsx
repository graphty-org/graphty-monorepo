/**
 * The Data place's inputs against the owner's input rules (design/ui/input-rules.md), on the REAL
 * graphty-element: a source entry's Fields, its Read as pop-over beside the sidebar, the entry's
 * "...", a result row's "..." and the Custom score dialog. Each surface is opened by real input and
 * measured from the DOM (rows by top position, labels left of their input, unnamed icon buttons,
 * empty inputs, raw Mantine inputs); each capability it holds is then used and read back from the
 * element.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { withFeatures } from "../../../test/features";
import { measureSurface, openPopoverDepth, untippedButtons } from "../../../test/input-rules";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { REGISTRATIONS } from "../../registrations";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

// Every experiment stays off here.
withFeatures([]);

/** An edges table with a weight. */
const EDGES_CSV = "source,target,weight\na,b,1\nb,c,2\nc,a,3\n";

/**
 * Renders the workspace on the Data place with a project open and waits for the session.
 * @returns the session.
 */
async function openDataPlace(): Promise<GraphSession> {
    const store = createWorkspaceStore({ project: { name: "Rules", id: 1 }, place: "data" });
    render(<Workspace store={store} registrations={REGISTRATIONS} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    // The Sources tab: the Data place keeps the tab a reader chose per project, and another file's
    // project 1 may have left Calculated chosen.
    await userEvent.click(page.getByRole("tab", { name: "Sources", exact: true }));
    return session;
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

/**
 * Asserts a surface meets the rules the helper measures.
 * @param surface - the open surface.
 * @param what - its name, for the messages.
 */
async function assertRules(surface: HTMLElement, what: string): Promise<void> {
    const measure = measureSurface(surface);
    assert.isAtMost(measure.rows, 6, `${what}: at most six rows`);
    assert.deepEqual(
        measure.labelsLeftOfInput.map((each) => each.getAttribute("aria-label") ?? each.id),
        [],
        `${what}: no label left of its input`,
    );
    assert.deepEqual(
        measure.unnamedIconButtons.map((each) => each.outerHTML.slice(0, 80)),
        [],
        `${what}: every icon button named`,
    );
    assert.deepEqual(
        measure.emptyInputs.map((each) => each.getAttribute("aria-label") ?? each.outerHTML.slice(0, 80)),
        [],
        `${what}: every input shows a value`,
    );
    assert.deepEqual(measure.rawMantine, [], `${what}: no raw Mantine input`);
    assert.deepEqual(
        await untippedButtons(surface),
        [],
        `${what}: every icon button and button-group option shows a tooltip`,
    );
}

/**
 * The open entry's Fields.
 * @returns the Fields element.
 */
const fields = (): HTMLElement => {
    const found = document.querySelector<HTMLElement>(".dp-source-sections .dp-fields");
    if (found === null) {
        throw new Error("no Fields");
    }
    return found;
};

describe("the Data place's inputs follow the input rules", () => {
    beforeAll(async () => {
        await page.viewport(1440, 900);
    });
    // What an earlier file's workspace kept in this tab (an open dialog, the place) must not reopen here.
    beforeEach(() => {
        sessionStorage.clear();
    });

    it("draws an edges table's Fields with labels above, grouped buttons and defaults shown", async () => {
        const session = await openDataPlace();
        drop(new File([EDGES_CSV], "edges.csv"));
        await waitFor(() => {
            assert.lengthOf(session.data.edges(), 3);
            within(fields()).getByRole("combobox", { name: "Edge weight" });
        });
        await assertRules(fields(), "Fields");
        // The Weight entry's name is its small label above the drop-down.
        const weight = within(fields()).getByRole("combobox", { name: "Edge weight" });
        const caption = [...fields().querySelectorAll<HTMLElement>("[data-testid=field-row-caption]")].find(
            (each) => each.textContent === "Weight",
        );
        if (caption === undefined) {
            throw new Error("no Weight label above the drop-down");
        }
        assert.isAtMost(caption.getBoundingClientRect().bottom, weight.getBoundingClientRect().top + 1);

        // Higher means: grouped buttons showing the element's default (not stated) until one is picked.
        const meaning = within(fields()).getByRole("radiogroup", { name: "Higher means, edge weight" });
        assert.isTrue(within(meaning).getByRole<HTMLInputElement>("radio", { name: "None" }).checked);
        await userEvent.click(
            page.getByRole("radiogroup", { name: "Higher means, edge weight", exact: true }).getByText("farther", {
                exact: true,
            }),
        );
        await waitFor(() => {
            assert.strictEqual(session.config.data.knownFields.edgeWeightMeaning, "distance");
        });

        // Direction: grouped buttons, writing the graph's direction.
        const direction = within(fields()).getByRole("radiogroup", { name: "Direction" });
        assert.isTrue(within(direction).getByRole<HTMLInputElement>("radio", { name: "Auto" }).checked);
        await userEvent.click(
            page.getByRole("radiogroup", { name: "Direction", exact: true }).getByText("Directed", { exact: true }),
        );
        await waitFor(() => {
            assert.strictEqual(session.config.data.directed, true);
        });
    });

    it("opens Read as beside the sidebar from the entry's '...', with Source and Target on one line", async () => {
        const session = await openDataPlace();
        drop(new File([EDGES_CSV], "edges.csv"));
        // The entry's Fields redraw on the element's data events, heard after the frame that draws
        // the load: wait for the Fields the reader sees.
        await waitFor(() => {
            assert.lengthOf(session.data.edges(), 3);
            within(fields()).getByRole("combobox", { name: "Edge weight" });
        });
        // How the rows are read is not in the entry itself.
        assert.isNull(within(fields()).queryByRole("combobox", { name: "Source" }));
        const entry = await screen.findByRole("listitem", { name: "edges.csv" });
        const more = page.elementLocator(entry).getByRole("button", { name: "edges.csv menu", exact: true });
        await userEvent.hover(more);
        await screen.findByRole("tooltip", { name: "More" });
        await userEvent.click(more);
        await userEvent.click(page.getByRole("menuitem", { name: "Read as...", exact: true }));
        const panel = await screen.findByRole("dialog", { name: "Read edges.csv as" });
        await assertRules(panel, "Read as");
        assert.isAtMost(openPopoverDepth(), 2, "at most two pop-overs deep");
        // Beside the sidebar, never over it.
        const sidebar = screen.getByRole("region", { name: "Data place" }).getBoundingClientRect();
        assert.isAtLeast(panel.getBoundingClientRect().left, sidebar.right - 1);
        const source = within(panel).getByRole<HTMLInputElement>("combobox", { name: "Source" });
        const target = within(panel).getByRole<HTMLInputElement>("combobox", { name: "Target" });
        assert.strictEqual(source.getBoundingClientRect().top, target.getBoundingClientRect().top, "one line");
        assert.strictEqual(source.value, "source");
        assert.strictEqual(target.value, "target");
        const rowsAre = within(panel).getByRole("radiogroup", { name: "Rows are" });
        assert.isTrue(within(rowsAre).getByRole<HTMLInputElement>("radio", { name: "Edges" }).checked);

        // Another column for Target reads the load again: each edge now ends at its weight.
        await userEvent.click(page.elementLocator(panel).getByRole("combobox", { name: "Target" }));
        await userEvent.click(page.getByRole("option", { name: "weight", exact: true }));
        await waitFor(() => {
            assert.isDefined(
                session.data.edges().find((edge) => String(edge.source) === "a" && String(edge.target) === "1"),
            );
            assert.strictEqual(
                within(panel).getByRole<HTMLInputElement>("combobox", { name: "Target" }).value,
                "weight",
            );
        });
    });

    it("names a result row's '...' by tooltip, and draws Custom score with labels above", async () => {
        const session = await openDataPlace();
        await session.data.import({ type: "gml", name: "les-miserables.gml", config: { data: lesMiserables } });
        const run = session.runs.start("degree", {});
        await run;
        await userEvent.click(page.getByRole("tab", { name: "Calculated", exact: true }));
        const list = await screen.findByRole("list", { name: "Results" });
        const row = await waitFor(() => {
            const found = list.querySelector<HTMLElement>(`[data-run="${run.id}"]`);
            assert.isNotNull(found);
            return found;
        });
        if (row === null) {
            throw new Error("no row");
        }
        await userEvent.hover(row);
        const more = page.elementLocator(row).getByRole("button", { name: /^More for/ });
        await userEvent.hover(more);
        await screen.findByRole("tooltip", { name: more.element().getAttribute("aria-label") ?? "" });
        await userEvent.click(more);
        await userEvent.click(page.getByRole("menuitem", { name: /^Combine into a score/ }));
        const dialog = await screen.findByRole("dialog", { name: "Custom score" });
        await assertRules(dialog.querySelector<HTMLElement>("[data-score-dialog]") ?? dialog, "Custom score");
        const name = within(dialog).getByRole("textbox", { name: "Name" });
        // The small label FieldRow draws above the field.
        const caption = [...dialog.querySelectorAll<HTMLElement>("[data-testid=field-row-caption]")].find(
            (each) => each.textContent === "Name",
        );
        if (caption === undefined) {
            throw new Error("no Name label above the field");
        }
        assert.isAtMost(caption.getBoundingClientRect().bottom, name.getBoundingClientRect().top + 1);
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Create", exact: true }));
        await waitFor(() => {
            assert.isDefined(session.data.attributes().find((each) => each.kind === "node" && each.name === "Score"));
        });
    });
});
