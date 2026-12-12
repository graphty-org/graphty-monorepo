/**
 * Where keyboard focus lands after a command that moves the reader, on the REAL graphty-element,
 * driven by real keys (issue #5163): every such command names its target, as a graph's open does
 * (the inspector's heading). Samples on the start page goes to the library's heading; removing a
 * style line goes to its own section's "+"; Discard goes to the opened graph's heading; Filter
 * to... goes to the new card's value; the Graph place's title goes to the inspector's heading;
 * Enter on an unticked condition value ticks it; Escape in the Shortest path pop-over leaves focus in the list; and Open
 * layer from Why this look lands on the line it names first.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, beforeEach, describe, it } from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import lesMiserables from "../../../public/samples/les-miserables.gml?raw";
import { withFeatures } from "../../test/features";
import { openBy } from "../../test/open";
import { pickSample } from "../../test/samples-dialog";
import { render, screen, waitFor, within } from "../../test/test-utils";
import { GRAPH_FILE_GML } from "../data-place/fixtures";
import { INSPECTOR_TITLE_ID } from "../frame/focus";
import { clearRecent } from "../project/recent";
import { REGISTRATIONS } from "../registrations";
import { createWorkspaceStore, type WorkspaceStore } from "../state/store";
import { cardFields } from "../style/cards";
import { Workspace } from "../Workspace";

// Every experiment stays off here.
withFeatures([]);

/**
 * Starts a new step, its value picker open: an empty None selection's Condition row; else, with
 * the workspace closed, Edit (a selection with no step opens on its new step's pane); then the
 * new step's Value field, or the selected row's pane button And... (spec 3.0, 3.2).
 * @param scope - where to look.
 */
async function startCondition(scope?: HTMLElement): Promise<void> {
    const where = scope ?? document.querySelector<HTMLElement>(".sel-ws") ?? document.body;
    const row = within(where).queryByRole("treeitem", { name: /^(And|Add)\.\.\.$/ });
    if (row !== null) {
        await userEvent.click(page.elementLocator(where).getByRole("treeitem", { name: /^(And|Add)\.\.\.$/ }));
        return;
    }
    if (document.querySelector(".sel-ws") === null) {
        await userEvent.click(
            within(where).getAllByRole("button", { name: /^(Edit |Select (nodes|edges)\.\.\.)/ })[0] ?? document.body,
        );
    }
    const control = await waitFor(() => {
        const ws = document.querySelector<HTMLElement>(".sel-ws");
        assert.isNotNull(ws, "the workspace is open");
        const found =
            within(ws ?? document.body).queryByRole("button", { name: "Value" }) ??
            within(ws ?? document.body).queryByRole("button", { name: /^(And|Add)\.\.\.$/ });
        assert.isNotNull(found, "a new step's Value field or And...");
        return found;
    });
    await userEvent.click(control);
}

declare module "vitest/browser" {
    interface BrowserCommands {
        /** Answers the next file picker with this file (graphty/vitest.config.ts). */
        chooseNextFile: (name: string, mimeType: string, text: string) => Promise<void>;
    }
}

/**
 * The focused control, for messages.
 * @returns its tag and name.
 */
function focused(): string {
    const active = document.activeElement;
    return `${active?.tagName ?? "none"} ${active?.getAttribute("aria-label") ?? active?.textContent?.slice(0, 60) ?? ""}`;
}

/**
 * Waits until focus is on the inspector's heading.
 */
async function onInspectorTitle(): Promise<void> {
    await waitFor(() => {
        assert.strictEqual(document.activeElement?.id, INSPECTOR_TITLE_ID, focused());
    });
}

/**
 * Les Miserables in the workspace with its starting rows.
 * @param store - the workspace store.
 * @returns the session.
 */
async function openScene(store: WorkspaceStore): Promise<GraphSession> {
    await page.viewport(1440, 900);
    render(<Workspace store={store} registrations={REGISTRATIONS} />);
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
    await session.styles.settled();
    return session;
}

/**
 * Opens a style tree row in the inspector with a click.
 * @param name - the row's name.
 */
async function openRow(name: string): Promise<void> {
    const tree = await screen.findByRole("tree", { name: "Style layers" });
    await userEvent.click(page.elementLocator(tree).getByRole("treeitem", { name: new RegExp(`^${name}, `) }));
}

beforeEach(async () => {
    await clearRecent();
});

afterEach(() => {
    document.documentElement.classList.remove("ws-land-page");
});

describe("focus after a command that moves the reader", () => {
    it("Enter on the start page's Samples puts focus on the library's heading, and Tab reaches its search", async () => {
        render(<Workspace store={createWorkspaceStore()} />);
        const samples = await screen.findByRole("button", { name: "Samples" });
        samples.focus();
        await userEvent.keyboard("{Enter}");
        const heading = screen.getByRole("heading", { name: "Sample library" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, heading, focused());
        });
        await userEvent.keyboard("{Tab}");
        assert.strictEqual(
            document.activeElement,
            screen.getByRole("searchbox", { name: "Search samples" }),
            focused(),
        );
    });

    it("Enter on Remove puts focus on that line's own section's +", async () => {
        const session = await openScene(createWorkspaceStore({ project: { name: "Untitled", id: 1 } }));
        await session.styles.add({
            name: "Picked",
            target: "node",
            selector: { match: "rule", where: { kind: "text", reads: "data.name", mode: "substring", text: "M" } },
            set: { "node.color": "#d55e00", "node.size": 3, "node.glow": "#ff9900" },
        });
        await session.styles.settled();
        await openRow("Picked");
        const remove = await screen.findByRole("button", { name: "Remove node fill" });
        const section = remove.closest<HTMLElement>("[data-section]")?.dataset.section;
        assert.isDefined(section);
        remove.focus();
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            const active = document.activeElement as HTMLElement | null;
            assert.isTrue(active?.hasAttribute("data-plus") === true, focused());
            assert.strictEqual(active?.closest<HTMLElement>("[data-section]")?.dataset.section, section);
        });
    });

    it("Discard, from a project opened over unsaved changes, puts focus on the opened graph's heading", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        const session = await openBy(store, () => pickSample("Florentine families"));
        const { text } = await session.project.save();
        await session.styles.add({
            name: "Unsaved",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 3 },
        });
        assert.isTrue(session.project.dirty);
        // The reader is in the drawing when they open a project over their unsaved work.
        const canvas = document.querySelector<HTMLElement>("graphty-element:not([data-start-page])");
        for (let press = 0; press < 8 && document.activeElement !== canvas; press++) {
            await userEvent.keyboard("{F6}");
        }
        assert.strictEqual(document.activeElement, canvas, focused());
        await commands.chooseNextFile("Florentine families.graphty.json", "application/json", text);
        await userEvent.keyboard("{Control>}o{/Control}");
        const ask = await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
        const discard = within(ask).getByRole("button", { name: "Discard" });
        await waitFor(() => {
            assert.isTrue(ask.contains(document.activeElement), focused());
        });
        for (let press = 0; press < 4 && document.activeElement !== discard; press++) {
            await userEvent.keyboard("{Tab}");
        }
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.match(store.get().notice?.message ?? "", /^Opened /);
        });
        await onInspectorTitle();
    });

    it("Filter to... from a column's menu puts focus in the new card's value", async () => {
        await page.viewport(1440, 900);
        const store = createWorkspaceStore({ project: { name: "Les Miserables", id: 1 }, place: "data" });
        render(<Workspace store={store} registrations={REGISTRATIONS} />);
        const session = await waitFor(() => {
            const found = document.querySelector("graphty-element")?.session;
            assert.isDefined(found);
            return found;
        });
        await session?.data.import({ type: "gml", name: "les-miserables.gml", config: { data: GRAPH_FILE_GML } });
        await userEvent.click(page.getByRole("button", { name: /^Table/ }));
        const dock = await screen.findByRole("region", { name: "Table" });
        await userEvent.click(page.elementLocator(dock).getByRole("tab", { name: "Edges", exact: true }));
        await userEvent.click(
            page.elementLocator(dock).getByRole("button", { name: "Options for value", exact: true }),
        );
        const menu = await screen.findByRole("menu");
        const item = within(menu).getByRole("menuitem", { name: "Filter to..." });
        for (let press = 0; press < 8 && document.activeElement !== item; press++) {
            await userEvent.keyboard("{ArrowDown}");
        }
        await userEvent.keyboard("{Enter}");
        const from = await screen.findByRole("textbox", { name: "value from, number" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, from, focused());
        });
    });

    it("Enter on the Graph place's title, with the graph already inspected, puts focus on the inspector's heading", async () => {
        await openScene(createWorkspaceStore({ project: { name: "Untitled", id: 1 }, inspected: { kind: "graph" } }));
        const place = await screen.findByRole("region", { name: "Graph place" });
        const title = await within(place).findByRole("button", { name: /^Graph les-miserables/ });
        await waitFor(() => {
            assert.isNotNull(document.querySelector(`[data-inspected="graph"] #${INSPECTOR_TITLE_ID}`));
        });
        title.focus();
        await userEvent.keyboard("{Enter}");
        await onInspectorTitle();
    });

    it("Enter on an unticked condition value ticks it and keeps focus on it", async () => {
        const session = await openScene(createWorkspaceStore({ project: { name: "Untitled", id: 1 } }));
        await session.runs.start("louvain", undefined, { style: false, seed: 1 });
        await session.styles.add({
            name: "Groups",
            target: "node",
            selector: { match: "everything" },
            set: { "node.color": "#d55e00" },
        });
        await session.styles.settled();
        await openRow("Groups");
        const group = cardFields(session, "node").find((field) => field.path.endsWith(".group"));
        const name = group?.name ?? "";
        await startCondition();
        await userEvent.click(page.getByRole("option", { name: new RegExp(`^${name}(,|$)`) }));
        const values = await screen.findByRole("group", { name: new RegExp(`values$`) });
        const [first] = within(values).getAllByRole<HTMLInputElement>("checkbox");
        assert.isFalse(first.checked);
        first.focus();
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.isTrue(first.checked, "Enter did not tick the value");
        });
        assert.isNotNull(document.querySelector("[data-step-pane]"), "the step's pane stays");
        assert.strictEqual(document.activeElement, first, focused());
    });

    it("Escape in the Shortest path pop-over closes it and leaves focus in the list beside it", async () => {
        await openScene(createWorkspaceStore({ project: { name: "Untitled", id: 1 } }));
        await userEvent.click(page.getByRole("button", { name: /^Analyze/ }));
        const filter = await screen.findByRole("combobox", { name: "Filter analyses" });
        await waitFor(() => {
            assert.strictEqual(document.activeElement, filter, focused());
        });
        // Shortest path is the analysis with its own form, which opens beside the list.
        await userEvent.keyboard("Shortest{Enter}");
        const form = await screen.findByRole("form", { name: "Shortest path" });
        await waitFor(() => {
            assert.isTrue(form.contains(document.activeElement), focused());
        });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("form", { name: "Shortest path" }));
        });
        const analyze = await screen.findByRole("dialog", { name: "Analyze" });
        await waitFor(() => {
            assert.isTrue(analyze.contains(document.activeElement), focused());
        });
    });

    it("Open layer from Why this look lands on the line it names first", async () => {
        const session = await openScene(createWorkspaceStore({ project: { name: "Untitled", id: 1 } }));
        const [node] = session.data.nodes();
        await session.selection.apply({ nodes: [node.id] });
        await userEvent.click(page.getByRole("tab", { name: "Style", exact: true }));
        const why = await waitFor(() => {
            const found = [...document.querySelectorAll<HTMLElement>('[data-testid="why-line"]')].find(
                (line) => within(line).queryByRole("button", { name: "Open layer Everything" }) !== null,
            );
            assert.isDefined(found);
            return found;
        });
        if (why === undefined) {
            return;
        }
        const words = why.querySelector<HTMLElement>(".mantine-Text-root:last-child")?.textContent ?? "";
        const first = words.split(",")[0]?.trim().toLowerCase() ?? "";
        within(why).getByRole("button", { name: "Open layer Everything" }).focus();
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            const line = document.activeElement?.closest<HTMLElement>("[data-line]");
            assert.isDefined(line ?? undefined, focused());
            // The line's control is named by what it sets, after its kind ("Node color, indigo").
            const label = (document.activeElement?.getAttribute("aria-label") ?? "")
                .replace(/^(node|edge) /i, "")
                .toLowerCase();
            assert.isTrue(label.startsWith(first), `focus is on ${label}, the link names ${first} first`);
        });
    });
});
