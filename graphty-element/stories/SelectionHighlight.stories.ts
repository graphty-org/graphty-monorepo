/**
 * What a selected node looks like, and how a consumer changes it.
 *
 * In 1.x a host restyled the selection through `SelectionManager.setSelectionStyleLayer`. 2.0
 * drew a gold halo from three constants and published no door at all: the halo is deliberately
 * outside the layer stack, so it could not be reached by adding a layer either. These stories
 * pin the door that replaces it -- `element.selectionStyle`, merged over what is already set and
 * effective on a selection that is already on screen.
 *
 * Each story SELECTS a node in its play function, because a halo nobody has asked for is a halo
 * nobody can see. The picture is the point.
 */

import type { Meta, StoryObj } from "@storybook/web-components-vite";

import type { GraphSelectionStyleInput } from "../src/config";
import type { Graphty } from "../src/graphty-element";
// Importing the module is what defines the <graphty-element> custom element, so this line is
// load-bearing even though only the type is named.
import { nodeInternals } from "../src/Node";
import { assertGraphLoaded, type Drawn, drawn, eventually, holds, renderedElement } from "./assertions";
import { eventWaitingDecorator, setLayoutPreSteps, waitForGraphSettled } from "./helpers";

/** Five nodes, far enough apart that a halo around one is a halo around one. */
const NODES = [{ id: "alpha" }, { id: "beta" }, { id: "gamma" }, { id: "delta" }, { id: "epsilon" }];

/** A path through them. */
const EDGES = [
    { src: "alpha", dst: "beta" },
    { src: "beta", dst: "gamma" },
    { src: "gamma", dst: "delta" },
    { src: "delta", dst: "epsilon" },
];

/** The node every story selects, so the pictures differ only in the halo. */
const SELECTED = "gamma";

/** What a story's args carry: the element's properties plus the highlight to set. */
interface HighlightArgs {
    /** What a selected node should look like, or undefined to leave the element's own. */
    selectionStyle?: GraphSelectionStyleInput;
    /** The shape every node is drawn in, or undefined for the element's own. */
    shape?: "box";
}

/**
 * Build the element for one of these stories.
 *
 * Its own render rather than the shared one, because `selectionStyle` is a property of the
 * element rather than a style channel, and the shared render forwards channels.
 * @param args - What the story asked for.
 * @returns The element.
 */
function render(args: HighlightArgs): Element {
    const element = document.createElement("graphty-element");

    // Stepped before the first frame under visual capture, so the snapshot is the same picture twice.
    setLayoutPreSteps(element, 2000);

    if (args.selectionStyle) {
        element.selectionStyle = args.selectionStyle;
    }

    if (args.shape) {
        // Through a style layer, like any node appearance. Queued until the element is ready.
        void element.session.styles.add({
            name: `every node a ${args.shape}`,
            target: "node",
            selector: { match: "everything" },
            set: { "node.shape": args.shape },
        });
    }

    element.nodeData = NODES;
    element.edgeData = EDGES;
    element.layout = "ngraph";
    element.layoutConfig = { seed: 42 };

    // SELECTED BY THE STORY ITSELF, not only by its play function. A halo nobody has asked for is
    // a halo nobody can see, so a story about what a selected node looks like that waits for an
    // interaction shows an unselected graph -- to a reader opening it, and to the visual
    // regression snapshot, which would then be a picture of nothing this story is about.
    element.addEventListener("graph-settled", () => {
        element.selectNode(SELECTED);
    });

    return element;
}

const meta: Meta = {
    title: "Styles/Selection Highlight",
    component: "graphty-element",
    render: render,
    decorators: [eventWaitingDecorator],
    parameters: {
        chromatic: { delay: 800 },
    },
};
export default meta;

type Story = StoryObj<HighlightArgs>;

/**
 * Settle the story, select the node, and read back what the scene is drawing.
 * @param canvasElement - Where the story rendered.
 * @param story - The story's name, for the failure message.
 * @returns The scene, with the node selected.
 */
async function selected(canvasElement: HTMLElement, story: string): Promise<Drawn> {
    await waitForGraphSettled(canvasElement);

    const scene = await drawn(canvasElement, `Styles/Selection Highlight ${story}`);
    await assertGraphLoaded(scene, { nodes: 5, edges: 4 });

    scene.element.selectNode(SELECTED);
    // The halo reaches the frame: the picture once the selection has been drawn.
    await scene.element.waitForStableFrame();

    return scene;
}

/**
 * The halo on screen: the visible instance, never the cached source mesh.
 *
 * The mesh cache keeps the source beside the instances, hidden and parked ten thousand units
 * below the graph, so a search by name alone finds the source and reports its unscaled size.
 * @param scene - The scene to read.
 * @returns The color, opacity and drawn size of the halo, or null when none is drawn.
 */
function haloOnScreen(scene: Drawn): { color: string; alpha: number; clearance: number } | null {
    // A selected node is marked by the ring outside its border (node.outerBorder*).
    const node = scene.graph.getNode(SELECTED);
    const ring = node === undefined ? null : nodeInternals.drawn(node).outerBorder;
    const mesh = ring !== null && !ring.isDisposed() && ring.isEnabled() ? ring : undefined;
    const material = mesh?.material;

    if (!mesh || !material || !node || !("emissiveColor" in material)) {
        return null;
    }

    const lit = material as unknown as { emissiveColor: { toHexString: () => string }; alpha: number };
    const of = (target: {
        getBoundingInfo: () => { boundingBox: { extendSizeWorld: { x: number; y: number; z: number } } };
    }): number => {
        const extent = target.getBoundingInfo().boundingBox.extendSizeWorld;

        // the ring is flat across the view: measured across it, as the node is
        return Math.max(extent.x, extent.y);
    };

    // MEASURED AGAINST THE NODE, never as a raw scaling number: a halo drawn smaller than the
    // node it rings sits inside it and is invisible, while a raw scaling of 1.45 still looks
    // correct.
    return {
        color: lit.emissiveColor.toHexString(),
        alpha: lit.alpha,
        clearance: of(mesh) / of({ getBoundingInfo: () => node.drawnBoundingInfo }),
    };
}

/**
 * Assert the halo on screen looks the way the story says it does.
 * @param scene - The scene to read.
 * @param want - The color, opacity and drawn size expected.
 */
async function assertHalo(
    scene: Drawn,
    want: { color: string; alpha: number; clearance: number | undefined },
): Promise<void> {
    const halo = haloOnScreen(scene);

    await holds(halo !== null, `${scene.story}: a node is selected and no halo is drawn anywhere in the scene`);

    const drawnHalo = halo as { color: string; alpha: number; clearance: number };

    await holds(
        drawnHalo.color.toUpperCase() === want.color.toUpperCase(),
        `${scene.story}: the halo is drawn ${drawnHalo.color}, not ${want.color}`,
    );
    await holds(
        Math.abs(drawnHalo.alpha - want.alpha) < 0.001,
        `${scene.story}: the halo is drawn at opacity ${String(drawnHalo.alpha)}, not ${String(want.alpha)}`,
    );
    await holds(
        // the ring's outer edge is a polygon round the circle, its corners a little past it: 2 percent
        want.clearance === undefined || Math.abs(drawnHalo.clearance / want.clearance - 1) < 0.02,
        `${scene.story}: the ring is drawn at ${String(drawnHalo.clearance)} times the node's own radius, ` +
            `not ${String(want.clearance)}`,
    );
    await holds(
        drawnHalo.clearance > 1,
        `${scene.story}: the halo is drawn inside the node it rings, so nobody can see it`,
    );
}

/** The halo an element nobody has configured draws: solid dark gold, 3:1 or better on light and dark canvases (#811). */
export const Default: Story = {
    play: async ({ canvasElement }) => {
        const scene = await selected(canvasElement, "Default");

        await assertHalo(scene, { color: "#A67C00", alpha: 1, clearance: 1.45 });
    },
};

/** The halo in a color of the consumer's own. */
export const Color: Story = {
    args: { selectionStyle: { color: "#00BCD4" } },
    play: async ({ canvasElement }) => {
        const scene = await selected(canvasElement, "Color");

        // The scale and the opacity are untouched: the setting is merged, not replaced.
        await assertHalo(scene, { color: "#00BCD4", alpha: 1, clearance: 1.45 });
    },
};

/** A halo that stands much further clear of the node. */
export const Scale: Story = {
    args: { selectionStyle: { scale: 2.6 } },
    play: async ({ canvasElement }) => {
        const scene = await selected(canvasElement, "Scale");

        await assertHalo(scene, { color: "#A67C00", alpha: 1, clearance: 2.6 });
    },
};

/** A see-through halo rather than the solid default. */
export const Opacity: Story = {
    args: { selectionStyle: { color: "#E91E63", opacity: 0.85 } },
    play: async ({ canvasElement }) => {
        const scene = await selected(canvasElement, "Opacity");

        await assertHalo(scene, { color: "#E91E63", alpha: 0.85, clearance: 1.45 });
    },
};

/** A selection already on screen, restyled where the reader can see it happen. */
export const RestyledWhileSelected: Story = {
    play: async ({ canvasElement }) => {
        const scene = await selected(canvasElement, "RestyledWhileSelected");

        await assertHalo(scene, { color: "#A67C00", alpha: 1, clearance: 1.45 });

        const element = await renderedElement(canvasElement, "RestyledWhileSelected: no <graphty-element> rendered");
        element.selectionStyle = { color: "#7CB342", scale: 2, opacity: 0.7 };
        // The new style reaches the halo on a later pass, and the stable frame is the one that draws it.
        await element.waitForStableFrame();

        await assertHalo(scene, { color: "#7CB342", alpha: 0.7, clearance: 2 });
    },
};

/**
 * A selected EDGE: the line keeps its own paint down the middle, with a solid band of the edge
 * selection color drawn behind it on both sides -- `edgeColor`, `edgeScale` and `edgeOpacity`,
 * the edge's own three settings, because a pale see-through band beside a thin line vanishes.
 */
export const SelectedEdge: Story = {
    render: (args: HighlightArgs) => {
        const element = render(args) as Graphty;

        // The edge into the node the other stories select, in place of that node.
        element.addEventListener("graph-settled", () => {
            const edge = [...element.graph.getDataManager().edges.values()].find(
                (candidate) => candidate.srcId === "beta" && candidate.dstId === SELECTED,
            );

            if (edge) {
                void element.graph.select({ nodes: [], edges: [edge.id] });
            }
        });

        return element;
    },
    play: async ({ canvasElement }) => {
        await waitForGraphSettled(canvasElement);
        const element = await renderedElement(canvasElement, "SelectedEdge: no <graphty-element> rendered");
        // The render function selects the edge once the graph has settled.
        await eventually(() => element.session.selection.edges.length > 0, "SelectedEdge: the edge was never selected");
        await element.waitForStableFrame();

        const { selection } = element.session;
        await holds(
            selection.edges.length === 1 && selection.nodes.length === 0,
            `SelectedEdge: the selection is ${String(selection.nodes.length)} nodes and ` +
                `${String(selection.edges.length)} edges, not the one edge`,
        );
    },
};

/**
 * The ring around a box: a box outline around the selected node, never a sphere behind it. The
 * ring follows the node's own outline, so a box's corners are ringed too (issue #2643).
 */
export const Box: Story = {
    args: { shape: "box" },
    play: async ({ canvasElement }) => {
        const scene = await selected(canvasElement, "Box");

        await holds(scene.graph.getNode(SELECTED)?.shapeType === "box", "Box: the selected node is drawn as a box");

        // A box's ring follows its outline, corners included: it stands clear of the box, by no radius
        // a sphere's scale names.
        await assertHalo(scene, { color: "#A67C00", alpha: 1, clearance: undefined });
    },
};
