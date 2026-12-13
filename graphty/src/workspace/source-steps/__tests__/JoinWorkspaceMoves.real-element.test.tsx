/**
 * The join workspace on the REAL graphty-element with the source-steps experiment on, driven by
 * clicks and keys: a card moved up from its menu, cards folded and unfolded by their own buttons,
 * Frame the matches with a card open and with none, a card's match count, the Before / After
 * switch, Delete with no card open, and Clear (issue #6673).
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { wheelOver } from "../../../test/real-pointer";
import { screen, waitFor, within } from "../../../test/test-utils";
import {
    draftOf,
    emptyProject,
    fromHeadMenu,
    joinAs,
    joinLines,
    openJoins,
    pickFields,
    pickSources,
    stageFile,
} from "./sourceSteps";

withFeatures(["source-steps"]);

const PEOPLE = "badge,name,dept\nB1,Ann,Ops\nB2,Bo,Lab\nB3,Cy,Sales";
const ENTRIES = "entry,badge,door\nE1,B1,D1\nE2,B1,D2\nE3,B2,D1\nE4,B9,D1\nE6,B2,D2";
const DOORS = "door,name\nD1,North\nD2,South";

type Element = HTMLElementTagNameMap["graphty-element"];

/**
 * People in the graph, doors and entries staged, and the workspace open with two joins:
 * people + entries, then doors + entries.
 * @returns the session, the element and the workspace.
 */
async function twoJoins(): Promise<{ session: GraphSession; element: Element; modal: HTMLElement }> {
    await page.viewport(1280, 900);
    const { session } = await emptyProject();
    await session.data.import(
        { type: "csv", config: { data: PEOPLE }, name: "people.csv" },
        { key: "badge", type: "person" },
    );
    for (const [name, text] of [
        ["doors.csv", DOORS],
        ["entries.csv", ENTRIES],
    ] as const) {
        await stageFile(name, text);
        await screen.findByRole("listitem", { name });
    }
    const modal = await openJoins();
    await pickSources(modal, "people", "entries");
    await pickFields(modal, "badge", "badge");
    await joinAs(modal, "Node per entries row, linked to people");
    await userEvent.click(page.elementLocator(modal).getByRole("button", { name: "Join", exact: true }));
    await pickSources(modal, "doors", "entries");
    await pickFields(modal, "door", "door");
    await joinAs(modal, "Edge from doors to entries");
    await waitFor(() => {
        assert.deepStrictEqual(joinLines(modal), ["people + entries", "doors + entries"]);
    });
    const element = document.querySelector<Element>("graphty-element:not([data-start-page])");
    if (element === null) {
        throw new Error("no graph");
    }
    return { session, element, modal };
}

/**
 * The open card, or null with every card folded.
 * @param modal - the workspace.
 * @returns it.
 */
function openCard(modal: HTMLElement): HTMLElement | null {
    return modal.querySelector<HTMLElement>("[data-card-id]:not([data-folded])");
}

/**
 * Folds the open card, doors + entries, by its own Collapse button.
 * @param modal - the workspace.
 */
async function collapseOpen(modal: HTMLElement): Promise<void> {
    await userEvent.click(
        page.elementLocator(modal).getByRole("button", { name: "Collapse doors + entries", exact: true }),
    );
    await waitFor(() => {
        assert.isNull(openCard(modal), "no card is open");
    });
}

describe("the join workspace's cards", () => {
    it("moves the second card up from its menu, as one block of steps", async () => {
        const { session, modal } = await twoJoins();
        const card = openCard(modal);
        assert.include(card?.textContent ?? "", "doors");
        await userEvent.click(page.elementLocator(card ?? modal).getByRole("button", { name: /^More for / }));
        const menu = await screen.findByRole("menu");
        await userEvent.click(page.elementLocator(menu).getByRole("menuitem", { name: /^Move up/ }));
        await waitFor(() => {
            assert.deepStrictEqual(joinLines(modal), ["doors + entries", "people + entries"]);
        });
        const ops = draftOf(session)
            .steps()
            .filter((row) => row.op.startsWith("join."));
        assert.isAbove(ops.length, 0, "the joins are still in the draft");
    });

    it("folds the open card by its own button, and opens another by unfolding it", async () => {
        const { modal } = await twoJoins();
        await collapseOpen(modal);
        await userEvent.click(
            page.elementLocator(modal).getByRole("button", { name: "Expand people + entries", exact: true }),
        );
        await waitFor(() => {
            assert.include(openCard(modal)?.textContent ?? "", "people");
        });
    });

    it("frames the open card's matches, and the whole graph with no card open", async () => {
        const { element, modal } = await twoJoins();
        const before = element.getCameraState();
        await fromHeadMenu(modal, "Frame the matches");
        await waitFor(() => {
            assert.notDeepEqual(element.getCameraState(), before, "the view moved to the matches");
        });
        await collapseOpen(modal);
        // Zoomed in by the wheel first, so framing the whole graph has somewhere to go.
        await element.waitForStableFrame();
        const matches = element.getCameraState();
        await wheelOver(element, -600);
        await waitFor(() => {
            assert.notDeepEqual(element.getCameraState(), matches);
        });
        await element.waitForStableFrame();
        const framed = element.getCameraState();
        await fromHeadMenu(modal, "Frame the matches");
        await waitFor(() => {
            assert.notDeepEqual(element.getCameraState(), framed, "the view moved to the whole graph");
        });
    });

    it("lists the open card's matched rows from its count, and flips Before / After", async () => {
        const { session, modal } = await twoJoins();
        assert.isNotNull(openCard(modal)?.querySelector(".sel-count") ?? null, "the card counts its matches");
        await userEvent.click(page.getByCss("[data-card-id]:not([data-folded]) .sel-count"));
        await waitFor(() => {
            const matched = within(modal).getByRole("radio", { name: "Matched" });
            assert.isTrue((matched as HTMLInputElement).checked, "the table shows the matched rows");
        });
        const { side } = draftOf(session);
        const other = side === "after" ? "Before" : "After";
        // A segmented control's radio is drawn by its label: the reader clicks the word.
        await userEvent.click(
            page
                .elementLocator(modal)
                .getByRole("radiogroup", { name: "Before / After" })
                .getByText(other, { exact: true }),
        );
        await waitFor(() => {
            assert.notStrictEqual(draftOf(session).side, side);
        });
    });

    it("does nothing on Delete with no card open, and empties the list on Clear", async () => {
        const { modal } = await twoJoins();
        await collapseOpen(modal);
        modal.focus();
        await userEvent.keyboard("{Delete}");
        assert.deepStrictEqual(joinLines(modal), ["people + entries", "doors + entries"], "no card goes");
        await fromHeadMenu(modal, "Clear");
        await waitFor(() => {
            assert.deepStrictEqual(joinLines(modal), []);
        });
        assert.isNotNull(within(modal).queryByRole("button", { name: "Join" }));
    });
});
