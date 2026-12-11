/**
 * Bad files and bad addresses, through every place a reader hands the app a picture, a model, a
 * background or a map, on the REAL graphty-element (issue #11111, part of #11102: bad input never
 * freezes the app). Each surface is handed, by real input, a truncated file of every type it
 * accepts (chosen in the file picker), a web page saved under its extension (dropped from the
 * desktop), and an address that serves a web page and one that serves nothing (typed). Each must be
 * answered, by a refusal the reader sees or by the item applied; the graph keeps its nodes; a good
 * file dropped next is applied; and the Main menu still opens. A surface added later that takes a
 * file joins SURFACES.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assetFileExtensions } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { commands, page, server, userEvent } from "vitest/browser";

import { dragFileOver, dropFileOn } from "../../../test/real-pointer";
import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { openCustom, openShapes, written } from "../../style/__tests__/modelHarness";
import { clickOption } from "../../style/__tests__/v2Harness";
import { Workspace } from "../../Workspace";

/** Where the bad files are, from this package's folder. */
const FIXTURES = "src/test/fixtures/bad-input";

/** A good picture on disk. */
const PICTURE = `${server.config.root}/src/workspace/style/__fixtures__/car-kit/Textures/colormap.png`;

/** A good model on disk: a plain cube, with no parts to wait for. */
const MODEL = `${server.config.root.replace(/\/graphty$/, "")}/babylonjs-models/test/fixtures/variants/glb/cube.glb`;

/** An address on the test server that serves a web page, and one that serves nothing. */
const ADDRESSES = [
    ["a web page", "/"],
    ["nothing", "/no-such-file.png"],
] as const;

type Element = HTMLElementTagNameMap["graphty-element"];

/** A surface opened and ready for input. */
interface Opened {
    /** The element's session. */
    readonly session: GraphSession;
    /** Where its controls are, found again each time: a pop-over closes when an item is applied. */
    readonly scope: () => HTMLElement;
    /** Whether what it was last handed is answered: refused where the reader sees it, or applied. */
    readonly answered: () => boolean;
    /** Where it takes a drop, when that is the whole of it rather than its drop target or address row. */
    readonly dropTarget?: () => HTMLElement;
    /** Opens it again when applying the last item closed it. */
    readonly reopen: () => Promise<void>;
    /** Waits until the good file dropped on it is applied. */
    readonly applied: () => Promise<void>;
}

/** A place a reader hands the app a file or an address. */
interface Surface {
    readonly name: string;
    /** The extensions it accepts, as its file picker offers them. */
    readonly accepts: readonly string[];
    /** The file picker's button and the address field, by name. */
    readonly choose: string;
    readonly address: string;
    /** The folder picker's button, when it takes a folder. */
    readonly folder?: string;
    /** The good file dropped after each bad input. */
    readonly good: string;
    readonly open: () => Promise<Opened>;
}

/**
 * The element on the project's canvas, once it has come up.
 * @returns the element.
 */
async function elementUp(): Promise<Element> {
    return waitFor(() => {
        const element = document.querySelector<Element>(".ws-canvas graphty-element");
        assert.isDefined(element?.session);
        if (element === null) {
            throw new Error("the element never came up");
        }
        return element;
    });
}

/**
 * Whether a field in a scope says what it was handed is wrong.
 * @param scope - where to look.
 * @returns true when one does.
 */
function fieldRefuses(scope: HTMLElement | null): boolean {
    return scope !== null && scope.querySelector('[aria-invalid="true"]') !== null;
}

/**
 * The Picture pop-over, from Fill's "+" > Image on a sphere layer.
 * @returns the surface.
 */
async function openPicture(): Promise<Opened> {
    const { session, tab } = await openShapes([], { "node.shape": "sphere" });
    const popover = (): HTMLElement | null => screen.queryByRole("dialog", { name: "Picture" });
    const reopen = async (): Promise<void> => {
        if (popover() === null) {
            await userEvent.click(page.elementLocator(tab).getByLabelText(/^Node image, /));
        }
        await screen.findByRole("dialog", { name: "Picture" });
    };
    await userEvent.click(page.elementLocator(tab).getByRole("button", { name: "Add to node fill", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "Image", exact: true }));
    await reopen();
    return {
        session,
        scope: () => screen.getByRole("dialog", { name: "Picture" }),
        answered: () =>
            fieldRefuses(popover()) ||
            written(session, "node.texture") !== undefined ||
            written(session, "node.image") !== undefined ||
            screen.queryByRole("button", { name: /^Use .* as model$/ }) !== null,
        reopen,
        applied: async () => {
            await within(tab).findByLabelText("Node image, colormap");
        },
    };
}

/**
 * The Load custom model dialog, from the Shape field's Model... > Add custom model....
 * @returns the surface.
 */
async function openModel(): Promise<Opened> {
    const { session, tab } = await openShapes();
    const dialog = await openCustom(tab);
    return {
        session,
        scope: () => dialog,
        // Files dropped anywhere on the dialog load, a model already held or not.
        dropTarget: () => dialog,
        answered: () =>
            fieldRefuses(dialog) ||
            within(dialog).queryByTestId("model-refusal") !== null ||
            within(dialog).queryByRole("button", { name: "Add model" })?.getAttribute("aria-disabled") === null,
        reopen: () => Promise.resolve(),
        applied: async () => {
            await waitFor(() => {
                assert.isNull(within(dialog).queryByTestId("model-refusal"));
                assert.include(dialog.textContent, "cube");
                assert.isNull(within(dialog).getByRole("button", { name: "Add model" }).getAttribute("aria-disabled"));
            });
        },
    };
}

/**
 * Renders the workspace on a project with some nodes.
 * @param inspected - what the right panel shows.
 * @param nodes - the nodes.
 * @returns the element.
 */
async function mount(inspected: "graph" | undefined, nodes: readonly Record<string, unknown>[]): Promise<Element> {
    await page.viewport(1366, 768);
    const store = createWorkspaceStore({
        project: { name: "Loaders", id: 1 },
        ...(inspected === undefined ? {} : { inspected: { kind: inspected } }),
    });
    render(<Workspace store={store} />);
    const element = await elementUp();
    await element.session.data.addNodes([...nodes]);
    return element;
}

/**
 * The background's Sky picture pop-over, from Graph settings' Background settings > Switch to Sky, then its Sky picture
 * field.
 * @returns the surface.
 */
async function openBackground(): Promise<Opened> {
    const { session } = await mount("graph", [{ id: "a" }, { id: "b" }]);
    // The graph opens on its Values tab; the settings are on Style.
    await userEvent.click(page.getByRole("tab", { name: "Style", exact: true }));
    const popover = (): HTMLElement | null => screen.queryByRole("dialog", { name: "Picture" });
    const reopen = async (): Promise<void> => {
        if (popover() === null) {
            // A sky drawn shows its Sky picture field in the row; else Switch to Sky waits for one.
            if (screen.queryAllByLabelText(/^Sky picture/).length === 0) {
                if (screen.queryByRole("dialog", { name: "Background" }) === null) {
                    await userEvent.click(page.getByRole("button", { name: "Background settings", exact: true }));
                }
                await clickOption(await screen.findByRole("dialog", { name: "Background" }), "Sky");
                await screen.findByRole("dialog", { name: "Sky" });
            }
            await userEvent.click(page.getByLabelText(/^Sky picture/).first());
        }
        await screen.findByRole("dialog", { name: "Picture" });
    };
    await reopen();
    let before = "";
    const data = (): string => {
        const { background } = session.config;
        return background.backgroundType === "skybox" ? background.data : "";
    };
    return {
        session,
        scope: () => screen.getByRole("dialog", { name: "Picture" }),
        answered: () => {
            before = data();
            // A file it cannot draw is a failure notice; an address is written as it is.
            return before !== "" || screen.queryByRole("alert") !== null || fieldRefuses(popover());
        },
        reopen,
        applied: async () => {
            await waitFor(() => {
                assert.match(data(), /^data:image\/png;base64,/);
                assert.notStrictEqual(data(), before);
            });
        },
    };
}

/** Three airports with a place each: the Map layout's graph. */
const AIRPORTS = [
    { id: "SFO", where: "37.619, -122.375" },
    { id: "JFK", where: "40.640, -73.779" },
    { id: "LHR", where: "51.470, -0.454" },
];

/**
 * The Map layout's map, set to an image of the reader's own, from the Layout pop-over's Map form,
 * once the airports are laid out on the 2D map.
 * @returns the surface.
 */
async function openMap(): Promise<Opened> {
    const element = await mount(undefined, AIRPORTS);
    const { session } = element;
    const form = async (): Promise<HTMLElement> => {
        await userEvent.click(page.getByRole("button", { name: "Layout", exact: true }));
        const popover = await screen.findByRole("dialog", { name: "Layout" });
        await userEvent.click(page.elementLocator(popover).getByRole("option", { name: /^Map/ }));
        return popover;
    };
    let popover = await form();
    await userEvent.click(page.elementLocator(popover).getByRole("checkbox", { name: "Flat map", exact: true }));
    await userEvent.click(page.elementLocator(popover).getByRole("button", { name: "Apply", exact: true }));
    await waitFor(() => {
        assert.strictEqual(session.layout.id, "location-map");
    });
    await element.waitForSettled();
    popover = await form();
    // The Map list near the popover's foot: picked by keys, as the location map tests do (#5528).
    await userEvent.click(page.elementLocator(popover).getByRole("combobox", { name: "Map", exact: true }));
    const image = await within(popover).findByRole("option", { name: "Image" });
    for (const _ of within(popover).getAllByRole("option")) {
        if (image.hasAttribute("data-combobox-selected")) {
            break;
        }
        await userEvent.keyboard("{ArrowDown}");
    }
    await userEvent.keyboard("{Enter}");
    await within(popover).findByRole("textbox", { name: "Address" });
    const good = `data:image/png;base64,${await commands.readFile("src/workspace/style/__fixtures__/car-kit/Textures/colormap.png", "base64")}`;
    const map = (): unknown => session.layout.options.map;
    const before = JSON.stringify(map());
    return {
        session,
        scope: () => popover,
        answered: () => JSON.stringify(map()) !== before || fieldRefuses(popover),
        reopen: () => Promise.resolve(),
        applied: async () => {
            await waitFor(() => {
                assert.deepStrictEqual(map(), { image: good });
            });
        },
    };
}

/** The picture extensions graphty-element reads. */
const PICTURES = assetFileExtensions("image");

/** Every place a reader hands the app a file or an address. */
const SURFACES: readonly Surface[] = [
    {
        name: "the Picture pop-over",
        accepts: PICTURES,
        choose: "Choose picture",
        address: "Picture address",
        good: PICTURE,
        open: openPicture,
    },
    {
        name: "the Load custom model dialog",
        accepts: assetFileExtensions("model", { parts: false }),
        choose: "Choose file",
        folder: "Choose folder",
        address: "Model address",
        good: MODEL,
        open: openModel,
    },
    // Both take image/*: every picture the element reads.
    {
        name: "the background's Sky picture",
        accepts: PICTURES,
        choose: "Choose picture",
        address: "Picture address",
        good: PICTURE,
        open: openBackground,
    },
    {
        name: "the map's Image row",
        accepts: PICTURES,
        choose: "Upload image",
        address: "Address",
        good: PICTURE,
        open: openMap,
    },
];

/**
 * Drags a file from outside the window and lets go of it over an element, as a reader does.
 * @param element - where it is dropped.
 * @param file - the file's path on disk.
 */
async function dropFile(element: Element | HTMLElement, file: string): Promise<void> {
    await dragFileOver(element, file);
    await dropFileOn(element, file);
}

/**
 * Where a surface takes a drop: its drop target, else its address field.
 * @param surface - the surface.
 * @param opened - the surface, opened.
 * @returns the element to drop on.
 */
function dropZone(surface: Surface, opened: Opened): HTMLElement {
    const scope = opened.scope();
    return (
        opened.dropTarget?.() ??
        scope.querySelector<HTMLElement>(".cm-file-drop-target") ??
        within(scope).getByRole("textbox", { name: surface.address })
    );
}

/**
 * Checks what a surface was handed is answered, the graph kept its nodes, a good file dropped next
 * is applied, and the Main menu opens.
 * @param surface - the surface.
 * @param opened - the surface, opened.
 * @param nodes - how many nodes the graph had.
 */
async function assertAnsweredThenGood(surface: Surface, opened: Opened, nodes: number): Promise<void> {
    await waitFor(() => {
        assert.isTrue(opened.answered(), "the input was answered");
    });
    assert.strictEqual(opened.session.data.statistics().nodeCount, nodes, "the graph keeps its nodes");
    await opened.reopen();
    await dropFile(dropZone(surface, opened), surface.good);
    await opened.applied();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
    await screen.findByRole("menu");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => {
        assert.isNull(screen.queryByRole("menu"));
    });
}

for (const surface of SURFACES) {
    describe(`bad input in ${surface.name}`, () => {
        const truncated = surface.accepts.map((ext) => `truncated${ext}`);
        const wrong = surface.accepts.includes(".glb") ? "error-page.glb" : "error-page.png";

        it("has a truncated file for every type it accepts", async () => {
            for (const name of truncated) {
                assert.isNotEmpty(await commands.readFile(`${FIXTURES}/${name}`, "base64"), name);
            }
        });

        for (const name of truncated) {
            it(`answers ${name} chosen in the file picker`, async () => {
                const opened = await surface.open();
                const nodes = opened.session.data.statistics().nodeCount;
                await commands.chooseNextFiles([{ path: `${FIXTURES}/${name}` }]);
                await userEvent.click(
                    page.elementLocator(opened.scope()).getByRole("button", { name: surface.choose, exact: true }),
                );
                await assertAnsweredThenGood(surface, opened, nodes);
            });
        }

        const { folder } = surface;
        if (folder !== undefined) {
            it("answers a folder of truncated and wrong files chosen in the folder picker", async () => {
                const opened = await surface.open();
                const nodes = opened.session.data.statistics().nodeCount;
                await commands.chooseNextFiles([{ path: `${FIXTURES}/folder` }]);
                await userEvent.click(
                    page.elementLocator(opened.scope()).getByRole("button", { name: folder, exact: true }),
                );
                await assertAnsweredThenGood(surface, opened, nodes);
            });
        }

        it(`answers ${wrong}, a web page under its extension, dropped on it`, async () => {
            const opened = await surface.open();
            const nodes = opened.session.data.statistics().nodeCount;
            await dropFile(dropZone(surface, opened), `${server.config.root}/${FIXTURES}/${wrong}`);
            await assertAnsweredThenGood(surface, opened, nodes);
        });

        for (const [kind, path] of ADDRESSES) {
            it(`answers an address that serves ${kind}`, async () => {
                const opened = await surface.open();
                const nodes = opened.session.data.statistics().nodeCount;
                await userEvent.type(
                    page.elementLocator(opened.scope()).getByRole("textbox", { name: surface.address, exact: true }),
                    `${new URL(path, location.href).href}{Enter}`,
                );
                await assertAnsweredThenGood(surface, opened, nodes);
            });
        }
    });
}
