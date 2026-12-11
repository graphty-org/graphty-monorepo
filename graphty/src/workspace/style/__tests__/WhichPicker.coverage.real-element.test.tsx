/**
 * The Which picker's less traveled paths on the REAL graphty-element and Les Miserables, driven by
 * real clicks and keys: a rule the cards cannot draw that keeps no node says so on Done's tooltip,
 * as do two conditions that keep some each but none together, or name the one that keeps none alone,
 * and Delete on its Remove button takes it off; the last finished card removed beside an unfinished
 * one is said with an Undo that puts it back where it was; Done drops two unfinished cards with one
 * word for both; a card added to two layers that leaves one of them with nothing names that one;
 * the Ends card on the Edge tab switches between both ends and either end; nodes picked by hand name
 * the first five on Remove; and a node attribute searched on the Edge tab points to the Node tab.
 * A card's own controls: a true/false card switched to No, a category card switched to Has a value
 * and Has no value, a text card's Match case, and a number card's slider moved by its keys.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession, Layer } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { selectWithTwin } from "../../../test/twin-layer";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { nodeLeaves, selectorOf } from "../cards";
import { tooltipOf } from "./tooltip";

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
    await session.config.set({ startingRows: true, hideUnpainted: true, runPlacement: "top" });
    return session;
}

/**
 * Adds a colored node layer.
 * @param session - the session.
 * @param name - its name.
 * @param selector - what it picks.
 * @returns the layer.
 */
async function addLayer(session: GraphSession, name: string, selector: Layer["selector"]): Promise<Layer> {
    const layer = await session.styles.add({ name, target: "node", selector, set: { "node.color": "#cc79a7" } });
    await session.styles.settled();
    return layer;
}

/**
 * Clicks a style tree row, with Control held to add it to the selection.
 * @param name - the row's name.
 * @param more - hold Control.
 */
async function pickRow(name: string, more = false): Promise<void> {
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await within(tree).findByRole("treeitem", { name: new RegExp(`^${name}, `) });
    if (more) {
        await userEvent.keyboard("{Control>}");
    }
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: new RegExp(`^${name}, `) }));
    if (more) {
        await userEvent.keyboard("{/Control}");
    }
}

/**
 * Opens the folded Which row of a kind.
 * @param kind - nodes or edges.
 * @returns the open cards.
 */
async function openWhich(kind: "nodes" | "edges" = "nodes"): Promise<HTMLElement> {
    await userEvent.click(page.getByRole("button", { name: new RegExp(`^Which ${kind}, `) }));
    return screen.findByRole("group", { name: `Which ${kind}` });
}

/**
 * Adds a card on a field from the open cards' Add a condition.
 * @param region - the open cards.
 * @param field - the field's name in the list.
 * @returns the card.
 */
async function addField(region: HTMLElement, field: string): Promise<HTMLElement> {
    await userEvent.click(page.elementLocator(region).getByRole("button", { name: "Add a condition", exact: true }));
    // The list shows its first fields; typing finds the rest.
    const search = await screen.findByRole("combobox", { name: "Find an attribute" });
    await waitFor(() => {
        assert.strictEqual(document.activeElement, search);
    });
    await userEvent.keyboard(field);
    await userEvent.click(page.getByRole("option", { name: new RegExp(`^${field}(,|$)`) }));
    return within(region).findByRole("group", { name: new RegExp(`^${field}(,|$)`) });
}

/**
 * The Which picker's cards of a kind just started from its Select line, which opens them; opened from the Which
 * row when they are not open yet.
 * @param kind - nodes or edges.
 * @returns the open cards.
 */
async function whichOpen(kind: "nodes" | "edges"): Promise<HTMLElement> {
    const open = await waitFor(() => {
        const cards = screen.queryByRole("group", { name: `Which ${kind}` });
        const row = screen.queryByRole("button", { name: new RegExp(`^Which ${kind}, `) });
        assert.isTrue(cards !== null || row !== null, `the Which ${kind} cards or row`);
        return cards;
    });
    return open ?? openWhich(kind);
}

/**
 * Waits for the notice to say some words.
 * @param words - the words.
 * @returns the notice.
 */
function noticeSaying(words: RegExp): Promise<HTMLElement> {
    return waitFor(() => {
        const slot = document.querySelector<HTMLElement>(".ws-notice-slot");
        assert.match(slot?.textContent ?? "", words);
        return slot ?? document.body;
    });
}

describe("the Which picker's side paths", () => {
    it("a rule that keeps no node says so on Done, and Delete on its Remove button takes it off", async () => {
        const session = await openMiserables();
        // One layer with a rule the cards cannot draw opens its cards, not the selection editor.
        const layer = await addLayer(session, "Nobody", { match: "expression", where: "data.name == 'Nobody'" });
        await pickRow("Nobody");
        const region = await openWhich();
        const done = within(region).getByRole("button", { name: "Done" });
        await waitFor(async () => {
            assert.match(await tooltipOf(done), /^0 of 77 nodes, The rule leaves none$/);
        });
        // The rule's card has no value control, so the open cards start on its Remove button.
        const remove = within(region).getByRole("button", { name: /^Remove / });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, remove);
        });
        await userEvent.keyboard("{Delete}");
        await waitFor(() => {
            assert.strictEqual(session.styles.get(layer.id)?.selector.match, "everything");
        });
        await noticeSaying(/^Nobody now styles all 77 nodes: no condition is left/);
        assert.isNull(within(region).queryByRole("button", { name: /^Remove / }), "the card is gone");
    });

    it("two conditions that each keep some but together none say so on Done", async () => {
        const session = await openMiserables();
        await session.data.updateNodes(
            session.data.nodes().map((node) => ({
                id: node.id,
                values: { madame: String(session.data.name(node.id)).includes("Mme") },
            })),
        );
        // A rule the cards cannot draw keeps Valjean alone; a new true/false card keeps the madames.
        await addLayer(session, "Valjean", { match: "expression", where: "data.name == 'Valjean'" });
        await pickRow("Valjean");
        const region = await openWhich();
        const done = within(region).getByRole("button", { name: "Done" });
        await waitFor(async () => {
            assert.match(await tooltipOf(done), /^1 of 77 nodes$/);
        });
        await addField(region, "madame");
        await waitFor(async () => {
            assert.match(await tooltipOf(done), /^0 of 77 nodes, Each condition leaves some; together none$/);
        });
    });

    it("of two conditions that together keep no node, Done names the one that keeps none alone", async () => {
        const session = await openMiserables();
        await session.data.updateNodes(
            session.data.nodes().map((node) => ({
                id: node.id,
                values: { madame: String(session.data.name(node.id)).includes("Mme") },
            })),
        );
        await addLayer(session, "Nobody", { match: "expression", where: "data.name == 'Nobody'" });
        await pickRow("Nobody");
        const region = await openWhich();
        const done = within(region).getByRole("button", { name: "Done" });
        await addField(region, "madame");
        await waitFor(async () => {
            assert.match(await tooltipOf(done), /^0 of 77 nodes, The rule leaves none$/);
        });
    });

    it("Undo after the last finished card goes puts it back beside the unfinished one", async () => {
        const session = await openMiserables();
        const cosette = session.data.nodes().find((node) => node.name === "Cosette")?.id;
        assert.isDefined(cosette);
        // Nodes picked by hand: one layer of them edits its cards.
        const selector: Layer["selector"] = { match: "ids", nodes: [String(cosette)], edges: [] };
        const layer = await addLayer(session, "Picked", selector);
        await pickRow("Picked");
        const region = await openWhich();
        await addField(region, "name");
        await userEvent.click(page.elementLocator(region).getByRole("button", { name: /^Remove Picked by hand/ }));
        const notice = await noticeSaying(/^Picked now styles all 77 nodes: no condition is left/);
        await waitFor(() => {
            assert.strictEqual(session.styles.get(layer.id)?.selector.match, "everything");
        });
        await userEvent.click(page.elementLocator(notice).getByRole("button", { name: "Undo", exact: true }));
        await waitFor(() => {
            assert.notStrictEqual(session.styles.get(layer.id)?.selector.match, "everything", "a condition is back");
            assert.strictEqual(session.styles.counts(layer.id).matched, 1, "Cosette alone again");
        });
        // Back in its place, before the unfinished name card.
        // The panel redraws on the element's style:changed, after the repaint the undo starts.
        await waitFor(() => {
            const cards = within(region).getAllByRole("group");
            assert.match(cards[0]?.getAttribute("aria-label") ?? "", /^Picked by hand/);
            assert.match(cards[1]?.getAttribute("aria-label") ?? "", /^name$/);
        });
    });

    it("Done drops two unfinished cards with one word for both", async () => {
        const session = await openMiserables();
        // A category column: its new card waits for a value ticked, as a new text card waits for words.
        await session.data.updateNodes(
            session.data.nodes().map((node) => ({
                id: node.id,
                values: { camp: String(session.data.name(node.id)).includes("Mme") ? "madame" : "other" },
            })),
        );
        await addLayer(session, "Plain", { match: "everything" });
        await selectWithTwin(session, "Plain");
        const region = await openWhich();
        await addField(region, "name");
        await addField(region, "camp");
        await userEvent.click(page.elementLocator(region).getByRole("button", { name: "Done", exact: true }));
        await noticeSaying(/^Dropped 2 conditions that were not finished/);
        assert.deepEqual(session.styles.list().find((each) => each.name === "Plain")?.selector, {
            match: "everything",
        });
    });

    it("a card added to two layers that leaves one with nothing names that one", async () => {
        const session = await openMiserables();
        await session.data.updateNodes(
            session.data.nodes().map((node) => ({
                id: node.id,
                values: { main: !String(session.data.name(node.id)).includes("Mme") },
            })),
        );
        await addLayer(session, "Madames", {
            match: "rule",
            where: { kind: "text", reads: "data.name", mode: "substring", text: "Mme" },
        });
        await addLayer(session, "Valjeans", {
            match: "rule",
            where: { kind: "text", reads: "data.name", mode: "substring", text: "Valjean" },
        });
        await pickRow("Madames");
        await pickRow("Valjeans", true);
        const said: string[] = [];
        const watch = new MutationObserver(() => {
            for (const each of document.querySelectorAll('[role="status"][aria-live="polite"]')) {
                said.push(each.textContent ?? "");
            }
        });
        watch.observe(document.body, { childList: true, characterData: true, subtree: true });
        await addField(await openWhich(), "main");
        await waitFor(() => {
            assert.include(said, "1 layer now matches nothing: Madames");
        });
        watch.disconnect();
    });

    it("the Ends card switches the edges between both ends and either end in the layer's nodes", async () => {
        const session = await openMiserables();
        const layer = await addLayer(session, "Thenardiers", {
            match: "rule",
            where: { kind: "text", reads: "data.name", mode: "substring", text: "Thenardier" },
        });
        // An edge part holding an Ends card, as a saved project holds one (a kind started from its Select line
        // starts on every edge, owner 2026-11-23).
        await session.styles.writeRow(layer.row ?? layer.id, { target: "both" });
        const edgePart = await waitFor(() => {
            const id = session.styles.parts(layer.row ?? layer.id)?.edge;
            assert.isDefined(id, "an edge part");
            return id ?? "";
        });
        await session.styles.update(edgePart, {
            selector: selectorOf([{ type: "ends", key: "ends", reading: "clipped" }], nodeLeaves(layer.selector) ?? []),
        });
        await session.styles.settled();
        await selectWithTwin(session, "Thenardiers");
        await userEvent.click(
            page.getByRole("tablist", { name: "Style for", exact: true }).getByRole("tab", { name: /^Edge/ }),
        );
        const matched = async (): Promise<number> => {
            await session.styles.settled();
            return session.styles.counts(edgePart).matched ?? -1;
        };
        const both = await matched();
        const region = await whichOpen("edges");
        const ends = (): Locator => page.elementLocator(region).getByRole("combobox", { name: "Ends", exact: true });
        await userEvent.click(ends());
        await userEvent.click(page.getByRole("option", { name: "Either end in this layer's nodes", exact: true }));
        await waitFor(async () => {
            assert.isAbove(await matched(), both, "either end keeps more edges than both ends");
        });
        await userEvent.click(ends());
        await userEvent.click(page.getByRole("option", { name: "Both ends in this layer's nodes", exact: true }));
        await waitFor(async () => {
            assert.strictEqual(await matched(), both);
        });
    });

    it("nodes picked by hand say the first five by name and how many more on Remove", async () => {
        const session = await openMiserables();
        const ids = session.data
            .nodes()
            .slice(0, 7)
            .map((node) => String(node.id));
        await addLayer(session, "Seven", { match: "ids", nodes: ids, edges: [] });
        await pickRow("Seven");
        const region = await openWhich();
        const names = ids.slice(0, 5).map((id) => session.data.nodeName(id).name);
        const remove = within(region).getByRole("button", { name: /^Remove Picked by hand/ });
        assert.include(await tooltipOf(remove), `${names.join(", ")}, +2`);
    });

    it("a node attribute searched on the Edge tab points to the Node tab", async () => {
        const session = await openMiserables();
        const layer = await addLayer(session, "Thenardiers", {
            match: "rule",
            where: { kind: "text", reads: "data.name", mode: "substring", text: "Thenardier" },
        });
        await selectWithTwin(session, "Thenardiers");
        await userEvent.click(
            page.getByRole("tablist", { name: "Style for", exact: true }).getByRole("tab", { name: /^Edge/ }),
        );
        // A kind the layers do not style yet is its Select edges... line: a click starts it on every edge.
        await userEvent.click(page.getByRole("button", { name: "Select edges... none", exact: true }));
        await waitFor(() => {
            assert.isDefined(session.styles.parts(layer.id)?.edge, "an edge part");
        });
        const region = await whichOpen("edges");
        await userEvent.click(
            page.elementLocator(region).getByRole("button", { name: "Add a condition", exact: true }),
        );
        await screen.findByRole("combobox", { name: "Find an attribute" });
        await userEvent.keyboard("name");
        await screen.findByText("name is a node attribute; it is on the Node tab");
    });
});

/**
 * The madames of Les Miserables, by their names.
 * @param session - the session.
 * @returns their ids.
 */
function madames(session: GraphSession): string[] {
    return session.data
        .nodes()
        .filter((node) => String(session.data.name(node.id)).includes("Mme"))
        .map((node) => String(node.id));
}

/**
 * A layer on every node, selected, its Which nodes cards open.
 * @param session - the session.
 * @returns the layer and the open cards.
 */
async function plainLayer(session: GraphSession): Promise<{ layer: Layer; region: HTMLElement }> {
    const layer = await addLayer(session, "Plain", { match: "everything" });
    await selectWithTwin(session, "Plain");
    return { layer, region: await openWhich() };
}

/**
 * Picks one of a card's ways to match. The card's menu is found by its own name, never inside the
 * card by the card's name, which holds its count and changes as the count does.
 * @param menu - the menu's name.
 * @param option - the way.
 */
async function pickMatch(menu: string, option: string): Promise<void> {
    await userEvent.click(page.getByRole("combobox", { name: menu, exact: true }));
    await userEvent.click(page.getByRole("option", { name: option, exact: true }));
}

/**
 * How many nodes a layer styles, once it has settled.
 * @param session - the session.
 * @param id - the layer.
 * @returns the count.
 */
async function matched(session: GraphSession, id: string): Promise<number> {
    await session.styles.settled();
    return session.styles.counts(id).matched ?? -1;
}

describe("the Which picker's card controls", () => {
    it("a true/false card switched to No keeps the nodes that are not", async () => {
        const session = await openMiserables();
        const mme = new Set(madames(session));
        await session.data.updateNodes(
            session.data.nodes().map((node) => ({ id: node.id, values: { madame: mme.has(String(node.id)) } })),
        );
        const { layer, region } = await plainLayer(session);
        await addField(region, "madame");
        await pickMatch("madame is", "No");
        await waitFor(async () => {
            assert.strictEqual(await matched(session, layer.id), 77 - mme.size);
        });
        await pickMatch("madame is", "Yes");
        await waitFor(async () => {
            assert.strictEqual(await matched(session, layer.id), mme.size);
        });
    });

    it("a category card switched to Has a value, then Has no value", async () => {
        const session = await openMiserables();
        const mme = madames(session);
        await session.data.updateNodes(mme.map((id) => ({ id, values: { title: "Madame" } })));
        const { layer, region } = await plainLayer(session);
        await addField(region, "title");
        await pickMatch("title: how to match", "Has a value");
        await waitFor(async () => {
            assert.strictEqual(await matched(session, layer.id), mme.length);
        });
        await pickMatch("title: how to match", "Has no value");
        await waitFor(async () => {
            assert.strictEqual(await matched(session, layer.id), 77 - mme.length);
        });
    });

    it("a text card's Match case keeps only the names written as typed", async () => {
        const session = await openMiserables();
        const mme = madames(session);
        const { layer, region } = await plainLayer(session);
        await addField(region, "name");
        await userEvent.click(page.getByRole("combobox", { name: "name: text to match", exact: true }));
        await userEvent.keyboard("mme");
        await waitFor(async () => {
            assert.strictEqual(await matched(session, layer.id), mme.length, "any case matches");
        });
        // The names listed under the box close on Escape, the text kept.
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("option", { name: /^Mme / }), "the list closed");
        });
        await userEvent.click(page.getByRole("checkbox", { name: "Match case", exact: true }));
        await waitFor(async () => {
            assert.strictEqual(await matched(session, layer.id), 0, "no name holds a lower-case mme");
        });
    });

    it("a number card's slider moved by its keys narrows the range", async () => {
        const session = await openMiserables();
        await session.data.updateNodes(
            session.data.nodes().map((node, at) => ({ id: node.id, values: { rank: at + 1 } })),
        );
        const { layer, region } = await plainLayer(session);
        const card = await addField(region, "rank");
        await waitFor(() => {
            assert.lengthOf(within(card).getAllByRole("slider"), 2, "the slider's two thumbs");
        });
        await userEvent.click(
            page
                .getByRole("group", { name: /^rank(,|$)/ })
                .getByRole("slider")
                .first(),
        );
        await userEvent.keyboard("{ArrowRight}{ArrowRight}");
        await waitFor(async () => {
            assert.isBelow(await matched(session, layer.id), 77, "the lowest ranks are left out");
            assert.isAbove(await matched(session, layer.id), 0);
        });
    });
});
