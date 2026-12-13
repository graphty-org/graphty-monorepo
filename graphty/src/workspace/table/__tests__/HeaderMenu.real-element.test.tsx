/**
 * A table header's menu on the REAL graphty-element, by real clicks, with a small dropped list of
 * sites: Role gives a column a role in place (Label) and back (None), and a role the rows are made
 * from (Id) by reading the file again, which graphty-element refuses for an edge column of a graph
 * file whose format sets its roles ("Column not changed"); picking the role or type a column already has changes
 * nothing; an issue's Show rows narrows the table to its rows and its Ignore sets it aside; Details
 * and Filter to... open the Data place on the column; and the two sorts. Every assertion reads what
 * the element reports or what the page draws from it.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { COLUMN_ROLES, type GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { ROLE_WORDS } from "../columns";

/** Five sites; "families" has one "n/a", an issue. */
const SITES = `id,site,families
P01,Central,0
P02,Eastside,140
P03,Riverside,95
P07,Annex,n/a
P12,Bayview,55
`;

/** A graph file of two tables, nodes and edges; each edge has a "link" column. */
const LINKS = JSON.stringify({
    nodes: [{ id: "a" }, { id: "b" }, { id: "c" }],
    edges: [
        { source: "a", target: "b", link: "ab" },
        { source: "b", target: "c", link: "bc" },
    ],
});

/**
 * Drops a file as the browser does, on the window. A synthetic DragEvent, the one exception to
 * real input here: a page cannot start a drag of a file from the operating system.
 * @param file - the file.
 */
function drop(file: File): void {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    for (const type of ["dragover", "drop"]) {
        globalThis.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
}

/**
 * A header cell of the table, by its column's name.
 * @param name - the column.
 * @returns the cell.
 */
function headerCell(name: string): HTMLElement {
    const label = screen.getAllByTestId("data-table-header-label").find((each) => each.textContent === name);
    const cell = label?.closest<HTMLElement>('[data-testid="data-table-header"]');
    if (cell === null || cell === undefined) {
        throw new Error(`no header ${name}`);
    }
    return cell;
}

/**
 * Drops the sites and waits for the table and the element's session.
 * @returns the store and the session.
 */
async function openSites(): Promise<{ store: WorkspaceStore; session: GraphSession }> {
    const store = createWorkspaceStore();
    render(<Workspace store={store} />);
    drop(new File([SITES], "sites.csv", { type: "text/csv" }));
    const session = await waitFor(() => {
        const found = document.querySelector<HTMLElementTagNameMap["graphty-element"]>(
            "graphty-element:not([data-start-page])",
        )?.session;
        assert.isDefined(found);
        assert.strictEqual(found?.data.nodes().length, 5);
        return found;
    });
    await screen.findByRole("grid", { name: "Nodes" });
    await waitFor(() => headerCell("site"));
    return { store, session };
}

/**
 * Opens a column's header menu.
 * @param name - the column.
 * @returns the menu.
 */
async function openMenu(name: string): Promise<HTMLElement> {
    await userEvent.click(
        page.elementLocator(headerCell(name)).getByRole("button", { name: `Options for ${name}`, exact: true }),
    );
    return screen.findByRole("menu");
}

/**
 * Picks an entry of one of the menu's sub-menus (Type or Role).
 * @param name - the column.
 * @param sub - "Type" or "Role".
 * @param entry - the entry's exact name.
 */
async function pickIn(name: string, sub: string, entry: string): Promise<void> {
    await openMenu(name);
    await userEvent.hover(page.getByRole("menuitem", { name: sub, exact: true }));
    await userEvent.click(page.getByRole("menuitemradio", { name: entry, exact: true }));
}

/**
 * The roles graphty-element gives a node column.
 * @param session - the session.
 * @param name - the column.
 * @returns its roles.
 */
function rolesOf(session: GraphSession, name: string): readonly string[] {
    return session.data.attributes().find((a) => a.kind === "node" && a.name === name)?.roles ?? [];
}

/**
 * Closes whatever menu is open.
 */
async function closeMenus(): Promise<void> {
    await userEvent.keyboard("{Escape}");
    await waitFor(() => {
        assert.isNull(screen.queryByRole("menu"));
    });
}

describe("a table header's menu", () => {
    beforeAll(async () => {
        await page.viewport(1366, 900);
    });

    it("gives a column a role in place, takes it off with None, and makes it the Id by reading the file again", async () => {
        const { session } = await openSites();

        await pickIn("site", "Role", "Label");
        await waitFor(() => {
            assert.include(rolesOf(session, "site"), "label");
        });
        // The role it already has: nothing changes.
        await pickIn("site", "Role", "Label");
        assert.include(rolesOf(session, "site"), "label");
        await closeMenus();

        await pickIn("site", "Role", "None");
        await waitFor(() => {
            assert.notInclude(rolesOf(session, "site"), "label");
        });
        await closeMenus();

        // Id is a role the rows are made from: the file is read again with site as each node's id.
        await pickIn("site", "Role", "Id");
        await waitFor(() => {
            const ids = session.data.nodes().map((node) => String(node.id));
            assert.include(ids, "Eastside");
        });
    });

    it("offers no role the rows are made from on a graph file whose format sets its roles (#12009)", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        drop(new File([LINKS], "links.json", { type: "application/json" }));
        const session = await waitFor(() => {
            const found = document.querySelector<HTMLElementTagNameMap["graphty-element"]>(
                "graphty-element:not([data-start-page])",
            )?.session;
            assert.isDefined(found);
            assert.strictEqual(found?.data.edges().length, 2);
            return found;
        });
        // graphty-element says the format sets the edges' roles, so a reload cannot take a new one.
        assert.include(session?.data.sources()[0]?.fixedTables ?? [], "edges");
        // A graph file with no issues leaves the table closed: the toolbar's Table opens it.
        await userEvent.click(
            page
                .getByRole("toolbar", { name: "Canvas tools", exact: true })
                .getByRole("button", { name: "Table", exact: true }),
        );
        await userEvent.click(page.getByRole("tab", { name: "Edges", exact: true }));
        await screen.findByRole("grid", { name: "Edges" });
        await waitFor(() => headerCell("link"));

        await openMenu("link");
        await userEvent.hover(page.getByRole("menuitem", { name: "Role", exact: true }));
        // The roles a column takes in place are still offered; those the rows are made from are not.
        await screen.findByRole("menuitemradio", { name: "Weight" });
        const offered = screen.getAllByRole("menuitemradio").map((item) => item.textContent);
        assert.isNotEmpty(COLUMN_ROLES.edge.atLoad);
        for (const role of COLUMN_ROLES.edge.atLoad) {
            assert.notInclude(offered, ROLE_WORDS[role]);
        }
    });

    it("leaves a column alone when its own type is picked", async () => {
        const { session } = await openSites();
        const before = session.history.version;
        const type = session.data.attributes().find((a) => a.name === "site")?.type;
        await openMenu("site");
        await userEvent.hover(page.getByRole("menuitem", { name: "Type", exact: true }));
        await screen.findByRole("menuitemradio", { checked: true });
        await userEvent.click(page.getByRole("menuitemradio", { checked: true }));
        assert.strictEqual(session.data.attributes().find((a) => a.name === "site")?.type, type);
        assert.strictEqual(session.history.version, before, "nothing recorded");
    });

    it("narrows the table to an issue's rows with Show rows, and sets the issue aside with Ignore", async () => {
        const { session } = await openSites();
        await waitFor(() => {
            assert.isAbove(session.data.issues().length, 0);
        });
        await openMenu("families");
        await userEvent.click(page.getByRole("menuitem", { name: "Show rows", exact: true }).first());
        await waitFor(() => {
            const rows = within(screen.getByRole("grid", { name: "Nodes" }))
                .getAllByRole("row")
                .slice(1);
            assert.lengthOf(rows, 1, "one row has the issue");
            assert.include(rows[0]?.textContent, "P07");
        });

        const left = session.data.issues().length;
        await openMenu("families");
        await userEvent.click(page.getByRole("menuitem", { name: "Ignore", exact: true }).first());
        await waitFor(() => {
            assert.isBelow(session.data.issues().length, left);
        });
    });

    it("opens the column's details in the Data place with Details", async () => {
        const { store } = await openSites();
        await openMenu("families");
        await userEvent.click(page.getByRole("menuitem", { name: "Details", exact: true }));
        await waitFor(() => {
            const { place, inspected } = store.get();
            assert.strictEqual(place, "data");
            assert.strictEqual(inspected?.kind, "attribute");
            assert.match(String(inspected?.id), /families$/);
        });
    });

    it("opens a new filter on the column with Filter to...", async () => {
        const { store } = await openSites();
        await openMenu("families");
        await userEvent.click(page.getByRole("menuitem", { name: "Filter to...", exact: true }));
        // The Data place opens a new card on families, its fields named for the column.
        await waitFor(() => {
            assert.strictEqual(store.get().place, "data");
            const fields = [...document.querySelectorAll("[aria-label]")].filter((each) =>
                /^families\b/.test(each.getAttribute("aria-label") ?? ""),
            );
            assert.isAbove(fields.length, 0, "a field of the new card");
        });
    });

    it("sorts a column ascending and descending", async () => {
        await openSites();
        const firstRow = (): string =>
            within(screen.getByRole("grid", { name: "Nodes" })).getAllByRole("row")[1]?.textContent ?? "";
        await openMenu("site");
        await userEvent.click(page.getByRole("menuitem", { name: "Sort descending", exact: true }));
        await waitFor(() => {
            assert.include(firstRow(), "Riverside");
        });
        await openMenu("site");
        await userEvent.click(page.getByRole("menuitem", { name: "Sort ascending", exact: true }));
        await waitFor(() => {
            assert.include(firstRow(), "Annex");
        });
    });
});
