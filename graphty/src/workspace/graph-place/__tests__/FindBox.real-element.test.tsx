/**
 * The find box on the REAL graphty-element: a rule over a column the graph does not have says so,
 * and offers the column a run published under that name; the result list closes as a list does;
 * Control+F reaches the box from anywhere; a layer made from a find rule reads as its cards.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession, Layer } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withoutFeatures } from "../../../test/features";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

// These tests drive the Style panel the app shows with file styles off; the panel by part of the
// drawing, which replaces the node tab with them on, is tested in PartsPanel.real-element.test.tsx.
withoutFeatures(["file-styles"]);

/** A hub "a" with three spokes, and the givers' donations. */
const NODES = [
    { id: "a", name: "Ava", donations: 12000 },
    { id: "b", name: "Ben", donations: 500 },
    { id: "c", name: "Cy", donations: 10000 },
    { id: "d", name: "Dee", donations: 50 },
].map((node, i) => ({ ...node, position: { x: (i - 2) * 6, y: 0, z: 0 } }));
const EDGES = [
    { source: "a", target: "b" },
    { source: "a", target: "c" },
    { source: "a", target: "d" },
];

/**
 * Renders the workspace with a project open and loads the graph.
 * @param nodes - the nodes to load.
 * @param edges - the edges to load.
 * @returns the element's session.
 */
async function openWithGraph(
    nodes: readonly Record<string, unknown>[] = NODES,
    edges: readonly Record<string, unknown>[] = EDGES,
): Promise<GraphSession> {
    const store = createWorkspaceStore({ project: { name: "Givers", id: 1 }, inspected: { kind: "everything-row" } });
    render(<Workspace store={store} />);
    let element: HTMLElementTagNameMap["graphty-element"] | null = null;
    await waitFor(() => {
        element = document.querySelector("graphty-element");
        assert.isDefined(element?.session);
    });
    if (element === null) {
        throw new Error("the element never came up");
    }
    const { session } = element as HTMLElementTagNameMap["graphty-element"];
    await session.layout.set("fixed");
    await session.data.addNodes(nodes);
    await session.data.addEdges(edges);
    return session;
}

/**
 * The find box, with focus in it.
 * @returns the box.
 */
async function focusFind(): Promise<HTMLElement> {
    const find = await screen.findByRole("combobox", { name: "Find" });
    await userEvent.click(page.getByRole("combobox", { name: "Find", exact: true }));
    return find;
}

/**
 * The reader's own layers, bottom first.
 * @param session - the element's session.
 * @returns the layers.
 */
function readerLayers(session: GraphSession): Layer[] {
    return session.styles.list().filter((l) => l.source.by === "user");
}

describe("the find box", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("says a rule's column is unknown rather than that nothing matches, and selects nothing", async () => {
        const session = await openWithGraph();
        await focusFind();
        await userEvent.keyboard("=nosuch > `1`{Enter}");

        // The line under the box, and the status line that speaks it.
        await screen.findAllByText('No column named "nosuch"', {});
        assert.isNull(screen.queryByText("Nothing matches this rule"));
        assert.lengthOf(session.selection.nodes, 0);
    });

    it("offers a run's result for its name, and Enter on it selects what the run measured", async () => {
        const session = await openWithGraph();
        await session.runs.start("degree", {}, { style: false });
        await focusFind();
        await userEvent.keyboard("=degree > `2`");

        await screen.findByText("Did you mean Degree?", {});
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.deepEqual([...session.selection.nodes], ["a"]);
        });
    });

    it("offers a run's result as a column while a rule is typed", async () => {
        const session = await openWithGraph();
        await session.runs.start("degree", {}, { style: false });
        await focusFind();
        await userEvent.keyboard("=degr");

        const list = await screen.findByRole("listbox", { name: "Find results" });
        assert.isNotNull(within(list).queryByRole("group", { name: "Columns" }));
    });

    it("closes its list on Escape at the clear button, and on a click outside", async () => {
        await openWithGraph();
        const find = await focusFind();
        await userEvent.keyboard("Av");
        await screen.findByRole("listbox", { name: "Find results" });

        await userEvent.tab();
        assert.strictEqual(document.activeElement?.getAttribute("aria-label"), "Clear search");
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("listbox", { name: "Find results" }));
        });
        assert.strictEqual(document.activeElement, find, "focus is back in the box");

        await userEvent.keyboard("Av");
        await screen.findByRole("listbox", { name: "Find results" });
        await userEvent.click(page.getByRole("complementary", { name: "Inspector", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("listbox", { name: "Find results" }));
        });
        assert.strictEqual((find as HTMLInputElement).value, "Av", "the text stays for coming back to");
    });

    it("takes focus on Control+F from a toolbar button, its text selected for the next search", async () => {
        await openWithGraph();
        await focusFind();
        await userEvent.keyboard("Av");
        const toolbar = await screen.findByRole("toolbar", { name: "Canvas tools" });
        const [first] = within(toolbar).getAllByRole("button");
        first.focus();
        await userEvent.keyboard("{Control>}f{/Control}");

        const find = await screen.findByRole("combobox", { name: "Find" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, find);
        });
        await userEvent.keyboard("Ben");
        assert.strictEqual((find as HTMLInputElement).value, "Ben");
    });

    it("takes every letter typed right after '/' into the box, none as a canvas shortcut (#11259)", async () => {
        await openWithGraph();
        await screen.findByRole("combobox", { name: "Find" });
        const toolbar = await screen.findByRole("toolbar", { name: "Canvas tools" });
        const [first] = within(toolbar).getAllByRole("button");
        first.focus();
        // No pause after "/": "l" is the Legend's key, and must reach the box instead.
        await userEvent.keyboard("/lead");

        const find = await screen.findByRole("combobox", { name: "Find" });
        assert.strictEqual((find as HTMLInputElement).value, "lead");
        assert.strictEqual(
            screen.getByRole("button", { name: "Legend" }).getAttribute("aria-pressed"),
            "false",
            "the Legend stays off",
        );
    });

    it("makes a layer from a number rule named by its card, and shows the rule as that card", async () => {
        const session = await openWithGraph();
        await focusFind();
        await userEvent.keyboard("=donations >= `10000`{Enter}");
        await waitFor(() => {
            assert.sameMembers([...session.selection.nodes], ["a", "c"]);
        });
        const before = readerLayers(session).length;
        await userEvent.click(
            page
                .getByRole("complementary", { name: "Inspector", exact: true })
                .getByRole("button", { name: /actions$/ }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: /New layer from selection/ }));
        const tab = await screen.findByTestId("style-tab", {});
        await userEvent.click(page.elementLocator(tab).getByRole("button", { name: "Add to node fill", exact: true }));
        // Fill also offers Picture, so its "+" opens a menu.
        await userEvent.click(page.getByRole("menuitem", { name: "Color", exact: true }));
        const field = page.getByRole("textbox", { name: /^Node color(,|$)/ });
        await userEvent.clear(field);
        await userEvent.type(field, "00AA55{Enter}");
        await waitFor(() => {
            assert.lengthOf(readerLayers(session), before + 1);
        });

        const made = readerLayers(session).at(-1);
        assert.strictEqual(made?.name, "donations 10000 or more");
        const which = await screen.findByRole("button", { name: /^Which nodes/ });
        const said = which.getAttribute("aria-label") ?? "";
        assert.include(said, "donations 10000 or more");
        assert.notInclude(said, "A rule set elsewhere");
    });

    it("keeps every node a Select where row picks on the canvas (#9287)", async () => {
        // A row of eleven nodes; the picks lean left, so their center is far from the middle, and
        // a glide to that center at the fitted zoom would push the rightmost pick off the canvas.
        const picked = new Set([0, 1, 2, 10]);
        const row = Array.from({ length: 11 }, (_, i) => ({
            id: `n${String(i)}`,
            stage: picked.has(i) ? "Approved" : "Trial",
            position: { x: (i - 5) * 6, y: 0, z: 0 },
        }));
        const chain = row.slice(1).map((node, i) => ({ source: `n${String(i)}`, target: node.id }));
        const session = await openWithGraph(row, chain);
        const element = document.querySelector("graphty-element");
        if (element === null) {
            throw new Error("the element never came up");
        }
        await session.layout.setDimension("2d");
        await element.waitForSettled();
        await element.applyCameraView("fitToGraph");
        await element.waitForStableFrame();

        await focusFind();
        await userEvent.keyboard("Approved");
        await userEvent.click(page.getByRole("option", { name: "Select where stage is Approved (4)", exact: true }));
        await waitFor(() => {
            assert.sameMembers([...session.selection.nodes], ["n0", "n1", "n2", "n10"]);
        });
        await element.waitForStableFrame();

        const box = element.getBoundingClientRect();
        for (const id of session.selection.nodes) {
            const at = element.nodeScreenPosition(id);
            assert.isTrue(at?.visible, `${id} is drawn on the canvas`);
            assert.isTrue(
                (at?.x ?? -1) >= 0 && (at?.x ?? -1) <= box.width && (at?.y ?? -1) >= 0 && (at?.y ?? -1) <= box.height,
                `${id} is inside the view`,
            );
        }
    });
});
