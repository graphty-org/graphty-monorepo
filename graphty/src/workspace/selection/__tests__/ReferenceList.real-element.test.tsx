/**
 * The reference picker's search-first list (design/ui/selection-groups/spec.md, section 4.3) on
 * the REAL graphty-element and Les Miserables, driven by real clicks and keys: a Within hops of
 * card's Reference opens the live references (So far unavailable on a group's first step, and no
 * Hovered or selected, nor Hovered in the step menu: nothing can be hovered while a menu is worked), the
 * reader's sets and a Nodes heading with the node count and no rows; typing finds nodes by name,
 * says when nothing matches, and a picked set or node is the step's reference as the element
 * holds it.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession, Layer, UnionLeaf } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import lesMiserables from "../../../../public/samples/les-miserables.gml?raw";
import { cardLocator } from "../../../test/cards";
import { withFeatures } from "../../../test/features";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { REGISTRATIONS } from "../../registrations";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

// Every experiment stays off here.
withFeatures([]);

/**
 * Loads Les Miserables.
 * @param session - the session.
 */
async function loadLesMiserables(session: GraphSession): Promise<void> {
    await session.data.import({ type: "gml", name: "les-miserables.gml", config: { data: lesMiserables } });
}

/**
 * A graph in the workspace (Les Miserables unless given) with a set named Friends and a reader's
 * layer selected.
 * @param load - loads the graph.
 * @param friends - the nodes of the set named Friends.
 * @returns the session, the layer and the set's id.
 */
async function openLayer(
    load: (session: GraphSession) => Promise<void> = loadLesMiserables,
    friends: readonly string[] = ["Valjean", "Myriel"],
): Promise<{ session: GraphSession; layer: Layer; set: string }> {
    await page.viewport(1440, 900);
    const store = createWorkspaceStore({ project: { name: "Untitled", id: 1 } });
    render(<Workspace store={store} registrations={REGISTRATIONS} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    await load(session);
    await session.config.set({ startingRows: true, hideUnpainted: true, runPlacement: "top" });
    const set = session.sets.create({ kind: "fixed", nodes: [...friends], reading: "induced" }, { name: "Friends" });
    const layer = await session.styles.add({
        name: "Near",
        target: "node",
        selector: { match: "everything" },
        set: { "node.color": "#d55e00" },
    });
    await session.styles.settled();
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: /^Near, / }));
    await waitFor(() => {
        assert.isNotNull(document.querySelector(".sel-rest"));
    });
    return { session, layer, set };
}

/**
 * The first step's rule, as the element holds it.
 * @param session - the session.
 * @param id - the layer.
 * @returns the rule as JSON, or "" with no step.
 */
function firstRule(session: GraphSession, id: string): string {
    const selector = session.styles.get(id)?.selector;
    const where: UnionLeaf | undefined =
        selector?.match === "rule" && selector.where.kind === "union" ? selector.where : undefined;
    const step = where?.branches[0]?.steps[0];
    return step === undefined ? "" : JSON.stringify(step.rule);
}

/**
 * The option names in the open list.
 * @returns them, in order.
 */
function optionNames(): string[] {
    const list = screen.getByRole("listbox", { name: "References" });
    return within(list)
        .queryAllByRole("option")
        .map((each) => each.textContent ?? "");
}

/** Opens the selection workspace from Style Nodes... and the step menu of its empty card. */
async function openStepMenu(): Promise<void> {
    await userEvent.click(page.getByRole("button", { name: /^Style Nodes\.\.\./ }));
    await waitFor(() => {
        assert.isNotNull(document.querySelector(".sel-ws"), "the workspace is open");
    });
    const empty = [...document.querySelectorAll<HTMLElement>(".sel-ws [data-new-step] [data-first-focus]")].at(-1);
    assert.isDefined(empty, "an empty card's Value");
    if (empty === undefined) {
        throw new Error("no empty card");
    }
    await userEvent.click(empty);
    await screen.findByRole("combobox", { name: "Find attributes, results" });
}

/**
 * Picks Within hops of in the open step menu.
 * @returns the card it makes.
 */
async function withinHopsCard(): Promise<HTMLElement> {
    await userEvent.keyboard("Within hops of{Enter}");
    const card = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(".sel-ws .sel-card");
        assert.isNotNull(found);
        return found;
    });
    if (card === null) {
        throw new Error("no card");
    }
    return card;
}

describe("the reference picker's list", () => {
    it("opens on the live references, the sets and the node count, finds nodes by name and takes a set or a node", async () => {
        const { session, layer, set } = await openLayer();
        await openStepMenu();
        // A reader cannot hover a node and work this menu at once: On the canvas offers no Hovered.
        await waitFor(() => {
            const names = screen.queryAllByRole("option").map((each) => each.textContent ?? "");
            assert.isTrue(
                names.some((each) => each.startsWith("Pinned")),
                names.join(", "),
            );
            assert.isFalse(
                names.some((each) => /hovered/i.test(each)),
                names.join(", "),
            );
        });
        const card = await withinHopsCard();

        // Nothing typed: the live references, the sets and the Nodes heading with no rows.
        await userEvent.click(cardLocator(card).getByRole("button", { name: /^Reference/ }));
        await screen.findByRole("listbox", { name: "References" });
        const live = optionNames();
        assert.includeMembers(live, ["Selected (0)", "So far", "Friends"]);
        assert.notInclude(live, "Hovered or selected", "a reader cannot hover and pick from a list at once");
        assert.lengthOf(live, 3, "no node rows until something is typed");
        const soFar = screen.getByRole("option", { name: "So far" });
        assert.strictEqual(soFar.getAttribute("aria-disabled"), "true", "So far holds nothing on a first step");
        assert.isNotNull(screen.getByText(`Nodes ${String(session.data.statistics().nodeCount)}`));

        // The set is the reference.
        await userEvent.click(page.getByRole("option", { name: "Friends", exact: true }));
        await waitFor(() => {
            assert.include(firstRule(session, layer.id), JSON.stringify({ set }), "the set is the reference");
        });
        await within(card).findByRole("button", { name: "Reference: Friends" });

        // Typed: what matches nothing says Nodes 0, and a name finds its node.
        await userEvent.click(cardLocator(card).getByRole("button", { name: "Reference: Friends", exact: true }));
        await screen.findByRole("listbox", { name: "References" });
        assert.strictEqual(
            screen.getByRole("option", { name: "Friends" }).getAttribute("data-combobox-active"),
            "true",
            "the chosen set is marked in the list",
        );
        await userEvent.keyboard("zzqx");
        await screen.findByText("Nodes 0");
        assert.lengthOf(optionNames(), 0, "nothing matches");
        await userEvent.keyboard("{Control>}a{/Control}Valj");
        await waitFor(() => {
            assert.include(optionNames(), "Valjean");
        });
        await userEvent.click(page.getByRole("option", { name: "Valjean", exact: true }));
        await waitFor(() => {
            assert.include(firstRule(session, layer.id), '"nodes":["Valjean"]', "the node is the reference");
        });
        await within(card).findByRole("button", { name: /^Reference: Valjean/ });

        // A second step: So far now holds what the first step found, so it can be picked.
        await userEvent.click(cardLocator(card).getByRole("button", { name: "Condition", exact: true }));
        await screen.findByRole("combobox", { name: "Find attributes, results" });
        await userEvent.keyboard("Within hops of{Enter}");
        const second = await waitFor(() => {
            const references = within(card).getAllByRole("button", { name: /^Reference/ });
            assert.lengthOf(references, 2);
            return references[1];
        });
        await userEvent.click(second);
        await screen.findByRole("listbox", { name: "References" });
        assert.notStrictEqual(
            screen.getByRole("option", { name: "So far" }).getAttribute("aria-disabled"),
            "true",
            "So far holds the first step's nodes",
        );
    });

    it("counts the sets and nodes it leaves out, finds a node by its id, and says which value found it", async () => {
        // Ten nodes with no label column, so their names are their ids and a search reads every
        // column: each holds the community 12 (and a flag, which is not text).
        const ids = Array.from({ length: 10 }, (_, i) => `n${String(i)}`);
        const { session } = await openLayer(
            async (graph) => {
                await graph.data.addNodes(ids.map((id) => ({ id, flag: true, community: 12 })));
            },
            ["n0", "n1"],
        );
        for (let i = 1; i <= 8; i++) {
            session.sets.create({ kind: "fixed", nodes: ["n2"], reading: "induced" }, { name: `Team ${String(i)}` });
        }
        await openStepMenu();
        const card = await withinHopsCard();
        await userEvent.click(cardLocator(card).getByRole("button", { name: /^Reference/ }));
        await screen.findByRole("listbox", { name: "References" });

        // Nine sets: the first 8 by name, under a heading that says how many there are.
        await screen.findByText("Sets 8 of 9");
        const listed = optionNames();
        assert.includeMembers(listed, ["Friends", "Team 1", "Team 7"]);
        assert.notInclude(listed, "Team 8", "the ninth set is left out");

        // A value only another column holds: 8 of the 10 nodes, each with the value that found it.
        await userEvent.keyboard("12");
        await screen.findByText("Nodes 8 of 10");
        await waitFor(() => {
            assert.lengthOf(screen.getAllByText("community 12"), 8, "each found node says what found it");
        });

        // A node's id, exactly: that node alone, with no hint, since its name shows the text.
        await userEvent.keyboard("{Control>}a{/Control}n3");
        await waitFor(() => {
            assert.deepEqual(optionNames(), ["n3"]);
        });
        assert.lengthOf(screen.queryAllByText("community 12"), 0);
    });
});
