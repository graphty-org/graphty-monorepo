/**
 * The Inspector names the file a node or edge came from (#11540), read from the REAL
 * graphty-element's `session.data.sourcesOf` and `session.data.sources()`, and redraws when a
 * source is taken out.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/** The first file: nodes 1 and 2 and the edge between them. */
const FIRST = "graph [\n node [ id 1 ]\n node [ id 2 ]\n edge [ source 1 target 2 ]\n]\n";
/** The second file, merged in: node 2 again, node 3 and the edge 2 -> 3. */
const SECOND = "graph [\n node [ id 2 ]\n node [ id 3 ]\n edge [ source 2 target 3 ]\n]\n";

/**
 * The workspace with first.gml loaded and second.gml merged in.
 * @returns the session and the inspector.
 */
async function twoSources(): Promise<{ session: GraphSession; inspector: HTMLElement }> {
    const store = createWorkspaceStore({ project: { name: "Two files", id: 1 }, inspected: null });
    render(<Workspace store={store} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.import({ type: "gml", name: "first.gml", config: { data: FIRST } });
    await session.data.import({ type: "gml", name: "second.gml", config: { data: SECOND } }, { mode: "merge" });
    await session.styles.settled();
    const inspector = await screen.findByRole("complementary", { name: "Inspector" });
    return { session, inspector };
}

/**
 * Pick one find result by typing in the graph's Find box, Down to the result and Enter, as the
 * Inspector's find-box test picks an edge.
 * @param typed - what the reader types
 * @param name - the result to pick
 */
async function pick(typed: string, name: RegExp): Promise<void> {
    await userEvent.type(page.getByRole("combobox", { name: "Find", exact: true }), typed);
    const options = await screen.findAllByRole("option");
    const at = options.findIndex((option) => name.test(option.textContent));
    assert.isAtLeast(at, 0, options.map((option) => option.textContent).join(" | "));
    await userEvent.keyboard("{ArrowDown}".repeat(at + 1));
    await userEvent.keyboard("{Enter}");
}

describe("the Inspector's Source row", () => {
    it("names both files for a node both list, and one after a source is removed", async () => {
        const { session, inspector } = await twoSources();
        // The node comes first among the results: Enter picks it.
        await userEvent.type(page.getByRole("combobox", { name: "Find", exact: true }), "2");
        await screen.findAllByRole("option");
        await userEvent.keyboard("{Enter}");
        const both = await within(inspector).findByRole("group", { name: "Sources" });
        within(both).getByText("first.gml, second.gml");
        const second = session.data.sources().find((each) => each.name === "second.gml");
        assert.isDefined(second);
        await session.data.removeSource(second?.key ?? "");
        const one = await within(inspector).findByRole("group", { name: "Source" });
        within(one).getByText("first.gml");
        assert.isNull(within(inspector).queryByRole("group", { name: "Sources" }));
    });

    it("names the file an edge came from", async () => {
        const { inspector } = await twoSources();
        await pick("1", /^1 (--|->) 2/);
        const row = await within(inspector).findByRole("group", { name: "Source" });
        within(row).getByText("first.gml");
    });
});
