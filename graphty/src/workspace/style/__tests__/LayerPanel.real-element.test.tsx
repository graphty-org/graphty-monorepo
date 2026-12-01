/**
 * The layer panel on the REAL graphty-element and Les Miserables, driven by real clicks and keys:
 * removing a layer's
 * last condition is said, with Undo, and Done stays; a card with no value shows no count and is
 * dropped with a word; a layer named by default follows its rule; a bare column name reads as a
 * "Has a value" card; a new layer opens on its Node tab, and the Node tab starts with node lines;
 * the collapsed Which row of an empty layer opens its list in one click.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession, Layer } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { withoutFeatures } from "../../../test/features";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { selectWithTwin } from "../../../test/twin-layer";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { DEFAULT_NAME_KEY } from "../cards";

// These tests drive the Style panel the app shows with file styles off; the panel by part of the
// drawing, which replaces the node tab with them on, is tested in PartsPanel.real-element.test.tsx.
withoutFeatures(["file-styles"]);

/**
 * Les Miserables in the workspace with its starting rows.
 * @returns The session, the store and the node id of a character by name.
 */
async function openScene(): Promise<{
    session: GraphSession;
    store: WorkspaceStore;
    idOf: (name: string) => string;
}> {
    await page.viewport(1440, 900);
    const store = createWorkspaceStore({ project: { name: "Untitled", id: 1 } });
    render(<Workspace store={store} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.import({ type: "gml", name: "les-miserables.gml", config: { data: lesMiserables } });
    await session.config.set({ startingRows: true, editableBase: true, runPlacement: "top" });
    const idOf = (name: string): string => String(session.data.nodes().find((n) => n.name === name)?.id);
    return { session, store, idOf };
}

/**
 * Clicks a row of the style tree.
 * @param name - The row's name, as its accessible name starts.
 */
async function clickRow(name: string): Promise<void> {
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: new RegExp(`^${name}, `) }));
}

/**
 * The notice's words, once one shows them.
 * @param words - what it should say.
 */
async function noticeSays(words: RegExp): Promise<void> {
    await waitFor(() => {
        const slot = document.querySelector(".ws-notice-slot");
        assert.match(slot?.textContent ?? "", words);
    });
}

/**
 * A layer on every node, colored, opened in the inspector.
 * @param session - the element's session.
 * @param spec - its name and selector.
 * @returns the layer.
 */
async function openLayer(
    session: GraphSession,
    spec: Pick<Layer, "name" | "selector"> & Partial<Pick<Layer, "userData">>,
): Promise<Layer> {
    const layer = await session.styles.add({ ...spec, target: "node", set: { "node.color": "#0072b2" } });
    await session.styles.settled();
    await clickRow(spec.name);
    return layer;
}

/**
 * A layer opened beside a twin, for its condition cards: one layer alone edits its rule in the
 * selection editor.
 * @param session - the element's session.
 * @param spec - its name and selector.
 * @returns the layer.
 */
async function openCards(
    session: GraphSession,
    spec: Pick<Layer, "name" | "selector"> & Partial<Pick<Layer, "userData">>,
): Promise<Layer> {
    const layer = await session.styles.add({ ...spec, target: "node", set: { "node.color": "#0072b2" } });
    await selectWithTwin(session, spec.name);
    return layer;
}

describe("the layer panel", () => {
    it("says so, with Undo, when a layer's last condition goes, and keeps Done", async () => {
        const { session, idOf } = await openScene();
        // Nodes picked by hand: one layer of them still edits its cards (a rule opens the selection editor).
        const selector = { match: "ids" as const, nodes: [idOf("Cosette")], edges: [] };
        const layer = await openLayer(session, { name: "Group one", selector });
        await userEvent.click(page.getByRole("button", { name: /^Which nodes, / }));
        const region = await screen.findByRole("group", { name: "Which nodes" });
        await userEvent.click(page.elementLocator(region).getByRole("button", { name: /^Remove / }));
        await noticeSays(/^Group one now styles all 77 nodes: no condition is left/);
        assert.isNotNull(within(region).queryByRole("button", { name: "Done" }), "Done stays");
        await waitFor(() => {
            assert.equal(session.styles.get(layer.id)?.selector.match, "everything");
        });
        const notice = document.querySelector<HTMLElement>(".ws-notice-slot");
        await userEvent.click(
            page.elementLocator(notice ?? document.body).getByRole("button", { name: "Undo", exact: true }),
        );
        await waitFor(() => {
            assert.notEqual(session.styles.get(layer.id)?.selector.match, "everything", "the condition is back");
        });
    });

    it("keeps a text condition that matches no node on Enter, and says so in the Which row's name", async () => {
        const { session } = await openScene();
        const where = { kind: "text" as const, reads: "data.name", mode: "substring" as const, text: "Co" };
        // The cards of a layer and its twin: one rule layer alone opens the selection editor.
        const layer = await openCards(session, { name: "Group one", selector: { match: "rule", where } });
        await userEvent.click(page.getByRole("button", { name: /^Which nodes, / }));
        const region = await screen.findByRole("group", { name: "Which nodes" });
        const box = (): Locator =>
            page.elementLocator(region).getByRole("combobox", { name: "name: text to match", exact: true });
        await userEvent.clear(box());
        await userEvent.type(box(), "missing{Enter}");
        // Kept as the reader wrote it, its count of 0 said in the row's name and tooltip, never
        // drawn in the sidebar as a badge (#8739).
        const row = await screen.findByRole("button", { name: /^Which nodes, .*, 0 nodes(,|$)/ });
        assert.isNull(row.querySelector(".mantine-Badge-root"), "no badge");
        assert.equal(session.styles.counts(layer.id).matched, 0);
        assert.isNull(screen.queryByRole("group", { name: "Which nodes" }), "the cards closed");
    });

    it("an unfinished card shows no count and, dropped by Done, is said", async () => {
        const { session } = await openScene();
        await openCards(session, { name: "Plain", selector: { match: "everything" } });
        await userEvent.click(page.getByRole("button", { name: /^Which nodes, / }));
        // A row with no card opens on Add a condition, whose list one more click opens.
        await userEvent.click(page.getByRole("button", { name: "Add a condition", exact: true }));
        const search = await screen.findByRole("combobox", { name: "Find an attribute" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, search);
        });
        await userEvent.keyboard("name");
        await userEvent.click(page.getByRole("option", { name: /^name/ }));
        const region = await screen.findByRole("group", { name: "Which nodes" });
        const card = await within(region).findByRole("group", { name: /^name/ });
        assert.strictEqual(card.getAttribute("aria-label"), "name", "no count before a value");
        await userEvent.click(page.elementLocator(region).getByRole("button", { name: "Done", exact: true }));
        await noticeSays(/^Dropped the name condition: it was not finished/);
    });

    it("a layer named by default follows its rule until the reader renames it", async () => {
        const { session, idOf } = await openScene();
        // The layer a selection's first edit makes: picked by hand, named by default.
        const made = await openLayer(session, {
            name: "Cosette",
            selector: { match: "ids", nodes: [idOf("Cosette")] },
            userData: { [DEFAULT_NAME_KEY]: "Cosette" },
        });
        await userEvent.click(page.getByRole("button", { name: /^Which nodes, / }));
        const region = await screen.findByRole("group", { name: "Which nodes" });
        await userEvent.click(page.elementLocator(region).getByRole("button", { name: /^Remove / }));
        await userEvent.click(
            page.elementLocator(region).getByRole("button", { name: "Add a condition", exact: true }),
        );
        await userEvent.keyboard("name");
        await userEvent.click(page.getByRole("option", { name: /^name/ }));
        await userEvent.type(
            page.elementLocator(region).getByRole("combobox", { name: "name: text to match", exact: true }),
            "Co",
        );
        await waitFor(() => {
            assert.strictEqual(session.styles.get(made.id)?.name, "name contains Co");
        });
        await session.styles.update(made.id, { name: "My people" });
        // The panel redraws after the frame that shows the new name (`afterFrame`): type once the
        // layer's row is named by it, so the typing writes to the layer as it now is.
        await within(screen.getByRole("tree", { name: "Style layers" })).findByRole("treeitem", {
            name: /^My people, /,
        });
        await userEvent.type(
            page.elementLocator(region).getByRole("combobox", { name: "name: text to match", exact: true }),
            "s",
        );
        await waitFor(() => {
            assert.strictEqual(session.styles.get(made.id)?.selector.match, "rule");
        });
        await session.styles.settled();
        assert.strictEqual(session.styles.get(made.id)?.name, "My people", "a reader's name stays");
    });

    it("reads a bare column name as an ordinary 'Has a value' card", async () => {
        const { session } = await openScene();
        await openLayer(session, { name: "Named", selector: { match: "expression", where: "name" } });
        const row = await screen.findByRole("button", { name: /^Which nodes, / });
        assert.include(row.getAttribute("aria-label") ?? "", "name: has a value");
        await userEvent.click(page.getByRole("button", { name: /^Which nodes, / }));
        const region = await screen.findByRole("group", { name: "Which nodes" });
        const card = await within(region).findByRole("group", { name: /^name, 77 nodes$/ });
        assert.strictEqual(card.querySelector<HTMLInputElement>("input:not([type=hidden])")?.value, "Has a value");
    });

    it("opens a new layer on its Node tab, and its tab has no line for the other kind", async () => {
        await openScene();
        await clickRow("Everything");
        await userEvent.click(page.getByRole("tab", { name: /^Edge/ }));
        await userEvent.click(page.getByRole("button", { name: "Add a layer or a folder", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Layer", exact: true }));
        await screen.findByRole("textbox", { name: "Layer name" });
        await userEvent.keyboard("{Escape}");
        const tab = await screen.findByTestId("style-tab");
        await waitFor(() => {
            assert.strictEqual(within(tab).getByRole("tab", { name: /^Node/ }).getAttribute("aria-selected"), "true");
        });
        await clickRow("Everything");
        await userEvent.click(page.getByRole("tab", { name: /^Node/ }));
        const panel = await within(screen.getByTestId("style-tab")).findByRole("tabpanel");
        // The other kind is reached by its own tab: no "Edges: ..." line, no Edit edges (issue #6811).
        assert.isNotNull(panel.querySelector(".ws-style-group"));
        assert.notMatch(panel.textContent ?? "", /Edges: |Edit edges/);
        assert.isNull(within(panel).queryByRole("button", { name: "Edit edges" }));
    });
});
