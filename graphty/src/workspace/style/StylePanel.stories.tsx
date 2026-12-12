// Storybook does not run src/main.tsx, so the story defines the real <graphty-element> itself.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { loadSiteConfig, resetSiteConfig } from "../../siteConfig";
import { freshStore } from "../../stories/freshStore";
import { paintSettled } from "../../stories/paintSettled";
import { fixWallClock } from "../../test/fixedWallClock";
import { sampleTile } from "../../test/sample-tile";
import { siteFeatures } from "../../test/siteFeatures";
import { PATH_ALGORITHM } from "../analyze/PathForm";
import { startAlgorithm } from "../analyze/run";
import { wordsFor } from "../analyze/words";
import { Workspace } from "../Workspace";
import policeUrl from "./__fixtures__/car-kit/police.glb?url";
import colormapUrl from "./__fixtures__/car-kit/Textures/colormap.png?url";
import damagedPlyUrl from "./__fixtures__/variants/damaged.ply?url";
import pointsPlyUrl from "./__fixtures__/variants/points.ply?url";

type GraphtyElement = HTMLElementTagNameMap["graphty-element"];

/** Les Miserables opened from the start screen and laid on a circle, with only the starting rows. */
interface BareScene {
    readonly element: GraphtyElement;
    readonly session: GraphSession;
}

/** The scene's rows, by the name the tree draws for each. */
interface Scene extends BareScene {
    /** The layer name of each run's first layer, by algorithm; for Louvain, its folder's name. */
    readonly runs: Readonly<Record<"degree" | "louvain" | "edge-betweenness" | "shortest-path", string>>;
}

/** The people the Key people layer paints. */
const KEY_PEOPLE = ["Valjean", "Javert", "Cosette", "Marius"];

/** The page: the story's own root and the popovers Mantine renders in the body. */
const page = (): ReturnType<typeof within> => within(document.body);

/**
 * Waits until what the page shows now has been drawn and every open pop-out placed for it: one
 * frame after the change, then until no pop-out has a move queued (`data-cm-repositioning`).
 *
 * A pop-out measures its content when a frame is drawn, and keeps the place it took while its row
 * stays put. A play function's clicks can run with no frame between them, so a list that opens
 * inside a pop-out and is picked from at once was never measured: the pop-out keeps the place it
 * had before the list, where a reader -- who sees the list before picking -- gets the place it
 * moved to so the list fits in the window.
 */
async function panelsPlaced(): Promise<void> {
    const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
    // The first frame draws the change and queues each pop-out's move; the frames after run them.
    await frame();
    do {
        await frame();
    } while (document.querySelector("[data-cm-repositioning]") !== null);
}

/**
 * Opens Les Miserables (77 characters) from the start screen, as a reader does, so the app gives
 * it the starting rows (Everything, Selected, Hovered) itself, and lays it on a circle, so every
 * capture draws the same picture.
 * @param canvasElement - the story's root.
 * @returns the scene, with only the starting rows.
 */
async function openScene(canvasElement: HTMLElement): Promise<BareScene> {
    await userEvent.click(await page().findByRole("button", { name: sampleTile("Les Miserables") }));
    await customElements.whenDefined("graphty-element");
    const element = await waitFor(() => {
        const found = canvasElement.querySelector("graphty-element");
        expect(found).not.toBeNull();
        return found as GraphtyElement;
    });
    const { session } = element;
    // The app loads the sample once the project's element is up, as one undo step that its name
    // joins last (open.ts, issue #796); a switch to 2D before that would land inside the opening,
    // so the open has to be over.
    await waitFor(() => {
        expect(session.data.statistics().nodeCount).toBe(77);
        expect(session.history.pending.length).toBe(0);
        expect(session.history.steps.length).toBe(1);
        expect(session.config.name).toBe("Les Miserables");
    });
    expect(session.config.startingRows).toBe(true);
    expect(session.config.hideUnpainted).toBe(true);
    await session.layout.setDimension("2d");
    await session.layout.set("circular");
    // A layout change frames the camera on later frames: wait for the framing to land.
    await element.waitForStableFrame();
    return { element, session };
}

/**
 * The id of a Les Miserables character.
 * @param session - the element's session.
 * @param name - the character's name.
 * @returns the node's id.
 */
function idOf(session: GraphSession, name: string): string {
    const node = session.data.nodes().find((n) => n.name === name);
    if (node === undefined) {
        throw new Error(`Les Miserables has no ${name}`);
    }
    return String(node.id);
}

/**
 * Adds an Annotations folder holding Key people, the layer that paints KEY_PEOPLE.
 * @param session - the element's session.
 */
async function addKeyPeople(session: GraphSession): Promise<void> {
    const folder = await session.styles.addFolder("Annotations");
    const key = await session.styles.add({
        name: "Key people",
        target: "node",
        selector: { match: "ids", nodes: KEY_PEOPLE.map((name) => idOf(session, name)) },
        set: { "node.color": "#E8590C", "node.size": 2 },
    });
    await session.styles.moveRow(key.id, { parent: folder.id, index: 0 });
}

/**
 * Opens the scene (openScene) with only Key people added (addKeyPeople): for a story that looks at
 * Key people alone and never at the runs, so the render skips them.
 * @param canvasElement - the story's root.
 * @returns the scene.
 */
async function keyPeopleScene(canvasElement: HTMLElement): Promise<BareScene> {
    const scene = await openScene(canvasElement);
    await addKeyPeople(scene.session);
    await scene.session.styles.settled();
    await scene.element.waitForStableFrame();
    return scene;
}

/**
 * Opens the scene (openScene) and builds the rest of the rows a reader would have by now: an
 * Annotations folder holding Key people; a route from Myriel to Marius on top; Louvain's folder of
 * group layers; Edge betweenness; Degree. Each run starts as the app's Analyze starts it.
 * Each story then reaches its own state by real input.
 * @param canvasElement - the story's root.
 * @returns the scene.
 */
async function loadScene(canvasElement: HTMLElement): Promise<Scene> {
    const { element, session } = await openScene(canvasElement);
    await addKeyPeople(session);

    // Each run starts as the app starts it (analyze/run.ts): Analyze's Run for the measures and
    // Louvain, whose groups become a folder of layers, and the Path form's start for the route.
    const run = async (algorithm: keyof Scene["runs"], params: Record<string, unknown> = {}): Promise<string> => {
        const descriptor = session.catalog.algorithms().find((d) => d.key === algorithm);
        if (descriptor === undefined) {
            throw new Error(`graphty-element has no ${algorithm}`);
        }
        const { name } = wordsFor(descriptor);
        const { runId } = await (algorithm === PATH_ALGORITHM
            ? session.runs.start(algorithm, params, { style: { name } })
            : startAlgorithm(session, descriptor, params));
        await session.styles.settled();
        if (algorithm === "louvain") {
            await within(page().getByRole("tree", { name: "Style layers" })).findByRole("treeitem", {
                name: new RegExp(`^${name}, folder, `),
            });
            return name;
        }
        const layer = session.runs
            .bindings(runId)
            .map((id) => session.styles.get(id))
            .find((l) => l !== undefined);
        if (layer === undefined) {
            throw new Error(`${algorithm} painted no layer`);
        }
        return layer.name;
    };
    // Bottom first: Degree's colors under Louvain's, and the route on top of both.
    const degree = await run("degree");
    const betweenness = await run("edge-betweenness");
    const louvain = await run("louvain");
    const route = await run("shortest-path", { source: idOf(session, "Myriel"), target: idOf(session, "Marius") });
    await session.styles.settled();
    await element.waitForStableFrame();
    return {
        element,
        session,
        runs: { degree, louvain, "edge-betweenness": betweenness, "shortest-path": route },
    };
}

/**
 * Clicks a row of the style tree, as the reader picks it.
 * @param name - the row's name.
 */
async function clickRow(name: string): Promise<void> {
    const tree = await page().findByRole("tree", { name: "Style layers" });
    const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
    await userEvent.click(await within(tree).findByRole("treeitem", { name: new RegExp(`^${escaped}, `) }));
}

/**
 * Opens the Annotations folder in the tree, by a click on it and ArrowRight, so Key people shows.
 */
async function openAnnotations(): Promise<void> {
    const tree = await page().findByRole("tree", { name: "Style layers" });
    const folder = await within(tree).findByRole("treeitem", { name: /^Annotations, / });
    await userEvent.click(folder);
    if (folder.getAttribute("aria-expanded") !== "true") {
        await userEvent.keyboard("{ArrowRight}");
    }
    await within(tree).findByRole("treeitem", { name: /^Key people, / });
}

/**
 * Clicks one of the inspector's tabs.
 * @param name - "Style" or "Values".
 */
async function clickTab(name: "Style" | "Values"): Promise<void> {
    const inspector = page().getByRole("complementary", { name: "Inspector" });
    await userEvent.click(await within(inspector).findByRole("tab", { name }));
}

/**
 * Opens a row's Style tab by a click on the row, and on the tab when the row opened on Values.
 * @param name - the row's name.
 * @returns the Style tab.
 */
async function openStyle(name: string): Promise<HTMLElement> {
    if (name === "Key people") {
        await openAnnotations();
    }
    await clickRow(name);
    const inspector = page().getByRole("complementary", { name: "Inspector" });
    const style = await within(inspector).findByRole("tab", { name: "Style" });
    if (style.getAttribute("aria-selected") !== "true") {
        await userEvent.click(style);
    }
    return page().findByTestId("style-tab", {});
}

/**
 * Opens the color binding popover of the open Style tab, by a click on the bound value's pill.
 * @param tab - the Style tab.
 * @returns the popover.
 */
async function openColorBinding(tab: HTMLElement): Promise<HTMLElement> {
    const pill = await waitFor(() => {
        const found = tab.querySelector<HTMLElement>(".cm-var-fill-button");
        expect(found).not.toBeNull();
        return found as HTMLElement;
    });
    await userEvent.click(pill);
    return page().findByRole("group", { name: "Color binding" });
}

/**
 * Clicks a line's "by attribute" link where Style panel v2 draws it: in its row's "..." settings pop-over, the
 * row and then the pop-over's line hovered first, as a reader reaches it.
 * @param row - the row, in the Style tab.
 * @param name - the link's name ("Node size by attribute").
 */
async function clickRowLink(row: HTMLElement, name: string | RegExp): Promise<void> {
    await userEvent.hover(row);
    await userEvent.click(within(row).getByRole("button", { name: / settings$/ }));
    const popover = await waitFor(() => {
        const found = document.querySelector<HTMLElement>("[data-thing-popover]");
        expect(found).not.toBeNull();
        return found as HTMLElement;
    });
    const link = await within(popover).findByRole("button", { name });
    const line = link.closest<HTMLElement>(".ws-row");
    if (line !== null) {
        await userEvent.hover(line);
    }
    await userEvent.click(link);
}

/**
 * Adds a label from Text's "+" and picks the field its words read, through its "by data" link (Style panel v2: "+"
 * adds a Label of typed words, and its link picks a field).
 * @param tab - the Style tab.
 * @param field - the field's name in the source list.
 */
async function addLabelOf(tab: HTMLElement, field: string): Promise<void> {
    await userEvent.click(within(tab).getByRole("button", { name: "Add to node text" }));
    await userEvent.click(await page().findByRole("menuitem", { name: /^Label/ }));
    await userEvent.click(await within(tab).findByRole("button", { name: "Node label by data" }));
    await userEvent.click(await page().findByRole("option", { name: new RegExp(`^${field}(,|$)`) }));
    await within(tab).findByRole("button", { name: new RegExp(`^Node label source, ${field}`) });
}

const meta: Meta<typeof Workspace> = {
    title: "Workspace/Style panel review",
    component: Workspace,
    parameters: { layout: "fullscreen" },
    // A run row's header shows when the run started, to the second: start runs on a fixed clock.
    beforeEach: [fixWallClock],
};

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * A story on a fresh store, opening on the start screen, with a Les Miserables scene loaded.
 * @param load - builds the scene: loadScene, or openScene for a story that needs only the starting rows.
 * @param play - what the reader does once the scene is built.
 * @param repaint - whether to draw the page afresh at the end (paintSettled), for a story whose
 *     parts arrive a frame early or late from one capture to the next.
 * @returns the story.
 */
function storyOn<S extends BareScene>(
    load: (canvasElement: HTMLElement) => Promise<S>,
    play: (scene: S) => Promise<void>,
    repaint = false,
): Story {
    return {
        ...freshStore(),
        play: async ({ canvasElement }) => {
            const scene = await load(canvasElement);
            await play(scene);
            // The key's node shapes arrive as pictures graphty-element draws after the frame.
            await waitFor(() => {
                expect(canvasElement.ownerDocument.querySelector("[data-node-picture-pending]")).toBeNull();
            });
            await scene.element.waitForStableFrame();
            if (repaint) {
                // The status bar's WebGPU chip is one of the parts that arrive late.
                await page().findByTestId("webgpu-chip");
                await paintSettled();
                await scene.element.waitForStableFrame();
            }
        },
    };
}

/**
 * A story on the full Les Miserables scene (loadScene).
 * @param play - what the reader does once the scene is built.
 * @returns the story.
 */
function sceneStory(play: (scene: Scene) => Promise<void>): Story {
    return storyOn(loadScene, play);
}

/**
 * A story on Les Miserables with only the starting rows (openScene): for stories that run Leiden
 * themselves and never look at the other runs, so the render does half the work.
 * @param play - what the reader does once the scene is open.
 * @returns the story.
 */
function bareSceneStory(play: (scene: BareScene) => Promise<void>): Story {
    return storyOn(openScene, play);
}

// Checkpoint 1: the tree, the Style tab, Clear, a folder's panel, several rows.

/** The tree with both row kinds, and Everything's Style tab. */
export const Tree: Story = sceneStory(async () => {
    await openStyle("Everything");
});

/** Selected at rest: the selection look as a ring and a band. */
export const SelectedAtRest: Story = sceneStory(async () => {
    await openStyle("Selected");
});

/** The route layer at rest. */
export const RouteAtRest: Story = sceneStory(async ({ runs }) => {
    await openStyle(runs["shortest-path"]);
});

/** Key people at rest: a hand-made layer of four named people inside the Annotations folder. */
export const KeyPeopleAtRest: Story = sceneStory(async () => {
    await openStyle("Key people");
});

/** Hovered at rest: it writes nothing, so every section is its dimmed title and "+". */
export const HoveredAtRest: Story = sceneStory(async () => {
    await openStyle("Hovered");
});

/** Key people's Shape "+", then Shape: its line is added, waiting for a value. */
export const AddToShape: Story = sceneStory(async () => {
    const tab = await openStyle("Key people");
    await userEvent.click(within(tab).getByRole("button", { name: "Add to node shape" }));
    await userEvent.click(await page().findByRole("menuitem", { name: "Shape" }));
    await waitFor(() => {
        expect(tab.querySelector('[data-section="node-shape"] .ws-row[data-line="node.shape"]')).not.toBeNull();
    });
});

/** Key people's size removed with its minus: Shape is its dimmed title and "+" again. */
export const SizeRemoved: Story = sceneStory(async () => {
    const tab = await openStyle("Key people");
    await userEvent.click(within(tab).getByRole("button", { name: "Remove node size" }));
    await waitFor(() => {
        expect(tab.querySelector('[data-section="node-shape"] .ws-row')).toBeNull();
    });
});

/** Everything hidden by its eye: only what another shown row paints is still drawn. */
export const EverythingHidden: Story = sceneStory(async () => {
    const tree = page().getByRole("tree", { name: "Style layers" });
    const everything = within(tree).getByRole("treeitem", { name: /^Everything, / });
    await userEvent.click(within(everything).getByRole("button", { name: "Hide Everything" }));
    await within(everything).findByRole("button", { name: "Show Everything" });
    await openStyle("Everything");
});

/** The Annotations folder: the Style panel acting on its rows, under the folder's name. */
export const FolderPanel: Story = sceneStory(async () => {
    await clickRow("Annotations");
    await page().findByRole("heading", { level: 2, name: "Annotations" });
    await page().findByTestId("style-tab", {});
});

/** Key people and Degree selected together: one panel for both, Mixed with who sets it where one sets a property. */
export const TwoRows: Story = sceneStory(async ({ runs }) => {
    const user = userEvent.setup();
    await openAnnotations();
    await clickRow("Key people");
    await user.keyboard("{Control>}");
    const tree = page().getByRole("tree", { name: "Style layers" });
    await user.click(within(tree).getByRole("treeitem", { name: new RegExp(`^${runs.degree}, `) }));
    await user.keyboard("{/Control}");
    await page().findByRole("heading", { level: 2, name: "2 layers" });
});

/**
 * Runs Leiden as the app's Analyze starts it (analyze/run.ts), and selects the folder of group
 * layers it makes by a click on its row: the Style panel then acts on every group layer, under the
 * folder's name, with Fill showing each one's color. Analyze's own input is left to its stories:
 * these look only at the folder, and typing through Analyze put Bulk Receipt's render at the
 * capture's 30 s limit on a loaded runner (issue #11472).
 * @param session - the element's session.
 * @returns the Style tab.
 */
async function openLeidenFolder(session: GraphSession): Promise<HTMLElement> {
    const leiden = session.catalog.algorithms().find((d) => d.key === "leiden");
    if (leiden === undefined) {
        throw new Error("graphty-element has no leiden");
    }
    // Leiden is unseeded by default: a fixed seed gives every render the same groups and colors.
    await startAlgorithm(session, leiden, { randomSeed: 42 });
    await session.styles.settled();
    const tree = await page().findByRole("tree", { name: "Style layers" });
    const folder = await within(tree).findByRole("treeitem", { name: /^Leiden, folder, / });
    await userEvent.click(folder);
    await page().findByRole("heading", { level: 2, name: "Leiden" });
    return page().findByTestId("style-tab", {});
}

/**
 * The Fill row of a Style tab.
 * @param tab - the Style tab.
 * @returns the row.
 */
async function fillRow(tab: HTMLElement): Promise<HTMLElement> {
    return waitFor(() => {
        const found = tab.querySelector<HTMLElement>('.ws-row[data-line="node.color"]');
        expect(found).not.toBeNull();
        return found as HTMLElement;
    });
}

/** Leiden's folder of group layers selected: Fill showing each group layer's own color in list order. */
export const BulkFolder: Story = bareSceneStory(async ({ session }) => {
    const tab = await openLeidenFolder(session);
    const fill = await fillRow(tab);
    await within(fill).findByRole("button", { name: /^Node color: / });
});

/** "One value for all", then a color typed into the Fill of Leiden's folder: every group layer takes it, and the receipt says so. */
export const BulkReceipt: Story = bareSceneStory(async ({ session }) => {
    const tab = await openLeidenFolder(session);
    const fill = await fillRow(tab);
    // "One value for all" is on the color's line in Fill's "..." settings.
    await clickRowLink(fill, /^Give all \d+ layers one node color$/);
    await userEvent.click(await within(fill).findByRole("textbox", { name: /^Node color/ }));
    await userEvent.keyboard("0072B2{Enter}");
    await waitFor(() => {
        const found = fill.querySelector<HTMLElement>("[data-receipt]");
        expect(found).not.toBeNull();
        return found as HTMLElement;
    });
});

/** Fill > Change source > the run's group on Leiden's folder: the binding popover one layer gets for that value, held until it closes and copies the rule into each layer. */
export const BulkVaryByData: Story = bareSceneStory(async ({ session }) => {
    const tab = await openLeidenFolder(session);
    const fill = await fillRow(tab);
    // Each layer on its own color: the pill opens the popover by Layer, and Change source picks the value.
    await userEvent.click(within(fill).getByRole("button", { name: /^Node color: from each layer, / }));
    const byLayer = await page().findByRole("dialog", { name: "Color from each layer" });
    await userEvent.click(within(byLayer).getByRole("button", { name: "Change source" }));
    const options = await page().findAllByRole("option", { name: /^Leiden/ });
    // The list is drawn, and the pop-out moved to show it, before the reader picks from it.
    await panelsPlaced();
    await userEvent.click(options[0]);
    const popover = await page().findByRole("dialog", { name: /^Color by / });
    await within(popover).findByRole("grid", { name: / groups$/ });
});

/** Fill from each layer on Leiden's folder: the pill opens the binding popover with Layer as its source, Leiden's group rows with one row per layer in list order, each starting on its layer's own color, before it closes and writes. */
export const BulkVaryByLayer: Story = storyOn(
    openScene,
    async ({ session }) => {
        const tab = await openLeidenFolder(session);
        const fill = await fillRow(tab);
        await userEvent.click(within(fill).getByRole("button", { name: /^Node color: from each layer, / }));
        const popover = await page().findByRole("dialog", { name: "Color from each layer" });
        await within(popover).findByRole("grid", { name: "Layer groups" });
    },
    true,
);

/** "+" > Layer: a real "Layer 1" on nodes and edges, its name ready to type, writing nothing yet. */
export const NewLayer: Story = sceneStory(async () => {
    await userEvent.click(page().getByRole("button", { name: "Add a layer or a folder" }));
    await userEvent.click(await page().findByRole("menuitem", { name: "Layer" }));
    await page().findByRole("textbox", { name: "Layer name" });
    await page().findByTestId("style-tab", {});
});

// Checkpoint 2: pickers, popovers with category rows and New layer for a value, labels, shaders.

/** Key people's Size by a value: the value picker open from the link in Size's "..." settings. */
export const VaryBy: Story = sceneStory(async () => {
    const tab = await openStyle("Key people");
    const field = within(tab).getByRole("spinbutton", { name: /^Node size/ });
    const box = field.closest<HTMLElement>(".ws-row");
    if (box === null) {
        throw new Error("no Node size field");
    }
    // The link is on Size's line in the row's "..." settings.
    await clickRowLink(box, "Node size by attribute");
    await page().findByRole("combobox", { name: "Find an attribute" });
});

/** Degree's color ramp. */
export const DegreeRamp: Story = sceneStory(async ({ runs }) => {
    const tab = await openStyle(runs.degree);
    await openColorBinding(tab);
});

/**
 * Builds a layer that colors every node by its Louvain community, the way a reader does: a blank
 * layer on nodes whose Fill is bound to Louvain's result (the binding the element proposes, as the
 * value picker writes it), with community 3 given its own color. Analyze's Run never makes this
 * one layer of per-group values -- it makes the Louvain folder of group layers -- so the stories
 * showing a binding's group rows build it.
 * @param session - the element's session.
 * @returns the layer's name.
 */
async function communitiesLayer(session: GraphSession): Promise<string> {
    const louvain = session.runs.list().find((r) => r.algorithm === "louvain");
    if (louvain === undefined) {
        throw new Error("the scene has no Louvain run");
    }
    const proposal = session.styles.proposeEncoding({ run: louvain.id, channel: "node.color" });
    if (!proposal.ok) {
        throw new Error("graphty-element proposes no color binding for Louvain");
    }
    const layer = await session.styles.add({
        name: "Communities",
        target: "node",
        selector: { match: "everything" },
        encode: { "node.color": proposal.binding },
    });
    const three = session.styles.categories(layer.id, "node.color").find((c) => String(c.value) === "3");
    if (three === undefined) {
        throw new Error("Louvain drew no community 3");
    }
    await session.styles.setValueEntry(layer.id, "node.color", three.value as string | number | boolean, "#00AA00");
    await session.styles.settled();
    return layer.name;
}

/** A layer colored by Louvain's community: its category rows with community 3 recolored, and its menu open on "New layer for 3". */
export const LouvainCategories: Story = sceneStory(async ({ session }) => {
    const tab = await openStyle(await communitiesLayer(session));
    const popover = await openColorBinding(tab);
    await userEvent.click(within(popover).getByRole("button", { name: /Group 3 actions$/ }));
    await within(popover).findByRole("menuitem", { name: "New layer for Group 3" });
});

/**
 * A Louvain group's detail on the layer colored by community, opened by a click on its row: Name, its color, and a shape set for it
 * alone through "+ Set another property" (any property per group, not only color).
 */
export const LouvainGroupDetail: Story = sceneStory(async ({ session }) => {
    const tab = await openStyle(await communitiesLayer(session));
    const popover = await openColorBinding(tab);
    const name = popover.querySelector<HTMLElement>("[data-group-name]");
    if (name === null) {
        throw new Error("no group rows");
    }
    const group = name.firstChild?.textContent ?? "";
    await userEvent.click(name);
    const detail = await page().findByRole("group", { name: `${group} properties` });
    await userEvent.click(within(detail).getByRole("button", { name: `Set another property for ${group}` }));
    await userEvent.click(await page().findByRole("menuitem", { name: "Shape" }));
    const shape = await within(detail).findByRole("combobox", { name: new RegExp(`^${group} shape`) });
    await userEvent.click(shape);
    await userEvent.click(await page().findByRole("option", { name: /^Box/ }));
    await waitFor(() => {
        expect(within(detail).getByRole("combobox", { name: new RegExp(`^${group} shape`) })).toHaveValue("Box");
    });
});

/**
 * The Shape row of the layer colored by Louvain's community after one group was given a box: the one shape every other group keeps,
 * and a second line naming the group that differs.
 */
export const LouvainShapeForOneGroup: Story = sceneStory(async ({ session }) => {
    const tab = await openStyle(await communitiesLayer(session));
    const popover = await openColorBinding(tab);
    const name = popover.querySelector<HTMLElement>("[data-group-name]");
    if (name === null) {
        throw new Error("no group rows");
    }
    const group = name.firstChild?.textContent ?? "";
    await userEvent.click(name);
    const detail = await page().findByRole("group", { name: `${group} properties` });
    await userEvent.click(within(detail).getByRole("button", { name: `Set another property for ${group}` }));
    await userEvent.click(await page().findByRole("menuitem", { name: "Shape" }));
    const shape = await within(detail).findByRole("combobox", { name: new RegExp(`^${group} shape`) });
    await userEvent.click(shape);
    await userEvent.click(await page().findByRole("option", { name: /^Box/ }));
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Escape}");
    await within(tab).findByRole("button", { name: /^Node shape: Box for 1 group by / });
    await session.styles.settled();
});

/** Edge betweenness: an edge layer's Style tab. */
export const EdgeBetweenness: Story = sceneStory(async ({ runs }) => {
    await openStyle(runs["edge-betweenness"]);
});

/** Key people's Text "+": the kinds of text a node can carry. */
export const LabelsMenu: Story = sceneStory(async () => {
    const tab = await openStyle("Key people");
    await userEvent.click(within(tab).getByRole("button", { name: "Add to node text" }));
    await page().findByRole("menuitem", { name: /^Label/ });
});

/** A label entry on Key people reading the name. */
export const LabelEntry: Story = sceneStory(async () => {
    const tab = await openStyle("Key people");
    await addLabelOf(tab, "name");
});

/** Label settings open on Key people's name label: font, size, look and placement in one popover. */
export const LabelSettings: Story = sceneStory(async () => {
    const tab = await openStyle("Key people");
    await addLabelOf(tab, "name");
    await userEvent.click(await within(tab).findByRole("button", { name: /^Node label settings/ }));
    await page().findByRole("dialog", { name: "Node label" });
});

/** Key people's Shape "+": the options the layer does not set yet, Wireframe and Glow among them. */
export const ShapeMenu: Story = sceneStory(async () => {
    const tab = await openStyle("Key people");
    await userEvent.click(within(tab).getByRole("button", { name: "Add to node shape" }));
    await page().findAllByRole("menuitem", {});
});

/** Key people's Effects "+" > Shader: the one gallery, its search and the tiles. */
export const ShadersGallery: Story = sceneStory(async () => {
    const tab = await openStyle("Key people");
    await userEvent.click(within(tab).getByRole("button", { name: /^Add to node effects/ }));
    await userEvent.click(await page().findByRole("menuitem", { name: "Shader" }));
    await page().findByTestId("shader-gallery", {});
});

// Node models (issue #3396): models in the Shape field and a picture in Fill.

/**
 * A node models story, drawn with no experiment switched on, as a site whose site.json names none;
 * the page's own configuration is put back afterwards.
 * @param story - the story.
 * @param name - its name in the sidebar.
 * @returns the story.
 */
function nodeModelsStory(story: Story, name: string): Story {
    return {
        ...story,
        name,
        beforeEach: async () => {
            await siteFeatures([]);
            return async () => {
                resetSiteConfig();
                await loadSiteConfig();
            };
        },
    };
}

/**
 * Opens the Models pop-over on Key people by real input: Shape's "+", then the Shape list's
 * Model... entry.
 * @returns the Style tab and the pop-over.
 */
async function openModels(): Promise<{ tab: HTMLElement; models: HTMLElement }> {
    const tab = await openStyle("Key people");
    await userEvent.click(within(tab).getByRole("button", { name: "Add to node shape" }));
    await userEvent.click(await page().findByRole("menuitem", { name: "Shape" }));
    await userEvent.click(await within(tab).findByRole("button", { name: /^Node shape(,|$)/ }));
    // The list shows one section at a time: Model... is under Models.
    await userEvent.click(await page().findByRole("combobox", { name: "Node shape section" }));
    await userEvent.click(await page().findByRole("option", { name: "Models" }));
    await userEvent.click(await page().findByRole("option", { name: "Model..." }));
    return { tab, models: await page().findByRole("dialog", { name: "Models" }) };
}

/**
 * Draws Key people as the first sample model by real input, then waits until it is drawn.
 * @param session - the element's session.
 * @returns the Style tab.
 */
async function drawKeyPeopleAsSample(session: GraphSession): Promise<HTMLElement> {
    const [sample] = session.catalog.models();
    const { tab, models } = await openModels();
    await userEvent.click(within(models).getByRole("button", { name: sample.plainName }));
    await within(tab).findByRole("button", { name: `Node shape, ${sample.plainName}` });
    await waitFor(() => {
        expect(session.assets.states().find((c) => c.ref === sample.id)?.state).toBe("drawn");
    });
    return tab;
}

/** Key people drawn as a sample model, picked from the Shape list's Model... entry. */
export const ModelOnALayer: Story = nodeModelsStory(
    sceneStory(async ({ session }) => {
        await drawKeyPeopleAsSample(session);
    }),
    "Model on a layer",
);

/** Shape settings open on Key people's model: its model's lines. */
export const ModelSettingsOpen: Story = nodeModelsStory(
    sceneStory(async ({ session }) => {
        const tab = await drawKeyPeopleAsSample(session);
        await userEvent.click(within(tab).getByRole("button", { name: /^Node shape settings/ }));
        await page().findByRole("dialog", { name: "Node shape" });
    }),
    "Model settings",
);

/**
 * The Parts pop-over: Key people naming the car kit's police.glb added alone, as a saved project
 * whose picture moved names it, so the Shape field carries "1 missing" for Textures/colormap.png;
 * the chip opens the pop-over on that part.
 */
export const Parts: Story = nodeModelsStory(
    sceneStory(async ({ session }) => {
        const police = new Uint8Array(await (await fetch(policeUrl)).arrayBuffer());
        const record = await session.assets.add(new File([police], "police.glb", { type: "model/gltf-binary" }));
        const layer = session.styles.list().find((each) => each.name === "Key people");
        if (layer === undefined) {
            throw new Error("no Key people layer");
        }
        await session.styles.update(layer.id, { set: { ...layer.set, "node.model": record.id } });
        const tab = await openStyle("Key people");
        await userEvent.click(await within(tab).findByRole("button", { name: "police: 1 file missing" }));
        await page().findByRole("dialog", { name: "police.glb" });
    }),
    "Parts",
);

/**
 * Opens the Load custom model dialog on Key people by real input: the Models pop-over's Custom
 * model... button.
 * @returns the dialog.
 */
async function openCustomModel(): Promise<HTMLElement> {
    const { models } = await openModels();
    await userEvent.click(within(models).getByRole("button", { name: "Add custom model..." }));
    return page().findByRole("dialog", { name: "Load custom model" });
}

/**
 * Drops files on a target as the browser delivers a drag from the desktop: dragenter, dragover and
 * drop, each carrying the files. A page cannot start a drag of a file from the operating system,
 * so a story drops them this way; the file picker a button opens has no page to answer it here.
 * @param target - where they are dropped.
 * @param files - the files.
 */
function dropFiles(target: Element, files: File[]): void {
    const dataTransfer = new DataTransfer();
    for (const file of files) {
        dataTransfer.items.add(file);
    }
    for (const type of ["dragenter", "dragover", "drop"]) {
        target.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
}

/**
 * Loads files in the Load custom model dialog by dropping them on it.
 * @param dialog - the dialog.
 * @param files - the files.
 */
async function chooseInDialog(dialog: HTMLElement, files: File[]): Promise<void> {
    dropFiles(await within(dialog).findByTestId("custom-model"), files);
}

/**
 * The car kit's files, from the repository.
 * @param picture - the picture's file name ("colormap.png"), or none for police.glb alone.
 * @returns the files.
 */
async function carKit(picture?: string): Promise<File[]> {
    const police = new Uint8Array(await (await fetch(policeUrl)).arrayBuffer());
    const files = [new File([police], "police.glb", { type: "model/gltf-binary" })];
    if (picture !== undefined) {
        const colormap = new Uint8Array(await (await fetch(colormapUrl)).arrayBuffer());
        files.push(new File([colormap], picture, { type: "image/png" }));
    }
    return files;
}

/** The Load custom model dialog, empty: the file loader row (address, Choose file, Choose folder) left, the preview blank right. */
export const CustomModelEmpty: Story = nodeModelsStory(
    sceneStory(async () => {
        await openCustomModel();
    }),
    "Custom model, empty",
);

/** The dialog with police.glb and its picture loaded: Color and Files left, the live preview graphty-element draws right (drag to turn it) with Reset view in its corner, Name under it, its rotate buttons and Details. */
export const CustomModelLoaded: Story = nodeModelsStory(
    sceneStory(async () => {
        const dialog = await openCustomModel();
        await chooseInDialog(dialog, await carKit("colormap.png"));
        await within(dialog).findByRole("img", { name: /^police preview/ });
    }),
    "Custom model, loaded",
);

/**
 * The dialog with police.glb whose picture is named paint.png: Files lists the missing part first
 * with Use file, and the preview draws police with a plain stand-in for the picture.
 */
export const CustomModelMissingParts: Story = nodeModelsStory(
    sceneStory(async () => {
        const dialog = await openCustomModel();
        await chooseInDialog(dialog, await carKit("paint.png"));
        const files = await within(dialog).findByTestId("model-files");
        await within(files).findByRole("combobox", { name: "File for colormap.png" });
        await within(dialog).findByRole("img", { name: /^police preview/ });
    }),
    "Custom model, missing parts",
);

/** The dialog after an address that cannot be reached (a host that never resolves, so the picture is the same on every machine): why, under the address field. */
export const CustomModelUrlError: Story = nodeModelsStory(
    sceneStory(async () => {
        const dialog = await openCustomModel();
        const address = within(dialog).getByRole("textbox", { name: "Model address" });
        await userEvent.type(address, "https://example.invalid/no-such-model/police.glb{Enter}");
        // While it loads the dialog takes its two-column layout, so the field it comes back to is a new one.
        await waitFor(() => {
            const field = within(dialog).getByRole("textbox", { name: "Model address" });
            expect(field.getAttribute("aria-invalid")).toBe("true");
        });
    }),
    "Custom model, address error",
);

/** The dialog with police loaded and Model settings open: Up, Turn, Fit, Center, Sides, Light and Wireframe. */
export const CustomModelMoreOptions: Story = nodeModelsStory(
    sceneStory(async () => {
        const dialog = await openCustomModel();
        await chooseInDialog(dialog, await carKit("colormap.png"));
        await within(dialog).findByRole("img", { name: /^police preview/ });
        await userEvent.click(within(dialog).getByRole("button", { name: "Model settings" }));
        // Model settings open as a modal pop-over over the dialog, outside its tree.
        await page().findByRole("combobox", { name: /^Up, / });
        // However tall the settings grow, Add model stays in view: the top scrolls, the footer stays.
        const add = within(dialog).getByRole("button", { name: "Add model" }).getBoundingClientRect();
        expect(add.bottom).toBeLessThanOrEqual(window.innerHeight);
    }),
    "Custom model, more options",
);

/** The dialog with police loaded: the model's facts as a table under the preview, in a list that scrolls on its own. */
export const CustomModelDetails: Story = nodeModelsStory(
    storyOn(keyPeopleScene, async () => {
        const dialog = await openCustomModel();
        await chooseInDialog(dialog, await carKit("colormap.png"));
        await within(dialog).findByRole("img", { name: /^police preview/ });
        await within(await within(dialog).findByTestId("model-details")).findByRole("group", { name: "Format" });
    }),
    "Custom model, details",
);

/** The address police.glb is "downloaded" from in the loading story: a server that sends its first part and waits. */
const SLOW_MODEL = "https://models.example.com/slow/police.glb";

/**
 * Answers SLOW_MODEL with the first quarter of police.glb and then nothing more, the size known,
 * so the dialog shows a load a quarter of the way.
 */
async function serveSlowly(): Promise<void> {
    const police = new Uint8Array(await (await fetch(policeUrl)).arrayBuffer());
    const original = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (input, init) => {
        const to = input instanceof Request ? input.url : String(input);
        if (to !== SLOW_MODEL) {
            return original(input, init);
        }
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(police.subarray(0, Math.floor(police.byteLength / 4)));
            },
        });
        return Promise.resolve(
            new Response(stream, { status: 200, headers: { "content-length": String(police.byteLength) } }),
        );
    };
}

/** The dialog while an address loads: the file loader with Downloading, the bytes, Cancel load and the bar. */
export const CustomModelLoading: Story = nodeModelsStory(
    sceneStory(async () => {
        await serveSlowly();
        const dialog = await openCustomModel();
        await userEvent.type(within(dialog).getByRole("textbox", { name: "Model address" }), `${SLOW_MODEL}{Enter}`);
        await within(dialog).findByText(/ of /);
    }),
    "Custom model, loading",
);

/**
 * A fixture as a file, from the story server.
 * @param url - its URL.
 * @param name - the file's name.
 * @returns the file.
 */
async function fixtureFile(url: string, name: string): Promise<File> {
    return new File([await (await fetch(url)).arrayBuffer()], name);
}

/** The dialog with a binary PLY point cloud: the model drawn, and its Details. */
export const CustomModelPointCloud: Story = nodeModelsStory(
    sceneStory(async () => {
        const dialog = await openCustomModel();
        await chooseInDialog(dialog, [await fixtureFile(pointsPlyUrl, "points.ply")]);
        await within(dialog).findByRole("img", { name: /^points preview/ });
        await within(dialog).findByRole("region", { name: "Details" });
    }),
    "Custom model, point cloud",
);

/** The dialog with a PLY whose data is damaged past its header: accepted, but graphty-element cannot draw it. */
export const CustomModelDrawFailed: Story = nodeModelsStory(
    sceneStory(async () => {
        const dialog = await openCustomModel();
        await chooseInDialog(dialog, [await fixtureFile(damagedPlyUrl, "cube.ply")]);
        // The line under the loader says why graphty-element could not draw it.
        await within(dialog).findByTestId("model-refusal");
    }),
    "Custom model, draw failed",
);

/** The Main menu open on Add custom model..., which opens the dialog with no layer to write to. */
export const CustomModelMainMenu: Story = nodeModelsStory(
    sceneStory(async () => {
        await userEvent.click(page().getByRole("button", { name: "Main menu" }));
        await page().findByRole("menuitem", { name: "Add custom model..." });
    }),
    "Custom model, main menu",
);

/** The Models pop-over after police was added through the dialog: its picture tile under In this project. */
export const CustomModelProjectTile: Story = nodeModelsStory(
    sceneStory(async () => {
        await userEvent.click(page().getByRole("button", { name: "Main menu" }));
        await userEvent.click(await page().findByRole("menuitem", { name: "Add custom model..." }));
        const dialog = await page().findByRole("dialog", { name: "Load custom model" });
        await chooseInDialog(dialog, await carKit("colormap.png"));
        await within(dialog).findByRole("img", { name: /^police preview/ });
        await userEvent.click(within(dialog).getByRole("button", { name: "Add to project" }));
        await waitFor(() => {
            expect(page().queryByRole("dialog", { name: "Load custom model" })).toBeNull();
        });
        // "police added to the project" leaves after 6 s of real time, so the picture held it or
        // not by how long the rest took (#7905): dismissed by real input, it is never in the picture.
        await userEvent.click(await page().findByRole("button", { name: "Dismiss" }));
        await waitFor(() => {
            expect(page().queryByText("police added to the project")).toBeNull();
        });
        const { models } = await openModels();
        const own = within(models).getByRole("group", { name: "In this project" });
        const tile = within(own).getByRole("button", { name: "police" });
        await waitFor(() => {
            expect(tile.querySelector("img")).not.toBeNull();
        });
        // The pop-over focuses Box as it opens, before the tile pictures arrive, and a picture drawn
        // after the focus outline left one pixel of the outline's corner drawn either way. Once every
        // picture is decoded, the arrow keys take focus off Box and back, so the outline is drawn
        // last, the same on every run.
        await Promise.all([...models.querySelectorAll("img")].map(async (picture) => picture.decode()));
        const box = within(models).getByRole("button", { name: "Box" });
        await userEvent.keyboard("{ArrowRight}");
        await waitFor(() => {
            expect(document.activeElement).not.toBe(box);
        });
        await userEvent.keyboard("{ArrowLeft}");
        await waitFor(() => {
            expect(document.activeElement).toBe(box);
        });
    }),
    "Custom model, project tile",
);

/**
 * A picture on Key people (node-models design 13.7) by real input: Fill's "+" menu's Picture opens
 * the Picture pop-over, and the car kit's colormap.png chosen there draws on the layer's nodes.
 */
export const Picture: Story = nodeModelsStory(
    sceneStory(async ({ session }) => {
        const tab = await openStyle("Key people");
        // Key people sets its color: Fill's "+" offers the other fills, Image among them, in a menu.
        await userEvent.click(within(tab).getByRole("button", { name: "Add to node fill" }));
        await userEvent.click(await page().findByRole("menuitem", { name: "Image" }));
        const picture: HTMLElement = await page().findByRole("dialog", { name: "Picture" });
        const colormap = new Uint8Array(await (await fetch(colormapUrl)).arrayBuffer());
        dropFiles(within(picture).getByRole("button", { name: "Choose picture" }), [
            new File([colormap], "colormap.png", { type: "image/png" }),
        ]);
        await within(tab).findByLabelText("Node image, colormap");
        await waitFor(() => {
            expect(session.assets.list().some((r) => r.kind === "image" && r.state === "accepted")).toBe(true);
        });
    }),
    "Picture",
);

// Checkpoint 3: the Values tab and Graph settings.

/** Degree's Values: its histogram with minimum, median and maximum. */
export const DegreeValues: Story = sceneStory(async ({ runs }) => {
    await clickRow(runs.degree);
    await clickTab("Values");
    await page().findByTestId("values-spread", {});
});

/** Values of the layer colored by Louvain's community: its groups, largest first. */
export const LouvainValues: Story = sceneStory(async ({ session }) => {
    await clickRow(await communitiesLayer(session));
    await clickTab("Values");
    await page().findByText("Groups, largest first", {});
});

/** The route's Values: its nodes in order. */
export const RouteValues: Story = sceneStory(async ({ runs }) => {
    await clickRow(runs["shortest-path"]);
    await clickTab("Values");
    await page().findByRole("group", { name: "Nodes in order" });
});

/** Graph settings in 2D: the label rules and the highlight color. */
export const GraphSettings: Story = sceneStory(async () => {
    await userEvent.click(page().getByRole("button", { name: "Graph settings" }));
    // The Labels section's lines show in every view.
    await page().findByRole("checkbox", { name: "Hide overlaps" });
});

// College football: a number column that names groups, painted one color per value.

/**
 * Opens College football (115 teams; `value` is each team's conference, coded 0 to 11) from the
 * start screen, on a circle so every capture draws the same picture.
 * @param canvasElement - the story's root.
 * @returns the element.
 */
async function loadFootball(canvasElement: HTMLElement): Promise<GraphtyElement> {
    await userEvent.click(await page().findByRole("button", { name: sampleTile("College football") }));
    await customElements.whenDefined("graphty-element");
    const element = await waitFor(() => {
        const found = canvasElement.querySelector("graphty-element");
        expect(found).not.toBeNull();
        return found as GraphtyElement;
    });
    // The open is finished when the sample's one undo step holds the project's name too (open.ts
    // names it last, issue #796): before that, the switch to 2D below would land inside the opening.
    await waitFor(() => {
        const { history } = element.session;
        expect(element.session.data.statistics().nodeCount).toBe(115);
        expect(history.pending.length).toBe(0);
        expect(history.steps.length).toBe(1);
        expect(element.session.config.name).toBe("College football");
    });
    await element.session.layout.setDimension("2d");
    await element.session.layout.set("circular");
    await element.session.styles.settled();
    // A layout change frames the camera on later frames: wait for the framing to land.
    await element.waitForStableFrame();
    return element;
}

/**
 * A new layer named Conference, its node color varying by the conference code with one color per
 * value, all through the panel: "+" > Layer named Conference, the color's link in Fill's settings, the value, the pill's
 * Scale "One color per value". The binding popover is left open.
 */
export const FootballConference: Story = {
    ...freshStore(),
    play: async ({ canvasElement }) => {
        const element = await loadFootball(canvasElement);
        const { session } = element;
        const before = new Set(session.styles.list().map((l) => l.id));
        await userEvent.click(page().getByRole("button", { name: "Add a layer or a folder" }));
        await userEvent.click(await page().findByRole("menuitem", { name: "Layer" }));
        await page().findByRole("textbox", { name: "Layer name" });
        await userEvent.keyboard("{Control>}a{/Control}Conference{Enter}");
        const tab: HTMLElement = await page().findByTestId("style-tab", {});
        await userEvent.click(within(tab).getByRole("button", { name: "Add to node fill" }));
        const colorLine = (): HTMLElement | null =>
            (page().getByTestId("style-tab") as HTMLElement).querySelector('.ws-row[data-line="node.color"]');
        // Fill's "+" lists its things in a menu: Fill is the color.
        await userEvent.click(await page().findByRole("menuitem", { name: "Fill" }));
        const box: HTMLElement = await waitFor(() => {
            const found = colorLine();
            expect(found).not.toBeNull();
            return found as HTMLElement;
        });
        // The link is on the color's line in Fill's "..." settings.
        await clickRowLink(box, "Node color by attribute");
        // The picker names each attribute by its name alone (#8739).
        const search = await page().findByRole("combobox", { name: "Find an attribute" });
        const picker = (search as HTMLElement).closest<HTMLElement>(".cm-quick-actions") ?? document.body;
        await userEvent.click(await within(picker).findByRole("option", { name: /^value(,|$)/ }));
        const made = await waitFor(() => {
            const layer = session.styles
                .list()
                .find((l) => !before.has(l.id) && l.encode?.["node.color"] !== undefined);
            expect(layer).toBeDefined();
            return layer as NonNullable<typeof layer>;
        });
        await within(page().getByRole("tree", { name: "Style layers" })).findByRole("treeitem", {
            name: /^Conference, /,
        });

        const styleTab = await openStyle("Conference");
        const popover = await openColorBinding(styleTab);
        await userEvent.click(within(popover).getByRole("combobox", { name: /^Scale/ }));
        await userEvent.click(await page().findByRole("option", { name: /^One color per value/ }));
        await waitFor(() => {
            const binding = session.styles.get(made.id)?.encode?.["node.color"];
            expect(binding !== undefined && "by" in binding ? binding.scale : undefined).toBe("ordinal");
        });
        await within(popover).findByRole("combobox", { name: /^Palette/ });
        await element.waitForStableFrame();
    },
};

/**
 * Style panel v2: Everything's node tab, every section a header with its rule and "+", the layer's
 * things as rows with their common lines.
 */
export const StylePanelV2: Story = {
    ...sceneStory(async () => {
        await openStyle("Everything");
        await page().findByRole("heading", { level: 3, name: "Shape" });
    }),
    name: "Style panel v2",
};
