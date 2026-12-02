/**
 * Bad data, through every way data comes in, on the REAL graphty-element (owner, 2026-11-23:
 * pasting the wrong thing "and graphty stopped responding"; "robust input handling for any kind of
 * unexpected input (truncated files, wrong type of data, etc.)"). Each surface is driven by real
 * input: a truncated file of every format the element imports, opened with Open... and dropped on
 * the Data page and on the graph; text that is not a graph, pasted from the Sources "+" Paste item
 * and the Data page's own Paste; an address that serves a web page, or nothing, typed into the
 * Data page's From a URL. Each must be answered, and the app must still take a good input next.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { act } from "react";
import { afterEach, assert, describe, it } from "vitest";
import { commands, page, server, userEvent } from "vitest/browser";

import { withoutFeatures } from "../../../test/features";
import { assertAnsweredAndResponsive, FRIENDS_CSV, HOSTILE } from "../../../test/hostile-input";
import { openBy } from "../../../test/open";
import { dragFileOver, dropFileOn } from "../../../test/real-pointer";
import { render, screen, waitFor } from "../../../test/test-utils";
import { openDataPage } from "../../data-page/request";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

// A second file replaces or joins only with sources and steps off: on, it is staged.
withoutFeatures(["source-steps"]);

/** Where the bad files are, from this package's folder. */
const FIXTURES = "src/test/fixtures/bad-input";

/**
 * A truncated file for each format id the element imports, by the file's name. A format the
 * element learns to import with no file here fails the first test, so it is swept too.
 */
const TRUNCATED: Readonly<Record<string, string>> = {
    json: "truncated.json",
    csv: "truncated.csv",
    graphml: "truncated.graphml",
    gexf: "truncated.gexf",
    gml: "truncated.gml",
    dot: "truncated.dot",
    pajek: "truncated.net",
    xgmml: "truncated.xgmml",
    cx2: "truncated.cx2",
    cx: "truncated.cx",
    cys: "truncated.cys",
    obo: "truncated.obo",
    sif: "truncated.sif",
    xlsx: "truncated.xlsx",
};

/** Every bad file: each format cut short, a saved project cut short, and data of the wrong type. */
const BAD_FILES = [
    ...Object.values(TRUNCATED),
    "truncated.graphty.json",
    // A server's error page saved as JSON, and a picture named as a graph.
    "error-page.json",
    "picture.graphml",
];

/** A table on disk, dropped next to show the page still takes a file. */
const SUPPLIERS_FILE = `${server.config.root}/public/prototype-data/supply-chain/suppliers.csv`;

afterEach(() => {
    sessionStorage.clear();
});

/**
 * Mounts the workspace and opens a small graph with Open..., as a reader does.
 * @returns the store and the opened session.
 */
async function openFriends(): Promise<{
    store: WorkspaceStore;
    session: Awaited<ReturnType<typeof openBy>>;
}> {
    const store = createWorkspaceStore();
    render(<Workspace store={store} />);
    await commands.chooseNextFile("friends.csv", "text/csv", FRIENDS_CSV);
    const session = await openBy(store, () => userEvent.keyboard("{Control>}o{/Control}"));
    return { store, session };
}

/**
 * From the empty app, opens the Data page as New from data... does.
 * @returns the store.
 */
async function emptyDataPage(): Promise<WorkspaceStore> {
    const store = createWorkspaceStore();
    render(<Workspace store={store} />);
    act(() => {
        openDataPage(store, { intent: "new" });
    });
    await screen.findByRole("heading", { name: "Open as a new graph" });
    return store;
}

/**
 * Drags a file from outside the window and lets go of it over an element, as a reader does.
 * @param element - where it is dropped.
 * @param file - the file's path on disk.
 */
async function dropFile(element: Element, file: string): Promise<void> {
    await dragFileOver(element, file);
    await dropFileOn(element, file);
}

/**
 * Waits for the Data page, or the app around it, to answer what it was handed: a refusal, a
 * table read from it, a notice, or a project opened from it.
 * @param store - the workspace store.
 */
async function assertPageAnswered(store: WorkspaceStore): Promise<void> {
    await waitFor(() => {
        assert.isTrue(
            screen.queryByRole("alert") !== null ||
                screen.queryByTestId("model-strip") !== null ||
                store.get().notice !== null ||
                store.get().page !== "data-page",
            "the input was answered",
        );
    });
}

/**
 * Pastes text with the Data page's "Add a table" > Paste.
 * @param text - what the clipboard holds.
 */
async function pasteOnDataPage(text: string): Promise<void> {
    await navigator.clipboard.writeText(text);
    await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "Paste", exact: true }));
}

describe("a truncated or wrong file", () => {
    it("has a truncated file for every format the element imports", async () => {
        const { session } = await openFriends();
        const imported = session.catalog
            .formats()
            .filter((format) => format.canImport)
            .map((format) => format.id);
        assert.isNotEmpty(imported);
        assert.sameMembers(imported, Object.keys(TRUNCATED), "every importable format has a truncated file");
    });

    for (const name of BAD_FILES) {
        it(`answers ${name} chosen with Open... over a graph, and the graph stays`, async () => {
            const { store, session } = await openFriends();
            await commands.chooseNextFiles([{ path: `${FIXTURES}/${name}` }]);
            await userEvent.keyboard("{Control>}o{/Control}");
            await assertAnsweredAndResponsive(store);
            assert.isAtLeast(session.data.statistics().nodeCount, 3, "the graph is still there");
        });

        it(`answers ${name} dropped on the Data page, and a good file dropped next is read`, async () => {
            const store = await emptyDataPage();
            await dropFile(
                screen.getByRole("region", { name: "Data page" }),
                `${server.config.root}/${FIXTURES}/${name}`,
            );
            await assertPageAnswered(store);
            if (store.get().page !== "data-page") {
                // Taken as something other than a table (a project), and answered there.
                await assertAnsweredAndResponsive(store, true);
                return;
            }
            await dropFile(screen.getByRole("region", { name: "Data page" }), SUPPLIERS_FILE);
            await screen.findByRole("grid", { name: "Rows of suppliers.csv" });
        });
    }

    it("answers a truncated file dropped on the graph, and the graph stays", async () => {
        const { store, session } = await openFriends();
        const canvas = document.querySelector("graphty-element:not([data-start-page])");
        assert.isNotNull(canvas);
        if (canvas === null) {
            return;
        }
        await dropFile(canvas, `${server.config.root}/${FIXTURES}/truncated.graphml`);
        await assertAnsweredAndResponsive(store);
        assert.isAtLeast(session.data.statistics().nodeCount, 3, "the graph is still there");
    });
});

describe("Paste from a menu", () => {
    for (const [kind, text] of HOSTILE) {
        it(`answers ${kind} pasted with the Sources "+" Paste, and the graph stays`, async () => {
            const { store, session } = await openFriends();
            act(() => {
                store.set({ place: "data" });
            });
            await navigator.clipboard.writeText(text);
            await userEvent.click(page.getByRole("button", { name: "Add source", exact: true }));
            await userEvent.click(page.getByRole("menuitem", { name: /^Paste/ }));
            await assertAnsweredAndResponsive(store);
            assert.isAtLeast(session.data.statistics().nodeCount, 3, "the graph is still there");
        });

        it(`answers ${kind} pasted with the Data page's Paste, and a good paste next is read`, async () => {
            const store = await emptyDataPage();
            await pasteOnDataPage(text);
            await assertPageAnswered(store);
            await pasteOnDataPage("source,target\na,b\nb,c\n");
            await waitFor(() => {
                assert.include(screen.getByTestId("model-strip").textContent, "3 nodes, 2 edges");
            });
        });
    }
});

describe("From a URL on the Data page", () => {
    for (const [kind, path] of [
        ["a web page", "/"],
        ["nothing", "/no-such-table.csv"],
    ] as const) {
        it(`answers an address that serves ${kind}, and a good address next is read`, async () => {
            const store = await emptyDataPage();
            await pasteOnDataPage("source,target\na,b\nb,c\n");
            await screen.findByTestId("model-strip");
            await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
            await userEvent.click(page.getByRole("menuitem", { name: "From a URL...", exact: true }));
            await userEvent.type(
                page.getByRole("textbox", { name: "Address", exact: true }),
                `${new URL(path, location.href).href}{Enter}`,
            );
            await waitFor(() => {
                assert.isTrue(
                    screen.queryByRole("alert") !== null ||
                        store.get().notice !== null ||
                        screen.queryAllByRole("grid").length > 1,
                    "the address was answered",
                );
            });
            const address = page.getByRole("textbox", { name: "Address", exact: true });
            if (address.query() === null) {
                await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
                await userEvent.click(page.getByRole("menuitem", { name: "From a URL...", exact: true }));
            }
            await userEvent.clear(page.getByRole("textbox", { name: "Address", exact: true }));
            await userEvent.type(
                page.getByRole("textbox", { name: "Address", exact: true }),
                `${new URL("/prototype-data/supply-chain/suppliers.csv", location.href).href}{Enter}`,
            );
            await screen.findByRole("grid", { name: "Rows of suppliers.csv" });
        });
    }
});
