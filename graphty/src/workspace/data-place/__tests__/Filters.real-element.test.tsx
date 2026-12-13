/**
 * Filter cards on the REAL graphty-element (design/ui/selection-groups/spec.md, section 3.3): every
 * card is one of the element's filter conditions (`visibility.conditions`) and says what stays,
 * All nodes (or edges) narrowed by Keep and Except, with no effect word; one card is open, every
 * other is one row of on box, name and count; its box switches it; its "..." holds Select N,
 * Duplicate and Delete; and every change is one undo step. Driven by real clicks and keys only.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession, UnionLeaf } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { columnVerb } from "../../../test/column-header";
import { withFeatures } from "../../../test/features";
import { render, screen, waitFor, type Within, within } from "../../../test/test-utils";
import { REGISTRATIONS } from "../../registrations";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { GRAPH_FILE_GML } from "../fixtures";

// Every experiment stays off here.
withFeatures([]);

/**
 * Renders the workspace on the Data place, waits for the session and loads the small graph file
 * (8 nodes, 9 edges; edge `value` 9 or more on 4 edges whose ends are 5 nodes).
 * @returns the session and the chrome store.
 */
async function openWithGraph(): Promise<{ session: GraphSession; store: WorkspaceStore }> {
    const store = createWorkspaceStore({ project: { name: "Les Miserables", id: 1 }, place: "data" });
    render(<Workspace store={store} registrations={REGISTRATIONS} />);
    let session: GraphSession | undefined;
    await waitFor(() => {
        session = document.querySelector("graphty-element")?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await session.data.import({ type: "gml", name: "les-miserables.gml", config: { data: GRAPH_FILE_GML } });
    return { session, store };
}

/**
 * The Filters list in the Data place.
 * @returns the list.
 */
const filters = (): HTMLElement =>
    within(screen.getByRole("region", { name: "Data place" })).getByRole("list", { name: "Filters" });

/**
 * One card, by its name.
 * @param name - its name.
 * @returns queries inside it.
 */
async function card(name: RegExp): Promise<Within> {
    // The card itself, never a group inside it (an open card's step pane is a group too).
    const found = await waitFor(() => {
        const each = [...filters().querySelectorAll<HTMLElement>(":scope > li > [role=group]")].find((group) =>
            name.test(group.getAttribute("aria-label") ?? ""),
        );
        assert.isDefined(each);
        return each;
    });
    return within(found);
}

/**
 * Opens a new card on the edge column `value` from its header's Filter to..., types 9 in From and
 * commits it with Enter, and Done writes the card.
 * @param session - the element's session.
 */
async function addValueCard(session: GraphSession): Promise<void> {
    await columnVerb("edge", "value", "Filter to...");
    // A new card's step is edited in the selection workspace (selection spec 3.0), written on Done.
    const from = page.getByRole("textbox", { name: "value from, number", exact: true });
    await userEvent.clear(from);
    await userEvent.type(from, "9{Enter}");
    await userEvent.click(page.elementLocator(await workspace()).getByRole("button", { name: "Done", exact: true }));
    await waitFor(() => {
        assert.lengthOf(session.visibility.conditions, 1);
    });
}

/**
 * The open selection workspace (selection spec 3.0), waited for.
 * @returns it.
 */
async function workspace(): Promise<HTMLElement> {
    return waitFor(() => {
        const found = document.querySelector<HTMLElement>(".sel-ws");
        assert.isNotNull(found, "the workspace is open");
        return found;
    });
}

/**
 * The first condition's selection.
 * @param session - the element's session.
 * @returns the union rule, or undefined.
 */
function unionOf(session: GraphSession): UnionLeaf | undefined {
    const rule = session.visibility.conditions[0]?.rule;
    return rule?.kind === "union" ? rule : undefined;
}

describe("Filter cards on the real element", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("Filter to... opens a card as All + Keep; its first value writes it as one step; it reads no effect word", async () => {
        const { session, store } = await openWithGraph();
        const before = session.history.position;
        await addValueCard(session);
        assert.equal(store.get().place, "data");
        assert.equal(session.history.position, before + 1, "one undo step");
        const rule = unionOf(session);
        assert.equal(rule?.side, "edges");
        assert.equal(rule?.branches[0]?.start, "all");
        assert.equal(rule?.branches[0]?.steps[0]?.op, "keep");
        assert.equal(session.visibility.conditions[0]?.effect, "keep");
        assert.equal(session.visibility.summary.visibleEdges, 4);
        for (const word of ["Select", "Filter to", "Filter out"]) {
            assert.isNull(within(filters()).queryByText(word), word);
        }
        await screen.findByRole("button", { name: /^Filter: / });
    });

    it("the header chip's x switches every hiding card off in one step; Undo turns them back on", async () => {
        const { session } = await openWithGraph();
        await addValueCard(session);
        await session.visibility.addCondition({ effect: "keep", rule: { kind: "member", of: "largest-component" } });
        const before = session.history.position;
        await userEvent.click(page.getByRole("button", { name: "Clear filters", exact: true }));
        await waitFor(() => {
            assert.isTrue(session.visibility.conditions.every((c) => !c.on));
        });
        assert.equal(session.history.position, before + 1);
        assert.lengthOf(session.visibility.conditions, 2, "cards are kept, off");
        await userEvent.click(page.getByRole("button", { name: /^Undo( |$)/ }));
        await waitFor(() => {
            assert.isTrue(session.visibility.conditions.every((c) => c.on));
        });
    });

    it("a card beside another filter says how many of its matches are shown", async () => {
        const { session } = await openWithGraph();
        await session.visibility.addCondition({ effect: "keep", rule: { kind: "degree", min: 3 } });
        await session.visibility.addCondition({
            effect: "keep",
            rule: { kind: "text", reads: "data.label", mode: "substring", text: "e" },
        });
        // Its count reads the whole graph (a filter's own conditions do); the degree card hides some
        // of what it matches, and the card says how many of its matches a reader can see.
        const label = session.data.nodes({ scope: "graph" }).filter((node) => String(node.label).includes("e"));
        const visible = new Set([...session.visibility.nodes].map(String));
        const shown = label.filter((node) => visible.has(String(node.id)));
        assert.isBelow(shown.length, label.length, "the degree card hides some of them");
        const resting = await card(/label/);
        await waitFor(() => {
            assert.isNotNull(resting.getByText(`${String(label.length)} of 8, ${String(shown.length)} shown`));
        });
    });

    it("a saved keep card on an edge value stays read-only, so no edit brings back the nodes it hid", async () => {
        const { session } = await openWithGraph();
        await session.visibility.addCondition({
            id: "heavy",
            effect: "keep",
            rule: { kind: "range", attribute: "data.value", min: 9 },
        });
        await waitFor(() => {
            assert.equal(session.visibility.summary.visibleNodes, 5);
        });
        const kept = await card(/value/);
        await userEvent.click(kept.getAllByRole("button")[0] ?? document.body);
        await waitFor(() => {
            assert.isNotNull(within(filters()).queryByRole("button", { name: "Delete" }), "its read-only body");
        });
        assert.isNull(filters().querySelector(".sel-editor"), "no editor that would write it as an edges selection");
        assert.equal(session.visibility.summary.visibleNodes, 5);
    });

    it("a card with no selection names its count chip, so a screen reader hears it", async () => {
        const { session } = await openWithGraph();
        await session.visibility.addCondition({
            id: "heavy",
            effect: "keep",
            name: "Heavy",
            rule: { kind: "range", attribute: "data.value", min: 9 },
        });
        // An edge value card has no selection to edit; its count is the chip, and the group's name says it.
        const found = await waitFor(() => {
            const group = filters().querySelector<HTMLElement>(":scope > li > [role=group][data-id=heavy]");
            assert.isNotNull(group);
            return group;
        });
        await waitFor(() => {
            assert.equal(found.getAttribute("aria-label"), "Heavy, 4 of 9 edges");
        });
        // Off, it still says its count.
        await session.visibility.updateCondition("heavy", { on: false });
        await waitFor(() => {
            assert.isTrue(found.hasAttribute("data-off"));
            assert.match(found.getAttribute("aria-label") ?? "", /^Heavy, 4 of 9 edges/);
        });
    });

    it("a row's More renames the card: Enter writes the name as one step, Escape keeps it, an empty name goes back to the summary", async () => {
        const { session } = await openWithGraph();
        await addValueCard(session);
        const rename = async (keys: string): Promise<void> => {
            await userEvent.click(page.elementLocator(filters()).getByRole("button", { name: /^More for / }));
            await userEvent.click(page.getByRole("menuitem", { name: /^Rename/ }));
            const field = (): Locator => page.elementLocator(filters()).getByRole("textbox", { name: /^Rename / });
            await userEvent.clear(field());
            await userEvent.keyboard(keys);
        };
        const before = session.history.position;
        await rename("Heavy ties{Enter}");
        await waitFor(() => {
            assert.equal(session.visibility.conditions[0]?.name, "Heavy ties");
        });
        assert.equal(session.history.position, before + 1, "one undo step");
        await card(/^Heavy ties/);
        await rename("Light ties{Escape}");
        await card(/^Heavy ties/);
        assert.equal(session.visibility.conditions[0]?.name, "Heavy ties", "Escape keeps the name");
        await rename("{Enter}");
        await waitFor(() => {
            assert.isUndefined(session.visibility.conditions[0]?.name);
        });
        await card(/value/);
    });

    it("a row's More duplicates the card, selects what it keeps and deletes it, focus going to the card left", async () => {
        const { session, store } = await openWithGraph();
        await addValueCard(session);
        const more = async (item: RegExp, row = 0): Promise<void> => {
            await userEvent.click(
                within(filters()).getAllByRole("button", { name: /^More for / })[row] ?? document.body,
            );
            await userEvent.click(page.getByRole("menuitem", { name: item, exact: true }));
        };
        await more(/^Select 4/);
        await waitFor(() => {
            assert.equal(store.get().announcement, "Selected 4 edges");
        });
        // Duplicate opens the copy; Done folds it back to its row.
        await more(/^Duplicate/);
        await waitFor(() => {
            assert.lengthOf(session.visibility.conditions, 2);
        });
        const [first, copy] = session.visibility.conditions;
        assert.deepEqual(copy?.rule, first?.rule, "the copy reads the same rule");
        assert.notEqual(copy?.id, first?.id);
        await userEvent.click(
            page.elementLocator(await workspace()).getByRole("button", { name: "Done", exact: true }),
        );
        await waitFor(() => {
            assert.isNull(document.querySelector(".sel-ws"));
        });
        // The newest card is listed first: Delete on its row leaves the other, which takes focus.
        const gone = filters().querySelector("[data-id]")?.getAttribute("data-id");
        const kept = gone === first?.id ? copy?.id : first?.id;
        await more(/^Delete/);
        await waitFor(() => {
            assert.lengthOf(session.visibility.conditions, 1);
        });
        await waitFor(() => {
            assert.equal(document.activeElement?.closest("[data-id]")?.getAttribute("data-id"), kept);
        });
    });

    it("an Except card's box turns it off as a card that keeps the rest, and on again", async () => {
        const { session } = await openWithGraph();
        await session.visibility.addCondition({
            id: "busy",
            effect: "exclude",
            rule: { kind: "degree", min: 3 },
        });
        await waitFor(() => {
            assert.isBelow(session.visibility.summary.visibleNodes, 8);
        });
        const hidden = session.visibility.summary.visibleNodes;
        const box = (await card(/^except Degree 3\+/)).getByRole("checkbox", { name: "Use" });
        await userEvent.click(box);
        await waitFor(() => {
            assert.isFalse(session.visibility.conditions[0]?.on);
        });
        // The card redraws after the frame that shows it off (`afterFrame`): click its box again
        // once the box shows it.
        const offBox = (await card(/^except Degree 3\+/)).getByRole<HTMLInputElement>("checkbox", { name: "Use" });
        await waitFor(() => {
            assert.isFalse(offBox.checked);
        });
        assert.equal(session.visibility.conditions[0]?.effect, "keep", "written as the card says it: what stays");
        assert.equal(session.visibility.summary.visibleNodes, 8);
        await userEvent.click((await card(/^except Degree 3\+/)).getByRole("checkbox", { name: "Use" }));
        await waitFor(() => {
            assert.equal(session.visibility.summary.visibleNodes, hidden);
        });
    });

    it("a card's count in the workspace shows what it keeps in the table", async () => {
        await openWithGraph();
        await columnVerb("edge", "value", "Filter to...");
        const from = page.getByRole("textbox", { name: "value from, number", exact: true });
        await userEvent.clear(from);
        await userEvent.type(from, "9{Enter}");
        const ws = await workspace();
        // The table is shown at first: its title's More hides it.
        await within(ws).findByRole("region", { name: "Matches" });
        const more = within(ws).getAllByRole("button", { name: /^More for / })[0];
        assert.isDefined(more);
        await userEvent.click(
            page
                .elementLocator(ws)
                .getByRole("button", { name: /^More for / })
                .nth(0),
        );
        await userEvent.click(page.getByRole("menuitem", { name: /^Hide table/ }));
        await waitFor(() => {
            assert.isNull(within(ws).queryByRole("region", { name: "Matches" }), "the table is hidden");
        });
        await userEvent.click(page.elementLocator(ws).getByRole("button", { name: /^Show 4 of 9 edges/ }));
        await within(ws).findByRole("region", { name: "Matches" });
    });

    it("the header chip opens the Data place from another place", async () => {
        const { session, store } = await openWithGraph();
        await addValueCard(session);
        store.set({ place: "graph" });
        await userEvent.click(page.getByRole("button", { name: /^Filter: / }));
        await waitFor(() => {
            assert.equal(store.get().place, "data");
        });
        await screen.findByRole("list", { name: "Filters" });
    });

    it("Filter to neighbors in the inspector draws a card the header chip and Undo name by its hops", async () => {
        const { session, store } = await openWithGraph();
        // The Find box is the Graph place's.
        store.set({ place: "graph" });
        await screen.findByRole("combobox", { name: "Find" });
        await userEvent.type(page.getByRole("combobox", { name: "Find", exact: true }), "Valjean");
        await screen.findAllByRole("option", { name: /Valjean/ });
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.deepEqual([...session.selection.nodes].map(String), ["0"]);
        });
        const inspector = page.getByRole("complementary", { name: "Inspector", exact: true });
        await userEvent.click(inspector.getByRole("button", { name: /Degree/ }));
        await userEvent.click(inspector.getByRole("button", { name: "Filter to neighbors", exact: true }));
        // Valjean and his three neighbors stay.
        await waitFor(() => {
            assert.equal(session.visibility.summary.visibleNodes, 4);
        });
        assert.equal(session.visibility.conditions[0]?.rule.kind, "neighborhood");
        // The header chip names the card by its hops and opens the Data place, where the card is drawn.
        await userEvent.click(
            page.getByRole("button", {
                name: 'Filter: 4 of 8 nodes, 3 of 9 edges, filtered by "within 1 hop of 0"',
                exact: true,
            }),
        );
        await waitFor(() => {
            assert.lengthOf(filters().querySelectorAll(":scope > li > [role=group]"), 1, "one card");
        });

        await userEvent.click(page.getByRole("button", { name: /^Undo( |$)/ }));
        await waitFor(() => {
            assert.equal(store.get().notice?.message, 'Undid adding the filter "within 1 hop of 0"');
        });
        assert.lengthOf(session.visibility.conditions, 0);
    });

    it("a card on the node id is named Node id; switched off, Undo names it so", async () => {
        const { session, store } = await openWithGraph();
        await session.visibility.addCondition({
            id: "ids",
            effect: "keep",
            rule: { kind: "text", reads: "id", mode: "substring", text: "1" },
        });
        await screen.findByRole("button", { name: /^Filter: .*filtered by "Node id contains 1"$/ });
        await userEvent.click(
            page
                .getByRole("list", { name: "Filters", exact: true })
                .getByRole("checkbox", { name: "Use", exact: true }),
        );
        await waitFor(() => {
            assert.isFalse(session.visibility.conditions[0]?.on);
        });
        await userEvent.click(page.getByRole("button", { name: /^Undo( |$)/ }));
        await waitFor(() => {
            assert.equal(store.get().notice?.message, 'Undid turning off the filter "Node id contains 1"');
        });
        assert.isTrue(session.visibility.conditions[0]?.on);
    });

    it("a card holding two tests on two fields, or two on one field, reads both in the header chip", async () => {
        const { session } = await openWithGraph();
        await session.visibility.addCondition({
            id: "two-fields",
            effect: "keep",
            rule: {
                kind: "all",
                of: [
                    { kind: "range", attribute: "data.group", min: 2 },
                    { kind: "range", attribute: "data.born", min: 1770 },
                ],
            },
        });
        await screen.findByRole("button", {
            name: /filtered by "group is at least 2 and born is at least 1770"$/,
        });
        await session.visibility.removeCondition("two-fields");
        await session.visibility.addCondition({
            id: "one-field",
            effect: "keep",
            rule: {
                kind: "all",
                of: [
                    { kind: "range", attribute: "data.group", min: 2 },
                    { kind: "range", attribute: "data.group", max: 2 },
                ],
            },
        });
        await screen.findByRole("button", { name: /filtered by "group is at least 2 and group is at most 2"$/ });
        // Javert, Thenardier and Eponine are group 2.
        await waitFor(() => {
            assert.equal(session.visibility.summary.visibleNodes, 3);
        });
        await waitFor(() => {
            assert.lengthOf(filters().querySelectorAll(":scope > li > [role=group]"), 1, "one card");
        });
    });

    it("a card on one load's nodes is named by the load", async () => {
        const { session } = await openWithGraph();
        const [load] = session.data.sources();
        assert.isDefined(load);
        await session.visibility.addCondition({
            id: "from-load",
            effect: "keep",
            rule: { kind: "source", sources: [load.key], side: "nodes" },
        });
        await screen.findByRole("button", { name: /filtered by "from les-miserables(\.gml)?"$/ });
    });
});
