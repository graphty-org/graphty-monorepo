/**
 * The reader's "import styles from files" preference on the REAL graphty-element: the Data page's
 * checkbox, Settings and the start screen's drop (the path Open takes) each load
 * a styled GEXF with or without the file's own style layers, as the preference says. Every color
 * and layer asserted is read through the element's public API.
 */
// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { act } from "react";
import { afterEach, assert, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import cysUrl from "../../../../graph-io/test/corpus/styles/cys/BasicDataVizDemo.cys?url";
import { withFeatures } from "../../test/features";
import { render, screen, waitFor, within } from "../../test/test-utils";
import { openGroup } from "../../workspace/data-page/__tests__/pageGroups";
import { openDataPage } from "../../workspace/data-page/request";
import { IMPORT_FILE_STYLES } from "../../workspace/settings/preferences";
import { createWorkspaceStore } from "../../workspace/state/store";
import { Workspace } from "../../workspace/Workspace";

// Styles from files are an experiment: these tests switch it on.
withFeatures(["file-styles"]);

/**
 * Twelve nodes in two groups, each group with its own viz color: red for x, blue for y. The first
 * node is an image, which graphty draws as Gephi's disc and notes, so the load has a difference to
 * tell the reader about; every other viz value here is drawn as the file says.
 */
const GEXF = `<?xml version="1.0" encoding="UTF-8"?>
<gexf xmlns="http://gexf.net/1.3" xmlns:viz="http://gexf.net/1.3/viz" version="1.3">
<graph defaultedgetype="undirected"><attributes class="node"><attribute id="0" title="group" type="string"/></attributes>
<nodes>
${Array.from({ length: 12 }, (_unused, i) => {
    const x = i % 3 !== 0;
    return `<node id="n${String(i)}"><attvalues><attvalue for="0" value="${x ? "x" : "y"}"/></attvalues><viz:color r="${x ? "255" : "0"}" g="0" b="${x ? "0" : "255"}"/>${i === 0 ? '<viz:shape value="image" uri="n0.png"/>' : ""}</node>`;
}).join("\n")}
</nodes><edges><edge source="n0" target="n1"/></edges></graph></gexf>`;

const CSV = "source,target\na,b\nb,c\n";

/** The Data page's checkbox. */
const CHECKBOX = "Import styles from the file";

/**
 * A fresh styled GEXF file.
 * @returns the file.
 */
function styledGexf(): File {
    return new File([GEXF], "groups.gexf", { type: "application/xml" });
}

/**
 * The layers that paint a node one of the file's own colors (red or blue): a layer a load added is
 * an ordinary layer, so it is known by what it paints, never by a mark of where it came from.
 * @param session - the element's session.
 * @returns their ids.
 */
function fileLayers(session: GraphSession): string[] {
    const painted = ["n0", "n1"].flatMap((node) =>
        session.styles
            .explain({ node })
            .contributions.filter((each) => {
                const value = each.values["node.color"] as { hex?: string } | string | undefined;
                const hex = (typeof value === "string" ? value : value?.hex)?.slice(0, 7).toLowerCase();
                return hex === "#ff0000" || hex === "#0000ff";
            })
            .map((each) => each.layerId),
    );
    return [...new Set(painted)];
}

/**
 * What a node is drawn with, as the element explains it.
 * @param session - the element's session.
 * @param id - the node.
 * @returns its color as `#rrggbb`, or undefined when no layer sets one.
 */
function colorOf(session: GraphSession, id: string): string | undefined {
    const value = (session.styles.explain({ node: id }).merged as Record<string, unknown>)["node.color"] as
        { hex?: string } | string | undefined;
    const hex = typeof value === "string" ? value : value?.hex;
    return hex?.slice(0, 7).toLowerCase();
}

/**
 * Waits for the page's element and its session.
 * @returns the session.
 */
async function elementSession(): Promise<GraphSession> {
    let session: GraphSession | undefined;
    await waitFor(() => {
        // The start screen draws a graph of its own; the project's element is the other one.
        session = document.querySelector<HTMLElementTagNameMap["graphty-element"]>(
            "graphty-element:not([data-start-page])",
        )?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    return session;
}

/**
 * Waits until the element has finished the import of the styled GEXF's twelve nodes and every
 * style write it queued has painted. Every case waits on this, with the preference on or off, so
 * an off case cannot pass by looking before the file's layers would have arrived. (The history is
 * no witness here: the workspace starts a newly opened graph with an empty undo list.)
 * @param session - the element's session.
 */
async function loadedTwelve(session: GraphSession): Promise<void> {
    await waitFor(() => {
        assert.equal(session.data.lastImport()?.counts.nodes, 12);
    });
    await session.styles.settled();
}

/**
 * From the empty app, opens the Data page as New from data... does and hands it a file.
 * @param file - the file the reader picks.
 * @returns the element's session.
 */
async function dataPageWith(file: File): Promise<GraphSession> {
    const store = createWorkspaceStore();
    render(<Workspace store={store} />);
    act(() => {
        openDataPage(store, { intent: "new" });
    });
    await screen.findByRole("heading", { name: "Open as a new graph" });
    const session = await elementSession();
    dropOn(screen.getByRole("region", { name: "Data page" }), file);
    await screen.findByTestId("model-strip", {});
    return session;
}

/**
 * Drops a file as the browser does, on a target. A synthetic DragEvent, the one exception to real
 * input here: a page cannot start a drag of a file from the operating system, and Playwright's
 * drag-and-drop moves page elements, never files.
 * @param target - where it is dropped.
 * @param file - the file.
 */
function dropOn(target: EventTarget, file: File): void {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    for (const type of ["dragover", "drop"]) {
        target.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
}

beforeEach(() => {
    localStorage.removeItem(IMPORT_FILE_STYLES.key);
});

afterEach(() => {
    localStorage.removeItem(IMPORT_FILE_STYLES.key);
});

describe("import styles from files, on the real element", () => {
    it("the Data page loads a styled GEXF's layers with the box checked, and shows them in the layer list", async () => {
        const session = await dataPageWith(styledGexf());
        await openGroup("Load options");
        const box = await screen.findByRole("checkbox", { name: CHECKBOX });
        assert.isTrue((box as HTMLInputElement).checked, "on by default");

        await userEvent.click(page.getByRole("button", { name: "Load", exact: true }));
        await loadedTwelve(session);
        await waitFor(() => {
            assert.isNotEmpty(fileLayers(session));
        });
        assert.equal(colorOf(session, "n1"), "#ff0000");
        assert.equal(colorOf(session, "n0"), "#0000ff");
        // Gephi's disc is drawn as the flat ellipse of the same name, so the load names no shape drawn as a nearest one.
        assert.isNull(screen.queryByText(/drawn as the nearest one graphty has \(node shape\)/));
    });

    it("the Data page loads none of the file's layers with the box unchecked, and keeps that choice", async () => {
        const session = await dataPageWith(styledGexf());
        await openGroup("Load options");
        await userEvent.click(page.getByRole("checkbox", { name: CHECKBOX, exact: true }));
        assert.equal(localStorage.getItem(IMPORT_FILE_STYLES.key), "off");

        await userEvent.click(page.getByRole("button", { name: "Load", exact: true }));
        await loadedTwelve(session);
        assert.deepEqual(fileLayers(session), []);
        assert.notEqual(colorOf(session, "n1"), "#ff0000");
    });

    it("offers no checkbox for a CSV file", async () => {
        await dataPageWith(new File([CSV], "ties.csv", { type: "text/csv" }));
        within(await openGroup("Load options")).getByRole("radiogroup", { name: "Direction" });
        assert.isNull(screen.queryByRole("checkbox", { name: CHECKBOX }));
    });

    it("keeps the Settings choice across a reload", async () => {
        const first = render(<Workspace store={createWorkspaceStore()} />);
        await userEvent.click(page.getByRole("button", { name: /settings/i }));
        const on = await screen.findByRole("switch", { name: /^Import styles from files/ });
        assert.isTrue((on as HTMLInputElement).checked);
        await userEvent.click(page.getByRole("switch", { name: /^Import styles from files/ }));
        first.unmount();

        render(<Workspace store={createWorkspaceStore()} />);
        await userEvent.click(page.getByRole("button", { name: /settings/i }));
        const off = await screen.findByRole("switch", { name: /^Import styles from files/ });
        assert.isFalse((off as HTMLInputElement).checked);
    });

    for (const preference of ["on", "off"] as const) {
        it(`a file dropped on the start screen (the Open path) honors the preference ${preference}`, async () => {
            localStorage.setItem(IMPORT_FILE_STYLES.key, preference);
            render(<Workspace store={createWorkspaceStore()} />);
            dropOn(globalThis, styledGexf());
            // A data file dropped on the start screen is drawn at once, with the preference's choice.
            const session = await elementSession();
            await loadedTwelve(session);
            if (preference === "on") {
                await waitFor(() => {
                    assert.equal(colorOf(session, "n1"), "#ff0000");
                });
                assert.isNotEmpty(fileLayers(session));
                await screen.findByText(/^File styles drawn with/, {});
            } else {
                assert.deepEqual(fileLayers(session), []);
                assert.isNull(screen.queryByText(/^File styles drawn/));
            }
        });
    }

    it("a Cytoscape session dropped on the start screen opens as Cytoscape drew it, with a short notice and the dock closed", async () => {
        const store = createWorkspaceStore();
        render(<Workspace store={store} />);
        const bytes = await (await fetch(cysUrl)).arrayBuffer();
        dropOn(globalThis, new File([bytes], "yeast-galactose.cys"));
        const session = await elementSession();
        await waitFor(() => {
            assert.equal(session.data.lastImport()?.counts.nodes, 249);
        });
        await session.styles.settled();
        // Laid out where the session stores its nodes, so they are as large beside the drawing as Cytoscape draws them.
        await waitFor(() => {
            assert.equal(session.layout.id, "fixed");
        });
        // One short line; Data sources lists the differences.
        const notice = await screen.findByText(/^File styles drawn with \d+ differences$/, {});
        assert.isAtMost(notice.textContent.length, 60);
        // The session's one pair of parallel edges is no reason to open the table.
        assert.isFalse(store.get().dockOpen);
    });
});
