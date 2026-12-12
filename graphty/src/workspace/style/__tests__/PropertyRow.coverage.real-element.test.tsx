/**
 * The Style tab's property rows down their less traveled paths, on the REAL graphty-element and Les
 * Miserables, driven by real clicks and keys: a number typed into a size that multiplies what lies
 * beneath keeps multiplying; a set lift shows its minus and takes a typed value; and a shape set for a few
 * groups shows the one value the rest paint, which can be changed there, and which groups differ.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession, Layer } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { showKind } from "./kindTab";

/**
 * Les Miserables in the workspace, with the starting rows.
 * @returns the session.
 */
async function openMiserables(): Promise<GraphSession> {
    await page.viewport(1440, 900);
    render(<Workspace store={createWorkspaceStore({ project: { name: "Untitled", id: 1 } })} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.import({ type: "gml", name: "les-miserables.gml", config: { data: lesMiserables } });
    await session.config.set({ startingRows: true, hideUnpainted: true });
    return session;
}

/**
 * Adds a layer over everything and waits for it to paint.
 * @param session - the session.
 * @param spec - its name, side and what it sets.
 * @returns the layer.
 */
async function addLayer(
    session: GraphSession,
    spec: Omit<Parameters<GraphSession["styles"]["add"]>[0], "selector">,
): Promise<Layer> {
    const layer = await session.styles.add({ ...spec, selector: { match: "everything" } });
    await session.styles.settled();
    return layer;
}

/**
 * Opens a tree row's Style tab by a click on the row.
 * @param name - the row's visible name.
 * @param kind - the tab of the side the row styles.
 * @returns the Style tab.
 */
async function openStyle(name: string, kind: "node" | "edge" = "node"): Promise<HTMLElement> {
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: new RegExp(`^${name}, `) }));
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    const style = await within(inspector).findByRole("tab", { name: "Style" });
    if (style.getAttribute("aria-selected") !== "true") {
        await userEvent.click(page.elementLocator(inspector).getByRole("tab", { name: "Style", exact: true }));
    }
    await showKind(kind);
    return screen.findByTestId("style-tab");
}

/**
 * A property row by its channel, once it is drawn.
 * @param tab - the Style tab.
 * @param channel - the channel.
 * @returns the row.
 */
function row(tab: HTMLElement, channel: string): Promise<HTMLElement> {
    return waitFor(() => {
        const found = tab.querySelector<HTMLElement>(`.ws-row[data-line="${channel}"]`);
        assert.isNotNull(found, `the ${channel} row is drawn`);
        return found ?? tab;
    });
}

/**
 * A row's typed box.
 * @param line - the row.
 * @returns its input.
 */
function inputOf(line: HTMLElement): HTMLInputElement {
    const input = line.querySelector<HTMLInputElement>(".ws-field-control input");
    if (input === null) {
        throw new Error("the row has no typed box");
    }
    return input;
}

describe("the Style tab's property rows, side paths", () => {
    it("a size typed over one that multiplies what lies beneath keeps multiplying", async () => {
        const session = await openMiserables();
        const layer = await addLayer(session, {
            name: "Scaled",
            target: "node",
            encode: { "node.size": { value: 2, combine: "multiply" } },
        });
        const tab = await openStyle("Scaled");
        const size = await row(tab, "node.size");
        // The multiply shows as its sign before the number.
        assert.include(within(size).getByText("x").textContent ?? "", "x");
        const input = inputOf(size);
        assert.strictEqual(input.value, "2");

        await userEvent.tripleClick(input);
        await userEvent.keyboard("3{Enter}");
        await waitFor(() => {
            assert.deepEqual(session.styles.get(layer.id)?.encode?.["node.size"], { value: 3, combine: "multiply" });
        });
    });

    it("a set lift shows with its minus and takes a typed value", async () => {
        const session = await openMiserables();
        const layer = await addLayer(session, { name: "Lifted", target: "edge", set: { "edge.lift": 2 } });
        const tab = await openStyle("Lifted", "edge");
        const lift = await row(tab, "edge.lift");

        // Every set line has its visible "-" (design 2.5).
        assert.isNotEmpty(within(lift).getAllByRole("button", { name: /^Remove / }));

        await userEvent.tripleClick(inputOf(lift));
        await userEvent.keyboard("4{Enter}");
        await waitFor(() => {
            assert.strictEqual(session.styles.get(layer.id)?.set?.["edge.lift"], 4);
        });
    });

    it("a shape set for a few groups shows the rest's shape, changed there, and which groups differ", async () => {
        const session = await openMiserables();
        const layer = await addLayer(session, {
            name: "Few",
            target: "node",
            encode: { "node.shape": { by: "data.name", map: { Valjean: "box" }, otherwise: "sphere" } },
        });
        const tab = await openStyle("Few");
        const shape = await row(tab, "node.shape");

        // Which groups have their own opens the binding's popover.
        await userEvent.click(
            page.elementLocator(shape).getByRole("button", { name: /^Node shape: Box for 1 group by / }),
        );
        const dialog = await screen.findByRole("dialog", { name: /^Shape by / });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isFalse(dialog.isConnected, "the popover closed");
        });

        // The rest's shape is a field of its own.
        await userEvent.click(page.elementLocator(shape).getByLabelText(/^Node shape, /));
        await userEvent.click(page.getByRole("option", { name: /cylinder/i }));
        await waitFor(() => {
            const binding = session.styles.get(layer.id)?.encode?.["node.shape"];
            assert.deepInclude(binding, { by: "data.name", map: { Valjean: "box" }, otherwise: "cylinder" });
        });
    });
});
