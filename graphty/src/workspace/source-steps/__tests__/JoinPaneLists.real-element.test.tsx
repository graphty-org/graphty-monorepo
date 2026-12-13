/**
 * The join workspace's lower pane on the REAL graphty-element with the source-steps experiment on, driven
 * by clicks (issue #6673): the rows behind a Fields join's counts, each value column read from the graph
 * ("held") beside the one read from the file ("incoming"); the headers of one source matched with itself
 * pressed past both ends; and a header pressed on a card's second match, picked by the Match switch.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor, within } from "../../../test/test-utils";
import { choose, emptyProject, joinAs, joinsOf, openJoins, pickFields, pickSources, stageFile } from "./sourceSteps";

withFeatures(["source-steps"]);

const PEOPLE = "badge,name,phone\nB1,Ann,555\nB2,Bo,555\nB3,Cy,777\nB4,Di,";
/** 999 is nobody's phone. */
const WATCH = "value,risk\n555,high\n777,low\n999,none";
const ENTRIES = "entry,badge,door\nE1,B1,D1\nE2,B2,D2";
const DOORS = "door,title\nD1,North\nD2,South";

/**
 * People in the graph, the other files staged, and the workspace open.
 * @param files - the other files' names and contents.
 * @returns the session and the workspace.
 */
async function opened(
    ...files: readonly (readonly [name: string, text: string])[]
): Promise<{ session: GraphSession; modal: HTMLElement }> {
    await page.viewport(1280, 1000);
    const { store, session } = await emptyProject();
    await session.data.import(
        { type: "csv", config: { data: PEOPLE }, name: "people.csv" },
        { key: "badge", type: "person" },
    );
    store.set({ dockOpen: false, dockMaximized: false });
    for (const [name, text] of files) {
        await stageFile(name, text);
        await screen.findByRole("listitem", { name });
    }
    return { session, modal: await openJoins() };
}

/**
 * Opens one count's list from the open card and reads it.
 * @param modal - the workspace.
 * @param count - the count, as the card words it.
 * @returns the list's headers and its rows' cells.
 */
async function listOf(modal: HTMLElement, count: string): Promise<{ heads: string[]; rows: string[][] }> {
    await userEvent.click(page.elementLocator(modal).getByRole("button", { name: count, exact: true }));
    const grid = await within(modal).findByRole("grid", { name: "Rows" });
    return waitFor(() => {
        const heads = within(grid)
            .getAllByRole("columnheader")
            .map((cell) => cell.textContent ?? "");
        const rows = within(grid)
            .getAllByRole("row")
            .slice(1)
            .map((row) =>
                [...within(row).queryAllByRole("rowheader"), ...within(row).queryAllByRole("gridcell")].map(
                    (cell) => cell.textContent ?? "",
                ),
            );
        assert.isNotEmpty(rows);
        return { heads, rows };
    });
}

/**
 * Presses the header of a field in a source's table, as a reader picks a field there.
 * @param modal - the workspace.
 * @param name - the table.
 * @param field - the field.
 */
async function press(modal: HTMLElement, name: string, field: string): Promise<void> {
    const grid = within(modal).getByRole("grid", { name });
    const header = within(grid)
        .getAllByRole("columnheader")
        .find((each) => new RegExp(`(^|Matched|suggested)${field}( |$)`).test(each.textContent ?? ""));
    if (header === undefined) {
        throw new Error(`no header for ${field}`);
    }
    await userEvent.click(page.elementLocator(header).getByRole("button"));
}

/**
 * Waits for a field list to read a field.
 * @param modal - the workspace.
 * @param name - the list.
 * @param field - the field, or "" for none.
 */
async function reads(modal: HTMLElement, name: string, field: string): Promise<void> {
    await waitFor(() => {
        assert.strictEqual(within(modal).getByRole<HTMLInputElement>("combobox", { name }).value, field, name);
    });
}

describe("the join workspace's lower pane (source-steps)", () => {
    it("lists a Fields join's matched rows with the graph's values beside the file's, and a node with no match by the graph's alone", async () => {
        const { session, modal } = await opened(["watch.csv", WATCH]);
        await pickSources(modal, "people", "watch");
        await pickFields(modal, "phone", "value");
        await joinAs(modal, "Fields of watch on people");
        await within(modal).findByRole("radio", { name: "Fields of watch on people", checked: true });
        await waitFor(() => {
            assert.isNotEmpty(joinsOf(session));
        });
        const matched = await listOf(modal, "3 nodes matched");
        assert.deepStrictEqual(matched.heads, [
            "Key",
            "From",
            "Effect",
            "held badge",
            "held name",
            "held phone",
            "incoming value",
            "incoming risk",
        ]);
        assert.deepStrictEqual(matched.rows, [
            ["555", "watch", "changed", "B1", "Ann", "555", "555", "high"],
            ["555", "watch", "changed", "B2", "Bo", "555", "555", "high"],
            ["777", "watch", "changed", "B3", "Cy", "777", "777", "low"],
        ]);
        await userEvent.click(page.elementLocator(modal).getByRole("button", { name: "Tables", exact: true }));
        // Di has no phone: her node is listed by what the graph holds, with no side word on its columns.
        const alone = await listOf(modal, "1 node with no match");
        assert.deepStrictEqual(alone.heads, ["Key", "From", "Effect", "badge", "name"]);
        assert.deepStrictEqual(alone.rows, [["B4", "people", "unchanged", "B4", "Di"]]);
        await userEvent.click(page.elementLocator(modal).getByRole("button", { name: "Tables", exact: true }));
        // What the nodes hold once joined, the watch's columns among them.
        const differ = await listOf(modal, "2 types differ");
        assert.deepStrictEqual(differ.heads, ["Key", "From", "Effect", "badge", "name", "phone", "value", "risk"]);
        assert.deepStrictEqual(differ.rows, [
            ["high", "people", "changed", "B1", "Ann", "555", "555", "high"],
            ["low", "people", "changed", "B3", "Cy", "777", "777", "low"],
        ]);
    });

    it("the headers of one source matched with itself, pressed past both ends, move the second end, clear it, and clear the first", async () => {
        const { modal } = await opened();
        await pickSources(modal, "people", "people");
        await press(modal, "people", "name");
        await reads(modal, "Field 1", "name");
        await press(modal, "people", "name");
        await reads(modal, "Field 2", "name");
        // Both ends picked: another field moves the second end to it.
        await press(modal, "people", "phone");
        await reads(modal, "Field 2", "phone");
        await reads(modal, "Field 1", "name");
        // The second end's field again clears it.
        await press(modal, "people", "phone");
        await reads(modal, "Field 2", "");
        await press(modal, "people", "badge");
        await reads(modal, "Field 2", "badge");
        // The first end's field clears the first end, the second kept.
        await press(modal, "people", "name");
        await reads(modal, "Field 1", "");
        await reads(modal, "Field 2", "badge");
    });

    it("the Match switch shows a card's second match, whose header picks its field and leaves the first match alone", async () => {
        const { modal } = await opened(["doors.csv", DOORS], ["entries.csv", ENTRIES]);
        await pickSources(modal, "people", "entries");
        await pickFields(modal, "badge", "badge");
        await userEvent.click(page.elementLocator(modal).getByRole("button", { name: "+ Match", exact: true }));
        await choose(modal, "Match 2 source 1", "entries");
        await choose(modal, "Match 2 source 2", "doors");
        const matches = page.elementLocator(modal).getByRole("radiogroup", { name: "Match", exact: true });
        await userEvent.click(matches.getByText("badge", { exact: true }));
        await within(modal).findByRole("grid", { name: "people" });
        await userEvent.click(matches.getByText("Match 2", { exact: true }));
        await within(modal).findByRole("grid", { name: "doors" });
        await press(modal, "doors", "door");
        await reads(modal, "Match 2 field 2", "door");
        await reads(modal, "Field 1", "badge");
        await reads(modal, "Field 2", "badge");
    });
});
