/**
 * @file An `Edge` built for an edge row stored with no `Edge` while a style pass is part way through
 * does not keep the half-painted look (issue #10885).
 *
 * The edge side of issue #9414 (`a-row-built-during-a-repaint.test.ts`): a row's paint read while a
 * pass is painting pairs the mesh key from before the pass with a style from the middle of it, and
 * an `Edge` built from that pair kept it. `StylePainter.settledEdgePaint` refuses that read and
 * queues the row, so the frame after the pass draws it.
 *
 * HOW THE TEST FORCES THAT ORDER. The rows are drawn as row lines (an `Edge` built for one takes its
 * paint at once), then the render loop is stopped, so no frame draws the pass. A whole-graph pass is started with the clock stubbed so every slice yields, and the edges are
 * built at the yield where the bottom layer has painted them and the top one has not.
 */

import { afterEach, assert, describe, it, vi } from "vitest";

import { operationQueueOf } from "../../src/Graph";
import { Graphty } from "../../src/graphty-element";
import { dataManagerInternals } from "../../src/managers/DataManager";

/** Where the element is mounted, kept so the test can take it down again. */
let container: HTMLDivElement | null = null;

/**
 * Mount a `<graphty-element>` on the batched render path and wait until its graph is live.
 * @returns The mounted element.
 */
async function mount(): Promise<Graphty> {
    container = document.createElement("div");
    container.style.width = "480px";
    container.style.height = "360px";
    document.body.appendChild(container);

    const mounted = document.createElement("graphty-element");
    assert.instanceOf(mounted, Graphty, "importing the package is what defines the custom element");
    mounted.style.width = "100%";
    mounted.style.height = "100%";
    mounted.style.display = "block";
    container.appendChild(mounted);

    await vi.waitFor(() => {
        assert.isTrue(mounted.graph.initialized, "the element finished initialising");
    });
    await operationQueueOf(mounted.graph).waitForCompletion();
    mounted.graph.setRenderPath("batched");

    return mounted;
}

const NODES = ["a", "b", "c"].map((id, at) => ({ id, position: { x: at * 3, y: 0, z: 0 } }));
const EDGES = [
    { src: "a", dst: "b" },
    { src: "b", dst: "c" },
    // A row a style hides, which an `Edge` built mid-pass must not draw before the pass ends.
    { src: "c", dst: "a", hidden: true },
];

/**
 * Whether an edge is one of the rows no layer hides.
 * @param edge - The edge.
 * @param edge.srcId - Its source node's id.
 * @returns True for every edge but the one from "c".
 */
function shown(edge: { srcId: unknown }): boolean {
    return edge.srcId !== "c";
}

describe("an edge built while a style pass is painting", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        container?.remove();
        container = null;
    });

    it("is drawn from what the pass announces", async () => {
        const element = await mount();
        const { graph, session } = element;
        const painter = graph.getStylePainter();
        const manager = graph.getDataManager();
        dataManagerInternals.storeEdgesUnbuilt(manager, true);

        await graph.setLayout("fixed");
        const defaults = await session.styles.add({
            name: "Defaults",
            target: "edge",
            selector: { match: "everything" },
            set: { "edge.arrowHead": "box" },
        });
        await session.styles.add({
            name: "Values",
            target: "edge",
            selector: { match: "everything" },
            // A channel that keys no mesh, so the row's paint is built for the row and not shared by its look.
            set: { "edge.arrowHead": "normal", "edge.labelColor": "#ff0000" },
        });

        await session.styles.add({
            name: "Hidden",
            target: "edge",
            selector: { match: "expression", where: "data.hidden == `true`" },
            set: { "edge.visible": false },
        });

        await session.data.addNodes(NODES);
        await session.data.addEdges(EDGES);
        await operationQueueOf(graph).waitForCompletion();
        // Each row is drawn as a row line, the look an `Edge` built for it takes at once.
        const lines = graph.getEdgeRowLines();
        await vi.waitFor(() => {
            assert.isTrue(lines?.has(0) === true && lines.has(1), "a frame drew both rows as row lines");
        });
        // No frame from here on: what the pass paints reaches the rows only through the `Edge`s built mid-pass.
        graph.engine.stopRenderLoop();
        assert.strictEqual(dataManagerInternals.edgesBuilt(manager), 0, "every edge row is stored with no Edge");
        assert.strictEqual(painter.edgePaint(0)?.style.arrowHead?.type, "normal", "the load's pass painted the rows");

        // Every slice of the next pass runs out of time, so the pass yields after each one.
        let clock = performance.now();
        vi.spyOn(performance, "now").mockImplementation(() => (clock += 1000));

        const update = session.styles
            .update(defaults.id, { set: { "edge.arrowHead": "diamond", "edge.labelColor": "#00ff00" } })
            .then(async () => session.styles.settled());
        let finished = false;
        void update.then(() => {
            finished = true;
        });

        let builtMidPass = false;
        let midPassCaps: string[] = [];
        let midPassHiddenDrawn: boolean | undefined;
        while (!finished) {
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (!builtMidPass && painter.isPainting && painter.edgePaint(0)?.style.arrowHead?.type !== "normal") {
                builtMidPass = true;
                dataManagerInternals.buildAll(manager);
                const built = graph.getEdges();
                midPassCaps = built.filter(shown).flatMap((edge) => edge.drawnCaps.map((cap) => cap.name));
                midPassHiddenDrawn = built.find((edge) => !shown(edge))?.isRenderVisible();
            }
        }

        vi.restoreAllMocks();
        await update;
        graph.getUpdateManager().syncStyles();

        assert.isTrue(builtMidPass, "the edges were built between the pass's two layers");
        assert.notInclude(
            midPassCaps.join(),
            "diamond",
            "no edge built mid-pass takes the bottom layer's new head without the top layer over it",
        );
        assert.isFalse(midPassHiddenDrawn, "an edge a style hides, built mid-pass, is not drawn before the pass ends");
        assert.deepStrictEqual(
            graph
                .getEdges()
                .filter(shown)
                .map((edge) => edge.drawnCaps.map((cap) => cap.name)),
            [["filled-triangle-arrow"], ["filled-triangle-arrow"]],
            "every edge is drawn as the top layer asks",
        );
        assert.isFalse(
            graph
                .getEdges()
                .find((edge) => !shown(edge))
                ?.isRenderVisible(),
            "the hidden edge stays hidden after the pass",
        );
    });
});
