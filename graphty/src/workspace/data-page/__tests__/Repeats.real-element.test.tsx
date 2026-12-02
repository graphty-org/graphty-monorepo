/**
 * Adding a newer copy of a loaded file on the REAL graphty-element: the Add page says how many of
 * the file's edges the graph already holds (the element's `repeated.seen`) and offers to replace
 * the graph's source with the file, beside Load, and Load's description carries that warning. A file with no repeated edge shows neither.
 * When every edge in the file repeats, Load would only double them, so Replace is the primary
 * button and takes the focus, and replaces at once with no second page, reading the file with the
 * column roles the reader set on the page; when some edges are new, Load stays the primary.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { act } from "react";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import FRIENDS from "../../../../../design/ui/studio/tool/files/friends.csv?raw";
import FRIENDS_V2 from "../../../../../design/ui/studio/tool/files/friends-v2.csv?raw";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { openDataPage } from "../request";
import { repeatsWords } from "../words";
import { assertNoLoadSentences, modelCount } from "./pageGroups";

/**
 * The Load button's accessible description, read from its aria-describedby ids.
 * @returns The description, "" when it has none
 */
function loadDescription(): string {
    const ids = screen.getByRole("button", { name: "Load" }).getAttribute("aria-describedby") ?? "";
    return ids
        .split(" ")
        .filter((id) => id !== "")
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
}

/**
 * Draws the workspace with the real element and loads friends.csv.
 * @returns the store and the live session.
 */
async function openFriends(): Promise<{ store: ReturnType<typeof createWorkspaceStore>; live: GraphSession }> {
    const store = createWorkspaceStore({ project: { name: "friends", id: 1 }, place: "graph" });
    render(<Workspace store={store} />);
    let session: GraphSession | undefined;
    await waitFor(() => {
        session = document.querySelector("graphty-element")?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.import({ type: "csv", config: { data: FRIENDS }, name: "friends.csv" });
    return { store, live: session };
}

describe("Add a file whose edges the graph already holds", () => {
    it("words the count", () => {
        assert.equal(
            repeatsWords(41, "friends"),
            "41 edges in this file are already in friends. Load adds them a second time.",
        );
        assert.equal(
            repeatsWords(1, "friends"),
            "1 edge in this file is already in friends. Load adds it a second time.",
        );
    });

    it("says so and offers Replace beside Load, which leaves 41 edges; a file of other edges shows neither", async () => {
        const { store, live } = await openFriends();

        // Nothing repeats: no line, no Replace.
        act(() => {
            openDataPage(store, { intent: "add", files: [new File(["source,target\nZed,Yan\n"], "others.csv")] });
        });
        await screen.findByTestId("model-strip", {});
        // An addition's counts are the graph's and what the file adds ("20 + 0"), as stat rows, never
        // a sentence and never the total under the file's name.
        const graph = live.data.statistics();
        await waitFor(() => {
            assert.match(modelCount("Nodes"), new RegExp(`^${String(graph.nodeCount)} \\+ \\d+$`));
        });
        assert.match(modelCount("Edges"), new RegExp(`^${String(graph.edgeCount)} \\+ \\d+$`));
        assertNoLoadSentences();
        assert.isNull(screen.queryByTestId("repeats"));
        assert.isNull(screen.queryByRole("button", { name: "Replace friends.csv" }));
        // What the load makes and the blocked reason, if any, describe Load: no warning.
        assert.equal(
            loadDescription(),
            [screen.getByTestId("model-strip").textContent, document.getElementById("dp-load-reason")?.textContent]
                .filter((words) => words !== undefined && words !== null)
                .join(" "),
        );
        await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));

        // One edge repeats and one is new: Replace is offered, Load stays the primary.
        act(() => {
            openDataPage(store, {
                intent: "add",
                files: [new File(["source,target\nAva,Ben\nZed,Yan\n"], "some.csv")],
            });
        });
        await screen.findByTestId("repeats", {});
        assert.equal(screen.getByRole("button", { name: "Replace friends.csv" }).dataset.variant, "default");
        assert.equal(screen.getByRole("button", { name: "Load" }).dataset.variant, "filled");
        await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));

        act(() => {
            openDataPage(store, { intent: "add", files: [new File([FRIENDS_V2], "friends-v2.csv")] });
        });
        const line = await screen.findByTestId("repeats", {});
        // A stat row, never a sentence: the sentence is Load's description only.
        assert.equal(
            within(line).getByRole("group", { name: "Already in friends" }).textContent,
            "Already in friends41",
        );
        assertNoLoadSentences();
        assert.include(loadDescription(), repeatsWords(41, "friends"), "Load's description carries the warning");
        // Every edge repeats: Replace is the primary, and a ready file's focus goes to it.
        const replace = screen.getByRole("button", { name: "Replace friends.csv" });
        assert.equal(replace.dataset.variant, "filled");
        assert.equal(screen.getByRole("button", { name: "Load" }).dataset.variant, "default");
        await waitFor(() => {
            assert.strictEqual(document.activeElement, replace);
        });
        await userEvent.click(page.getByRole("button", { name: "Replace friends.csv", exact: true }));

        // Replace replaces at once, with no second page asking again (a load can be undone).
        await waitFor(() => {
            assert.strictEqual(store.get().page, "panels");
            assert.strictEqual(live.data.statistics().edgeCount, 41);
        });
        assert.isNull(screen.queryByRole("heading", { name: "Replace: friends-v2.csv" }), "no second page");
        assert.match(store.get().notice?.message ?? "", /^Replaced friends\.csv with friends-v2\.csv/);
        // One Undo takes the replace back.
        await act(async () => {
            await live.undo();
        });
        await waitFor(() => {
            assert.strictEqual(live.data.sources()[0]?.name, "friends.csv");
        });
    });

    it("Replace keeps the column roles the reader changed on the page", async () => {
        const { store, live } = await openFriends();
        act(() => {
            openDataPage(store, { intent: "add", files: [new File([FRIENDS_V2], "friends-v2.csv")] });
        });
        await screen.findByTestId("repeats", {});
        // The element reads weight as the edges' weight; the reader makes it a plain attribute.
        await userEvent.click(page.getByRole("combobox", { name: "Role of weight", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "Attribute", exact: true }));
        await waitFor(() => {
            assert.equal(screen.getByRole<HTMLInputElement>("combobox", { name: "Role of weight" }).value, "Attribute");
        });
        await userEvent.click(page.getByRole("button", { name: "Replace friends.csv", exact: true }));

        await waitFor(() => {
            assert.match(store.get().notice?.message ?? "", /^Replaced friends\.csv with friends-v2\.csv/);
        });
        const [table] = Object.values(live.data.sources()[0]?.mapping?.tables ?? {});
        assert.isDefined(table, "the replaced load says how its table was read");
        assert.isUndefined(table.weight ?? undefined, "weight stays an attribute, as the reader chose");
    });
});
