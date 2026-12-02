/**
 * Tier 1 tasks T3, T4 and T5 on the REAL graphty-element, each from the empty app: the Data page
 * opens a graph file, joins a node table and an edge table with the match report, and refuses a
 * file it cannot read while the app stays usable. Every count asserted is one the element reports.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { act } from "react";
import { afterEach, assert, describe, it, vi } from "vitest";
import { commands, page, server, userEvent } from "vitest/browser";

import POSTER from "../../../../../design/ui/studio/tool/files/lesmis-poster.graphty.json?raw";
import { withoutFeatures } from "../../../test/features";
import { dropOnFileRow } from "../../../test/file-row";
import { HOSTILE } from "../../../test/hostile-input";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { PROTOTYPE_SAMPLES, sampleName, sampleUrl } from "../../start/samples";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { openDataPage } from "../request";
import { assertNoLoadSentences, chooseIn, modelCount, openGroup } from "./pageGroups";

// A second source opens the join screen only with sources and steps off: on, it is staged.
withoutFeatures(["source-steps"]);

declare module "vitest/browser" {
    interface BrowserCommands {
        /** Answers the next file picker with this file (graphty/vitest.config.ts). */
        chooseNextFile: (name: string, mimeType: string, text: string) => Promise<void>;
    }
}

const GML = `graph [
  directed 0
  node [ id 0 label "Myriel" ]
  node [ id 1 label "Napoleon" ]
  node [ id 2 label "Valjean" ]
  edge [ source 1 target 0 value 1 ]
  edge [ source 2 target 0 value 5 ]
]`;
/** A table on disk, dropped in as a reader's file. */
const SUPPLIERS_FILE = `${server.config.root}/public/prototype-data/supply-chain/suppliers.csv`;
const PEOPLE = "id,name,team\na,Ann,red\nb,Bo,blue\nc,Cy,red\n";
/** One edge names `z`, which the node file does not hold. */
const TIES = "source,target,weight\na,b,2\nb,c,5\nc,z,1\n";
/** Three edges name `y` or `z`, neither of which the node file holds. */
const TIES_SEVERAL_UNMATCHED = "source,target,weight\na,b,2\nc,z,1\nz,a,4\nb,y,3\n";
/** Twelve people, two of them with names longer than the grid's default column. */
const STAFF = [
    "id,name,team",
    ...Array.from(
        { length: 12 },
        (_, i) => `p${String(i + 1)},${i === 3 ? "Dmitri Volkov-Lindqvist" : `Person ${String(i + 1)}`},Programs`,
    ),
].join("\n");
/** Trips between stations, under linking columns the element does not recognize. */
const TRIPS = "from_station,to_station,trips\nx,y,10\ny,z,3\nz,x,7\n";

/**
 * From the empty app, opens the Data page as New from data... does, and waits for the element.
 * @returns the store and the element's session.
 */
async function openFromEmptyApp(): Promise<{ store: WorkspaceStore; session: GraphSession }> {
    const store = createWorkspaceStore();
    render(<Workspace store={store} />);
    act(() => {
        openDataPage(store, { intent: "new" });
    });
    await screen.findByRole("heading", { name: "Open as a new graph" });
    let session: GraphSession | undefined;
    await waitFor(() => {
        session = document.querySelector("graphty-element")?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    return { store, session };
}

/**
 * Waits for the element's session on the page.
 * @returns the session.
 */
async function elementSession(): Promise<GraphSession> {
    let session: GraphSession | undefined;
    await waitFor(() => {
        session = document.querySelector("graphty-element")?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    return session;
}

/**
 * Picks an option from a select, by its label and the option's words.
 * @param label - the select's label.
 * @param option - the option's words.
 */
async function pick(label: string, option: string): Promise<void> {
    await userEvent.click(page.getByRole("combobox", { name: label, exact: true }));
    await userEvent.click(page.getByRole("option", { name: option, exact: true }));
}

/**
 * Drops files on the Data page as the browser does. A synthetic DragEvent, the one exception to
 * real input here: a page cannot start a drag of a file from the operating system, and
 * Playwright's drag-and-drop moves page elements, never files.
 * @param files - the files.
 */
async function chooseFiles(...files: File[]): Promise<void> {
    const page = await screen.findByRole("region", { name: "Data page" });
    const dataTransfer = new DataTransfer();
    for (const file of files) {
        dataTransfer.items.add(file);
    }
    for (const type of ["dragenter", "dragover", "drop"]) {
        page.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
}

/**
 * What the Weight pick list reads.
 * @returns the chosen column (or None), or null when the table has no pick list.
 */
function weightValue(): string | null {
    return screen.queryByRole<HTMLInputElement>("combobox", { name: "Weight" })?.value ?? null;
}

/**
 * The Load button.
 * @returns the button.
 */
function loadButton(): HTMLElement {
    return screen.getByRole("button", { name: "Load" });
}

/**
 * Asserts that elements come in this document order.
 * @param elements - the elements, in the expected order.
 */
function assertInOrder(...elements: HTMLElement[]): void {
    for (let i = 1; i < elements.length; i++) {
        assert.isTrue(
            Boolean(elements[i - 1].compareDocumentPosition(elements[i]) & Node.DOCUMENT_POSITION_FOLLOWING),
            `"${elements[i - 1].textContent}" comes before "${elements[i].textContent}"`,
        );
    }
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("the Data page on the real element", () => {
    it("T3: opens a graph file with every check green and focus on Load, and Enter loads it", async () => {
        const { store, session } = await openFromEmptyApp();
        await chooseFiles(new File([GML], "les-miserables.gml"));

        const strip = await screen.findByTestId("model-strip", {});
        assert.equal(strip.textContent, "les-miserables: 3 nodes, 2 edges");
        assert.deepEqual([modelCount("Nodes"), modelCount("Edges")], ["3", "2"]);
        assertNoLoadSentences();
        const tables = screen.getByRole("region", { name: "Tables" });
        assert.lengthOf(
            within(tables).getAllByLabelText("Ready"),
            3,
            "the file and its node and edge tables are ready",
        );
        assert.isNotNull(within(tables).getByText("les-miserables.gml"), "a graph file is one row named after it");
        assert.isNotNull(screen.getAllByText("Set by the file")[0]);
        // Roles the file sets are words, not disabled boxes a reader takes for menus.
        assert.isNotEmpty(screen.getAllByTestId("fixed-role"));
        assert.isEmpty(screen.queryAllByRole("combobox", { name: /^Role of / }));
        await waitFor(() => {
            assert.equal(document.activeElement, loadButton());
        });
        assert.isNull(loadButton().getAttribute("aria-disabled"));

        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.equal(session.data.lastImport()?.counts.nodes, 3);
        });
        assert.equal(session.data.lastImport()?.counts.edges, 2);
        // The import is recorded before page.load() resolves, and the page turns to the panels
        // only after Load's handler resumes from that await: wait for the turn, not the import.
        await waitFor(() => {
            assert.equal(store.get().page, "panels");
        });
        assert.equal(store.get().place, "graph");
        assert.equal(store.get().project?.name, "les-miserables");
    });

    it("puts Load in a region named by what the load makes, so reading around Load says the counts", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([GML], "les-miserables.gml"));
        await screen.findByTestId("model-strip", {});
        const region = screen.getByRole("region", { name: "les-miserables: 3 nodes, 2 edges" });
        assert.isTrue(region.contains(loadButton()), "Load sits in the region the counts name");
    });

    it("T4: loads a node CSV and an edge CSV as one network with the match report", async () => {
        const { session } = await openFromEmptyApp();
        await chooseFiles(new File([PEOPLE], "people.csv"), new File([TIES], "ties.csv"));

        const strip = await screen.findByTestId("model-strip", {});
        // Leave out is the default: the edge to z is dropped.
        assert.equal(strip.textContent, "people and ties: 3 nodes, 2 edges");
        assertNoLoadSentences();
        const report = screen.getByRole("region", { name: "Match report" });
        assert.equal(within(report).getByRole("group", { name: "Unmatched rows" }).textContent, "Unmatched rows1");
        assert.equal(within(report).getByRole("group", { name: "Missing nodes" }).textContent, "Missing nodes1");

        await userEvent.click(
            page.elementLocator(within(report).getByRole("group", { name: "Unmatched rows" })).getByRole("button"),
        );
        const caption = await screen.findByText("1 unmatched row");
        assert.equal(getComputedStyle(caption).fontSize, "11px", "the unmatched caption at the body size");
        assertNoLoadSentences();
        const grid = screen.getByRole("grid", { name: "Rows of ties.csv" });
        // The target end names no node, so its cell is marked; the source end, c, is not.
        const marked = [...grid.querySelectorAll(".dp-missing-end")].map((cell) => cell.textContent);
        assert.deepEqual(marked, ["z (no node row)"]);
        assert.isNotNull(within(grid).getByText("c"));

        await userEvent.click(page.elementLocator(report).getByText("Add", { exact: true }));
        await waitFor(() => {
            assert.equal(screen.getByTestId("model-strip").textContent, "people and ties: 4 nodes, 3 edges");
        });

        await userEvent.click(loadButton());
        await waitFor(() => {
            assert.equal(session.data.lastImport()?.counts.edges, 3);
        });
        assert.equal(session.data.lastImport()?.counts.nodes, 4);
        assert.deepEqual(session.data.lastImport()?.unmatched, { rows: 1, values: 1 });
        assert.equal(session.data.node("a")?.name, "Ann");
        assert.isFalse(session.canUndo, "a new graph starts its history: its load is not a change to undo");
    });

    it("a table with a row the load leaves out wears a warning with the count, and only the way back shows", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([PEOPLE], "people.csv"), new File([TIES], "ties.csv"));
        await screen.findByTestId("model-strip", {});
        const tables = screen.getByRole("region", { name: "Tables" });
        const report = screen.getByRole("region", { name: "Match report" });

        // The edge table is not "Ready": one of its rows will be left out, and the row says so.
        assert.lengthOf(within(tables).getAllByLabelText("Ready"), 1, "only the node table is green");
        assert.isNotNull(within(tables).getByRole("img", { name: "1 row left out" }));
        assert.isNotNull(within(tables).getByText("3 rows, 1 left out"));
        // The rows read are stat rows, each a way to its table's rows.
        assert.equal(within(report).getByRole("group", { name: "Edge rows" }).textContent, "Edge rows3");
        within(within(report).getByRole("group", { name: "Node rows" })).getByRole("button");

        // While the unmatched row shows, only Show all rows is offered, and Add | Leave out stays put.
        // Measured against the report, since a real click scrolls the page to its target.
        const choice = (): number =>
            within(report).getByRole("radiogroup", { name: "Unmatched ends" }).getBoundingClientRect().left -
            report.getBoundingClientRect().left;
        const before = choice();
        await userEvent.click(
            page.elementLocator(within(report).getByRole("group", { name: "Unmatched rows" })).getByRole("button"),
        );
        await screen.findByText("1 unmatched row");
        assert.isNull(within(within(report).getByRole("group", { name: "Unmatched rows" })).queryByRole("button"));
        assert.equal(choice(), before, "Add | Leave out does not move when the link goes");
        await userEvent.click(page.getByRole("button", { name: "Show all rows", exact: true }));
        await waitFor(() => {
            within(within(report).getByRole("group", { name: "Unmatched rows" })).getByRole("button");
        });

        // Added, nothing is left out: the check is green again.
        await userEvent.click(page.elementLocator(report).getByText("Add", { exact: true }));
        await waitFor(() => {
            assert.lengthOf(within(tables).getAllByLabelText("Ready"), 2);
        });
    });

    it("Add and Leave out read at the body size and each says what it does on hover", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([PEOPLE], "people.csv"), new File([TIES], "ties.csv"));
        await screen.findByTestId("model-strip", {});
        const report = screen.getByRole("region", { name: "Match report" });

        for (const [option, hint] of [
            ["Add", "Make a node for each missing name"],
            ["Leave out", "Skip the rows whose end names no node"],
        ]) {
            const words = within(report).getByText(option);
            assert.equal(getComputedStyle(words).fontSize, "11px", `${option} at the body size`);
            await userEvent.hover(page.elementLocator(report).getByText(option, { exact: true }));
            // The theme opens a tooltip after a one-second rest.
            const tip = await screen.findByText(hint, {});
            assert.isNotNull(tip.closest('[role="tooltip"]'));
            await userEvent.unhover(page.elementLocator(report).getByText(option, { exact: true }));
            await waitFor(() => {
                assert.isNull(screen.queryByText(hint));
            });
        }
    });

    it("the match report's verb agrees with several unmatched edge rows", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([PEOPLE], "people.csv"), new File([TIES_SEVERAL_UNMATCHED], "ties.csv"));

        await screen.findByTestId("model-strip", {});
        const report = screen.getByRole("region", { name: "Match report" });
        assert.equal(within(report).getByRole("group", { name: "Unmatched rows" }).textContent, "Unmatched rows3");
        assert.equal(within(report).getByRole("group", { name: "Missing nodes" }).textContent, "Missing nodes2");
        assertNoLoadSentences();
    });

    it("File settings keeps its place when the table pane grows a scrollbar", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([PEOPLE], "people.csv"));
        await screen.findByTestId("model-strip", {});

        // The pane keeps the scrollbar's room whether or not the preview overflows. Checked as
        // the style: the test browser runs headless, which hides scrollbars, so a position
        // measured there never moves.
        const pane = screen.getByRole("region", { name: "Table" });
        assert.equal(getComputedStyle(pane).scrollbarGutter, "stable");
    });

    it("T5: refuses an empty file with one problem block, and the app stays usable", async () => {
        const { session } = await openFromEmptyApp();
        await chooseFiles(new File([""], "empty.csv"));

        const alert = await screen.findByRole("alert", {});
        assert.include(alert.textContent, "empty.csv holds no nodes or edges.");
        assert.equal(loadButton().getAttribute("aria-disabled"), "true");
        // force: a reader can still press a disabled control, and it must do nothing
        await userEvent.click(loadButton(), { force: true });
        assert.isNull(session.data.lastImport(), "a disabled Load loads nothing");
        assert.isNotNull(within(alert).getByRole("button", { name: "Choose another file..." }));

        await chooseFiles(new File([GML], "les-miserables.gml"));
        await screen.findByText("les-miserables: 3 nodes, 2 edges", {});
        assert.isNull(screen.queryByRole("alert"));
        await userEvent.click(loadButton());
        await waitFor(() => {
            assert.equal(session.data.lastImport()?.counts.nodes, 3);
        });
    });

    it("reads an address typed on the empty page when the reader tabs away, with a bar under the field", async () => {
        const url = "https://data.example.com/slow/les-miserables.gml";
        let finish: (() => void) | undefined;
        const original = globalThis.fetch.bind(globalThis);
        vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
            if ((input instanceof Request ? input.url : String(input)) !== url) {
                return original(input, init);
            }
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    finish = () => {
                        controller.enqueue(new TextEncoder().encode(GML));
                        controller.close();
                    };
                },
            });
            return Promise.resolve(new Response(stream, { status: 200 }));
        });
        await openFromEmptyApp();
        const field = screen.getByRole("textbox", { name: "URL" });
        await userEvent.type(page.getByRole("textbox", { name: "URL", exact: true }), url);
        await userEvent.tab();

        const bar = await screen.findByRole("progressbar");
        const gap = bar.getBoundingClientRect().top - field.getBoundingClientRect().bottom;
        assert.isTrue(gap >= 0 && gap <= 6, `the bar sits directly under the address (gap ${gap}px)`);
        assert.isNotNull(screen.getByText(`Reading ${url}`));
        await waitFor(() => {
            assert.isDefined(finish);
        });
        finish?.();
        await screen.findByText(/: 3 nodes, 2 edges$/);
        assert.isNull(screen.queryByRole("progressbar"), "gone once read");
    });

    it("reads an address from the Tables list's From a URL when the reader tabs away, open with its bar until read", async () => {
        const url = "https://data.example.com/slow/second.gml";
        let finish: (() => void) | undefined;
        const original = globalThis.fetch.bind(globalThis);
        vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
            if ((input instanceof Request ? input.url : String(input)) !== url) {
                return original(input, init);
            }
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    finish = () => {
                        controller.enqueue(new TextEncoder().encode(GML));
                        controller.close();
                    };
                },
            });
            return Promise.resolve(new Response(stream, { status: 200 }));
        });
        await openFromEmptyApp();
        await chooseFiles(new File([GML], "les-miserables.gml"));
        await screen.findByText("les-miserables: 3 nodes, 2 edges", {});
        await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "From a URL...", exact: true }));
        const close = await screen.findByRole("button", { name: "Close From a URL" });
        const panel = close.closest<HTMLElement>("[role=dialog], section, div[data-popout]") ?? document.body;
        const field = within(panel).getByRole("textbox");
        await userEvent.type(page.elementLocator(panel).getByRole("textbox"), url);
        await userEvent.tab();

        const bar = await within(panel).findByRole("progressbar");
        const gap = bar.getBoundingClientRect().top - field.getBoundingClientRect().bottom;
        assert.isTrue(gap >= 0 && gap <= 6, `the bar sits directly under the address (gap ${gap}px)`);
        assert.isNotNull(screen.getByRole("button", { name: "Close From a URL" }), "kept open while it reads");
        await waitFor(() => {
            assert.isDefined(finish);
        });
        finish?.();
        await waitFor(() => {
            assert.isNull(screen.queryByRole("button", { name: "Close From a URL" }), "closed once read");
        });
    });

    it("opens a saved project chosen on the page as a project, not as data with no rows", async () => {
        const { store } = await openFromEmptyApp();
        await chooseFiles(new File([POSTER], "lesmis-poster.graphty.json"));

        await waitFor(() => {
            assert.strictEqual(store.get().page, "panels");
            assert.match(store.get().notice?.message ?? "", /^Opened /);
        });
        // The notice is written once the project has opened, so its graph is all in.
        assert.strictEqual(document.querySelector("graphty-element")?.session.data.statistics().nodeCount, 77);
        assert.isNull(screen.queryByText(/holds no nodes or edges/));
    });

    it("T5: refuses a file that does not parse, naming the format it was read as", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File(["graph ["], "ring.gml"));

        const alert = await screen.findByRole("alert", {});
        assert.include(alert.textContent, "ring.gml could not be read as GML.");
        assert.equal(loadButton().getAttribute("aria-disabled"), "true");
    });

    for (const [kind, text] of HOSTILE) {
        it(`answers ${kind} dropped on the page, and a good file dropped next is read`, async () => {
            await openFromEmptyApp();
            await chooseFiles(new File([text], "broken.csv"));
            // A refusal, or a table read from it: either way the page answers.
            await waitFor(() => {
                assert.isTrue(
                    screen.queryByRole("alert") !== null || screen.queryByTestId("model-strip") !== null,
                    "the drop was answered",
                );
            });
            // The page still takes a file: the good one shows up on it, replacing or beside the first.
            await chooseFiles(new File([GML], "les-miserables.gml"));
            const region = screen.getByRole("region", { name: "Data page" });
            await waitFor(() => {
                assert.include(region.textContent, "les-miserables");
            });
        });
    }

    it("names the columns when no column links the edges, and loads once the reader sets From, To and Weight", async () => {
        const { session } = await openFromEmptyApp();
        await chooseFiles(new File([TRIPS], "trips.csv"));

        const alert = await screen.findByRole("alert", {});
        assert.include(alert.textContent, "The file has: from_station, to_station, trips.");
        assert.equal(loadButton().getAttribute("aria-disabled"), "true");

        await pick("Role of from_station", "From");
        await pick("Role of to_station", "To");
        await waitFor(() => {
            assert.equal(screen.getByTestId("model-strip").textContent, "trips: 3 nodes, 3 edges");
        });
        assert.isNull(screen.queryByRole("alert"));
        assert.isNull(loadButton().getAttribute("aria-disabled"));
        assert.notEqual(document.activeElement, loadButton(), "an edit back to ready leaves focus where it is");
        // The weight is a pick list, never a sentence; no number column is the weight yet.
        const weight = screen.getByRole<HTMLInputElement>("combobox", { name: "Weight" });
        assert.equal(weight.value, "None");
        assertNoLoadSentences();

        // The pick list sits below the roles, so choosing Weight moves no role box.
        const roles = screen.getByRole("group", { name: "Column roles" });
        const before = roles.getBoundingClientRect().top;
        await pick("Weight", "trips");
        await waitFor(() => {
            assert.equal(screen.getByRole<HTMLInputElement>("combobox", { name: "Role of trips" }).value, "Weight");
        });
        assert.equal(roles.getBoundingClientRect().top, before, "the roles stay where they were");
        assert.isAtLeast(weight.getBoundingClientRect().top, roles.getBoundingClientRect().bottom);
        // None takes it back, and the role list follows; a role pick sets the pick list too.
        await pick("Weight", "None");
        await waitFor(() => {
            assert.equal(screen.getByRole<HTMLInputElement>("combobox", { name: "Role of trips" }).value, "Attribute");
        });
        await pick("Role of trips", "Weight");
        await waitFor(() => {
            assert.equal(weight.value, "trips");
        });
        assert.deepEqual([modelCount("Nodes"), modelCount("Edges")], ["3", "3"]);
        await chooseIn("Load options", "Direction", "Directed");
        await userEvent.click(loadButton());
        await waitFor(() => {
            assert.equal(session.data.lastImport()?.counts.edges, 3);
        });
        assert.equal(session.data.lastImport()?.weights.attribute, "trips");
        assert.isTrue(session.config.data.directed);
    });

    it("reads the file again when File settings change", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File(["source;target\na;b\nb;c\n"], "ties.csv"));
        await waitFor(() => {
            assert.equal(screen.getByTestId("model-strip").textContent, "ties: 3 nodes, 2 edges");
        });

        await chooseIn("File settings", "Separator", "Tab");
        // Read again with tabs, the file is one column.
        await screen.findByRole("combobox", { name: "Role of source;target" });
    });

    it("Edit source... reopens the one source on its own roles, and its Load replaces the source rather than adding a copy", async () => {
        await page.viewport(1366, 768);
        const { store, session } = await openFromEmptyApp();
        await chooseFiles(new File([TIES], "ties.csv"));
        const report = await screen.findByRole("region", { name: "Match report" });
        // An edge list has no node rows, and the report does not count them.
        assert.equal(within(report).getByRole("group", { name: "Edge rows" }).textContent, "Edge rows3");
        assert.isNull(within(report).queryByRole("group", { name: "Node rows" }));
        await pick("Role of weight", "Attribute");
        await userEvent.click(loadButton());
        await waitFor(() => {
            assert.equal(store.get().page, "panels");
        });
        assert.equal(session.data.statistics().edgeCount, 3);

        act(() => {
            store.set({ place: "data" });
        });
        // The source's row opens it in the inspector, whose "..." holds Edit source....
        const row = await screen.findByRole("listitem", { name: "ties.csv" });
        await userEvent.click(page.elementLocator(row).getByRole("button").nth(0));
        await userEvent.click(page.getByRole("button", { name: "Source actions", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Edit source...", exact: true }));
        await screen.findByRole("heading", { name: "Replace: ties.csv" });
        await waitFor(() => {
            assert.equal(
                screen.getByRole<HTMLInputElement>("combobox", { name: "Role of weight" }).value,
                "Attribute",
                "the role the reader chose comes back",
            );
        });
        // A replace says so on its button, as its title does.
        await userEvent.click(page.getByRole("button", { name: "Replace", exact: true }));
        await waitFor(() => {
            assert.equal(store.get().page, "panels");
        });
        assert.equal(session.data.statistics().edgeCount, 3, "the source is replaced, not loaded twice");
        assert.lengthOf(session.data.sources(), 1);
    });

    it("Edit source... reopens a load made outside the page on the files and roles graphty-element kept, and replaces only that load", async () => {
        await page.viewport(1366, 768);
        const store = createWorkspaceStore({ project: { name: "team", id: 1 }, place: "data" });
        render(<Workspace store={store} />);
        let found: GraphSession | undefined;
        await waitFor(() => {
            found = document.querySelector("graphty-element")?.session;
            assert.isDefined(found);
        });
        if (found === undefined) {
            throw new Error("the element never came up");
        }
        const session = found;
        // Two loads the app never saw: people, then ties read with its weight as an attribute.
        await act(async () => {
            await session.data.import({ config: { file: new File([PEOPLE], "people.csv") } });
            await session.data.import(
                { config: { file: new File([TIES], "ties.csv") } },
                { mode: "merge", mapping: { weight: null } },
            );
        });
        assert.lengthOf(session.data.sources(), 2);

        const row = await screen.findByRole("listitem", { name: "ties.csv" });
        await userEvent.click(page.elementLocator(row).getByRole("button").nth(0));
        await userEvent.click(page.getByRole("button", { name: "Source actions", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Edit source...", exact: true }));
        await screen.findByRole("heading", { name: "Replace: ties.csv" });
        await waitFor(() => {
            assert.equal(
                screen.getByRole<HTMLInputElement>("combobox", { name: "Role of weight" }).value,
                "Attribute",
                "the role the load was read with comes back",
            );
        });
        await userEvent.click(page.getByRole("button", { name: "Replace", exact: true }));
        await waitFor(() => {
            assert.equal(store.get().page, "panels");
        });
        assert.deepEqual(
            session.data.sources().map((each) => each.name),
            ["people.csv", "ties.csv"],
            "only ties.csv is replaced; people.csv stays",
        );
        assert.equal(session.data.statistics().edgeCount, 3, "the load is replaced, not loaded twice");
    });

    it("Sources says a load left a row out; the source's inspector counts it and lists the row", async () => {
        await page.viewport(1366, 768);
        const { store } = await openFromEmptyApp();
        await chooseFiles(new File([PEOPLE], "people.csv"), new File([TIES], "passes.csv"));
        await screen.findByTestId("model-strip", {});
        // Every sentence the status line is given from Load on.
        const said: string[] = [];
        const stop = store.subscribe(() => {
            const { announcement } = store.get();
            if (announcement !== "" && announcement !== said.at(-1)) {
                said.push(announcement);
            }
        });
        // Leave out is the default: the row naming z is left out.
        await userEvent.click(loadButton());
        await waitFor(() => {
            assert.equal(store.get().page, "panels");
        });
        stop();
        // The line is said once, under the header's name, with the row the load left out; its
        // region is in the page already, outside what the Data page hid, so it is spoken.
        const words = "people and passes: 3 nodes, 2 edges, 1 row left out";
        assert.deepEqual(said, [words]);
        const region = screen.getAllByRole("status").find((status) => status.textContent === words);
        assert.isDefined(region);
        assert.isNull(region?.closest("[hidden]"));

        assert.equal(store.get().project?.name, "people and passes", "named after both files");

        // The Data place's Sources row (the data prototype's rows replace tier 3's tree): a press
        // opens the load in the inspector, with what it added and what it left out.
        act(() => {
            store.set({ place: "data" });
        });
        const sourceRow = await screen.findByRole("listitem", { name: /people/ });
        await userEvent.click(page.elementLocator(sourceRow).getByRole("button").nth(0));
        const inspector = screen.getByRole("complementary", { name: "Inspector" });
        // What it left out is stat rows, never a sentence: the name no node row held, then the row
        // itself, kept by the element with the load (no file to reopen), one value per row.
        await within(inspector).findByText("Left out");
        assertNoLoadSentences(inspector);
        const leftOut = await within(inspector).findByRole("group", { name: "Missing nodes" });
        assert.equal(leftOut.textContent, "Missing nodesz");
        const row = within(inspector).getByText("Left out line 4");
        assert.deepEqual(
            ["source", "target", "weight"].map((name) => within(inspector).getByRole("group", { name }).textContent),
            ["sourcec", "targetz", "weight1"],
        );
        // Its counts first, then what it left out.
        assertInOrder(within(inspector).getByText("Statistics"), within(inspector).getByText("Left out"), row);

        // The Graph place shows no source: switching to it closes the source's inspector.
        await userEvent.click(page.getByRole("button", { name: "Graph", exact: true }));
        assert.isNull(store.get().inspected);
    });

    it("Sources says nothing was left out when a load kept every row", async () => {
        const { store } = await openFromEmptyApp();
        await chooseFiles(new File([PEOPLE], "people.csv"), new File([TIES], "passes.csv"));
        const report = await screen.findByRole("region", { name: "Match report" });
        await userEvent.click(page.elementLocator(report).getByText("Add", {}));
        await userEvent.click(loadButton());
        await waitFor(() => {
            assert.equal(store.get().page, "panels");
        });

        act(() => {
            store.set({ place: "data" });
        });
        const row = await screen.findByRole("listitem", { name: /people/ });
        assert.notInclude(row.textContent, "left out");
        await userEvent.click(page.elementLocator(row).getByRole("button").nth(0));
        const inspector = screen.getByRole("complementary", { name: "Inspector" });
        await within(inspector).findByText("Statistics");
        assert.notInclude(inspector.textContent, "left out");
    });

    it("an edge table added to a graph lists the unmatched rows its report counts", async () => {
        const store = createWorkspaceStore({ project: { name: "Ring", id: 7 } });
        render(<Workspace store={store} />);
        const session = await elementSession();
        await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
        act(() => {
            openDataPage(store, { intent: "add" });
        });
        await screen.findByRole("heading", { name: "Add to Ring" });
        await chooseFiles(new File([TIES], "ties.csv"));

        const report = await screen.findByRole("region", { name: "Match report" });
        await userEvent.click(
            page.elementLocator(within(report).getByRole("group", { name: "Unmatched rows" })).getByRole("button"),
        );
        await screen.findByText("1 unmatched row");
        const grid = screen.getByRole("grid", { name: "Rows of ties.csv" });
        assert.deepEqual(
            [...grid.querySelectorAll(".dp-missing-end")].map((cell) => cell.textContent),
            ["z (no node row)"],
        );
    });

    it("reads a new-graph door inside a project as Add to the project", async () => {
        const store = createWorkspaceStore({ project: { name: "Ring", id: 7 } });
        render(<Workspace store={store} />);
        act(() => {
            openDataPage(store, { intent: "new" });
        });
        await screen.findByRole("heading", { name: "Add to Ring" });
        await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
        assert.equal(store.get().project?.name, "Ring", "Cancel keeps the reader's project");
    });

    it("Cancel and Esc return to where the reader came from", async () => {
        const { store } = await openFromEmptyApp();
        await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
        assert.isNull(store.get().project, "a new graph's Cancel returns to the start screen");

        act(() => {
            store.set({ project: { name: "Ring", id: 7 }, page: "panels" });
            openDataPage(store, { intent: "add" });
        });
        const heading = page.getByRole("heading", { name: "Add to Ring", exact: true });
        await userEvent.click(heading);
        await userEvent.keyboard("{Escape}");
        assert.equal(store.get().page, "panels");
        assert.equal(store.get().project?.name, "Ring");
    });

    it("Esc keeps a chosen file on the page: Cancel is the way out", async () => {
        const { store } = await openFromEmptyApp();
        await chooseFiles(new File(["from,to,km\na,b,3\nb,c,6\n"], "trails.csv"));
        await screen.findByRole("region", { name: "Match report" });
        await userEvent.click(page.getByRole("heading", { name: "Open as a new graph", exact: true }));
        await userEvent.keyboard("{Escape}");
        assert.equal(store.get().page, "data-page");
        assert.isNotNull(store.get().project, "the new graph is not dropped");
        assert.isNotNull(screen.getByRole("heading", { name: "Open as a new graph" }));
        await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
        assert.isNull(store.get().project);
    });

    it("says what a CSV's weight means under Higher means, and the graph inspector reads it back", async () => {
        const { session } = await openFromEmptyApp();
        await chooseFiles(new File(["from,to,emails\np01,p02,14\np02,p03,9\n"], "messages.csv"));
        await waitFor(() => {
            assert.equal(weightValue(), "None");
        });
        await pick("Role of emails", "Weight");

        const higher = within(await openGroup("Load options")).getByRole("radiogroup", { name: "Higher means" });
        // Unset until the reader chooses, and drawn so: "Not set" is the checked choice.
        const checked = (): string[] =>
            within(higher)
                .getAllByRole<HTMLInputElement>("radio")
                .filter((radio) => radio.checked)
                .map((radio) => radio.labels?.[0]?.textContent ?? "");
        assert.deepEqual(checked(), ["Not set"]);
        await userEvent.click(page.elementLocator(higher).getByText("Closer", { exact: true }));
        await waitFor(() => {
            assert.equal(weightValue(), "emails (closer)");
        });
        assert.deepEqual(checked(), ["Closer"]);
        // And back: Not set leaves the weight with no meaning again.
        await userEvent.click(page.elementLocator(higher).getByText("Not set", { exact: true }));
        assert.deepEqual(checked(), ["Not set"]);
        await userEvent.click(page.elementLocator(higher).getByText("Closer", { exact: true }));
        await userEvent.click(page.getByRole("button", { name: "Close Load options", exact: true }));

        await userEvent.click(loadButton());
        await waitFor(() => {
            assert.deepEqual(session.data.loadedWeight(), { attribute: "emails", meaning: "strength" });
        });
        await screen.findByText("Loaded weight", {});
        assert.isNotNull(screen.getByText("emails (closer)"));
    });

    it("puts the pane's '...' on the line of its Nodes | Edges strip, and Load in place when a weight appears", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File(["from,to,minutes\nA,B,4\nB,C,6\n"], "bus-stops.csv"));
        await waitFor(() => {
            assert.equal(weightValue(), "None");
        });

        const more = screen.getByRole("button", { name: "More" }).getBoundingClientRect();
        const strip = screen.getByRole("tablist", { name: "Each row is" }).getBoundingClientRect();
        assert.isAbove(more.left, strip.right, "'...' sits right of the strip");
        assert.isAtLeast(more.top + more.height / 2, strip.top, "on the strip's line");
        assert.isAtMost(more.top + more.height / 2, strip.bottom, "on the strip's line");

        const footer = (): number => loadButton().getBoundingClientRect().top;
        const before = footer();
        await pick("Role of minutes", "Weight");
        await waitFor(() => {
            assert.match(weightValue() ?? "", /^minutes/);
        });
        assert.equal(footer(), before, "Load stays where the reader aimed");
        within(await openGroup("Load options")).getByRole("radiogroup", { name: "Higher means" });
    });

    it("words the summary line, and its direction follows the Direction choice", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([PEOPLE], "people.csv"), new File([TIES], "ties.csv"));
        const strip = await screen.findByTestId("model-strip", {});
        assert.equal(strip.textContent, "people and ties: 3 nodes, 2 edges");
        await chooseIn("Load options", "Direction", "Undirected");
        await waitFor(() => {
            assert.equal(strip.textContent, "people and ties: 3 nodes, 2 edges; each edge goes both ways");
        });
        await chooseIn("Load options", "Direction", "Directed");
        await waitFor(() => {
            assert.equal(strip.textContent, "people and ties: 3 nodes, 2 edges; each edge goes one way");
        });
        assert.notInclude(document.body.textContent, "->", "no code notation on the page");
    });

    it("shows the table the reader just added, not the first one", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([PEOPLE], "people.csv"));
        await screen.findByRole("grid", { name: "Rows of people.csv" });
        // A drop on the page joins the table on it, as Tables "+" File... does.
        await chooseFiles(new File([TIES], "ties.csv"));
        await screen.findByRole("grid", { name: "Rows of ties.csv" });
        assert.include(screen.getByRole("button", { current: true }).textContent, "Edges: ties.csv");
    });

    it("draws every sample row and each name whole when the page has room", async () => {
        await page.viewport(1440, 900);
        await openFromEmptyApp();
        await chooseFiles(new File([STAFF], "staff.csv"));
        const grid = await screen.findByRole("grid", { name: "Rows of staff.csv" });
        // The count drawn above the table, not the status line that says it out loud.
        await screen.findByText("All 12 rows", { selector: "p" });
        await waitFor(() => {
            // The header and all 12 rows, with no scroll inside the table.
            assert.lengthOf(within(grid).getAllByRole("row"), 13);
        });
        const box = screen.getByTestId("data-table-viewport");
        assert.isAtMost(box.scrollHeight, box.clientHeight, "no scroll inside the table");
        const name = within(grid).getByText("Dmitri Volkov-Lindqvist");
        assert.isAtMost(name.scrollWidth, name.clientWidth, "the longest name is not cut");
    });

    it("names each role box after its column, says what a weight's meaning is in a sentence, and shows it in the summary", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File(["from,to,km\na,b,3\nb,c,6\n"], "trails.csv"));
        await waitFor(() => {
            assert.equal(weightValue(), "None");
        });
        // The column's name above its role box opens that box's list.
        await userEvent.click(page.getByCss("label").filter({ hasText: /^km$/ }));
        await screen.findByRole("option", { name: "Weight" });
        await userEvent.keyboard("{Escape}");
        await pick("Role of km", "Weight");
        await chooseIn("Load options", "Higher means", "Farther");
        await waitFor(() => {
            assert.equal(weightValue(), "km (farther)");
        });
        await userEvent.click(page.getByRole("button", { name: "Close Load options", exact: true }));

        // The reset beside a chosen role says what it does on hover, in compact-mantine's tooltip.
        await userEvent.hover(page.getByRole("button", { name: "Reset km to default", exact: true }));
        const tip = await screen.findByRole("tooltip", {});
        assert.equal(tip.textContent, "Reset km to default");
    });

    it("says an edge table with no weight counts each edge 1", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File(["source,target\na,b\nb,c\n"], "plain.csv"));
        await waitFor(() => {
            assert.equal(weightValue(), "None");
        });
        assert.isNull(screen.queryByRole("radiogroup", { name: "Higher means" }));
    });

    it("Tables + File... adds the chosen table beside the one on the page", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([PEOPLE], "people.csv"));
        await screen.findByRole("grid", { name: "Rows of people.csv" });
        await commands.chooseNextFile("ties.csv", "text/csv", TIES);
        await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "File...", exact: true }));
        await screen.findByRole("grid", { name: "Rows of ties.csv" });
        await waitFor(() => {
            assert.equal(screen.getByTestId("model-strip").textContent, "people and ties: 3 nodes, 2 edges");
        });
    });

    it("Tables + Paste reads the clipboard's table, and says so when the clipboard is empty", async () => {
        await openFromEmptyApp();
        await navigator.clipboard.writeText("  ");
        await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Paste", exact: true }));
        await screen.findByText("Clipboard empty", {});
        assert.isNull(screen.queryByTestId("model-strip"), "nothing was read");

        await navigator.clipboard.writeText("source,target\na,b\nb,c\n");
        await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Paste", exact: true }));
        await waitFor(() => {
            assert.include(screen.getByTestId("model-strip").textContent, "3 nodes, 2 edges");
        });
    });

    it("Tables + From a URL... reads the address typed, and its upload button takes a file", async () => {
        await openFromEmptyApp();
        // The empty page's drop area takes a first address; "+" adds once a table is on the page.
        await chooseFiles(new File([GML], "les-miserables.gml"));
        await screen.findByText("les-miserables: 3 nodes, 2 edges", {});
        const suppliers = PROTOTYPE_SAMPLES.find((each) => sampleName(each) === "suppliers.csv");
        if (suppliers === undefined) {
            throw new Error("no suppliers.csv fixture");
        }
        await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "From a URL...", exact: true }));
        await userEvent.type(
            page.getByRole("textbox", { name: "Address", exact: true }),
            `${sampleUrl(suppliers)}{Enter}`,
        );
        await waitFor(() => {
            assert.include(screen.getByTestId("model-strip").textContent, "40 nodes");
        });
        assert.isNull(screen.queryByRole("textbox", { name: "Address" }), "the URL panel closed");

        await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "From a URL...", exact: true }));
        await screen.findByRole("textbox", { name: "Address" });
        await commands.chooseNextFile("ties.csv", "text/csv", TIES);
        await userEvent.click(page.getByRole("button", { name: "Choose file", exact: true }));
        await screen.findByRole("grid", { name: "Rows of ties.csv" });
        assert.isNull(screen.queryByRole("textbox", { name: "Address" }), "the URL panel closed");
    });

    it("a file dropped on the Tables Address row is read, and the row says it takes a drop", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([GML], "les-miserables.gml"));
        await screen.findByText("les-miserables: 3 nodes, 2 edges", {});
        await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "From a URL...", exact: true }));
        const address = await screen.findByRole<HTMLInputElement>("textbox", { name: "Address" });
        assert.strictEqual(await dropOnFileRow(address, SUPPLIERS_FILE), "Drop to load");
        await screen.findByRole("grid", { name: "Rows of suppliers.csv" });
    });

    it("an address that cannot be fetched leaves focus on Load, where the reader finds the refusal", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([GML], "les-miserables.gml"));
        await screen.findByText("les-miserables: 3 nodes, 2 edges", {});
        await userEvent.click(page.getByRole("button", { name: "Add a table", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "From a URL...", exact: true }));
        const address = await screen.findByRole("textbox", { name: "Address" });
        // Load takes focus in the task that closes the field, so the workspace's focus guard, which
        // hands lost focus on a frame later, never finds it lost and sends it to "+" (#9005).
        const afterClose = new Promise<Element | null>((resolve) => {
            address.addEventListener(
                "focusout",
                () => {
                    queueMicrotask(() => {
                        resolve(document.activeElement);
                    });
                },
                { once: true },
            );
        });
        await userEvent.type(
            page.getByRole("textbox", { name: "Address", exact: true }),
            "https://example.invalid/no-such-file.csv{Enter}",
        );
        assert.equal(await afterClose, loadButton(), "Load holds focus once the field closes");
        await screen.findByRole("alert");
        assert.equal(document.activeElement, loadButton(), "focus stays on Load after the refusal");
    });

    it("refuses three files dropped at once and keeps the page empty", async () => {
        await openFromEmptyApp();
        await chooseFiles(
            new File([PEOPLE], "people.csv"),
            new File([TIES], "ties.csv"),
            new File([TRIPS], "trips.csv"),
        );
        await screen.findByText(
            "The Data page reads one file, or a node table and an edge table. Choose at most two files.",
            {},
        );
        assert.isNull(screen.queryByTestId("model-strip"), "nothing was read");
    });

    it("a role's reset gives the column back its default role", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File(["from,to,km\na,b,3\nb,c,6\n"], "trails.csv"));
        await waitFor(() => {
            assert.equal(weightValue(), "None");
        });
        await pick("Role of km", "Weight");
        await waitFor(() => {
            assert.equal(weightValue(), "km");
        });
        await userEvent.click(page.getByRole("button", { name: "Reset km to default", exact: true }));
        await waitFor(() => {
            assert.equal(weightValue(), "None");
        });
        assert.isNull(screen.queryByRole("button", { name: "Reset km to default" }));
    });
});

describe("the Data page's other controls on the real element", () => {
    it("Each row is turns an edge table into a node table and back", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File(["from,to,km\na,b,3\nb,c,6\n"], "trails.csv"));
        await waitFor(() => {
            assert.equal(weightValue(), "None");
        });
        const strip = await screen.findByTestId("model-strip", {});
        assert.equal(strip.textContent, "trails: 3 nodes, 2 edges");

        await userEvent.click(page.getByRole("tab", { name: "Nodes", exact: true }));
        await waitFor(() => {
            assert.equal(strip.textContent, "trails: 2 nodes");
        });
        assert.isNull(weightValue(), "a node table has no Weight pick list");
        // After a kind change a role box offers Auto, as the element's own reading.
        await userEvent.click(page.getByRole("combobox", { name: "Role of km", exact: true }));
        await screen.findByRole("option", { name: "Auto" });
        await userEvent.keyboard("{Escape}");

        await userEvent.click(page.getByRole("tab", { name: "Edges", exact: true }));
        await waitFor(() => {
            assert.equal(weightValue(), "None");
        });
        await waitFor(() => {
            assert.equal(strip.textContent, "trails: 3 nodes, 2 edges");
        });
    });

    it("File settings' Format reads the file again as the format picked, and Auto reads it as before", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([PEOPLE], "people.csv"), new File([TIES], "ties.csv"));
        await screen.findByTestId("model-strip", {});
        await waitFor(() => {
            assert.equal(document.activeElement, loadButton());
        });

        await openGroup("File settings");
        await pick("Format", "GML");
        const alert = await screen.findByRole("alert", {});
        assert.include(alert.textContent, "people.csv and ties.csv could not be");
        assert.equal(loadButton().getAttribute("aria-disabled"), "true");
        // The refused file's view holds its own "...", closed.
        assert.isNull(screen.queryByRole("dialog", { name: "File settings" }));
        await openGroup("File settings");
        await pick("Format", "Auto");
        await waitFor(() => {
            assert.equal(screen.getByTestId("model-strip").textContent, "people and ties: 3 nodes, 2 edges");
        });
        assert.isNull(screen.queryByRole("alert"));
    });

    it("File settings' Error limit takes a number, and clearing it leaves the default", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([PEOPLE], "people.csv"));
        await screen.findByTestId("model-strip", {});
        // A clean file hands focus to Load once it is counted: open File settings after that.
        await waitFor(() => {
            assert.equal(document.activeElement, loadButton());
        });
        // Opens File settings, unless it is open, and finds the box.
        const limit = async (): Promise<HTMLInputElement> => {
            if (screen.queryByRole("textbox", { name: "Error limit" }) === null) {
                await openGroup("File settings");
            }
            return screen.findByRole<HTMLInputElement>("textbox", { name: "Error limit" });
        };
        /**
         * Types into the box and presses Enter, then waits for the read it starts: while the file
         * is read focus goes to Load, which takes the read's result.
         * @param keys - what the reader types.
         */
        const enter = async (keys: string): Promise<void> => {
            await userEvent.click(await limit());
            await userEvent.keyboard(`${keys}{Enter}`);
            await waitFor(() => {
                assert.equal(document.activeElement, loadButton());
                assert.isNotNull(screen.queryByTestId("model-strip"));
            });
        };
        // Every digit typed stays: the file is read again only once the reader presses Enter.
        await enter("12");
        assert.equal((await limit()).value, "12");

        await enter("{Control>}a{/Control}{Backspace}");
        const cleared = await limit();
        assert.equal(cleared.value, "");
        assert.equal(cleared.placeholder, "100");
    });

    it("a number column chosen as the time asks for its unit", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File(["from,to,year\na,b,1990\nb,c,2000\n"], "years.csv"));
        await screen.findByTestId("model-strip", {});
        assert.isNull(screen.queryByRole("radiogroup", { name: "Unit of year" }));
        await userEvent.click(page.getByRole("combobox", { name: "Role of year", exact: true }));
        await userEvent.click(page.getByRole("option", { name: /^Date or time/ }));
        const unit = await screen.findByRole("radiogroup", { name: "Unit of year" });
        const checked = (): string | undefined =>
            within(unit)
                .getAllByRole<HTMLInputElement>("radio")
                .find((radio) => radio.checked)?.labels?.[0]?.textContent ?? undefined;
        assert.equal(checked(), "Epoch ms", "a number reads as epoch milliseconds until the reader says");
        // Beside its role, on the role's line.
        const role = screen.getByRole("combobox", { name: "Role of year" }).getBoundingClientRect();
        const box = unit.getBoundingClientRect();
        assert.isAbove(box.left, role.left);
        assert.isAtMost(Math.abs(box.bottom - role.bottom), 4, "on the role's line");
        await userEvent.click(page.elementLocator(unit).getByText("Year", { exact: true }));
        await waitFor(() => {
            assert.equal(checked(), "Year");
        });
    });

    it("the match report's node rows show the node table, and its unread rows show the rows that could not be read", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([PEOPLE], "people.csv"), new File(["source,target\na,b\n,c\nb,c\n"], "ties.csv"));
        const report = await screen.findByRole("region", { name: "Match report" });
        await waitFor(() => {
            assert.equal(within(report).getByRole("group", { name: "Unread rows" }).textContent, "Unread rows1");
        });
        assertNoLoadSentences();
        await userEvent.click(
            page.elementLocator(within(report).getByRole("group", { name: "Unread rows" })).getByRole("button"),
        );
        await screen.findByText("1 unread row");
        assertNoLoadSentences();
        assert.isNotNull(screen.getByRole("grid", { name: "Rows of ties.csv" }));

        await userEvent.click(
            page.elementLocator(within(report).getByRole("group", { name: "Node rows" })).getByRole("button"),
        );
        await screen.findByRole("grid", { name: "Rows of people.csv" });
        assert.include(screen.getByRole("button", { current: true }).textContent, "Nodes: people.csv");
    });

    it("the problem block's Choose another file... reads the file chosen in its place", async () => {
        await openFromEmptyApp();
        await chooseFiles(new File([""], "empty.csv"));
        const alert = await screen.findByRole("alert", {});
        await commands.chooseNextFile("people.csv", "text/csv", PEOPLE);
        await userEvent.click(
            page.elementLocator(alert).getByRole("button", { name: "Choose another file...", exact: true }),
        );
        await waitFor(() => {
            assert.equal(screen.getByTestId("model-strip").textContent, "people: 3 nodes");
        });
        assert.isNull(screen.queryByRole("alert"));
    });

    it("the empty page reads a file from its Choose file button, and an address typed in its URL box", async () => {
        await openFromEmptyApp();
        const main = screen.getByRole("region", { name: "Table" });
        await commands.chooseNextFile("people.csv", "text/csv", PEOPLE);
        await userEvent.click(page.elementLocator(main).getByRole("button", { name: "Choose file", exact: true }));
        await waitFor(() => {
            assert.equal(screen.getByTestId("model-strip").textContent, "people: 3 nodes");
        });

        await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
        await openFromEmptyApp();
        const suppliers = PROTOTYPE_SAMPLES.find((each) => sampleName(each) === "suppliers.csv");
        if (suppliers === undefined) {
            throw new Error("no suppliers.csv fixture");
        }
        const empty = screen.getByRole("region", { name: "Table" });
        await userEvent.type(
            page.elementLocator(empty).getByRole("textbox", { name: "URL", exact: true }),
            `${sampleUrl(suppliers)}{Enter}`,
        );
        await waitFor(() => {
            assert.include(screen.getByTestId("model-strip").textContent, "40 nodes");
        });
    });
});
