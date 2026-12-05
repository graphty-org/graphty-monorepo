/**
 * The Export dialog's surfaces against the owner's input rules (design/ui/input-rules.md), on the
 * REAL graphty-element: each surface is opened by real clicks and measured from the DOM (rows by
 * distinct top positions, label positions, component roles, where a pop-over sits), and each
 * capability moved behind "..." is reached and used.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { measureSurface, untippedButtons } from "../../../test/input-rules";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { Workspace } from "../../Workspace";

const IDS = ["a", "b", "c", "d", "e", "f"];
const EDGES = IDS.map((source, i) => ({ source, target: IDS[(i + 1) % IDS.length] }));

/**
 * A new project on a six-node ring, in a desktop window.
 * @returns the element's session.
 */
async function openRing(): Promise<GraphSession> {
    await page.viewport(1440, 900);
    render(<Workspace initialState={{ project: { name: "Ring", id: 1 } }} />);
    let session: GraphSession | undefined;
    await waitFor(() => {
        session = document.querySelector("graphty-element")?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.addNodes(IDS.map((id) => ({ id })));
    await session.data.addEdges(EDGES);
    return session;
}

/**
 * Opens Export (Ctrl+E) on one output.
 * @param output - the output's name in "What to export".
 * @returns the dialog.
 */
async function openOutput(output: string): Promise<HTMLElement> {
    await userEvent.keyboard("{Control>}e{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Export" });
    await userEvent.click(
        page
            .elementLocator(dialog)
            .getByRole("grid", { name: "What to export", exact: true })
            .getByText(output, { exact: true }),
    );
    return dialog;
}

/**
 * @param dialog - the Export dialog.
 * @returns the modal's box.
 */
function modalBox(dialog: HTMLElement): DOMRect {
    const content = dialog.closest(".mantine-Modal-content") ?? dialog;
    return content.getBoundingClientRect();
}

/**
 * Asserts a pop-over opened beside the dialog, never over it.
 * @param panel - the pop-over.
 * @param dialog - the Export dialog.
 */
function assertBeside(panel: HTMLElement, dialog: HTMLElement): void {
    const box = panel.getBoundingClientRect();
    const modal = modalBox(dialog);
    assert.isTrue(box.left >= modal.right - 1 || box.right <= modal.left + 1, "the pop-over is beside the dialog");
}

/**
 * Asserts the advanced button is the "..." glyph.
 * @param button - the button.
 */
function assertMoreGlyph(button: HTMLElement): void {
    const glyph = [...(button.querySelector("svg")?.classList ?? [])].find(
        (name) => name.startsWith("lucide-") && name !== "lucide-icon",
    );
    assert.match(glyph ?? "", /^lucide-(ellipsis|more-horizontal)$/);
}

describe("Export and the input rules", () => {
    it("Data: every format's settings sit behind '...', in groups of six rows or fewer, opening beside the dialog", async () => {
        await openRing();
        const dialog = await openOutput("Data");
        // The Format field's own input (its label also names the "..." beside it).
        const field = page.elementLocator(dialog).getByLabelText("Format", { exact: true }).and(page.getByCss("input"));
        await userEvent.click(field);
        const names = (await screen.findAllByRole("option")).map((option) => option.textContent);
        // Closed by picking the first, not by Escape, which is the dialog's.
        await userEvent.click(page.getByRole("option", { name: names[0], exact: true }));
        let measured = 0;
        for (const name of names) {
            await userEvent.click(field);
            await userEvent.click(page.getByRole("option", { name, exact: true }));
            await waitFor(() => {
                assert.equal((field.element() as HTMLInputElement).value, name);
            });
            const more = within(dialog).queryByRole("button", { name: /^Format settings/ });
            if (more === null) {
                continue;
            }
            assertMoreGlyph(more);
            // With one group "..." opens it at once; with more it lists them.
            const listed = more.getAttribute("aria-haspopup") === "menu";
            assert.isTrue(listed || more.getAttribute("aria-haspopup") === "dialog", "a menu or one pop-over");
            const moreButton = page.elementLocator(dialog).getByRole("button", { name: /^Format settings/ });
            await userEvent.click(moreButton);
            const entries = listed
                ? within(await screen.findByRole("menu", { name: /^Format settings/ }))
                      .getAllByRole("menuitem")
                      .map((item) => item.textContent)
                : [null];
            if (listed) {
                await userEvent.click(moreButton);
            }
            for (const entry of entries) {
                if (entry !== null) {
                    await userEvent.click(moreButton);
                    await userEvent.click(page.getByRole("menuitem", { name: entry, exact: true }));
                }
                const panel = await waitFor(() => {
                    const open = document.querySelector<HTMLElement>("[data-popout-id]");
                    assert.isNotNull(open);
                    return open;
                });
                const { rows } = measureSurface(panel);
                assert.isAtMost(rows, 6, `${name} > ${String(entry)}: ${String(rows)} rows`);
                assertBeside(panel, dialog);
                measured += 1;
                await userEvent.click(page.elementLocator(panel).getByRole("button", { name: /^Close / }));
                await waitFor(() => {
                    assert.isFalse(panel.isConnected);
                });
            }
        }
        assert.isAbove(measured, 0, "some format has settings");
    });

    it("Image: Preset and Legend are grouped buttons, five rows in all", async () => {
        await openRing();
        // Image is a camera's own Export, not in the generic list.
        await userEvent.click(
            page
                .getByRole("toolbar", { name: "Places", exact: true })
                .getByRole("button", { name: "Views", exact: true }),
        );
        const place = await screen.findByRole("region", { name: "Views place" });
        await userEvent.click(page.elementLocator(place).getByRole("button", { name: "More for Top", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: /^Export image/ }));
        const dialog = await screen.findByRole("dialog", { name: "Export image" });
        const image = await within(dialog).findByRole("region", { name: "Image" });
        await within(image).findByRole("img");
        assert.isAtMost(measureSurface(image).rows, 6);
        assert.deepEqual(await untippedButtons(image), [], "every icon button and option shows a tooltip");
        assert.deepEqual(measureSurface(image).labelsLeftOfInput, []);
        assert.isNull(within(image).queryByRole("combobox", { name: "Preset" }));
        assert.isNull(within(image).queryByRole("combobox", { name: "Corner" }));
        for (const name of ["To share", "For print", "Thumbnail", "For documentation", "Custom"]) {
            assert.isNotNull(within(image).getByRole("radio", { name }));
        }
        // Legend: Off, or the corner it sits in; Off keeps the corner for later.
        const legend = (name: string): HTMLInputElement => within(image).getByRole<HTMLInputElement>("radio", { name });
        await userEvent.click(page.elementLocator(image).getByText("Top left", { exact: true }));
        await waitFor(() => {
            assert.isTrue(legend("Top left").checked);
        });
        await userEvent.click(page.elementLocator(image).getByText("Off", { exact: true }));
        await waitFor(() => {
            assert.isTrue(legend("Off").checked);
        });
    });

    it("Report: five rows, Sections as a drop-down, and its rarer settings under one '...' beside the dialog", async () => {
        await openRing();
        const dialog = await openOutput("Report");
        const report = await within(dialog).findByRole("region", { name: "Report" });
        assert.isAtMost(measureSurface(report).rows, 6);
        assert.deepEqual(await untippedButtons(report), [], "every icon button and option shows a tooltip");
        assert.deepEqual(measureSurface(report).labelsLeftOfInput, []);
        assert.isNull(within(report).queryByRole("checkbox"), "no column of checkboxes");
        const more = within(report)
            .getAllByRole("button")
            .filter((button) => button.querySelector("svg.lucide-ellipsis, svg.lucide-more-horizontal") !== null);
        assert.lengthOf(more, 1, "one '...'");

        // Sections: a drop-down of check items, its face counting them.
        await userEvent.click(page.elementLocator(report).getByRole("button", { name: /^Sections, \d+ of \d+$/ }));
        const sections = await screen.findByRole("menu", { name: /^Sections/ });
        assert.isAtLeast(within(sections).getAllByRole("menuitemcheckbox").length, 6);
        await userEvent.click(page.elementLocator(report).getByRole("textbox", { name: "Title", exact: true }));

        // The row cap, under "..." > Tables, in a pop-over beside the dialog.
        await userEvent.click(page.elementLocator(report).getByRole("button", { name: /^Report settings/ }));
        const menu = await screen.findByRole("menu", { name: /^Report settings/ });
        for (const entry of ["Tables", "Import report...", "Export report (JSON)", "Delete report"]) {
            assert.isNotNull(within(menu).getByRole("menuitem", { name: entry }), entry);
        }
        await userEvent.click(page.getByRole("menuitem", { name: "Tables", exact: true }));
        const tables = await screen.findByRole("dialog", { name: "Tables" });
        assertBeside(tables, dialog);
        assert.isAtMost(measureSurface(tables).rows, 6);
        assert.deepEqual(await untippedButtons(tables), [], "every icon button and option shows a tooltip");
        assert.equal(within(tables).getByRole<HTMLInputElement>("textbox", { name: "Row cap" }).value, "20");
    });

    it("Video: Tour and Still are a tab strip at the top", async () => {
        const session = await openRing();
        await session.views.save([{ name: "Overview" }]);
        await session.tours.save([{ name: "Walk", tour: { stops: [{ view: "Top" }, { view: "Overview" }] } }]);
        if (screen.queryByRole("region", { name: "Views place" }) === null) {
            await userEvent.click(
                page
                    .getByRole("toolbar", { name: "Places", exact: true })
                    .getByRole("button", { name: "Views", exact: true }),
            );
        }
        const place = await screen.findByRole("region", { name: "Views place" });
        await userEvent.click(page.elementLocator(place).getByRole("button", { name: "More for Walk", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: /^Export video/ }));
        const dialog = await screen.findByRole("dialog", { name: "Export video" });
        const video = within(dialog).getByRole("region", { name: "Video" });
        const strip = within(video).getByRole("tablist", { name: "Motion" });
        const top = Math.min(
            ...within(video)
                .getAllByRole("combobox")
                .map((field) => field.getBoundingClientRect().top),
        );
        assert.isBelow(strip.getBoundingClientRect().top, top, "the strip is above the fields");
        assert.isAtMost(measureSurface(video).rows, 6);
        assert.deepEqual(await untippedButtons(video), [], "every icon button and option shows a tooltip");
        assert.equal(within(video).getByRole<HTMLInputElement>("combobox", { name: "Tour" }).value, "Walk");
        await userEvent.click(page.elementLocator(video).getByRole("tab", { name: "Still", exact: true }));
        await within(video).findByRole("combobox", { name: "Camera" });
        assert.isNull(within(video).queryByRole("combobox", { name: "Tour" }));
    });
});
