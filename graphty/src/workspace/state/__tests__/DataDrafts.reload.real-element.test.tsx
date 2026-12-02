/**
 * A reload of this tab puts back the Data page's work the reader was in the middle of (issues
 * #9660, #9846, #10519): the Data page on the file chosen, with its roles and table, the join screen for a second file dropped and not yet joined, the join screen
 * editing a joined table's join, and, with sources and steps on, the join workspace with its draft,
 * drawn on the side the reader left it. The draft is
 * graphty-element's, which its autosave keeps. Safari ends a background tab and loads it again,
 * often with its session storage emptied, so each case runs with that storage kept and with it
 * emptied. Real element, real autosave, real input.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { act } from "react";
import { afterEach, assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { forgetAutosave, reload, screenNow } from "../../../test/reload";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { openGroup } from "../../data-page/__tests__/pageGroups";
import { openDataPage } from "../../data-page/request";
import {
    advanced,
    drop,
    fromHeadMenu,
    joinAs,
    joinLines,
    openJoins,
    pickFields,
    pickSources,
    stageFile,
} from "../../source-steps/__tests__/sourceSteps";
import { Workspace } from "../../Workspace";
import { createWorkspaceStore } from "../store";

/**
 * Drops a file on the Data page as the browser does: a page cannot start a drag of a file from the
 * operating system, so the drop is the one synthetic event.
 * @param target - the page.
 * @param name - the file's name.
 * @param text - its contents.
 */
function dropOn(target: HTMLElement, name: string, text: string): void {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([text], name, { type: "text/csv" }));
    for (const type of ["dragenter", "dragover", "drop"]) {
        target.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
}

/** Starts with nothing kept: no autosaved work and nothing in this tab's session storage. */
async function forget(): Promise<void> {
    await forgetAutosave();
    sessionStorage.clear();
}

/**
 * The opened element's session.
 * @returns it.
 */
async function sessionNow(): Promise<GraphSession> {
    return waitFor(() => {
        const found = document.querySelector<HTMLElementTagNameMap["graphty-element"]>(
            "graphty-element:not([data-start-page])",
        )?.session;
        assert.isDefined(found);
        return found;
    });
}

/** The empty canvas card, as reload() records the screen. */
const EMPTY_CANVAS = "region: No nodes to draw";

const PEOPLE = "badge,name,dept\nB1,Ann,Ops\nB2,Bo,Lab\nB3,Cy,Sales";
/** B9 badges no person, b3 is B3 typed in lower case. */
const ENTRIES = "entry,badge,door\nE1,B1,D1\nE2,B1,D2\nE3,B2,D1\nE4,B9,D1\nE5,b3,D3\nE6,B2,D2";
/** Who badges in after whom. */
const LINKS = "source,target\nB1,B2\nB2,B3";
/** What the reader sees of the Data page's File settings pop-over. */
const FILE_SETTINGS = ["dialog: File settings", "checked: Auto", "value: Error limit = 7"];
/** Ties between the people, by badge. */
const TIES = "source,target,weight\nB1,B2,2\nB2,B3,5";
/** Floors by badge, to join onto the people the links name. */
const DEPTS = "badge,floor\nB1,1\nB2,2\nB3,3";

/**
 * An empty project autosave keeps, on the Data place.
 * @param name - the project's name.
 * @returns the workspace and its session.
 */
async function emptyKept(name = "Doors"): Promise<{ before: Parameters<typeof reload>[0]; session: GraphSession }> {
    await page.viewport(1440, 900);
    const store = createWorkspaceStore({ autosave: true, project: { name, id: 1 }, place: "data" });
    const view = render(<Workspace store={store} />);
    store.set({ dockOpen: false, dockMaximized: false });
    return { before: { store, view }, session: await sessionNow() };
}

/**
 * A project autosave keeps, on the Data place, with people loaded.
 * @returns the workspace and its session.
 */
async function peopleProject(): Promise<{ before: Parameters<typeof reload>[0]; session: GraphSession }> {
    const { before, session } = await emptyKept();
    await session.data.import(
        { type: "csv", config: { data: PEOPLE }, name: "people.csv" },
        { key: "badge", type: "person" },
    );
    return { before, session };
}

describe.each([{ lostSession: false }, { lostSession: true }])(
    "the Data page's join work, across a reload (session storage emptied: $lostSession)",
    ({ lostSession }) => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        describe("with sources and steps off", () => {
            withFeatures([]);

            it("reopens the join screen for a second file dropped and not yet joined (issue #9846)", async () => {
                const { before, session } = await emptyKept();
                drop("links.csv", LINKS);
                await waitFor(() => {
                    assert.lengthOf(session.data.nodes(), 3);
                });
                drop("depts.csv", DEPTS);
                await screen.findByRole("region", { name: "Join depts.csv" });

                const after = await reload(before, { lostSession });
                const join = await screen.findByRole("region", { name: "Join depts.csv" });
                await userEvent.click(page.elementLocator(join).getByRole("button", { name: "Join", exact: true }));
                const reopened = await sessionNow();
                await waitFor(() => {
                    assert.lengthOf(reopened.data.joins(), 1);
                });
                after.view.unmount();
            });

            it("reopens the join screen editing a joined table's join", async () => {
                const { before, session } = await emptyKept();
                drop("links.csv", LINKS);
                await waitFor(() => {
                    assert.lengthOf(session.data.nodes(), 3);
                });
                drop("depts.csv", DEPTS);
                const join = await screen.findByRole("region", { name: "Join depts.csv" });
                await userEvent.click(page.elementLocator(join).getByRole("button", { name: "Join", exact: true }));
                await waitFor(() => {
                    assert.lengthOf(session.data.joins(), 1);
                });
                const row = await screen.findByRole("listitem", { name: "depts.csv" });
                await userEvent.hover(page.getByRole("listitem", { name: "depts.csv", exact: true }));
                await userEvent.click(
                    page.elementLocator(row).getByRole("button", { name: "depts.csv menu", exact: true }),
                );
                await userEvent.click(page.getByRole("menuitem", { name: "Edit join", exact: true }));
                await screen.findByRole("region", { name: "Join depts.csv" });

                const after = await reload(before, {
                    lostSession,
                });
                // The join screen itself, with what it matched on, is checked by reload().
                await screen.findByRole("region", { name: "Join depts.csv" });
                after.view.unmount();
            });
        });

        describe("the Data page", () => {
            withFeatures([]);

            it("reopens on the file the reader chose, with the roles, table and rows they picked", async () => {
                // Named as its data names it, as a project the reader never renamed reopens.
                const { before, session } = await emptyKept("links");
                await session.data.import({ type: "csv", config: { data: LINKS }, name: "links.csv" });
                act(() => {
                    openDataPage(before.store, { intent: "add" });
                });
                const dataPage = await screen.findByRole("region", { name: "Data page" });
                dropOn(dataPage, "ties.csv", TIES);
                await screen.findByRole("grid", { name: "Rows of ties.csv" });
                await userEvent.click(page.getByRole("combobox", { name: "Role of weight", exact: true }));
                await userEvent.click(page.getByRole("option", { name: "Attribute", exact: true }));
                await waitFor(() => {
                    assert.strictEqual(
                        screen.getByRole<HTMLInputElement>("combobox", { name: "Role of weight" }).value,
                        "Attribute",
                    );
                });

                const after = await reload(before, { lostSession });
                await screen.findByRole("grid", { name: "Rows of ties.csv" });
                assert.strictEqual(
                    screen.getByRole<HTMLInputElement>("combobox", { name: "Role of weight" }).value,
                    "Attribute",
                );
                // Cancel leaves the page, which lets the file go.
                await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
                await waitFor(() => {
                    assert.isNull(screen.queryByRole("region", { name: "Data page" }));
                });
                // A door opened after that, with a file, opens the page on that file.
                act(() => {
                    openDataPage(after.store, { intent: "add", files: [new File([TIES], "more.csv")] });
                });
                await screen.findByRole("grid", { name: "Rows of more.csv" });
                after.view.unmount();
            });

            it("reopens From a URL, and the Error limit on the number the reader was typing", async () => {
                const { before, session } = await emptyKept("links");
                await session.data.import({ type: "csv", config: { data: LINKS }, name: "links.csv" });
                act(() => {
                    openDataPage(before.store, { intent: "add" });
                });
                dropOn(await screen.findByRole("region", { name: "Data page" }), "ties.csv", TIES);
                await screen.findByRole("grid", { name: "Rows of ties.csv" });
                await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
                await userEvent.click(page.getByRole("menuitem", { name: "From a URL...", exact: true }));
                await screen.findByRole("dialog", { name: "From a URL" });

                const middle = await reload(before, { lostSession });
                await screen.findByRole("dialog", { name: "From a URL" });
                await userEvent.click(page.getByRole("button", { name: "Close From a URL", exact: true }));
                await waitFor(() => {
                    assert.isNull(screen.queryByRole("dialog", { name: "From a URL" }));
                });
                await openGroup("File settings");
                await userEvent.click(page.getByRole("textbox", { name: "Error limit", exact: true }));
                await userEvent.keyboard("7");

                // File settings is a pop-over opened for a look, which a reload closes.
                const after = await reload(middle, { lostSession, lost: FILE_SETTINGS });
                await screen.findByRole("grid", { name: "Rows of ties.csv" });
                await openGroup("File settings");
                const limit = await screen.findByRole<HTMLInputElement>("textbox", { name: "Error limit" });
                assert.strictEqual(limit.value, "7");
                after.view.unmount();
            });
        });

        describe("with sources and steps on", () => {
            withFeatures(["source-steps"]);

            it("reopens the join workspace on its draft, on the side it showed, and Done commits it", async () => {
                const { before, session } = await peopleProject();
                await stageFile("entries.csv", ENTRIES);
                await screen.findByRole("listitem", { name: "entries.csv" });
                const modal = await openJoins();
                await pickSources(modal, "people", "entries");
                await pickFields(modal, "badge", "badge");
                await joinAs(modal, "Node per entries row, linked to people");
                await advanced(modal);
                await userEvent.click(page.elementLocator(modal).getByLabelText("Edge type", { exact: true }));
                await userEvent.keyboard("entered{Enter}");
                await waitFor(() => {
                    assert.strictEqual(session.data.currentDraft()?.steps().at(-1)?.act?.edgeType, "entered");
                });
                within(modal).getByRole("button", { name: "Done" }).focus();
                await userEvent.keyboard("b");
                await waitFor(() => {
                    assert.strictEqual(session.data.currentDraft()?.side, "before");
                    // The chip redraws after the frame that shows the side: leave once it says so.
                    const shown = within(modal).getByRole("radiogroup", { name: "Before / After" });
                    assert.isTrue(within(shown).getByRole<HTMLInputElement>("radio", { name: "Before" }).checked);
                });

                const after = await reload(before, { lostSession });
                const back = await screen.findByRole("dialog", { name: "Join" });
                assert.deepStrictEqual(joinLines(back), ["people + entries"], "the join's own card, and no second one");
                const reopened = await sessionNow();
                await waitFor(() => {
                    const draft = reopened.data.currentDraft();
                    assert.isTrue(draft?.displayed, "the draft is drawn again");
                    assert.strictEqual(draft?.side, "before");
                });
                const chip = within(back).getByRole("radiogroup", { name: "Before / After" });
                assert.isTrue(within(chip).getByRole<HTMLInputElement>("radio", { name: "Before" }).checked);

                await userEvent.click(page.elementLocator(back).getByRole("button", { name: "Done", exact: true }));
                await waitFor(() => {
                    assert.isNull(screen.queryByRole("dialog", { name: "Join" }));
                });
                assert.isNull(reopened.data.currentDraft());
                assert.strictEqual(reopened.data.statistics({ scope: "all" }).edgeCount, 4, "E1, E2, E3 and E6");
                after.view.unmount();
            });

            it("reopens the join workspace on a source's removal, which Done still makes", async () => {
                const { before, session } = await peopleProject();
                const people = session.data.sources()[0]?.key;
                assert.isDefined(people);
                const row = await screen.findByRole("listitem", { name: "people.csv" });
                await userEvent.click(
                    page.elementLocator(row).getByRole("button", { name: "people.csv menu", exact: true }),
                );
                await userEvent.click(page.getByRole("menuitem", { name: "Remove", exact: true }));
                const modal = await screen.findByRole("dialog", { name: "Join" });
                await within(modal).findByRole("region", { name: "Remove people" });
                // The removal draws the canvas empty a frame later: leave once it shows, or reload()
                // records the screen before the redraw.
                await waitFor(() => {
                    assert.include(screenNow(), EMPTY_CANVAS);
                });

                const after = await reload(before, { lostSession });
                const back = await screen.findByRole("dialog", { name: "Join" });
                await within(back).findByRole("region", { name: "Remove people" });
                assert.isNull(
                    within(back).queryByRole("region", { name: "New join" }),
                    "no card the reader never made",
                );
                const reopened = await sessionNow();
                assert.lengthOf(reopened.data.sources(), 1, "nothing removed yet");
                await userEvent.click(page.elementLocator(back).getByRole("button", { name: "Done", exact: true }));
                await waitFor(() => {
                    assert.lengthOf(reopened.data.sources(), 0);
                });
                after.view.unmount();
            });

            it("keeps a removal the reader undid undone", async () => {
                const { before, session } = await peopleProject();
                const nodes = session.data.nodes().length;
                const row = await screen.findByRole("listitem", { name: "people.csv" });
                await userEvent.click(
                    page.elementLocator(row).getByRole("button", { name: "people.csv menu", exact: true }),
                );
                await userEvent.click(page.getByRole("menuitem", { name: "Remove", exact: true }));
                const modal = await screen.findByRole("dialog", { name: "Join" });
                await within(modal).findByRole("region", { name: "Remove people" });
                await fromHeadMenu(modal, "Undo");
                await waitFor(() => {
                    assert.isNull(within(modal).queryByRole("region", { name: "Remove people" }));
                    // The undone removal draws the people again a frame later: leave once the empty
                    // canvas card is gone, or reload() records it and waits for it forever (#10830).
                    assert.notInclude(screenNow(), EMPTY_CANVAS);
                });

                const after = await reload(before, { lostSession });
                const back = await screen.findByRole("dialog", { name: "Join" });
                assert.isNull(within(back).queryByRole("region", { name: "Remove people" }));
                assert.isNull(
                    within(back).queryByRole("region", { name: "New join" }),
                    "no card the reader never made",
                );
                const reopened = await sessionNow();
                assert.strictEqual(reopened.data.currentDraft()?.preview().after.nodes, nodes);
                await userEvent.click(page.elementLocator(back).getByRole("button", { name: "Done", exact: true }));
                await waitFor(() => {
                    assert.isNull(screen.queryByRole("dialog", { name: "Join" }));
                });
                assert.lengthOf(reopened.data.sources(), 1, "people.csv is still there");
                after.view.unmount();
            });
        });
    },
);
