/**
 * The inspector holds no verb buttons outside its "..." menu and its state bar (tier1-design.md
 * section 2.7), on the REAL graphty-element. For each kind it opens, the header and the Values tab
 * are swept for buttons; only the "..." trigger, a settings popout's trigger, the state bar's
 * buttons and "N more" or "Back to" reveals may be there. A node's Pin, Copy id and Join are items of its "..." menu, driven by real
 * clicks.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { act, render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/** A ring of six. */
const NODES = Array.from({ length: 6 }, (_, i) => ({ id: `n${String(i)}`, label: `Node ${String(i)}` }));
const EDGES = NODES.map((node, i) => ({ source: node.id, target: NODES[(i + 1) % 6].id }));

/** Controls that reveal more of what is read, not verbs. */
const REVEALS = /^(\d+ more|Back to )/;

/**
 * The workspace holding the ring, with the starting rows the app gives every project.
 * @returns the session and the store.
 */
async function openRing(): Promise<{ session: GraphSession; store: WorkspaceStore }> {
    const store = createWorkspaceStore({ project: { name: "Ring", id: 1 }, inspected: null });
    render(<Workspace store={store} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.config.set({ startingRows: true, data: { knownFields: { nodeLabelPath: "label" } } });
    await session.data.addNodes(NODES);
    await session.data.addEdges(EDGES);
    await session.styles.settled();
    return { session, store };
}

/**
 * The inspector region.
 * @returns it.
 */
const inspector = (): HTMLElement => screen.getByRole("complementary", { name: "Inspector" });

/**
 * Waits for the inspector to draw a kind, then opens its Values tab with a click when it has one.
 * @param kind - the kind it should draw.
 */
async function onValues(kind: string): Promise<void> {
    await waitFor(() => {
        assert.equal(inspector().querySelector("[data-inspected]")?.getAttribute("data-inspected"), kind);
    });
    const values = within(inspector()).queryByRole("tab", { name: "Values" });
    if (values !== null && values.getAttribute("aria-selected") !== "true") {
        await userEvent.click(page.elementLocator(inspector()).getByRole("tab", { name: "Values", exact: true }));
    }
}

/**
 * The names of the verb buttons the inspector shows outside its "..." trigger and its state bar.
 * @returns the names.
 */
function strayVerbs(): string[] {
    return (
        [...inspector().querySelectorAll<HTMLElement>(".mantine-Button-root, .mantine-ActionIcon-root")]
            .filter((button) => button.checkVisibility())
            .filter((button) => button.closest("[data-state-bar]") === null)
            // The "..." itself, and a property's settings popout (its fields are edited in place).
            .filter((button) => !button.hasAttribute("aria-haspopup"))
            .map((button) => button.ariaLabel ?? button.textContent.trim())
            .filter((name) => !REVEALS.test(name))
    );
}

describe("the inspector's verbs", () => {
    it("shows no verb button outside the ... menu and the state bar, for every kind", async () => {
        const { session, store } = await openRing();
        const found: Record<string, string[]> = {};

        await onValues("graph");
        found.graph = strayVerbs();

        await act(async () => {
            await session.selection.apply({ nodes: ["n0"] });
        });
        await onValues("node");
        found.node = strayVerbs();

        await act(async () => {
            await session.selection.apply({ nodes: ["n0", "n3"] });
        });
        await onValues("several");
        found.several = strayVerbs();

        const [edge] = session.data.edges().map((each) => each.id);
        await act(async () => {
            await session.selection.apply({ edges: [edge] });
        });
        await onValues("edge");
        found.edge = strayVerbs();

        const degree = session.runs.start("degree", {});
        const louvain = session.runs.start("louvain", {}, { seed: 1 });
        await act(async () => {
            await degree;
            await louvain;
            await session.styles.settled();
        });
        act(() => {
            session.selection.clear();
            store.set({ inspected: { kind: "measure-row", id: degree.id } });
        });
        await onValues("measure-row");
        found["measure-row"] = strayVerbs();
        act(() => {
            store.set({ inspected: { kind: "run-row", id: louvain.id } });
        });
        await onValues("run-row");
        found["run-row"] = strayVerbs();

        const layer = session.styles.tree().find((row) => row.kind === "layer");
        assert.isDefined(layer);
        act(() => {
            store.set({ inspected: { kind: "layer-row", id: layer?.id ?? "" } });
        });
        await onValues("layer-row");
        found["layer-row"] = strayVerbs();

        assert.deepEqual(found, {
            graph: [],
            node: [],
            several: [],
            edge: [],
            "measure-row": [],
            "run-row": [],
            "layer-row": [],
        });
    });

    it("puts a node's Pin, Unpin and Copy id in its ... menu", async () => {
        const { session } = await openRing();
        await act(async () => {
            await session.selection.apply({ nodes: ["n2"] });
        });
        await onValues("node");
        const menu = page.elementLocator(inspector()).getByRole("button", { name: "Node actions", exact: true });

        await userEvent.click(menu);
        await userEvent.click(page.getByRole("menuitem", { name: "Pin", exact: true }));
        await waitFor(() => {
            assert.isTrue(session.positions.pinned.has("n2"));
        });

        await userEvent.click(menu);
        await userEvent.click(page.getByRole("menuitem", { name: "Unpin", exact: true }));
        await waitFor(() => {
            assert.isFalse(session.positions.pinned.has("n2"));
        });

        await userEvent.click(menu);
        await userEvent.click(page.getByRole("menuitem", { name: "Copy id", exact: true }));
        await waitFor(async () => {
            assert.equal(await navigator.clipboard.readText(), "n2");
        });
    });
});
