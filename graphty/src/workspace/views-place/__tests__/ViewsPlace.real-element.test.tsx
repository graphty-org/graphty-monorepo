/**
 * The Views place on the REAL graphty-element (design/ui/camera-views-tours-and-capture.md,
 * sections 3.1, 3.3 and 7): the rail item, the Cameras and Video tours sections, the five starting
 * cameras as ordinary cards, one control per action, rename, reorder by drag and by the grip's keys,
 * keys, duplicate, delete with undo, inspect, Save camera on V, the 2D reasons, a tour built from
 * cameras and a pause, its stops dragged and played, and opening saved files. Every change is real input; every assertion reads what is drawn or what the element reports.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { cdp, type Locator, page, userEvent } from "vitest/browser";

import { measureSurface } from "../../../test/input-rules";
import { dragTo, touchDragCanceled } from "../../../test/real-pointer";
import { panelsCaughtUp, render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

type GraphElement = HTMLElementTagNameMap["graphty-element"];
type CameraState = ReturnType<GraphElement["getCameraState"]>;

const IDS = ["a", "b", "c", "d", "e", "f"];
const EDGES = IDS.map((source, i) => ({ source, target: IDS[(i + 1) % IDS.length] }));
const STARTING = ["Top", "Bottom", "Front", "Side", "Isometric"];

/** Whether the last opened project could be undone, or was unsaved, before its graph was added. */
let fresh = { canUndo: true, dirty: true };

/**
 * The workspace on a small ring, its element up and its picture settled, the Views place opened
 * before the graph was added.
 * @param withGraph - false leaves the graph empty: nothing is drawn.
 * @returns the element, its session and the store.
 */
async function openRing(
    withGraph = true,
): Promise<{ element: GraphElement; session: GraphSession; store: WorkspaceStore }> {
    // A desktop window; the left panel opens at its 240px.
    await page.viewport(1440, 900);
    const store = createWorkspaceStore({ project: { name: "Views", id: 1 } });
    render(<Workspace store={store} />);
    let element: GraphElement | null = null;
    await waitFor(() => {
        element = document.querySelector("graphty-element");
        assert.isDefined(element?.session);
        assert.deepEqual([...(element?.session.views.keys() ?? [])], STARTING);
    });
    if (element === null) {
        throw new Error("the element never came up");
    }
    const found: GraphElement = element;
    // A new project: the starting cameras are no undo step and leave it unchanged.
    fresh = { canUndo: found.session.canUndo, dirty: found.session.project.dirty };
    // The place opens before the graph comes, so it must follow the graph to enable its buttons.
    await userEvent.click(
        page.getByRole("toolbar", { name: "Places", exact: true }).getByRole("button", { name: "Views", exact: true }),
    );
    await screen.findByRole("region", { name: "Views place" });
    if (!withGraph) {
        return { element: found, session: found.session, store };
    }
    await found.session.layout.set("circular");
    await found.session.data.addNodes(IDS.map((id) => ({ id })));
    await found.session.data.addEdges(EDGES);
    await found.waitForSettled();
    await found.waitForStableFrame();
    // The place hears the drawn graph after the frame that shows it (`afterFrame`): until then its
    // menus offer nothing to export.
    await panelsCaughtUp(found.session);
    return { element: found, session: found.session, store };
}

/**
 * The Views place.
 * @returns the place.
 */
function place(): HTMLElement {
    return screen.getByRole("region", { name: "Views place" });
}

/**
 * The camera cards' names, in the order the place lists them.
 * @returns the names.
 */
function listedCameras(): string[] {
    return [
        ...within(place())
            .getByRole("group", { name: "Saved cameras" })
            .querySelectorAll<HTMLElement>("[data-card-id]"),
    ].map((card) => card.dataset.cardId ?? "");
}

/**
 * A camera's card.
 * @param name - the camera.
 * @returns the card.
 */
function cameraCard(name: string): HTMLElement {
    return within(place()).getByRole("region", { name });
}

/**
 * Drags across the middle of the canvas with the mouse, through the browser's own input.
 * @param element - the element.
 */
async function dragCanvas(element: GraphElement): Promise<void> {
    const box = element.getBoundingClientRect();
    let x = box.left + box.width / 2;
    let y = box.top + box.height / 2;
    let scale = 1;
    // The test page is an iframe of the runner's page, possibly scaled: map into the top page.
    for (
        let frame = window.frameElement;
        frame !== null;
        frame = frame.ownerDocument.defaultView?.frameElement ?? null
    ) {
        const outer = frame.getBoundingClientRect();
        const ratio = outer.width / ((frame as HTMLIFrameElement).contentWindow?.innerWidth ?? outer.width);
        x = outer.left + x * ratio;
        y = outer.top + y * ratio;
        scale *= ratio;
    }
    const send = (params: object): Promise<unknown> =>
        (cdp() as unknown as { send: (method: string, params: object) => Promise<unknown> }).send(
            "Input.dispatchMouseEvent",
            params,
        );
    await send({ type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    for (let step = 1; step <= 8; step += 1) {
        await send({
            type: "mouseMoved",
            x: x + step * 15 * scale,
            y: y + step * 5 * scale,
            button: "left",
            buttons: 1,
        });
    }
    await send({
        type: "mouseReleased",
        x: x + 120 * scale,
        y: y + 40 * scale,
        button: "left",
        buttons: 0,
        clickCount: 1,
    });
}

/**
 * Asserts the camera stands where a state put it.
 * @param element - the element.
 * @param state - the state.
 */
function assertAt(element: GraphElement, state: CameraState | undefined): void {
    const now = element.getCameraState();
    for (const axis of ["x", "y", "z"] as const) {
        assert.closeTo(now.position?.[axis] ?? Number.NaN, state?.position?.[axis] ?? Number.NaN, 1e-2, axis);
    }
}

/**
 * Clicks the header's Undo.
 */
async function undo(): Promise<void> {
    const header = document.querySelector<HTMLElement>("header.ws-header");
    if (header === null) {
        throw new Error("no header");
    }
    await userEvent.click(page.elementLocator(header).getByRole("button", { name: /^Undo/ }));
}

/**
 * A tour's stops as names, "pause" for a pause.
 * @param session - the session.
 * @param name - the tour.
 * @returns the stops.
 */
function stopsOf(session: GraphSession, name: string): string[] {
    return session.tours.get(name)?.stops.map((stop) => ("view" in stop ? stop.view : "pause")) ?? [];
}

/**
 * The accessible names of a card's own header buttons, in order (not those of a nested card).
 * @param card - the card.
 * @returns the names.
 */
function headerButtons(card: HTMLElement): string[] {
    return [...card.querySelectorAll<HTMLElement>(":scope > .cm-card-head button")].map(
        (button) => button.getAttribute("aria-label") ?? button.textContent ?? "",
    );
}

/**
 * Opens a card's row menu and reads its items, then closes it.
 * @param name - the card.
 * @returns the items' words.
 */
async function menuItems(name: string): Promise<string[]> {
    await userEvent.click(page.elementLocator(place()).getByRole("button", { name: `More for ${name}`, exact: true }));
    await screen.findByRole("menu");
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent?.trim() ?? "");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => {
        assert.isNull(screen.queryByRole("menu"));
    });
    return items;
}

/**
 * A stop's card.
 * @param n - its number, from 1.
 * @returns the card.
 */
function stopCard(n: number): HTMLElement {
    return within(place()).getByRole("region", { name: `Stop ${String(n)}` });
}

/**
 * Builds the tour "Walk" through the place: New tour, then Add camera Top and Isometric, Add pause
 * and Add camera Side.
 * @param session - the session.
 */
async function buildWalk(session: GraphSession): Promise<void> {
    await userEvent.click(page.elementLocator(place()).getByRole("button", { name: "New tour", exact: true }));
    const rename = (): Locator =>
        page.elementLocator(place()).getByRole("textbox", { name: "Rename Tour 1", exact: true });
    await userEvent.clear(rename());
    await userEvent.type(rename(), "Walk{Enter}");
    await waitFor(() => {
        assert.isTrue(session.tours.has("Walk"));
    });
    const add = async (camera: string): Promise<void> => {
        await userEvent.click(
            page.elementLocator(place()).getByRole("button", { name: "Add camera to Walk", exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: camera, exact: true }));
    };
    await add("Top");
    await add("Isometric");
    await userEvent.click(page.elementLocator(place()).getByRole("button", { name: "Add pause to Walk", exact: true }));
    await add("Side");
    await waitFor(() => {
        assert.deepEqual(stopsOf(session, "Walk"), ["Top", "Isometric", "pause", "Side"]);
    });
}

describe("the Views place", () => {
    it("sits on the rail between Data and Notes, with Cameras and Video tours that collapse and stay so", async () => {
        const { store } = await openRing();
        const rail = screen.getByRole("toolbar", { name: "Places" });
        const items = within(rail)
            .getAllByRole("button")
            .map((button) => button.getAttribute("aria-label") ?? button.textContent);
        assert.deepEqual(
            items.filter((label) => ["Graph", "Data", "Views", "Notes"].some((each) => label?.startsWith(each))),
            ["Graph", "Data", "Views", "Notes"],
        );
        assert.equal(within(rail).getByRole("button", { name: "Views" }).getAttribute("aria-current"), "page");
        assert.isNull(
            screen.queryByRole("group", { name: "Views" }),
            "the Graph place no longer holds a Views section",
        );
        assert.isNull(place().querySelector("h1, h2, h3"), "the place has no heading with the graph's name");

        // A new project: the five starting cameras with their keys, no undo step, nothing unsaved.
        assert.deepEqual(listedCameras(), STARTING);
        for (const [name, key] of [
            ["Top", "7"],
            ["Front", "1"],
            ["Side", "3"],
        ]) {
            assert.isNotNull(within(cameraCard(name)).getByLabelText(`Key ${key}`));
        }
        assert.isNull(within(cameraCard("Isometric")).queryByLabelText(/^Key /));
        assert.isFalse(fresh.canUndo, "the starting cameras are no undo step");
        assert.isFalse(fresh.dirty, "the starting cameras leave the project unchanged");

        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: /^Collapse Cameras/ }));
        await waitFor(() => {
            assert.isFalse(store.get().viewsCamerasOpen);
            assert.isNull(within(place()).queryByRole("button", { name: "Go to Top" }));
        });
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: /^Collapse Video tours/ }));
        await waitFor(() => {
            assert.isFalse(store.get().viewsToursOpen);
        });
        await userEvent.click(page.elementLocator(rail).getByRole("button", { name: "Data", exact: true }));
        await userEvent.click(page.elementLocator(rail).getByRole("button", { name: "Views", exact: true }));
        assert.isNotNull(await within(place()).findByRole("button", { name: /^Expand Cameras/ }));
        assert.isNotNull(within(place()).getByRole("button", { name: /^Expand Video tours/ }));
    });

    it("opens with every camera folded and resolves none of them until one is unfolded (#10801)", async () => {
        const { element } = await openRing();
        const rail = screen.getByRole("toolbar", { name: "Places" });
        // Counts the real method's calls: a following camera measures every node to resolve.
        const real = element.resolveCameraPreset.bind(element);
        let resolved = 0;
        element.resolveCameraPreset = (...args: Parameters<GraphElement["resolveCameraPreset"]>) => {
            resolved++;
            return real(...args);
        };
        try {
            await userEvent.click(page.elementLocator(rail).getByRole("button", { name: "Data", exact: true }));
            await userEvent.click(page.elementLocator(rail).getByRole("button", { name: "Views", exact: true }));
            await within(place()).findByRole("button", { name: "Go to Top" });
            assert.deepEqual(listedCameras(), STARTING);
            assert.strictEqual(resolved, 0, "a folded camera's values are never read");
        } finally {
            element.resolveCameraPreset = real;
        }
    });

    it("takes focus to Cameras from Quick actions, and leaves it on the rail after a rail click", async () => {
        await openRing();
        const rail = screen.getByRole("toolbar", { name: "Places" });
        await userEvent.click(page.elementLocator(rail).getByRole("button", { name: "Data", exact: true }));
        await userEvent.keyboard("{Control>}k{/Control}");
        await userEvent.click(page.getByRole("option", { name: /^Views/ }));
        await waitFor(() => {
            assert.match(document.activeElement?.getAttribute("aria-label") ?? "", /^Go to /);
            assert.isTrue(place().querySelector(".vp-cameras")?.contains(document.activeElement) === true);
        });

        await userEvent.click(page.elementLocator(rail).getByRole("button", { name: "Data", exact: true }));
        const views = within(rail).getByRole("button", { name: "Views" });
        await userEvent.click(page.elementLocator(rail).getByRole("button", { name: "Views", exact: true }));
        await within(place()).findAllByRole("button", { name: /^Go to / });
        assert.strictEqual(document.activeElement, views, "a rail click keeps focus on the rail");
    });

    it("goes to a camera with its Go button, renames only from its title, and leaves F2 to the project", async () => {
        const { element, session } = await openRing();
        await userEvent.click(
            page.elementLocator(cameraCard("Side")).getByRole("button", { name: "Go to Side", exact: true }),
        );
        await waitFor(() => {
            assert.equal(
                within(cameraCard("Side")).getByRole("button", { name: "Go to Side" }).getAttribute("aria-current"),
                "true",
            );
        });
        await element.waitForSettled();
        assertAt(element, element.resolveCameraPreset("Side"));

        await userEvent.click(
            page.elementLocator(cameraCard("Top")).getByRole("button", { name: "Rename Top", exact: true }),
        );
        const field = (): Locator =>
            page.elementLocator(place()).getByRole("textbox", { name: "Rename Top", exact: true });
        await userEvent.clear(field());
        await userEvent.type(field(), "Overhead{Enter}");
        await waitFor(() => {
            assert.deepEqual(listedCameras(), ["Overhead", "Bottom", "Front", "Side", "Isometric"]);
        });
        assert.equal(session.views.get("Overhead")?.key, "7", "rename keeps the key");

        // A title click then Escape changes nothing.
        await userEvent.click(
            page.elementLocator(cameraCard("Bottom")).getByRole("button", { name: "Rename Bottom", exact: true }),
        );
        await within(place()).findByRole("textbox", { name: "Rename Bottom" });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(within(place()).queryByRole("textbox", { name: "Rename Bottom" }));
        });
        assert.isTrue(session.views.has("Bottom"));

        // F2 on a card is the project's rename; Delete and Mod+[ do nothing there.
        within(cameraCard("Front")).getByRole("button", { name: "Go to Front" }).focus();
        await userEvent.keyboard("{Delete}{Control>}[[{/Control}");
        assert.deepEqual(listedCameras(), ["Overhead", "Bottom", "Front", "Side", "Isometric"]);
        within(cameraCard("Front")).getByRole("button", { name: "Go to Front" }).focus();
        await userEvent.keyboard("{F2}");
        assert.isNotNull(await screen.findByRole("textbox", { name: "Project name" }));
        assert.isNull(within(place()).queryByRole("textbox", { name: "Rename Front" }));
    });

    it("gives each action on a camera, tour and stop exactly one control", async () => {
        const { session } = await openRing();
        assert.deepEqual(headerButtons(cameraCard("Top")), [
            "Move Top",
            "Expand Top",
            "Rename Top",
            "Go to Top",
            "More for Top",
        ]);
        assert.deepEqual(await menuItems("Top"), ["Export image...", "Duplicate", "Delete"]);
        await userEvent.click(
            page.elementLocator(cameraCard("Top")).getByRole("button", { name: "Expand Top", exact: true }),
        );
        const top = cameraCard("Top");
        assert.lengthOf(within(top).getAllByRole("combobox", { name: "Key" }), 1);
        assert.lengthOf(within(top).getAllByRole("button", { name: "Update to current camera" }), 1);
        assert.lengthOf(within(place()).getAllByRole("button", { name: "Save camera" }), 1);

        await buildWalk(session);
        const walk = within(place()).getByRole("region", { name: "Walk" });
        assert.deepEqual(headerButtons(walk), ["Collapse Walk", "Rename Walk", "Play Walk", "More for Walk"]);
        assert.deepEqual(await menuItems("Walk"), ["Export video...", "Duplicate", "Delete"]);
        assert.lengthOf(within(place()).getAllByRole("button", { name: "New tour" }), 1);
        assert.lengthOf(within(walk).getAllByRole("button", { name: "Add camera to Walk" }), 1);
        assert.lengthOf(within(walk).getAllByRole("button", { name: "Add pause to Walk" }), 1);
        assert.lengthOf(within(walk).getAllByLabelText("Easing"), 1);

        assert.deepEqual(headerButtons(stopCard(1)), ["Move Stop 1", "Collapse Stop 1", "Delete Stop 1"]);
        assert.lengthOf(within(stopCard(1)).getAllByRole("combobox", { name: "Camera" }), 1);
        assert.lengthOf(within(stopCard(1)).getAllByLabelText("Fly in"), 1);
        assert.lengthOf(within(stopCard(1)).getAllByLabelText("Stay"), 1);
        assert.deepEqual(headerButtons(stopCard(3)), ["Move Stop 3", "Collapse Stop 3", "Delete Stop 3"]);
        assert.lengthOf(within(stopCard(3)).getAllByLabelText("Wait"), 1);
        assert.isNull(within(stopCard(3)).queryByLabelText("Fly in"));

        // A stop's x is the only way to delete it.
        await userEvent.click(
            page.elementLocator(stopCard(3)).getByRole("button", { name: "Delete Stop 3", exact: true }),
        );
        await waitFor(() => {
            assert.deepEqual(stopsOf(session, "Walk"), ["Top", "Isometric", "Side"]);
        });
    });

    it("reorders cameras by dragging the grip, one undo step, and by Alt+Down on the focused grip", async () => {
        await openRing();
        const top = cameraCard("Top").getBoundingClientRect();
        await dragTo(within(cameraCard("Isometric")).getByRole("button", { name: "Move Isometric" }), {
            x: top.left + top.width / 2,
            y: top.top + 2,
        });
        await waitFor(() => {
            assert.deepEqual(listedCameras(), ["Isometric", "Top", "Bottom", "Front", "Side"]);
        });
        await undo();
        await waitFor(() => {
            assert.deepEqual(listedCameras(), STARTING);
        });

        const grip = within(cameraCard("Top")).getByRole("button", { name: "Move Top" });
        grip.focus();
        await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
        await waitFor(() => {
            assert.deepEqual(listedCameras(), ["Bottom", "Top", "Front", "Side", "Isometric"]);
        });
        assert.equal(document.activeElement, within(cameraCard("Top")).getByRole("button", { name: "Move Top" }));
    });

    it("refuses a rename onto a taken name in the notice, keeping the old name", async () => {
        const { session } = await openRing();
        await userEvent.click(
            page.elementLocator(cameraCard("Side")).getByRole("button", { name: "Rename Side", exact: true }),
        );
        const field = (): Locator =>
            page.elementLocator(place()).getByRole("textbox", { name: "Rename Side", exact: true });
        await userEvent.clear(field());
        await userEvent.type(field(), "Top{Enter}");
        await waitFor(() => {
            assert.include(screen.getByText(/Name in use/).textContent, "Name in use");
        });
        assert.deepEqual([...session.views.keys()], STARTING);
        assert.equal(document.activeElement, within(cameraCard("Side")).getByRole("button", { name: "Rename Side" }));
    });

    it("moves a key with the Key list, and undo gives it back", async () => {
        const { session } = await openRing();
        await userEvent.click(
            page.elementLocator(cameraCard("Isometric")).getByRole("button", { name: /^Expand Isometric/ }),
        );
        await userEvent.click(
            page.elementLocator(cameraCard("Isometric")).getByRole("combobox", { name: "Key", exact: true }),
        );
        await userEvent.click(page.getByRole("option", { name: "7 -- Top", exact: true }));
        await waitFor(() => {
            assert.equal(session.views.get("Isometric")?.key, "7");
            assert.isUndefined(session.views.get("Top")?.key, "Top lost the key");
        });
        await waitFor(() => {
            const lines = screen.getAllByRole("status").map((line) => line.textContent);
            assert.include(lines, "Moved key 7 from Top to Isometric");
        });
        await undo();
        await waitFor(() => {
            assert.equal(session.views.get("Top")?.key, "7");
            assert.isUndefined(session.views.get("Isometric")?.key);
        });
    });

    it("duplicates and deletes a camera, and undo puts it back in its place with its key", async () => {
        const { session } = await openRing();
        await userEvent.click(
            page.elementLocator(cameraCard("Front")).getByRole("button", { name: "More for Front", exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: /^Duplicate/ }));
        await waitFor(() => {
            assert.deepEqual(listedCameras(), [...STARTING, "Front 2"]);
        });
        assert.deepEqual(session.views.get("Front 2"), { follows: "frontView" }, "same camera view, no key");

        await userEvent.click(
            page.elementLocator(cameraCard("Front")).getByRole("button", { name: "More for Front", exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: /^Delete/ }));
        await waitFor(() => {
            assert.deepEqual(listedCameras(), ["Top", "Bottom", "Side", "Isometric", "Front 2"]);
        });
        await undo();
        await waitFor(() => {
            assert.deepEqual(listedCameras(), [...STARTING, "Front 2"]);
        });
        assert.equal(session.views.get("Front")?.key, "1");
    });

    it("saves Camera 1 on V with its name open, inspects it, and Update makes a following camera fixed", async () => {
        const { session } = await openRing();
        await userEvent.click(document.body);
        await userEvent.keyboard("v");
        await within(place()).findByRole("textbox", { name: "Rename Camera 1" });
        assert.isTrue(session.views.has("Camera 1"));
        await userEvent.type(
            page.elementLocator(place()).getByRole("textbox", { name: "Rename Camera 1", exact: true }),
            "{Escape}",
        );
        const card = cameraCard("Camera 1");
        const rows = ["Kind", "Mode", "Position", "Target", "Distance", "Field of view"];
        for (const label of rows) {
            assert.isNotNull(within(card).getByRole("group", { name: label }), label);
        }
        assert.include(within(card).getByRole("group", { name: "Kind" }).textContent, "Fixed");

        await userEvent.click(page.elementLocator(cameraCard("Top")).getByRole("button", { name: /^Expand Top/ }));
        const top = cameraCard("Top");
        for (const label of rows) {
            assert.isNotNull(within(top).getByRole("group", { name: label }), `Top ${label}`);
        }
        assert.include(within(top).getByRole("group", { name: "Kind" }).textContent, "Recomputed from the top view");
        // Key and Update share the data rows' edges.
        const kind = within(top).getByRole("group", { name: "Kind" });
        const label = kind.querySelector<HTMLElement>(".cm-data-row-name")?.getBoundingClientRect();
        const value = kind.querySelector<HTMLElement>(".cm-data-row-value")?.getBoundingClientRect();
        const key = within(top).getByLabelText("Key", { selector: "input" }).getBoundingClientRect();
        const keyWord = within(top).getByText("Key", { selector: "label" }).getBoundingClientRect();
        const update = within(top).getByRole("button", { name: "Update to current camera" }).getBoundingClientRect();
        assert.closeTo(key.left, label?.left ?? Number.NaN, 1, "Key's field starts with the rows");
        assert.closeTo(keyWord.left, label?.left ?? Number.NaN, 1, "Key's label starts with the rows");
        assert.closeTo(key.right, value?.right ?? Number.NaN, 1, "Key's field ends with the rows");
        assert.closeTo(update.right, value?.right ?? Number.NaN, 1, "Update ends with the rows");
        await userEvent.click(
            page.elementLocator(top).getByRole("button", { name: "Update to current camera", exact: true }),
        );
        await waitFor(() => {
            assert.include(within(cameraCard("Top")).getByRole("group", { name: "Kind" }).textContent, "Fixed");
        });
        assert.equal(session.views.get("Top")?.key, "7", "update keeps the key");
    });

    it("in 2D leaves out the 3D-only cameras, keeps Top, and shows them again in 3D", async () => {
        const { session } = await openRing();
        await session.layout.setDimension("2d");
        // Options for one view only are hidden in the other (design/ui/input-rules.md).
        await waitFor(() => {
            assert.deepEqual(listedCameras(), ["Top"]);
        });
        assert.isNull(
            within(cameraCard("Top")).getByRole("button", { name: "Go to Top" }).getAttribute("aria-disabled"),
        );

        // A tour's + Camera lists them the same way, so no stop is added that the tour cannot fly.
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: "New tour", exact: true }));
        const rename = (): Locator =>
            page.elementLocator(place()).getByRole("textbox", { name: "Rename Tour 1", exact: true });
        await userEvent.type(rename(), "{Enter}");
        await userEvent.click(
            page.elementLocator(place()).getByRole("button", { name: "Add camera to Tour 1", exact: true }),
        );
        const top = await screen.findByRole("menuitem", { name: /^Top/ });
        assert.equal(top.getAttribute("aria-disabled"), "false");
        for (const name of ["Bottom", "Front", "Side", "Isometric"]) {
            assert.isNull(screen.queryByRole("menuitem", { name: new RegExp(`^${name}`) }), name);
        }
        await userEvent.keyboard("{Escape}");

        await session.layout.setDimension("3d");
        await waitFor(() => {
            assert.deepEqual(listedCameras(), ["Top", "Bottom", "Front", "Side", "Isometric"]);
        });
    });

    it("draws each stop and tour field with its small label above, Fly in and Stay on one line, Easing as grouped buttons", async () => {
        const { session } = await openRing();
        await buildWalk(session);
        const walk = within(place()).getByRole("region", { name: "Walk" });
        /**
         * @param card - a card.
         * @param word - a field's label word.
         * @returns the label's box and its field's box.
         */
        const boxes = (card: HTMLElement, word: string): { label: DOMRect; field: DOMRect } => {
            // The word drawn on screen (a field may also carry it in a visually hidden label).
            const label = within(card)
                .getAllByText(word, { exact: true, ignore: "option, [role=option]" })
                .find((each) => each.getBoundingClientRect().width > 2);
            if (label === undefined) {
                throw new Error(`no ${word} on screen`);
            }
            const field = label
                .closest(".mantine-InputWrapper-root")
                ?.querySelector("input, [role=radiogroup], .mantine-SegmentedControl-root");
            assert.isNotNull(field, word);
            return { label: label.getBoundingClientRect(), field: (field as HTMLElement).getBoundingClientRect() };
        };
        for (const [card, words] of [
            [stopCard(1), ["Camera", "Fly in", "Stay"]],
            [stopCard(3), ["Wait"]],
            [walk, ["Easing"]],
        ] as const) {
            for (const word of words) {
                const { label, field } = boxes(card, word);
                assert.isAtMost(label.bottom, field.top + 1, `${word}: its label is above its field`);
            }
            assert.deepEqual(measureSurface(card).labelsLeftOfInput, [], "no label left of a field");
        }
        // Fly in and Stay belong together: one line.
        const fly = boxes(stopCard(1), "Fly in").field;
        const stay = boxes(stopCard(1), "Stay").field;
        assert.closeTo(fly.top, stay.top, 1);
        assert.isAtMost(fly.right, stay.left);
        // Easing's four choices are grouped buttons, and picking one saves it.
        const easing = within(walk).getByLabelText("Easing");
        assert.lengthOf(within(easing).getAllByRole("radio"), 4);
        await userEvent.click(page.elementLocator(walk).getByText("Ease out", { exact: true }));
        await waitFor(() => {
            assert.equal(session.tours.get("Walk")?.easing, "easeOut");
        });
    });

    it("makes a tour of cameras and a pause, drags its stops, edits a stay, plays it and puts the camera back", async () => {
        const { element, session } = await openRing();
        await buildWalk(session);
        assert.deepEqual(session.tours.get("Walk")?.stops[0], { view: "Top", duration: 0, hold: 2000 });
        assert.deepEqual(session.tours.get("Walk")?.stops[2], { pause: 2000 });
        const first = within(stopCard(1)).getByLabelText("Fly in").getAttribute("aria-description") ?? "";
        assert.match(first, /when Play is pressed/);
        assert.equal(
            within(stopCard(3)).getByLabelText("Wait").getAttribute("aria-description"),
            "Seconds the camera stays still",
        );

        // Stop 4 dragged above stop 1 by its grip: the stops reorder, keeping their times, as one step.
        const steps = session.history.steps.length;
        const top = stopCard(1).getBoundingClientRect();
        await dragTo(within(stopCard(4)).getByRole("button", { name: "Move Stop 4" }), {
            x: top.left + top.width / 2,
            y: top.top + 2,
        });
        await waitFor(() => {
            assert.deepEqual(stopsOf(session, "Walk"), ["Side", "Top", "Isometric", "pause"]);
        });
        assert.equal(session.history.steps.length, steps + 1, "one undo step");
        assert.deepEqual(session.tours.get("Walk")?.stops[0], { view: "Side", duration: 2000, hold: 2000 });
        await waitFor(() => {
            assert.equal(within(stopCard(1)).getByLabelText("Fly in").getAttribute("aria-description"), first);
        });
        assert.equal(
            within(stopCard(2)).getByLabelText("Fly in").getAttribute("aria-description"),
            "Seconds to fly here from the previous stop",
        );
        await undo();
        await waitFor(() => {
            assert.deepEqual(stopsOf(session, "Walk"), ["Top", "Isometric", "pause", "Side"]);
        });

        // A drag the browser cancels changes nothing and adds no step.
        const before = session.history.steps.length;
        await touchDragCanceled(within(stopCard(2)).getByRole("button", { name: "Move Stop 2" }), 120);
        await waitFor(() => {
            assert.isNull(stopCard(2).closest("[data-dragging]"));
            assert.isNull(place().querySelector("[data-dragging]"));
        });
        assert.deepEqual(stopsOf(session, "Walk"), ["Top", "Isometric", "pause", "Side"]);
        assert.equal(session.history.steps.length, before);

        // Alt+Up on a stop's grip moves it, and its grip keeps focus.
        within(stopCard(2)).getByRole("button", { name: "Move Stop 2" }).focus();
        await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");
        await waitFor(() => {
            assert.deepEqual(stopsOf(session, "Walk"), ["Isometric", "Top", "pause", "Side"]);
            assert.equal(document.activeElement, within(stopCard(1)).getByRole("button", { name: "Move Stop 1" }));
        });

        // Stay changes the tour's length.
        const length = (): string => within(place()).getByLabelText(/^Length /).textContent ?? "";
        assert.equal(length(), "0:12");
        const stay = (): Locator => page.elementLocator(stopCard(2)).getByLabelText("Stay", { exact: true });
        await userEvent.clear(stay());
        await userEvent.type(stay(), "0.5{Enter}");
        await waitFor(() => {
            assert.deepInclude(session.tours.get("Walk")?.stops[1], { hold: 500 });
            assert.equal(length(), "0:11");
        });

        // Shorter, so the play below is quick.
        await session.tours.save([
            {
                name: "Walk",
                tour: {
                    stops: [
                        { view: "Top", duration: 0, hold: 200 },
                        { pause: 200 },
                        { view: "Side", duration: 300, hold: 200 },
                    ],
                },
            },
        ]);
        const start = element.getCameraState();
        const ended: string[] = [];
        element.addEventListener("tour-ended", (event) => {
            ended.push(event.detail.reason);
        });
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: "Play Walk", exact: true }));
        await waitFor(() => {
            assert.isNotNull(
                within(place()).getByRole("group", { name: "Stops of Walk" }).querySelector('[aria-current="step"]'),
            );
        });
        await waitFor(() => {
            assert.deepEqual(ended, ["finished"]);
        });
        assert.isNull(
            within(place()).getByRole("group", { name: "Stops of Walk" }).querySelector('[aria-current="step"]'),
        );
        await element.waitForSettled();
        assertAt(element, start);
    });

    it("keeps a folded stop folded when it is dragged or another is deleted, and shows its times at 240px", async () => {
        const { session } = await openRing();
        await buildWalk(session);
        await userEvent.click(page.elementLocator(stopCard(1)).getByRole("button", { name: /^Collapse Stop 1/ }));
        await waitFor(() => {
            assert.isNotNull(stopCard(1).getAttribute("data-folded"));
        });

        // Every folded stop shows its whole summary: its camera's name, then Fly in / Stay.
        const summary = stopCard(1).querySelector<HTMLElement>(":scope > .cm-card-head > .cm-card-summary");
        assert.include(summary?.textContent, "Top");
        assert.include(summary?.textContent, "0 s / 2 s");
        assert.isAtMost(summary?.scrollWidth ?? Infinity, summary?.clientWidth ?? 0, "the summary is not cut off");

        // Stop 1 (Top) dragged below stop 4: the Top stop, now Stop 4, is still the folded one.
        const bottom = stopCard(4).getBoundingClientRect();
        await dragTo(within(stopCard(1)).getByRole("button", { name: "Move Stop 1" }), {
            x: bottom.left + bottom.width / 2,
            y: bottom.bottom - 2,
        });
        await waitFor(() => {
            assert.deepEqual(stopsOf(session, "Walk"), ["Isometric", "pause", "Side", "Top"]);
            assert.isNotNull(stopCard(4).getAttribute("data-folded"), "the moved stop stays folded");
            assert.isNull(stopCard(1).getAttribute("data-folded"), "the stop now first stays open");
        });

        // Deleting the first stop leaves the folded Top stop folded, and folds no other.
        await userEvent.click(
            page.elementLocator(stopCard(1)).getByRole("button", { name: "Delete Stop 1", exact: true }),
        );
        await waitFor(() => {
            assert.deepEqual(stopsOf(session, "Walk"), ["pause", "Side", "Top"]);
            assert.isNotNull(stopCard(3).getAttribute("data-folded"));
            assert.isNull(stopCard(1).getAttribute("data-folded"));
            assert.isNull(stopCard(2).getAttribute("data-folded"));
        });
    });

    it("keeps a folded stop folded when its move is undone and redone with the keys", async () => {
        const { session } = await openRing();
        await buildWalk(session);
        await userEvent.click(page.elementLocator(stopCard(2)).getByRole("button", { name: /^Collapse Stop 2/ }));
        await waitFor(() => {
            assert.isNotNull(stopCard(2).getAttribute("data-folded"));
        });
        /**
         * The camera names of the folded stops, in order.
         * @returns the names.
         */
        const folded = (): string[] =>
            stopsOf(session, "Walk").filter((_, at) => stopCard(at + 1).getAttribute("data-folded") !== null);

        within(stopCard(2)).getByRole("button", { name: "Move Stop 2" }).focus();
        await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
        await waitFor(() => {
            assert.deepEqual(stopsOf(session, "Walk"), ["Top", "pause", "Isometric", "Side"]);
            assert.deepEqual(folded(), ["Isometric"]);
        });

        await userEvent.keyboard("{Control>}z{/Control}");
        await waitFor(() => {
            assert.deepEqual(stopsOf(session, "Walk"), ["Top", "Isometric", "pause", "Side"]);
            assert.deepEqual(folded(), ["Isometric"], "the undone move keeps Isometric the folded stop");
        });

        await userEvent.keyboard("{Control>}{Shift>}Z{/Shift}{/Control}");
        await waitFor(() => {
            assert.deepEqual(stopsOf(session, "Walk"), ["Top", "pause", "Isometric", "Side"]);
            assert.deepEqual(folded(), ["Isometric"], "the redone move keeps Isometric the folded stop");
        });
    });

    it("keeps playing when Escape closes a stop's list, and ends where a drag leaves the camera", async () => {
        const { element, session } = await openRing();
        // A hold far longer than the test, so only the drag ends it.
        await session.tours.save([{ name: "Long", tour: { stops: [{ view: "Top", hold: 600_000 }] } }]);
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: /^Expand Long/ }));
        const ended: string[] = [];
        element.addEventListener("tour-ended", (event) => {
            ended.push(event.detail.reason);
        });
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: "Play Long", exact: true }));
        // Play turns into Stop on the card, and the Camera tool is Stop while it plays.
        await within(place()).findByRole("button", { name: "Stop tour" });
        assert.isNull(within(place()).queryByRole("button", { name: "Play Long" }));
        assert.isNotNull(document.querySelector('[data-command="tour.stop"]'));

        await userEvent.click(page.elementLocator(stopCard(1)).getByRole("combobox", { name: "Camera", exact: true }));
        await screen.findByRole("listbox");
        await userEvent.keyboard("{Escape}");
        await waitFor(() => {
            assert.isNull(screen.queryByRole("listbox"));
        });
        assert.deepEqual(ended, [], "the tour plays on");

        await dragCanvas(element);
        await waitFor(() => {
            assert.deepEqual(ended, ["interrupted"]);
        });
        assert.isNotNull(within(place()).getByRole("button", { name: "Play Long" }));
    });

    it("says why a broken stop cannot be flown, on its Camera and on Play", async () => {
        const { session } = await openRing();
        await session.tours.save([
            { name: "Walk", tour: { stops: [{ view: "Top" }, { view: "Side" }, { view: "Gone" }] } },
        ]);
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: /^Expand Walk/ }));
        const broken = within(stopCard(3)).getByRole("combobox", { name: "Camera" });
        assert.equal(broken.getAttribute("aria-description"), "Camera not found");
        const play = within(place()).getByRole("button", { name: "Play Walk" });
        assert.equal(play.getAttribute("aria-disabled"), "true");
        assert.equal(play.getAttribute("aria-description"), "Stop 3: Camera not found");
    });

    it("opens Export on Video with the tour from Export video...", async () => {
        const { session, store } = await openRing();
        await session.tours.save([{ name: "Walk", tour: { stops: [{ view: "Top", hold: 300 }] } }]);
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: "More for Walk", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: /^Export video/ }));
        assert.isNotNull(await screen.findByRole("dialog", { name: "Export video" }));
        assert.equal(store.get().exportTour, "Walk");
        assert.equal(store.get().exportOn, "video");
    });

    it("duplicates a tour from its menu, and Stop ends a playing tour", async () => {
        const { element, session } = await openRing();
        await session.tours.save([{ name: "Walk", tour: { stops: [{ view: "Top", duration: 0, hold: 60_000 }] } }]);
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: "More for Walk", exact: true }));
        await userEvent.click(page.getByRole("menuitem", { name: "Duplicate", exact: true }));
        await waitFor(() => {
            assert.deepEqual(session.tours.get("Walk 2")?.stops, session.tours.get("Walk")?.stops);
        });

        const ended: string[] = [];
        element.addEventListener("tour-ended", (event) => {
            ended.push(event.detail.reason);
        });
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: "Play Walk", exact: true }));
        const stop = await within(place()).findByRole("button", { name: "Stop tour" });
        assert.equal(stop.getAttribute("aria-keyshortcuts"), "Escape");
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: "Stop tour", exact: true }));
        await waitFor(() => {
            assert.lengthOf(ended, 1);
            assert.isOk(within(place()).getByRole("button", { name: "Play Walk", exact: true }));
        });
        assert.notEqual(ended[0], "finished");
    });

    it("grays out Add camera with No cameras once every camera is deleted", async () => {
        const { session } = await openRing();
        await session.tours.save([{ name: "Walk", tour: { stops: [] } }]);
        await session.views.remove([...session.views.keys()]);
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: /^Expand Walk/ }));
        const add = await within(place()).findByRole("button", { name: "Add camera to Walk" });
        await waitFor(() => {
            assert.equal(add.getAttribute("aria-disabled"), "true");
        });
        assert.equal(add.getAttribute("aria-description"), "No cameras");
    });

    it("lists exactly what a saved file holds, and gives an older file the five after its own", async () => {
        const { session } = await openRing();
        // A project whose Top was deleted and Side renamed.
        await session.views.remove(["Top"]);
        await session.views.rename("Side", "Profile");
        const saved = (await session.project.save()).text;
        await session.project.open(saved, { discard: true });
        await waitFor(() => {
            assert.deepEqual(listedCameras(), ["Bottom", "Front", "Profile", "Isometric"]);
        });

        // An older file: two cameras of its own and no record of the starting cameras.
        await session.views.remove([...session.views.keys()]);
        await session.views.save([{ name: "Hub" }, { name: "Rim" }]);
        const strip = (value: unknown): unknown => {
            if (Array.isArray(value)) {
                return value.map(strip);
            }
            if (typeof value === "object" && value !== null) {
                return Object.fromEntries(
                    Object.entries(value)
                        .filter(([key]) => key !== "startingCamerasWritten")
                        .map(([key, inner]) => [key, strip(inner)]),
                );
            }
            return value;
        };
        const older = JSON.stringify(strip(JSON.parse((await session.project.save()).text)));
        await session.project.open(older, { discard: true });
        await waitFor(() => {
            assert.deepEqual(listedCameras(), ["Hub", "Rim", ...STARTING]);
        });
    });

    it("opens a camera that takes a deleted unfolded camera's name folded (#11811)", async () => {
        const { session } = await openRing();
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: "Expand Front", exact: true }));
        await userEvent.click(
            page.elementLocator(cameraCard("Front")).getByRole("button", { name: "More for Front", exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: /^Delete/ }));
        await waitFor(() => {
            assert.isFalse(session.views.has("Front"));
        });

        // Top renamed Front: it is not the card the reader unfolded, so it stays folded.
        await userEvent.click(
            page.elementLocator(cameraCard("Top")).getByRole("button", { name: "Rename Top", exact: true }),
        );
        const rename = page.elementLocator(place()).getByRole("textbox", { name: "Rename Top", exact: true });
        await userEvent.clear(rename);
        await userEvent.type(rename, "Front{Enter}");
        await waitFor(() => {
            assert.isTrue(session.views.has("Front"));
            assert.isNotNull(within(place()).queryByRole("button", { name: "Expand Front" }));
        });
        assert.isNull(within(place()).queryByRole("button", { name: "Collapse Front" }));
    });

    it("inspects a camera saved in 2D as Zoom, Pan and Turn, and moves Top below it past the hidden cameras", async () => {
        const { session } = await openRing();
        await session.layout.setDimension("2d");
        await waitFor(() => {
            assert.deepEqual(listedCameras(), ["Top"]);
        });
        await userEvent.click(document.body);
        await userEvent.keyboard("v");
        await userEvent.type(
            page.elementLocator(place()).getByRole("textbox", { name: "Rename Camera 1", exact: true }),
            "{Escape}",
        );
        const card = cameraCard("Camera 1");
        for (const label of ["Kind", "Mode", "Zoom", "Pan", "Turn"]) {
            assert.isNotNull(within(card).getByRole("group", { name: label }), label);
        }
        assert.isNull(within(card).queryByRole("group", { name: "Position" }), "a 2D camera has no position");
        assert.match(within(card).getByRole("group", { name: "Pan" }).textContent ?? "", /^Pan-?[\d.]+, -?[\d.]+$/);
        assert.match(within(card).getByRole("group", { name: "Turn" }).textContent ?? "", /-?\d+ deg/);

        // Among the two cards shown, Top goes below Camera 1: after it in the whole list, too.
        within(cameraCard("Top")).getByRole("button", { name: "Move Top" }).focus();
        await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
        await waitFor(() => {
            assert.deepEqual(listedCameras(), ["Camera 1", "Top"]);
        });
        assert.deepEqual([...session.views.keys()], ["Bottom", "Front", "Side", "Isometric", "Camera 1", "Top"]);
    });

    it("clears a key with None, and marks a key written outside the camera digits", async () => {
        const { session } = await openRing();
        await userEvent.click(page.elementLocator(cameraCard("Top")).getByRole("button", { name: /^Expand Top/ }));
        await userEvent.click(
            page.elementLocator(cameraCard("Top")).getByRole("combobox", { name: "Key", exact: true }),
        );
        await userEvent.click(page.getByRole("option", { name: "None", exact: true }));
        await waitFor(() => {
            assert.isUndefined(session.views.get("Top")?.key);
            assert.isNull(within(cameraCard("Top")).queryByLabelText(/^Key /));
        });

        // A key the place never offers, written by another program through the element.
        await session.views.setKey("Side", "x");
        await userEvent.click(page.elementLocator(cameraCard("Side")).getByRole("button", { name: /^Expand Side/ }));
        await waitFor(() => {
            assert.isNotNull(within(cameraCard("Side")).getByText("Not a camera key"));
        });
        const go = within(cameraCard("Side")).getByRole("button", { name: "Go to Side" });
        assert.isNull(go.getAttribute("aria-keyshortcuts"), "a key the place cannot press is not announced");
        await userEvent.click(
            page.elementLocator(cameraCard("Side")).getByRole("combobox", { name: "Key", exact: true }),
        );
        assert.isNotNull(await screen.findByRole("option", { name: "x" }));
        await userEvent.keyboard("{Escape}");
    });

    it("keeps the mark on the camera last gone to through a rename, and duplicates a fixed camera's pose", async () => {
        const { session, store } = await openRing();
        const goButton = (name: string): HTMLElement =>
            within(cameraCard(name)).getByRole("button", { name: `Go to ${name}` });
        await userEvent.click(
            page.elementLocator(cameraCard("Top")).getByRole("button", { name: "Go to Top", exact: true }),
        );
        await waitFor(() => {
            assert.equal(goButton("Top").getAttribute("aria-current"), "true");
        });
        await userEvent.click(
            page.elementLocator(cameraCard("Top")).getByRole("button", { name: "Rename Top", exact: true }),
        );
        const rename = page.elementLocator(place()).getByRole("textbox", { name: "Rename Top", exact: true });
        await userEvent.clear(rename);
        await userEvent.type(rename, "High{Enter}");
        await waitFor(() => {
            assert.equal(goButton("High").getAttribute("aria-current"), "true");
        });
        assert.equal(store.get().lastView, "High");

        await userEvent.click(document.body);
        await userEvent.keyboard("v");
        await userEvent.type(
            page.elementLocator(place()).getByRole("textbox", { name: "Rename Camera 1", exact: true }),
            "{Escape}",
        );
        await userEvent.click(
            page.elementLocator(cameraCard("Camera 1")).getByRole("button", { name: "More for Camera 1", exact: true }),
        );
        await userEvent.click(page.getByRole("menuitem", { name: /^Duplicate/ }));
        await waitFor(() => {
            assert.isTrue(session.views.has("Camera 1 2"));
        });
        const camera = session.views.get("Camera 1")?.camera;
        assert.isDefined(camera);
        assert.deepEqual(session.views.get("Camera 1 2"), { camera }, "the same pose, fixed, no key");
    });

    it("inspects fixed cameras written with a position alone and with a zoom alone", async () => {
        const { session } = await openRing();
        await session.views.save([{ name: "Bare", camera: { position: { x: 1, y: 2.25, z: -3 } } }]);
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: /^Expand Bare/ }));
        const card = cameraCard("Bare");
        assert.include(within(card).getByRole("group", { name: "Kind" }).textContent, "Fixed");
        assert.include(within(card).getByRole("group", { name: "Mode" }).textContent, "2D and 3D");
        assert.include(within(card).getByRole("group", { name: "Position" }).textContent, "1, 2.3, -3");
        for (const label of ["Target", "Distance", "Field of view"]) {
            assert.isNull(within(card).queryByRole("group", { name: label }), label);
        }

        // A 2D pose written with a zoom alone, in 2D: no Pan, and no turn.
        await session.views.save([{ name: "Zoomed", camera: { zoom: 2 } }]);
        await session.layout.setDimension("2d");
        await waitFor(() => {
            assert.include(listedCameras(), "Zoomed");
        });
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: /^Expand Zoomed/ }));
        const zoomed = cameraCard("Zoomed");
        assert.include(within(zoomed).getByRole("group", { name: "Zoom" }).textContent, "2");
        assert.include(within(zoomed).getByRole("group", { name: "Turn" }).textContent, "0 deg");
        assert.isNull(within(zoomed).queryByRole("group", { name: "Pan" }));
    });

    it("leaves Go and Update to current camera doing nothing while nothing is drawn", async () => {
        const { session, store } = await openRing(false);
        const go = within(cameraCard("Top")).getByRole("button", { name: "Go to Top" });
        assert.equal(go.getAttribute("aria-disabled"), "true");
        // With no graph the canvas covers nothing to point at: the keyboard presses each control.
        go.focus();
        await userEvent.keyboard("{Enter}");
        within(cameraCard("Top"))
            .getByRole("button", { name: /^Expand Top/ })
            .focus();
        await userEvent.keyboard("{Enter}");
        const update = await within(cameraCard("Top")).findByRole("button", { name: "Update to current camera" });
        assert.equal(update.getAttribute("aria-disabled"), "true");
        update.focus();
        await userEvent.keyboard("{Enter}");
        assert.isNull(store.get().lastView, "Go went nowhere");
        assert.deepEqual(session.views.get("Top"), { follows: "topView", key: "7" }, "Update changed nothing");
        assert.isFalse(session.canUndo);
    });

    it("edits a pause's Wait, a stop's Fly in and Camera, folds a pause to its summary, and deleting the last stop focuses Add camera", async () => {
        const { session } = await openRing();
        await buildWalk(session);
        const time = (n: number, label: string): Locator =>
            page.elementLocator(stopCard(n)).getByLabelText(label, { exact: true });
        await userEvent.clear(time(3, "Wait"));
        await userEvent.type(time(3, "Wait"), "1{Enter}");
        await userEvent.clear(time(2, "Fly in"));
        await userEvent.type(time(2, "Fly in"), "1.5{Enter}");
        await waitFor(() => {
            assert.deepEqual(session.tours.get("Walk")?.stops[2], { pause: 1000 });
            assert.deepInclude(session.tours.get("Walk")?.stops[1], { duration: 1500 });
        });

        // Stop 2's Camera picked anew: the stop flies to Front, keeping its times.
        await userEvent.click(page.elementLocator(stopCard(2)).getByRole("combobox", { name: "Camera", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "Front", exact: true }));
        await waitFor(() => {
            assert.deepEqual(stopsOf(session, "Walk"), ["Top", "Front", "pause", "Side"]);
        });
        assert.deepInclude(session.tours.get("Walk")?.stops[1], { duration: 1500 });

        // A folded pause says how long it waits.
        await userEvent.click(page.elementLocator(stopCard(3)).getByRole("button", { name: /^Collapse Stop 3/ }));
        await waitFor(() => {
            assert.include(stopCard(3).textContent, "Pause 1 s");
        });

        // Deleting every stop: the last one's x leaves focus on the tour's Add camera.
        for (let n = 4; n >= 1; n -= 1) {
            await userEvent.click(
                page.elementLocator(stopCard(n)).getByRole("button", { name: `Delete Stop ${String(n)}`, exact: true }),
            );
            await waitFor(() => {
                assert.lengthOf(session.tours.get("Walk")?.stops ?? [], n - 1);
            });
        }
        await waitFor(() => {
            assert.equal(document.activeElement?.getAttribute("aria-label"), "Add camera to Walk");
        });
    });

    it("names a stop that flies to a camera view by the view's name, reads a stop with no times as 0 s, and a move between twin stops changes nothing", async () => {
        const { session } = await openRing();
        // Written through the API: two stops that are the same, and one that names the Fit camera
        // view itself rather than a saved camera, none with a flight or a stay.
        await session.tours.save([
            { name: "Walk", tour: { stops: [{ view: "Top" }, { view: "Top" }, { view: "fitToGraph" }] } },
        ]);
        await userEvent.click(page.elementLocator(place()).getByRole("button", { name: /^Expand Walk/ }));
        const camera = within(stopCard(3)).getByRole("combobox", { name: "Camera" });
        assert.equal((camera as HTMLInputElement).value, "Fit");

        // Folded, a stop with no times says it flies in and stays 0 s.
        await userEvent.click(page.elementLocator(stopCard(1)).getByRole("button", { name: /^Collapse Stop 1/ }));
        await waitFor(() => {
            assert.include(stopCard(1).textContent, "0 s / 0 s");
        });

        // Alt+Down moves Stop 1 past its twin: the tour saved is the one it was, so nothing moves
        // and the fold stays on Stop 1. Picking the camera a stop already flies to writes nothing.
        within(stopCard(1)).getByRole("button", { name: "Move Stop 1" }).focus();
        await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
        await userEvent.click(page.elementLocator(stopCard(3)).getByRole("combobox", { name: "Camera", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "Fit", exact: true }));
        assert.deepEqual(stopsOf(session, "Walk"), ["Top", "Top", "fitToGraph"]);
        assert.isNotNull(within(place()).queryByRole("button", { name: /^Expand Stop 1/ }));
        assert.isNull(within(place()).queryByRole("button", { name: /^Expand Stop 2/ }));
    });

    it("saves on V with the place closed into a notice whose Undo takes the camera back", async () => {
        const { session } = await openRing();
        const rail = screen.getByRole("toolbar", { name: "Places" });
        await userEvent.click(page.elementLocator(rail).getByRole("button", { name: "Data", exact: true }));
        assert.isNull(screen.queryByRole("region", { name: "Views place" }));
        await userEvent.click(document.body);
        await userEvent.keyboard("v");
        const receipt = await screen.findByText("Saved Camera 1", { selector: ".cm-toast-message" });
        assert.isTrue(session.views.has("Camera 1"));
        const toast = receipt.closest<HTMLElement>('[role="group"]');
        if (toast === null) {
            throw new Error("the receipt is not in a notice");
        }
        await userEvent.click(page.elementLocator(toast).getByRole("button", { name: "Undo", exact: true }));
        await waitFor(() => {
            assert.isFalse(session.views.has("Camera 1"));
        });
    });

    it("names a second copy of a camera Front 3, after Front 2", async () => {
        await openRing();
        for (const copy of ["Front 2", "Front 3"]) {
            await userEvent.click(
                page.elementLocator(cameraCard("Front")).getByRole("button", { name: "More for Front", exact: true }),
            );
            await userEvent.click(page.getByRole("menuitem", { name: /^Duplicate/ }));
            await waitFor(() => {
                assert.include(listedCameras(), copy);
            });
        }
        assert.deepEqual(listedCameras(), [...STARTING, "Front 2", "Front 3"]);
    });
});
