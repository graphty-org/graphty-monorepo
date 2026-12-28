/**
 * The Path popover (tier2-design.md section 2) on the REAL graphty-element: P opens it titled
 * "Shortest path", From and To take typed names or a canvas pick, the selection fills them, Find
 * path adds a row and selects it, Esc returns focus to the opener, and P does nothing in a field.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";

import { act, render, screen, waitFor, within } from "../../../test/test-utils";
import { INSPECTOR_TITLE_ID } from "../../frame/focus";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/** The element, as the page holds it. */
type ElementUnderTest = import("@graphty/graphty-element").Graphty;

/** Ava - Ben - Lee, Ava - Dev, and Zed - Zoe apart. */
const FRIENDS = "source,target\nAva,Ben\nBen,Lee\nAva,Dev\nZed,Zoe\n";

/** The running club: who runs with whom, and how often (a weight with no meaning chosen at load). */
const CLUB = "source,target,weight\nAva,Ben,3\nBen,Lee,2\nAva,Dev,5\nZed,Zoe,1\n";

/**
 * A project with the friends graph loaded.
 * @param weighted - Load the running club with its weight, and this meaning for it (null: none chosen).
 * @returns the store, the session and the element.
 */
async function openFriends(
    weighted?: "distance" | null,
): Promise<{ store: WorkspaceStore; session: GraphSession; element: ElementUnderTest }> {
    const store = createWorkspaceStore({ project: { name: "Friends", id: 1 } });
    render(<Workspace store={store} />);
    let element: ElementUnderTest | null = null;
    await waitFor(() => {
        element = document.querySelector("graphty-element");
        assert.isDefined(element?.session);
    });
    const el = element as unknown as ElementUnderTest;
    const { session } = el;
    await session.data.import(
        { type: "csv", config: { data: weighted === undefined ? FRIENDS : CLUB } },
        {
            mapping: {
                rowsAre: "edges",
                source: "source",
                target: "target",
                ...(weighted === undefined ? {} : { weight: "weight" }),
                ...(weighted === "distance" ? { weightMeaning: weighted } : {}),
            },
        },
    );
    assert.equal(session.data.statistics().nodeCount, 6);
    await waitFor(() => {
        assert.isFalse(analyzeTool().hasAttribute("aria-disabled"));
    });
    return { store, session, element: el };
}

/**
 * The toolbar's Analyze tool.
 * @returns the tool.
 */
function analyzeTool(): HTMLElement {
    return within(screen.getByRole("toolbar", { name: "Canvas tools" })).getByRole("button", { name: "Analyze" });
}

/**
 * Presses P with the Analyze list shut: Escape in the path pop-over leaves the list open beside it,
 * with focus in its filter, where a P would be typed.
 */
async function pressP(): Promise<void> {
    const open = (): number =>
        (screen.queryByRole("form", { name: "Shortest path" }) === null ? 0 : 1) +
        (screen.queryByRole("dialog", { name: "Analyze" }) === null ? 0 : 1);
    // Each Escape shuts the topmost of the two: the path's pop-over, then the list.
    while (open() > 0) {
        const before = open();
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isBelow(open(), before);
        });
    }
    await userEvent.keyboard("p");
}

/**
 * The Path form.
 * @returns the form.
 */
async function pathForm(): Promise<HTMLElement> {
    return screen.findByRole("form", { name: "Shortest path" });
}

/**
 * Where an element's first line of text starts on screen.
 * @param element - the element.
 * @returns the left edge of its text, in pixels.
 */
function textLeft(element: Element): number {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects()[0]?.left ?? Number.NaN;
}

describe("the Path popover, on the real element", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("P with nothing selected: type From and To, Find path adds a row, selects it and says so", async () => {
        const { store, session, element } = await openFriends();
        element.focus();
        await pressP();

        const form = await pathForm();
        const from = within(form).getByRole("combobox", { name: "From node" });
        await waitFor(() => {
            assert.equal(document.activeElement, from);
        });
        // A partial name lists the nodes it matches, the first marked as the one Enter picks;
        // clicking one fills the field and moves on to To, as Enter does.
        await userEvent.type(page.elementLocator(form).getByRole("combobox", { name: "From node", exact: true }), "Av");
        const ava = await within(form).findByRole("option", { name: "Ava" });
        assert.equal(from.getAttribute("aria-activedescendant"), ava.id);
        await userEvent.click(page.elementLocator(form).getByRole("option", { name: "Ava", exact: true }));
        assert.equal((from as HTMLInputElement).value, "Ava");
        assert.isNull(within(form).queryByRole("listbox", { name: "From nodes" }));
        const to = within(form).getByRole("combobox", { name: "To node" });
        assert.equal(document.activeElement, to);
        await userEvent.type(page.elementLocator(form).getByRole("combobox", { name: "To node", exact: true }), "lee");
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Find path", exact: true }));

        let runId = "";
        await waitFor(() => {
            const run = session.runs.list().find((r) => r.algorithm === "shortest-path");
            assert.equal(run?.status, "succeeded");
            assert.equal(run?.params.source, "Ava");
            assert.equal(run?.params.target, "Lee");
            runId = String(run?.id);
        });
        assert.deepEqual(store.get().inspected, { kind: "measure-row", id: runId });
        await screen.findByText("Shortest path added: Ava to Lee, 2 hops");
        // Committing closes the popover and hands focus to the result: the inspector's title,
        // never the drawing's outline nor a node row whose ring would read as picked.
        assert.isNull(screen.queryByRole("form", { name: "Shortest path" }));
        await waitFor(() => {
            assert.equal(document.activeElement, document.getElementById(INSPECTOR_TITLE_ID));
        });
    });

    it("a path from a node to itself marks that node, and a re-run says it kept the layer's style", async () => {
        const { session, element } = await openFriends();
        element.focus();
        await pressP();
        let form = await pathForm();
        await userEvent.type(
            page.elementLocator(form).getByRole("combobox", { name: "From node", exact: true }),
            "Ava",
        );
        await userEvent.click(page.elementLocator(form).getByRole("option", { name: "Ava", exact: true }));
        await userEvent.type(page.elementLocator(form).getByRole("combobox", { name: "To node", exact: true }), "Lee");
        await userEvent.click(page.elementLocator(form).getByRole("option", { name: "Lee", exact: true }));
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Find path", exact: true }));
        await screen.findByText("Shortest path added: Ava to Lee, 2 hops");

        await pressP();
        form = await pathForm();
        // The form opens empty again: both ends are picked for the re-run.
        for (const end of ["From node", "To node"]) {
            const field = (): Locator => page.elementLocator(form).getByRole("combobox", { name: end, exact: true });
            await userEvent.clear(field());
            await userEvent.type(field(), "Ava");
            await userEvent.click(page.elementLocator(form).getByRole("option", { name: "Ava", exact: true }));
        }
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Find path", exact: true }));
        await screen.findByText("Shortest path updated, layer style kept: Ava to Ava, 0 hops");
        const run = session.runs.list().find((r) => r.algorithm === "shortest-path");
        assert.equal(run?.params.target, "Ava");
        assert.deepInclude(run?.result?.node("Ava"), { onPath: true, order: 0 });
        assert.deepInclude(run?.result?.node("Lee"), { onPath: false });
    });

    it("Enter on a typed name picks it and moves on: From to To, To to Find path", async () => {
        const { element } = await openFriends();
        element.focus();
        await pressP();
        const form = await pathForm();
        const from = within(form).getByRole<HTMLInputElement>("combobox", { name: "From node" });
        const to = within(form).getByRole<HTMLInputElement>("combobox", { name: "To node" });
        await waitFor(() => {
            assert.equal(document.activeElement, from);
        });
        await userEvent.keyboard("Ava{Enter}Lee{Enter}");
        assert.equal(from.value, "Ava");
        assert.equal(to.value, "Lee");
        assert.equal(document.activeElement, within(form).getByRole("button", { name: "Find path" }));
    });

    it("lists only what the filter shows as an end: a hidden node is not offered", async () => {
        const { session, element } = await openFriends();
        await session.visibility.set({ kind: "member", of: { nodes: ["Ava", "Ben", "Lee", "Dev"] } });
        element.focus();
        await pressP();
        const form = await pathForm();
        const from = within(form).getByRole<HTMLInputElement>("combobox", { name: "From node" });
        await waitFor(() => {
            assert.equal(document.activeElement, from);
        });

        // "e" is in Ben, Lee, Dev, Zed and Zoe: the shown three are offered, the hidden two are not.
        await userEvent.type(page.elementLocator(form).getByRole("combobox", { name: "From node", exact: true }), "e");
        const list = await within(form).findByRole("listbox", { name: "From nodes" });
        await waitFor(() => {
            assert.sameMembers(
                within(list)
                    .getAllByRole("option")
                    .map((option) => option.textContent),
                ["Ben", "Lee", "Dev"],
            );
        });
    });

    it("says when no path joins the two nodes", async () => {
        const { session } = await openFriends();
        await session.selection.apply({ nodes: ["Ava", "Zoe"] });
        await pressP();
        const form = await pathForm();
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Find path", exact: true }));
        await screen.findByText("No path from Ava to Zoe.", undefined);
    });

    it("on a directed graph shows Follow on All; Out finds no path against the arrows; Made with says Follow All", async () => {
        const { session } = await openFriends();
        // Undirected: no Follow row, since every edge is crossed either way.
        await act(async () => {
            await session.config.set({ data: { directed: false } });
        });
        await session.selection.apply({ nodes: ["Lee", "Dev"] });
        await pressP();
        let form = await pathForm();
        assert.isNull(within(form).queryByRole("radiogroup", { name: "Follow" }));
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("form", { name: "Shortest path" }));
        });

        await act(async () => {
            await session.config.set({ data: { directed: true } });
        });
        await pressP();
        form = await pathForm();
        const follow = within(form).getByRole("radiogroup", { name: "Follow" });
        assert.isTrue(within(follow).getByRole<HTMLInputElement>("radio", { name: "All" }).checked);
        assert.isNull(within(follow).queryByRole("radio", { name: "In" }));
        // Lee to Dev runs against two arrows (Ava -> Ben -> Lee, Ava -> Dev).
        await userEvent.click(page.elementLocator(follow).getByText("Out", { exact: true }));
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Find path", exact: true }));
        await screen.findByText("No path from Lee to Dev.", undefined);
        assert.equal(session.runs.list().at(-1)?.params.direction, "out");

        await pressP();
        form = await pathForm();
        assert.isTrue(within(form).getByRole<HTMLInputElement>("radio", { name: "All" }).checked);
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Find path", exact: true }));
        await screen.findByText("Shortest path updated, layer style kept: Lee to Dev, 3 hops", undefined);
        const inspector = within(screen.getByRole("complementary", { name: "Inspector" }));
        const madeWith = within(await inspector.findByRole("group", { name: "Made with" }));
        const row = madeWith.getByText("Follow").parentElement;
        assert.include(row?.textContent, "All");
        // Shown once: not again under the advanced settings.
        assert.lengthOf(madeWith.queryAllByText(/Follow/), 1);
    });

    it("fills From from one selected node and focuses To; two fill both and focus Find path", async () => {
        const { session } = await openFriends();
        await session.selection.apply({ nodes: ["Ben"] });
        await pressP();
        let form = await pathForm();
        assert.equal(within(form).getByRole<HTMLInputElement>("combobox", { name: "From node" }).value, "Ben");
        await waitFor(() => {
            assert.equal(document.activeElement, within(form).getByRole("combobox", { name: "To node" }));
        });
        // Escape closes the path's pop-over; the Analyze list beside it stays, and pressP shuts it.
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("form", { name: "Shortest path" }));
        });

        await session.selection.apply({ nodes: ["Ben", "Dev"] });
        await pressP();
        form = await pathForm();
        assert.equal(within(form).getByRole<HTMLInputElement>("combobox", { name: "To node" }).value, "Dev");
        await waitFor(() => {
            assert.equal(document.activeElement, within(form).getByRole("button", { name: "Find path" }));
        });
    });

    it("keeps Tab inside the popover, and Esc closes it and returns focus to the opener", async () => {
        const { store, element } = await openFriends();
        element.focus();
        await pressP();
        const form = await pathForm();
        const dropdown = form.closest<HTMLElement>("[role=dialog]") ?? form;
        for (let i = 0; i < 12; i++) {
            await userEvent.tab();
            assert.isTrue(dropdown.contains(document.activeElement), `Tab ${String(i + 1)} left the popover`);
        }
        // Esc in an empty field closes the path's pop-over (a filled one clears first), back to the
        // Analyze list's filter; a second Esc there closes the list.
        within(form).getByRole("combobox", { name: "From node" }).focus();
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("form", { name: "Shortest path" }));
            assert.equal(document.activeElement, screen.getByRole("combobox", { name: "Filter analyses" }));
        });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(store.get().dialog);
        });
        await waitFor(() => {
            assert.equal(document.activeElement, element);
        });
    });

    it("a pick button takes the next node clicked on the canvas, without changing the selection", async () => {
        const { session, element } = await openFriends();
        await session.selection.apply({ nodes: ["Ava"] });
        await pressP();
        const form = await pathForm();
        const pickTo = within(form).getByRole("button", { name: "Pick To on the canvas" });
        // Esc stops a pick before it closes the popover. The click hid the button's tooltip,
        // and a hidden tooltip does not take the Escape (#3380).
        await userEvent.click(
            page.elementLocator(form).getByRole("button", { name: "Pick To on the canvas", exact: true }),
        );
        assert.equal(pickTo.getAttribute("aria-pressed"), "true");
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.equal(pickTo.getAttribute("aria-pressed"), "false");
        });
        assert.isNotNull(screen.queryByRole("form", { name: "Shortest path" }));
        await userEvent.click(
            page.elementLocator(form).getByRole("button", { name: "Pick To on the canvas", exact: true }),
        );

        // Aim at a node only once the picture is final: until the layout converges and the camera
        // has framed it, a node moves tens of pixels a frame, and a click aimed where it was a
        // frame ago lands on nothing (#4423). The Analyze list and the path's pop-over beside it
        // cover part of the canvas, so the click goes to a node the reader can see uncovered.
        await element.waitForStableFrame();
        const box = element.getBoundingClientRect();
        let target = "";
        let at = element.nodeScreenPosition("Lee");
        await waitFor(() => {
            for (const node of ["Lee", "Ben", "Dev", "Zed", "Zoe"]) {
                at = element.nodeScreenPosition(node);
                if (at?.visible && document.elementFromPoint(box.left + at.x, box.top + at.y) === element) {
                    target = node;
                    return;
                }
            }
            assert.fail("no node shows uncovered on the canvas");
        });
        await userEvent.click(element, { position: { x: at?.x ?? 0, y: at?.y ?? 0 } });

        await waitFor(() => {
            assert.equal(within(form).getByRole<HTMLInputElement>("combobox", { name: "To node" }).value, target);
        });
        // The click was the pick's alone: the popover is open and the selection unchanged.
        assert.isNotNull(screen.queryByRole("form", { name: "Shortest path" }));
        assert.deepEqual(session.selection.nodes, ["Ava"]);
    });

    it("the Weight box shows None before the run when a loaded weight with no meaning is not read, and Made with agrees", async () => {
        const { store, session, element } = await openFriends(null);
        const why = 'Each edge counts as 1; "weight" has no meaning set.';
        element.focus();
        await pressP();
        const form = await pathForm();
        const weight = within(form).getByRole<HTMLInputElement>("combobox", { name: "Weight" });
        // One control in the form is called Weight: the box; the word is drawn once, as its label.
        assert.lengthOf(within(form).getAllByRole("combobox", { name: "Weight" }), 1);
        assert.lengthOf(within(form).queryAllByRole("group", { name: "Weight" }), 0);
        assert.lengthOf(within(form).getAllByText("Weight", { exact: true }), 1);
        // The box shows what the run will read: None, with the reason under it.
        await waitFor(() => {
            assert.equal(weight.value, "None");
            assert.isNotNull(within(form).getByText(why));
        });
        await userEvent.click(page.elementLocator(form).getByRole("combobox", { name: "Weight", exact: true }));
        const unread = await screen.findByRole("option", { name: "weight (loaded, not read)" });
        assert.isTrue(unread.hasAttribute("data-combobox-disabled"), "listed, but not a choice that differs from None");
        // Esc closes only the open list: the form stays, with what was typed in it.
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("option", { name: "weight (loaded, not read)" }));
        });
        assert.isNotNull(screen.queryByRole("form", { name: "Shortest path" }));
        await userEvent.click(page.elementLocator(form).getByRole("combobox", { name: "From node", exact: true }));

        await userEvent.keyboard("Ava{Enter}Lee{Enter}{Enter}");
        let runId = "";
        await waitFor(() => {
            const run = session.runs.list().find((r) => r.algorithm === "shortest-path");
            assert.equal(run?.status, "succeeded");
            runId = String(run?.id);
        });
        act(() => {
            store.set({ inspected: { kind: "measure-row", id: runId }, tabs: { "measure-row": "values" } });
        });
        // Made with: the same rows as Analysis and Ran, in the form's words, the weight once.
        const madeWith = await screen.findByRole("group", { name: "Made with" });
        const text = madeWith.textContent;
        for (const words of ["AnalysisShortest path", "FromAva", "ToLee"]) {
            assert.include(text, words);
        }
        // A short value in the row, the reason on a line of its own.
        assert.include(text, "WeightNone");
        // The note is the rows' size and starts under their names.
        const note = within(madeWith).getByText(why);
        const name = within(within(madeWith).getByRole("group", { name: "Weight" })).getByText("Weight");
        assert.equal(getComputedStyle(note).fontSize, getComputedStyle(name).fontSize);
        assert.closeTo(textLeft(note), textLeft(name), 1);
        assert.notInclude(text, "Source");
        assert.notInclude(text, "Target");
        assert.isNull(within(madeWith).queryByRole("combobox", { name: "Weight" }));
        assert.lengthOf(text.match(/"weight" has no meaning/g) ?? [], 1, "the weight is stated once");
        // The header names the run once: "ran <date, time>", never "Path from Shortest path".
        const inspector = within(screen.getByRole("complementary", { name: "Inspector" }));
        assert.isNotNull(inspector.getByRole("button", { name: /^ran .*\d:\d\d:\d\d/ }));
        assert.isNull(inspector.queryByText(/from Shortest path/));
    });

    it("a run that read a weight nobody gave a meaning says so in Made with, as the Data page does", async () => {
        const { store, session } = await openFriends(null);
        const run = session.runs.start("pagerank", {});
        await run;
        act(() => {
            store.set({ inspected: { kind: "measure-row", id: run.id }, tabs: { "measure-row": "values" } });
        });
        const madeWith = await screen.findByRole("group", { name: "Made with" });
        await waitFor(() => {
            assert.include(madeWith.textContent, "Weightweight (read as closer)");
            assert.include(
                madeWith.textContent,
                "Its meaning was not set, so this run assumed a higher weight means closer.",
            );
        });
    });

    it("draws a path's settings in the form and the run's behind the Analysis row's one button", async () => {
        const { store, session } = await openFriends("distance");
        const run = session.runs.start("shortest-path", { source: "Ava", target: "Lee" });
        await run;
        act(() => {
            store.set({ inspected: { kind: "measure-row", id: run.id }, tabs: { "measure-row": "values" } });
        });
        await screen.findByRole("group", { name: "Made with" });
        await pressP();
        const form = await pathForm();
        assert.isNull(within(form).queryByRole("button", { name: /^Advanced/ }), "nothing opens from the form");
        // A button names its settings, plus "has configured values" once one is set.
        assert.isNotNull(screen.getByRole("button", { name: /^Advanced run settings( has configured values)?$/ }));
    });

    it("the Weight box reads a loaded distance as used", async () => {
        const { element } = await openFriends("distance");
        element.focus();
        await pressP();
        const form = await pathForm();
        const weight = within(form).getByRole<HTMLInputElement>("combobox", { name: "Weight" });
        // The element's plan has answered once the form's pending effects settle.
        await act(async () => {
            await Promise.resolve();
        });
        assert.equal(weight.value, "weight (farther, loaded)");
        assert.isNull(within(form).queryByText(/not read/i));
    });

    it("P does nothing while focus is in a text field", async () => {
        const { store } = await openFriends();
        await userEvent.click(page.getByRole("combobox", { name: "Find", exact: true }));
        await pressP();
        assert.isNull(store.get().dialog);
        assert.isNull(screen.queryByRole("form", { name: "Shortest path" }));
    });

    it("Enter on Shortest path in the Analyze list puts focus in From; Escape goes back, then closes the popover", async () => {
        await openFriends();
        await userEvent.click(analyzeTool());
        const box = await screen.findByRole("combobox", { name: "Filter analyses" });
        await userEvent.type(page.getByRole("combobox", { name: "Filter analyses", exact: true }), "shortest path");
        const target = await screen.findByRole("option", { name: /^Shortest path/ });
        // The keys walk the list to Shortest path, as a keyboard user does.
        for (let i = 0; i < 10 && box.getAttribute("aria-activedescendant") !== target.id; i++) {
            await userEvent.keyboard("{ArrowDown}");
        }
        assert.equal(box.getAttribute("aria-activedescendant"), target.id);
        await userEvent.keyboard("{Enter}");

        const form = await pathForm();
        const from = within(form).getByRole("combobox", { name: "From node" });
        await waitFor(() => {
            assert.equal(document.activeElement, from, "focus is in From, not the page");
        });
        assert.isNull(within(form).queryByRole("listbox", { name: "From nodes" }), "the From list stays shut");

        await userEvent.keyboard("{Escape}");
        const back = await screen.findByRole("combobox", { name: "Filter analyses" });
        await waitFor(() => {
            assert.equal(document.activeElement, back);
        });
        // The list keeps what was typed; Escape clears it, and Escape again closes the popover.
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.equal((back as HTMLInputElement).value, "");
        });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("combobox", { name: "Filter analyses" }));
        });
    });

    it("opens from Analyze > Shortest path beside the list, which stays, and Escape closes only the path", async () => {
        await openFriends();
        await userEvent.click(analyzeTool());
        const box = page.getByRole("combobox", { name: "Filter analyses", exact: true });
        await userEvent.type(box, "Shortest");
        await userEvent.click(page.getByRole("option", { name: /^Shortest path/ }));
        const form = await pathForm();
        // The list stays open beside the path's own pop-over; there is no Back.
        assert.isNotNull(screen.queryByRole("combobox", { name: "Filter analyses" }), "the list stays");
        assert.isNull(within(form).queryByRole("button", { name: "Back to analyses" }));
        await waitFor(() => {
            assert.isTrue(form.contains(document.activeElement), "focus is in the path's pop-over");
        });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("form", { name: "Shortest path" }), "the path closes");
        });
        assert.isNotNull(await screen.findByRole("combobox", { name: "Filter analyses" }), "the list is still open");
    });

    it("walks the hits with the arrow keys, names a missing or unknown end, and closes from its x", async () => {
        const { session, element } = await openFriends();
        element.focus();
        await pressP();
        const form = await pathForm();
        const from = within(form).getByRole("combobox", { name: "From node" });
        await waitFor(() => {
            assert.equal(document.activeElement, from);
        });
        // "Z" finds Zed and Zoe: Down moves the mark to the second, Up back past the first to the
        // last, and Enter picks the marked one.
        await userEvent.keyboard("Z");
        const zed = await within(form).findByRole("option", { name: "Zed" });
        const zoe = within(form).getByRole("option", { name: "Zoe" });
        assert.equal(from.getAttribute("aria-activedescendant"), zed.id);
        await userEvent.keyboard("{ArrowDown}");
        assert.equal(from.getAttribute("aria-activedescendant"), zoe.id);
        await userEvent.keyboard("{ArrowUp}{ArrowUp}");
        assert.equal(from.getAttribute("aria-activedescendant"), zoe.id);
        await userEvent.keyboard("{Enter}");
        assert.equal((from as HTMLInputElement).value, "Zoe");

        // To left empty: Find path asks for a node there, and runs nothing.
        const runs = session.runs.list().length;
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Find path", exact: true }));
        await within(form).findByText("Choose a node");
        // A name no node has: Find path says so.
        await userEvent.type(
            page.elementLocator(form).getByRole("combobox", { name: "To node", exact: true }),
            "Nobody",
        );
        await userEvent.click(page.elementLocator(form).getByRole("button", { name: "Find path", exact: true }));
        await within(form).findByText("No node named Nobody");
        assert.equal(session.runs.list().length, runs);

        await userEvent.click(page.getByRole("button", { name: "Close Shortest path", exact: true }));
        await waitFor(() => {
            assert.isNull(screen.queryByRole("form", { name: "Shortest path" }));
        });
    });
});
