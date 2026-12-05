/**
 * The location map on the REAL graphty-element, driven by real input: the location designated in
 * the Data place's Fields (what the element finds preselected), Map picked in the Layout popover
 * reading it, the 3D map (a globe) in the 3D view and the 2D map in the 2D view, Map type picking
 * the 2D map in 3D, and the map under the graph chosen in the same form, an image from this computer
 * among them.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, beforeAll, describe, it } from "vitest";
import { commands, page, server, userEvent } from "vitest/browser";

import { withoutFeatures } from "../../../test/features";
import { dropOnFileRow } from "../../../test/file-row";
import { render, screen, waitFor, type Within, within } from "../../../test/test-utils";
import { MAP_DEPTH_INDEPENDENT_SIZE } from "../../settings/preferences";
import { datasetBase } from "../../start/open";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

/** An image on disk, dropped in as a reader's file. */
const FAVICON = `${server.config.root}/public/favicon.svg`;

// Style panel v2 (the style-panel-v2 experiment) replaces the Graph settings these tests drive.
withoutFeatures(["style-panel-v2"]);

/** Three airports with a place each, and one node with none. */
const NODES = [
    { id: "SFO", where: "37.619, -122.375" },
    { id: "JFK", where: "40.640, -73.779" },
    { id: "LHR", where: "51.470, -0.454" },
    { id: "nowhere" },
];

type Element = HTMLElementTagNameMap["graphty-element"];

/**
 * The workspace on the airports, its element up and the Layout tool enabled.
 * @param inspectGraph - open the right panel on Graph settings.
 * @returns the element.
 */
async function openAirports(inspectGraph = false, nodes: readonly Record<string, unknown>[] = NODES): Promise<Element> {
    return (await openWorkspace(inspectGraph, nodes)).element;
}

/**
 * The workspace on some nodes, its element up and the Layout tool enabled.
 * @param inspectGraph - open the right panel on Graph settings.
 * @param nodes - the node records, or how to load the graph.
 * @returns the element and the chrome store.
 */
async function openWorkspace(
    inspectGraph: boolean,
    nodes: readonly Record<string, unknown>[] | ((element: Element) => Promise<void>),
): Promise<{ element: Element; store: WorkspaceStore }> {
    const store = createWorkspaceStore({
        project: { name: "Airports", id: 1 },
        ...(inspectGraph ? { inspected: { kind: "graph" } } : {}),
    });
    render(<Workspace store={store} />);
    let found: Element | null = null;
    await waitFor(() => {
        found = document.querySelector("graphty-element");
        assert.isDefined(found?.session);
    });
    if (found === null) {
        throw new Error("the element never came up");
    }
    const element: Element = found;
    await (typeof nodes === "function" ? nodes(element) : element.session.data.addNodes([...nodes]));
    if (nodes === NODES) {
        await element.session.data.addEdges([
            { source: "SFO", target: "JFK" },
            { source: "JFK", target: "LHR" },
        ]);
    }
    const tool = screen.getByRole("button", { name: "Layout" });
    await waitFor(() => {
        assert.isFalse(tool.hasAttribute("aria-disabled"));
    });
    return { element, store };
}

/**
 * Three cities with separate latitude and longitude columns, under short names, a code, and a
 * second place each, in Europe: Seattle's in Lisbon, Chicago's in Berlin, New York's in Moscow.
 */
const CITIES = [
    { id: "SEA", code: "west", lat: 47.61, lng: -122.33, home: "38.72, -9.14" },
    { id: "CHI", code: "middle", lat: 41.88, lng: -87.63, home: "52.52, 13.4" },
    { id: "NYC", code: "east", lat: 40.71, lng: -74.01, home: "55.76, 37.62" },
];

/**
 * The Data place, opened from the rail as a reader does.
 * @returns queries inside it.
 */
async function openDataPlace(): Promise<Within> {
    await userEvent.click(page.getByRole("button", { name: "Data", exact: true }));
    return within(await screen.findByRole("region", { name: "Data place" }));
}

/**
 * Picks a column in one of the Data place's Fields rows.
 * @param place - the Data place.
 * @param row - the row's name.
 * @param column - the column.
 */
async function pickField(place: Within, row: string, column: string): Promise<void> {
    const field = await place.findByRole("combobox", { name: row });
    await userEvent.click(field);
    // Within the field's own list: a role query over a large graph's whole page is slow.
    const list = await waitFor(() => {
        const found = document.getElementById(field.getAttribute("aria-controls") ?? "");
        assert.isNotNull(found);
        return found;
    });
    await userEvent.click(page.elementLocator(list).getByRole("option", { name: column, exact: true }));
}

/**
 * Where a node is drawn on screen.
 * @param element - the element.
 * @param id - the node.
 * @returns its position.
 */
function at(element: Element, id: string): { x: number; y: number } {
    const p = element.nodeScreenPosition(id);
    assert.isNotNull(p, id);
    return p ?? { x: NaN, y: NaN };
}

/**
 * Opens the Layout popover on the Map form.
 * @returns the popover.
 */
async function openMapForm(): Promise<HTMLElement> {
    await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
    const popover = await screen.findByRole("dialog", { name: "Layout" });
    await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^Map/ }));
    return popover;
}

/**
 * Shows a Map form setting kept behind the form's "..." (input rules: six lines, the rest beside):
 * opens the group that holds it, the only one at once or by its menu entry.
 * @param label - the setting's label.
 */
async function showMore(label: string): Promise<void> {
    const panel = screen.getByRole("dialog", { name: "Map" });
    // A drop-down, or grouped buttons for a short list of choices.
    const shown = (): boolean =>
        screen.queryByRole("combobox", { name: label }) !== null ||
        screen.queryByRole("radiogroup", { name: label }) !== null;
    const more = page.elementLocator(panel).getByRole("button", { name: "More settings", exact: true });
    await userEvent.click(more);
    const groups = await waitFor(() => {
        const items = screen.queryAllByRole("menuitem").map((item) => item.textContent);
        assert.isTrue(items.length > 0 || shown(), "a menu of groups, or the one group");
        return items;
    });
    for (const name of groups) {
        if (shown()) {
            return;
        }
        if (screen.queryByRole("menuitem", { name }) === null) {
            await userEvent.click(more);
        }
        await userEvent.click(page.getByRole("menuitem", { name, exact: true }));
        await screen.findByRole("dialog", { name });
    }
    assert.isTrue(shown(), `${label} is behind the Map form's "..."`);
}

/**
 * Clicks one of a setting's grouped buttons.
 * @param label - the setting's label.
 * @param choice - the button's words.
 */
async function pickButton(label: string, choice: string): Promise<void> {
    await userEvent.click(
        page.getByRole("radiogroup", { name: label, exact: true }).getByText(choice, { exact: true }),
    );
}

/**
 * The words of a setting's chosen grouped button.
 * @param label - the setting's label.
 * @returns the chosen button's words.
 */
function pickedButton(label: string): string | undefined {
    const group = screen.getByRole("radiogroup", { name: label });
    return (
        within(group)
            .getAllByRole<HTMLInputElement>("radio")
            .find((radio) => radio.checked)?.labels?.[0]?.textContent ?? undefined
    );
}

/**
 * Presses Escape until the Layout popover is closed: each press closes the topmost open pop-over.
 */
async function escapeAll(): Promise<void> {
    const open = (): number => screen.queryAllByRole("dialog").length;
    while (screen.queryByRole("dialog", { name: "Layout" }) !== null) {
        const before = open();
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isBelow(open(), before);
        });
    }
}

/**
 * Picks an entry of a select with the keyboard: opens it, walks the highlight down to the entry
 * and presses Enter. For a list near the bottom of the popover's visible body: it opens two rows
 * tall, and a click on a later entry scrolls the popover and moves the list under the pointer
 * (compact-mantine defect, #5528, after #4484). Switch to clicks when #5528 is fixed.
 * @param scope - where the select is.
 * @param label - the select's label.
 * @param option - the entry's name.
 */
async function pickByKeys(scope: HTMLElement, label: string, option: string): Promise<void> {
    await userEvent.click(page.elementLocator(scope).getByRole("combobox", { name: label, exact: true }));
    const target = await within(scope).findByRole("option", { name: option });
    const highlighted = (): boolean => target.hasAttribute("data-combobox-selected");
    for (const _ of within(scope).getAllByRole("option")) {
        if (highlighted()) {
            break;
        }
        await userEvent.keyboard("{ArrowDown}");
    }
    await waitFor(() => {
        assert.isTrue(highlighted(), `${option} is highlighted`);
    });
    await userEvent.keyboard("{Enter}");
}

/**
 * Switches the view to 2D or 3D with the canvas toolbar's Mode menu.
 * @param mode - the view.
 */
async function switchView(mode: "2D" | "3D"): Promise<void> {
    const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
    await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: /^Mode, / }));
    const picker = await screen.findByRole("dialog", { name: /^Mode/ });
    await userEvent.click(page.elementLocator(picker).getByText(mode, { exact: true }));
}

/**
 * Ticks the map form's Flat map box: a flat map in the 3D view rather than a globe.
 * @param popover - the Layout popover.
 */
async function pickFlatMap(popover: HTMLElement): Promise<void> {
    await userEvent.click(page.elementLocator(popover).getByRole("checkbox", { name: "Flat map", exact: true }));
}

/**
 * Lays the airports out on the map, from the location the element finds.
 * @param element - the element.
 */
async function layOutOnMap(element: Element, shape?: "2D"): Promise<void> {
    const popover = await openMapForm();
    if (shape !== undefined) {
        await pickFlatMap(popover);
    }
    await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
    await waitFor(() => {
        assert.strictEqual(element.session.layout.id, "location-map");
    });
    // The map, its camera framing and the nodes' screen size land over several frames after the
    // layout is chosen: read where nodes are drawn, or open the form again, only once they have.
    await element.waitForSettled();
    await element.waitForStableFrame();
}

describe("the location map", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    it("is picked in the Layout popover, reads the Location the element found, and says how many nodes have no place", async () => {
        const element = await openAirports();
        const popover = await openMapForm();
        const location = within(popover).getByRole("button", { name: "Location" });
        assert.strictEqual(location.textContent, "where", "the column the element found");
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));

        await waitFor(() => {
            assert.strictEqual(element.session.layout.id, "location-map");
        });
        await waitFor(() => {
            assert.deepInclude(element.mapFrame?.location, { kind: "location", column: "where" });
        });
        // The notice, and the status line that speaks it.
        await screen.findAllByText("1 of 4 nodes unplaced", undefined);
        // West is left: San Francisco is drawn left of London.
        await waitFor(() => {
            const sfo = element.nodeScreenPosition("SFO")?.x ?? Infinity;
            assert.isBelow(sfo, element.nodeScreenPosition("LHR")?.x ?? -Infinity);
        });
    });

    it("draws the 3D map in 3D, the 2D map with straight edges in 2D, and the globe again in 3D", async () => {
        const element = await openAirports();
        await layOutOnMap(element);
        await waitFor(() => {
            assert.strictEqual(element.mapFrame?.mapDimension, "3d", "a globe, with nothing picked");
        });

        await switchView("2D");
        await waitFor(() => {
            assert.strictEqual(element.mapFrame?.mapDimension, "2d", "the 2D view draws the 2D map");
            // The element draws a 2D view's edges straight; its own tests measure the lines.
            assert.strictEqual(element.mapFrame?.dimensions, 2);
        });
        const popover = await openMapForm();
        assert.isNull(within(popover).queryByRole("checkbox", { name: "Flat map" }), "2D draws only the 2D map");
        await userEvent.keyboard("{Escape}");
        await userEvent.keyboard("{Escape}");

        await switchView("3D");
        await waitFor(() => {
            assert.strictEqual(element.mapFrame?.mapDimension, "3d", "back in 3D, the globe");
        });
    });

    it("draws the 2D map with arcs above it when the reader ticks Flat map in 3D, and keeps it", async () => {
        const element = await openAirports();
        const popover = await openMapForm();
        await pickFlatMap(popover);
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.strictEqual(element.mapFrame?.mapDimension, "2d");
            assert.strictEqual(element.mapFrame?.dimensions, 3, "in the 3D view");
            // The element raises a 3D view's edges as arcs above the map; its own tests measure them.
        });
        await switchView("2D");
        await switchView("3D");
        await waitFor(() => {
            assert.strictEqual(element.mapFrame?.dimensions, 3);
            assert.strictEqual(element.mapFrame?.mapDimension, "2d", "the reader's 2D map is kept");
        });
    });

    it("chooses the map in the Map form, swapping it at once under nodes that stay where they are", async () => {
        const element = await openAirports(true);
        await userEvent.click(page.getByRole("tab", { name: "Style", exact: true }));
        await screen.findByRole("combobox", { name: "Lighting" });
        assert.isNull(screen.queryByRole("combobox", { name: "Map" }), "Graph settings has no map");

        await layOutOnMap(element, "2D");
        const where = (): string => JSON.stringify(element.nodeScreenPosition("JFK"));
        const before = where();
        const popover = await openMapForm();
        const map = within(popover).getByRole<HTMLInputElement>("combobox", { name: "Map" });
        assert.strictEqual(map.value, "Natural Earth", "the bundled world map until one is chosen");

        await pickByKeys(popover, "Map", "None");
        await waitFor(() => {
            assert.strictEqual(map.value, "None", "the field shows the reader's pick");
            assert.deepStrictEqual(element.session.layout.options.map, { source: "none" });
        });
        await element.waitForStableFrame();
        assert.strictEqual(where(), before, "no node moved");

        // A map of the reader's own: tiles from an address, with the credit it requires, which
        // the element draws on the canvas.
        await pickByKeys(popover, "Map", "Tiles");
        await waitFor(() => {
            assert.strictEqual(map.value, "Tiles");
        });
        await userEvent.fill(
            page.elementLocator(popover).getByRole("textbox", { name: "Credit", exact: true }),
            "Test tiles",
        );
        await userEvent.fill(
            page.elementLocator(popover).getByRole("textbox", { name: "Address", exact: true }),
            "http://127.0.0.1:9/{z}/{x}/{y}.png",
        );
        await userEvent.keyboard("{Enter}");
        await waitFor(() => {
            assert.deepStrictEqual(element.session.layout.options.map, {
                tiles: "http://127.0.0.1:9/{z}/{x}/{y}.png",
                attribution: "Test tiles",
            });
        });
        // Nothing answers at that address: the field says so, and the canvas credits only what drew.
        await within(popover).findByText("Not reachable", undefined);
        assert.notInclude(element.basemapStatus.attribution, "Test tiles");

        await pickByKeys(popover, "Map", "Natural Earth");
        await waitFor(() => {
            assert.strictEqual(map.value, "Natural Earth");
            assert.deepStrictEqual(element.session.layout.options.map, { source: "natural-earth" });
        });
        await element.waitForStableFrame();
        assert.strictEqual(where(), before, "still no node moved");
    });

    it("keeps Map and Same place picked in the Map form when it is closed without Apply", async () => {
        const element = await openAirports();
        let popover = await openMapForm();
        await pickByKeys(popover, "Map", "Natural Earth gray");
        await showMore("Same place");
        await pickButton("Same place", "Stack");
        const field = (scope: HTMLElement, label: string): string =>
            within(scope).getByRole<HTMLInputElement>("combobox", { name: label }).value;
        await waitFor(() => {
            assert.strictEqual(field(popover, "Map"), "Natural Earth gray");
            assert.strictEqual(pickedButton("Same place"), "Stack");
        });

        // Each Esc closes the topmost pop-over: the settings group, the form, then the list.
        await escapeAll();
        assert.notStrictEqual(element.session.layout.id, "location-map", "nothing was applied");

        popover = await openMapForm();
        assert.strictEqual(field(popover, "Map"), "Natural Earth gray");
        await showMore("Same place");
        assert.strictEqual(pickedButton("Same place"), "Stack");
    });

    it("draws an image chosen from this computer as the map, kept in the project as its contents", async () => {
        const element = await openAirports();
        await layOutOnMap(element, "2D");
        const popover = await openMapForm();
        await pickByKeys(popover, "Map", "Image");
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1"><rect width="2" height="1"/></svg>';
        await commands.chooseNextFile("world.svg", "image/svg+xml", svg);
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Upload image", exact: true }));
        await waitFor(() => {
            assert.deepStrictEqual(element.session.layout.options.map, {
                image: `data:image/svg+xml;base64,${btoa(svg)}`,
            });
        });
    });

    it("an image dropped on the Address row draws as the map, and the row says it takes a drop", async () => {
        const element = await openAirports();
        await layOutOnMap(element, "2D");
        const popover = await openMapForm();
        await pickByKeys(popover, "Map", "Image");
        const address = within(popover).getByRole<HTMLInputElement>("textbox", { name: "Address" });
        assert.strictEqual(await dropOnFileRow(address, FAVICON), "Drop to use as map");
        await waitFor(() => {
            assert.match(JSON.stringify(element.session.layout.options.map), /^\{"image":"data:image\/svg/);
        });
    });

    it("greys Map out with its reason on a graph with no location, and the element refuses it", async () => {
        const element = await openAirports(false, [
            { id: "a", label: "A" },
            { id: "b", label: "B" },
        ]);
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        const popover = await screen.findByRole("dialog", { name: "Layout" });
        const map = within(popover).getByRole("option", { name: /^Map/ });
        await waitFor(() => {
            assert.strictEqual(map.getAttribute("aria-disabled"), "true");
            assert.strictEqual(map.getAttribute("aria-description"), "No location columns");
        });
        let refused = false;
        await element.session.layout.set("location-map").catch(() => {
            refused = true;
        });
        assert.isTrue(refused);
        assert.strictEqual(element.session.layout.id, "force", "the layout it had stays");
    });

    it("marks Map Recommended, with a glyph, for nodes with locations", async () => {
        await openAirports();
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        const popover = await screen.findByRole("dialog", { name: "Layout" });
        await waitFor(() => {
            const map = within(popover).getByRole("option", { name: /^Map/ });
            within(map).getByRole("img", { name: "Recommended" });
            assert.notInclude(map.textContent, "Recommended", "a glyph, never a text pill");
        });
    });

    it("applied with its defaults, places every node by its coordinates on a map drawn under them", async () => {
        const element = await openAirports(false, CITIES);
        const popover = await openMapForm();
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.strictEqual(element.basemapStatus.state, "ready", "a map is drawn");
        });
        assert.strictEqual(element.session.layout.id, "location-map");
        // The app's own choices: nodes one size on screen (the map rule in Settings), on a map six
        // times the element's default.
        assert.notProperty(element.session.layout.options, "nodeScale");
        assert.strictEqual(element.layoutBehavior?.node?.sizeSpace, "screen");
        assert.strictEqual(element.session.layout.options.mapScale, 6);
        assert.strictEqual(element.session.layout.options.flatNodeScale, 2);
        // West to east on screen: Seattle, Chicago, New York; Seattle, the farthest north, highest.
        assert.isBelow(at(element, "SEA").x, at(element, "CHI").x);
        assert.isBelow(at(element, "CHI").x, at(element, "NYC").x);
        assert.isBelow(at(element, "SEA").y, at(element, "NYC").y);
    });

    it("designates Location in Data > Fields over what the element found, and Map reads it", async () => {
        const element = await openAirports(false, CITIES);
        const place = await openDataPlace();
        // Listed with no action from the reader: the pair the element finds by name.
        const latitude = await place.findByRole<HTMLInputElement>("combobox", { name: "Node latitude column" });
        assert.strictEqual(latitude.value, "lat");
        assert.strictEqual(
            place.getByRole<HTMLInputElement>("combobox", { name: "Node longitude column" }).value,
            "lng",
        );

        // One kind replaces another as everywhere else: the minuses, then "+".
        await userEvent.click(place.getByRole("button", { name: "Remove node latitude" }));
        await userEvent.click(await place.findByRole("button", { name: "Remove node longitude" }));
        await waitFor(() => {
            assert.isNull(place.queryByRole("combobox", { name: "Node longitude column" }));
        });
        await userEvent.click(place.getByRole("button", { name: "Add to node attributes" }));
        await userEvent.hover(page.getByRole("menuitem", { name: "Coordinates", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "home", exact: true }));
        await waitFor(() => {
            assert.deepInclude(element.session.layout.locationColumns(), {
                from: "designated",
                location: "home",
                latitude: null,
                longitude: null,
                role: "coords",
                within: null,
            });
            assert.strictEqual(
                place.getByRole<HTMLInputElement>("combobox", { name: "Node coordinates column" }).value,
                "home",
            );
            assert.isNull(place.queryByRole("combobox", { name: "Node latitude column" }));
        });

        const popover = await openMapForm();
        assert.strictEqual(within(popover).getByRole("button", { name: "Location" }).textContent, "home");
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.deepInclude(element.mapFrame?.location, { kind: "location", column: "home" });
        });
        // Lisbon, Berlin, Moscow from west to east; Moscow, the farthest north, highest.
        await waitFor(() => {
            assert.isBelow(at(element, "SEA").x, at(element, "CHI").x);
            assert.isBelow(at(element, "CHI").x, at(element, "NYC").x);
            assert.isBelow(at(element, "NYC").y, at(element, "SEA").y);
        });
    });

    it("lays a sample out by the Latitude and Longitude picked in Data > Fields", async () => {
        // The contiguous United States, not OpenFlights: the same latitude and longitude columns,
        // and Data > Fields over OpenFlights has its own test (Fields.real-element.test.tsx). The
        // test browser draws on a software GPU, whose cost grows with every node, edge and arrow
        // drawn: one frame of OpenFlights (3,214 nodes, 36,906 edges) held the page 1.4 seconds
        // on an idle machine and 3 under load, and this test draws seven, so it ran past its 15
        // second limit on any busy machine (#3317).
        const { element } = await openWorkspace(false, async (opened) => {
            await opened.session.data.loadDataset("contiguous-usa", datasetBase());
        });
        const place = await openDataPlace();
        await pickField(place, "Node latitude column", "latitude");
        await pickField(place, "Node longitude column", "longitude");
        await waitFor(() => {
            assert.deepInclude(element.session.layout.locationColumns(), {
                from: "designated",
                location: null,
                latitude: "latitude",
                longitude: "longitude",
                role: "coords",
                within: null,
            });
        });

        const popover = await openMapForm();
        assert.strictEqual(
            within(popover).getByRole("button", { name: "Location" }).textContent,
            "latitude, longitude",
        );
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.deepInclude(element.mapFrame?.location, {
                kind: "columns",
                latitude: "latitude",
                longitude: "longitude",
            });
        });
        // California, Illinois and New York from west to east; Minnesota north of Florida.
        await waitFor(() => {
            assert.isBelow(at(element, "CA").x, at(element, "IL").x);
            assert.isBelow(at(element, "IL").x, at(element, "NY").x);
            assert.isBelow(at(element, "MN").y, at(element, "FL").y);
        });
    });

    it("opens Data from the Map form's Location, bringing back panels the reader hid", async () => {
        await openAirports(false, CITIES);
        await userEvent.click(page.getByRole("button", { name: "Hide panels", exact: true }));
        await waitFor(() => {
            assert.isTrue(document.querySelector<HTMLElement>('aside[aria-label="Left panel"]')?.hidden);
        });
        const popover = await openMapForm();
        const location = within(popover).getByRole("button", { name: "Location" });
        assert.strictEqual(location.textContent, "lat, lng");
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Location", exact: true }));
        const place = await screen.findByRole("region", { name: "Data place" });
        assert.isAbove(place.getBoundingClientRect().width, 0);
        assert.isFalse(document.querySelector<HTMLElement>('aside[aria-label="Inspector"]')?.hidden ?? true);
    });

    it("says once, under Location, what the locations held", async () => {
        const element = await openAirports();
        await layOutOnMap(element);
        const popover = await openMapForm();
        // One node has no place: one note, under Location.
        const notes = await within(popover).findAllByText("1 unreadable or empty", undefined);
        assert.lengthOf(notes, 1);
        const location = within(popover).getByRole("button", { name: "Location" }).getBoundingClientRect();
        const note = notes[0].getBoundingClientRect();
        assert.isAtLeast(note.top, location.bottom - 1, "the note sits under Location");
        assert.isBelow(note.top - location.bottom, location.height, "right under it");
    });

    it("hides the nodes with no place when Unplaced is Hide, and still says how many there are", async () => {
        const element = await openAirports();
        await layOutOnMap(element, "2D");
        assert.isTrue(element.nodeScreenPosition("nowhere")?.visible, "in the tray, drawn");

        const popover = await openMapForm();
        await showMore("Unplaced");
        await pickButton("Unplaced", "Hide");
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.strictEqual(element.session.layout.options.unplaced, "hide");
        });
        await element.waitForSettled();
        await element.waitForStableFrame();
        await waitFor(() => {
            assert.isFalse(element.nodeScreenPosition("nowhere")?.visible, "not drawn on the map");
        });
        assert.isTrue(element.nodeScreenPosition("LHR")?.visible, "a node with a place is still drawn");
        assert.deepStrictEqual(element.mapFrame?.unplaced, ["nowhere"]);
        await screen.findAllByText("1 of 4 nodes unplaced", undefined);
    });

    it("puts Select on the unplaced notice, and posts it once across a 2D/3D switch", async () => {
        const { element, store } = await openWorkspace(false, NODES);
        let posted = 0;
        store.subscribe(() => {
            const message = store.get().notice?.message;
            if (message === "1 of 4 nodes unplaced") {
                posted++;
            }
        });
        await layOutOnMap(element);
        const select = page.getByRole("button", { name: "Select", exact: true });
        await userEvent.click(select);
        await waitFor(() => {
            assert.deepStrictEqual(element.session.selection.nodes.map(String), ["nowhere"]);
        });
        const shown = posted;

        const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
        await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Mode, 3D", exact: true }));
        const picker = await screen.findByRole("dialog", { name: /^Mode/ });
        await userEvent.click(page.elementLocator(picker).getByText("2D", { exact: true }));
        await waitFor(() => {
            assert.strictEqual(element.session.layout.dimension, "2d");
            assert.strictEqual(element.mapFrame?.dimensions, 2);
        });
        assert.strictEqual(posted, shown, "the switch posted no second notice");
    });

    it("draws a city's data over a street map, and a world's over the bundled picture", async () => {
        const venice = [
            { id: "rialto", where: "45.438, 12.336" },
            { id: "lido", where: "45.418, 12.369" },
            { id: "mestre", where: "45.482, 12.239" },
        ];
        const element = await openAirports(false, venice);
        await layOutOnMap(element);
        await waitFor(() => {
            assert.deepEqual(element.session.layout.options.map, { source: "openstreetmap" });
        });
    });

    it("wraps world data on the globe in Blue Marble, drawn as from space", async () => {
        const element = await openAirports();
        await layOutOnMap(element);
        await waitFor(() => {
            assert.deepEqual(element.session.layout.options.map, { source: "nasa-gibs-blue-marble-bathymetry" });
        });
        assert.deepEqual(element.globeLook, { atmosphere: true, background: "#05070d" }, "drawn as from space");
    });

    it("leaves the bundled picture under world data on a 2D map", async () => {
        const flat = await openAirports();
        const popover = await openMapForm();
        await pickFlatMap(popover);
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.notStrictEqual(flat.basemapStatus.state, "off", "the map is drawn");
        });
        assert.notExists(flat.session.layout.options.map, "no map was chosen for the reader");
    });

    it('draws the map\'s advanced settings beside the Map form, from its "..."', async () => {
        await openAirports();
        const popover = await openMapForm();
        // Input rules: the form keeps six lines; the rest open beside it, never as a button in it.
        assert.isNull(within(popover).queryByRole("combobox", { name: "Format" }));
        assert.isNull(within(popover).queryByRole("button", { name: /^Advanced/ }));
        await showMore("Format");
        await showMore("Fit");
    });

    it("has one Flat map box, with no Map type and no Projection", async () => {
        await openAirports();
        const popover = await openMapForm();
        assert.isNotNull(await within(popover).findByRole("checkbox", { name: "Flat map" }));
        assert.isNull(within(popover).queryByRole("combobox", { name: "Map type" }));
        assert.isNull(within(popover).queryByRole("combobox", { name: "Projection" }));
    });
});

describe("Settings' map layout node size rule", () => {
    beforeAll(async () => {
        await page.viewport(1366, 768);
    });

    afterEach(() => {
        localStorage.removeItem(MAP_DEPTH_INDEPENDENT_SIZE.key);
    });

    /**
     * Applies the Map layout from its form and waits for it.
     * @param element - the element.
     */
    async function applyMap(element: Element): Promise<void> {
        const popover = await openMapForm();
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.strictEqual(element.session.layout.id, "location-map");
        });
    }

    /**
     * Opens Settings with its shortcut and finds the rule's switch.
     * @returns the switch.
     */
    async function ruleSwitch(): Promise<HTMLElement> {
        await userEvent.keyboard("{Control>},{/Control}");
        const dialog = await screen.findByRole("dialog", { name: "Settings" });
        return within(dialog).getByRole("switch", {
            name: /^Map layout automatically enables depth-independent size/,
        });
    }

    it("is on by default, sizes the map's nodes on screen, and off leaves them in the scene", async () => {
        const { element } = await openWorkspace(false, CITIES);
        await applyMap(element);
        await waitFor(() => {
            assert.strictEqual(element.layoutBehavior?.node?.sizeSpace, "screen");
        });

        const rule = await ruleSwitch();
        assert.isTrue((rule as HTMLInputElement).checked, "on by default");
        await userEvent.click(rule);
        await waitFor(() => {
            assert.notStrictEqual(element.layoutBehavior?.node?.sizeSpace, "screen");
        });
        assert.strictEqual(localStorage.getItem(MAP_DEPTH_INDEPENDENT_SIZE.key), "off");
        await userEvent.click(rule);
        await waitFor(() => {
            assert.strictEqual(element.layoutBehavior?.node?.sizeSpace, "screen");
        });
        await userEvent.keyboard("{Escape}");
    });

    it("keeps the reader's off for the next visit", async () => {
        localStorage.setItem(MAP_DEPTH_INDEPENDENT_SIZE.key, "off");
        const { element } = await openWorkspace(false, CITIES);
        await applyMap(element);
        assert.isFalse(((await ruleSwitch()) as HTMLInputElement).checked);
        assert.notStrictEqual(element.layoutBehavior?.node?.sizeSpace, "screen");
        await userEvent.keyboard("{Escape}");
    });

    it("follows the layout: another layout turns it off and an undo back to the map turns it on", async () => {
        const { element } = await openWorkspace(false, CITIES);
        await applyMap(element);
        await waitFor(() => {
            assert.strictEqual(element.layoutBehavior?.node?.sizeSpace, "screen");
        });
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        const popover = await screen.findByRole("dialog", { name: "Layout" });
        await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^Circle(?!s)/ }));
        await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
        await waitFor(() => {
            assert.notStrictEqual(element.session.layout.id, "location-map");
            assert.notStrictEqual(element.layoutBehavior?.node?.sizeSpace, "screen");
        });
        await userEvent.keyboard("{Escape}");
        await userEvent.click(element);
        await userEvent.keyboard("{Control>}z{/Control}");
        await waitFor(() => {
            assert.strictEqual(element.session.layout.id, "location-map");
            assert.strictEqual(element.layoutBehavior?.node?.sizeSpace, "screen");
        });
    });
});
