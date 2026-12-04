// Import algorithms to trigger side-effect registration
import "../../src/algorithms";

import type { Meta, StoryObj } from "@storybook/web-components-vite";

import { paletteDescriptor } from "../../src/catalog/palettes";
import type { LayerSpec } from "../../src/catalog/types";
import {
    assertAlgorithmPainted,
    assertDistinctPicture,
    assertDrawnVariety,
    assertEdgeVariety,
    assertGraphLoaded,
    assertGroupsDrawnDifferently,
    type Drawn,
    drawn,
    holds,
    renderedElement,
} from "../assertions";
import { catSocialNetwork2Url } from "../datasets";
import { eventWaitingDecorator, renderFn, type StoryArgs, storySetup, waitForGraphSettled } from "../helpers";

export type Story = StoryObj<StoryArgs>;

/**
 * Base meta configuration for algorithm stories (without title)
 * Each story file should spread this and add the title property
 */
export const algorithmMetaBase: Omit<Meta, "title"> = {
    component: "graphty-element",
    // REQUIRED, not decoration. `setup` is a convention understood by exactly one function --
    // `renderFn`, which turns it into element properties and style layers -- and it is not an
    // element property. Storybook's default web-components renderer assigns every arg as a
    // property, so without this line `element.setup = {...}` lands on the element and is ignored:
    // no algorithm runs, no layer is added, and the layout runs with the element's default of
    // zero pre-steps, which is an unsettled physics layout and a different picture every frame.
    // The argument this replaced -- `styleTemplate` -- WAS a real element property, which is why
    // these stories worked before the migration with no render function at all.
    render: renderFn,
    decorators: [eventWaitingDecorator],
    parameters: {
        controls: { exclude: /^(#|_)/ },
        chromatic: {
            delay: 500, // Allow Babylon.js render frames to complete
        },
    },
    args: {
        dataSource: "json",
        dataSourceConfig: {
            data: catSocialNetwork2Url,
        },
        layout: "ngraph",
        layoutConfig: {
            seed: 42, // Fixed seed for consistent layouts in visual tests
        },
        setup: storySetup({
            preSteps: 8000, // Extra preSteps for ngraph physics layout
        }),
    },
};

/**
 * Helper function for algorithm stories
 * Creates a story that runs an algorithm and applies its suggested styles
 *
 * `readerLayers` are the story's OWN layers, sitting beneath the algorithm's. Muting what an
 * algorithm did not select is a reader's choice and must not ship in suggestedStyles -- see
 * CLAUDE.md "### Algorithm Styles" -- so a story that wants the rest dimmed asks for it here.
 *
 * ORDER IS EVERYTHING HERE. The reader's layers are added first and the algorithm's suggestion
 * after them, because a layer later in the stack paints over a layer earlier in it -- so a story
 * that dims every edge and then runs a route algorithm shows the route over the dimmed rest,
 * which is the picture it is asking for.
 */
interface AlgorithmStoryExpectations {
    /** The nodes the story's data declares, when it is not the cat network's twenty. */
    readonly nodes?: number;
    /** The edges the story's data declares, when it is not the cat network's twenty-nine. */
    readonly edges?: number;
    /** Which drawn property the algorithm's picture varies, when it varies one. */
    readonly varies?: "hex" | "radius";
    /** How many different values of it the picture must hold. */
    readonly atLeast?: number;
    /** Which kind of element this algorithm's own layer paints: a route and a tree paint edges. */
    readonly paints?: "node" | "edge" | "either";
    /** How many of them it must paint. */
    readonly paintsAtLeast?: number;
    /** How many different edge appearances the picture must hold, for a story that dims the rest. */
    readonly edgeVariety?: number;
    /**
     * Whether this story's picture must differ from its siblings'.
     *
     * False for a pair that draws the same picture BY DEFINITION: Kruskal and Prim compute the
     * same minimum spanning tree of the same graph, so two identical pictures there is the
     * correct answer rather than two stories that have collapsed onto each other.
     */
    readonly distinct?: boolean;
    /** The reader's own layers, beneath the algorithm's. */
    readonly readerLayers?: readonly LayerSpec[];
    /**
     * Size the nodes by the run as well as color them, over this node size range.
     *
     * A node metric suggests a color and no size, so a story that wants both asks for it the way
     * a consumer does: `{ algorithm, style: { size: [min, max] } }` in the load-time list.
     */
    readonly size?: readonly [min: number, max: number];
    /**
     * The ramp the run's color suggestion paints from, as 1.x drew each centrality in its own
     * palette: `{ algorithm, style: { palette } }` in the load-time list. The node the run ranks
     * first must be drawn in the palette's last color.
     */
    readonly palette?: string;
    /** `false` asks the run for no color, so only its size is drawn: `style: { color: false }`. */
    readonly color?: false;
    /**
     * `"wrap"` asks a partition run to key each group's color on its own number, as 1.x did:
     * `style: { palette, overflow: "wrap" }`. Every node must be drawn in color (group mod N) of
     * the palette, so groups N apart share a color.
     */
    readonly overflow?: "wrap";
    /**
     * The exact grouping a community story must draw: every node in one group shares one color
     * and no two groups share one. Name every node, so a group that splits or merges fails.
     */
    readonly groups?: Readonly<Record<string, readonly string[]>>;
    /** The algorithm's options, such as the seed a randomized method needs to draw the same picture every time. */
    readonly params?: Readonly<Record<string, unknown>>;
}

export const createAlgorithmStory = (
    algorithmId: string,
    expectations: AlgorithmStoryExpectations | readonly LayerSpec[] = {},
): Story => {
    const asked: AlgorithmStoryExpectations = Array.isArray(expectations)
        ? { readerLayers: expectations as readonly LayerSpec[] }
        : (expectations as AlgorithmStoryExpectations);
    const { readerLayers, size, params, palette, color, overflow } = asked;
    const style = {
        ...(size === undefined ? {} : { size }),
        ...(palette === undefined ? {} : { palette }),
        ...(color === undefined ? {} : { color }),
        ...(overflow === undefined ? {} : { overflow }),
    };
    const styled = Object.keys(style).length > 0;

    return {
        args: {
            setup: storySetup({
                algorithms: [
                    !styled && params === undefined
                        ? algorithmId
                        : {
                              algorithm: algorithmId,
                              ...(styled ? { style } : {}),
                              ...(params === undefined ? {} : { params }),
                          },
                ],
                preSteps: 8000, // Extra preSteps for ngraph physics layout
            }),
            runAlgorithmsOnLoad: true,
        },
        play: async ({ canvasElement }) => {
            // The algorithm's colors do NOT wait for this: the load-time run paints as soon as it
            // finishes, while the layout is still moving (test/browser/algorithms-on-load-options
            // pins it). This wait is the story's own, so the reader's layers and the re-applied
            // suggestion below land on a settled picture the assertions can read (issue #35).
            await waitForGraphSettled(canvasElement);

            // Get the graphty-element
            const { graph, session } = await renderedElement(
                canvasElement,
                `${algorithmId}: the story rendered no <graphty-element> at all`,
            );

            // The reader's layers go in first, so the algorithm's layer paints over them.
            for (const layer of readerLayers ?? []) {
                await session.styles.add(layer);
            }

            // ASSERTED, NOT DISCARDED. Graph.applySuggestedStyles returns false when no finished
            // run of this algorithm has anything per element to paint -- which is to say, when
            // this story is a picture of the element's own defaults with no algorithm in it. All
            // twenty-seven of these stories called it as a bare statement and passed either way.
            // A run started with `style: { size }` suggests its size as well as its color, so
            // this puts both back on top of the reader's layers.
            const applied = graph.applySuggestedStyles(algorithmId);

            await holds(
                applied,
                `${algorithmId}: applySuggestedStyles returned false, so no finished run of this algorithm ` +
                    "had anything to paint and this story is a picture of the element's defaults",
            );

            const scene = await drawn(canvasElement, `Algorithms ${algorithmId}`);

            await assertGraphLoaded(scene, { nodes: asked.nodes ?? 20, edges: asked.edges ?? 29 });
            await assertAlgorithmPainted(scene, algorithmId, {
                paints: asked.paints,
                atLeast: asked.paintsAtLeast,
            });

            if (asked.varies !== undefined) {
                await assertDrawnVariety(scene, asked.varies, asked.atLeast ?? 3);
            }

            if (size !== undefined) {
                await assertSizedBy(scene, algorithmKey(algorithmId), size);
            }

            if (palette !== undefined && overflow === "wrap") {
                await assertWrappedFrom(scene, palette);
            } else if (palette !== undefined) {
                await assertPaintedFrom(scene, algorithmKey(algorithmId), palette);
            }

            if (color === false) {
                const hexes = new Set(scene.nodes.map((node) => node.hex));

                await holds(
                    hexes.size === 1,
                    `${algorithmId}: asked for no color, so every node keeps one color, and they are drawn in ` +
                        `${String(hexes.size)} -- [${[...hexes].join(", ")}]`,
                );
            }

            if (asked.groups !== undefined) {
                const named = Object.values(asked.groups).flat().length;

                await holds(
                    named === scene.nodes.length,
                    `${algorithmId}: the story names ${String(named)} grouped nodes and drew ${String(scene.nodes.length)}`,
                );
                await assertGroupsDrawnDifferently(scene, "hex", asked.groups);
            }

            if (asked.edgeVariety !== undefined) {
                await assertEdgeVariety(scene, asked.edgeVariety);
            }

            if (asked.distinct !== false) {
                await assertDistinctPicture(scene, "Algorithms");
            }
        },
    };
};

/**
 * The catalog key a `namespace:type` story address names, such as "hits" for "graphty:hits".
 * @param algorithmId - The story's address.
 * @returns The key `session.runs.start` takes.
 */
function algorithmKey(algorithmId: string): string {
    return algorithmId.replace(/^graphty:/, "");
}

/**
 * The nodes are drawn at a range of sizes set by one run, read off the meshes the renderer draws.
 *
 * At least four distinct sizes, the node the run ranks first drawn the largest, and the largest
 * about `max / min` times the smallest -- so a size layer the style model holds and the renderer
 * never applies fails here, and so does a size that follows some other field.
 * @param scene - What the story drew.
 * @param algorithm - The catalog key of the run the sizes follow, such as "pagerank".
 * @param range - The node size range the story asked for.
 */
export async function assertSizedBy(
    scene: Drawn,
    algorithm: string,
    range: readonly [min: number, max: number],
): Promise<void> {
    const run = scene.session.runs
        .list()
        .find((entry) => entry.algorithm === algorithm && entry.status === "succeeded");
    const top = run?.result?.ranking("value", 1)[0];

    await holds(top !== undefined, `${scene.story}: no ${algorithm} run succeeded, so nothing sizes the nodes`);
    await assertDrawnVariety(scene, "radius", 4);

    const radii = scene.nodes.map((node) => node.radius);
    const largest = Math.max(...radii);
    const smallest = Math.min(...radii);
    const topNode = scene.nodes.find((node) => node.id === String(top?.id));

    await holds(
        topNode?.radius === largest,
        `${scene.story}: ${algorithm} ranks ${String(top?.id)} first, which is drawn at radius ` +
            `${String(topNode?.radius)} while the largest node is ${String(largest)}`,
    );
    await holds(
        largest / smallest >= 0.9 * (range[1] / range[0]),
        `${scene.story}: asked for sizes ${String(range[0])} to ${String(range[1])} and the largest node is ` +
            `only ${(largest / smallest).toFixed(2)} times the smallest`,
    );
}

/**
 * The run's color follows the palette the story asked for, read off the meshes the renderer draws:
 * the node the run ranks first is drawn in the palette's last color, as a linear ramp over the
 * measured extent puts the highest value there. The default ramp, or any other palette, fails.
 * @param scene - What the story drew.
 * @param algorithm - The catalog key of the run, such as "degree".
 * @param palette - The palette id the story asked for.
 */
async function assertPaintedFrom(scene: Drawn, algorithm: string, palette: string): Promise<void> {
    const colors = paletteDescriptor(palette)?.colors ?? [];
    const run = scene.session.runs
        .list()
        .find((entry) => entry.algorithm === algorithm && entry.status === "succeeded");
    const top = run?.result?.ranking("value", 1)[0];
    const topNode = scene.nodes.find((node) => node.id === String(top?.id));
    const expected = colors.at(-1)?.toLowerCase();

    await holds(
        expected !== undefined && topNode?.hex?.toLowerCase() === expected,
        `${scene.story}: asked for the ${palette} palette, so ${String(top?.id)}, which ${algorithm} ranks ` +
            `first, should be drawn ${String(expected)}, and it is drawn ${String(topNode?.hex)}`,
    );
}

/**
 * Every node is drawn in the palette color its group's own number picks, read off the meshes the
 * renderer draws: group v in color v mod N. Coloring by size order, folding groups into a gray or
 * continuing past the palette all fail here.
 * @param scene - What the story drew.
 * @param palette - The palette id the story asked for.
 */
async function assertWrappedFrom(scene: Drawn, palette: string): Promise<void> {
    const colors = (paletteDescriptor(palette)?.colors ?? []).map((color) => color.toLowerCase());
    // A 1.x key such as "scc" starts the catalog algorithm it now names ("components"), so the run
    // is found by the group it published rather than by its key.
    const run = scene.session.runs
        .list()
        .find((entry) => entry.status === "succeeded" && entry.result?.fields.some((each) => each.name === "group"));
    const wrong = scene.nodes.flatMap((node) => {
        const group = Number(run?.result?.node(node.id)?.group);
        const expected = colors[group % colors.length];

        return node.hex?.toLowerCase() === expected ? [] : [`${node.id} (group ${String(group)}): ${String(node.hex)}`];
    });

    await holds(
        colors.length > 0 && wrong.length === 0,
        `${scene.story}: asked for ${palette} keyed on each group's number, and these nodes are drawn in ` +
            `another color: ${wrong.join("; ")}`,
    );
}

// Re-export helpers for convenience
export { storySetup, waitForGraphSettled } from "../helpers";
