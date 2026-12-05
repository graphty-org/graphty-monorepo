/**
 * @file The pointer on both render paths: a node a batch draws answers a click, a double-click
 * and a hover as a node drawn as a mesh of its own does, without a drag handler built for it until
 * the pointer reaches it (design/rendering/row-renderer.md, 4.4 and stage 9).
 *
 * Every input is made by the browser's own input pipeline (test/helpers/real-input.ts) and every
 * outcome is read through the element's public API, or counted.
 */

import "../../src/graphty-element";

import { ActionManager, ExecuteCodeAction } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import type { RenderPath } from "../../src/meshes/NodeBatch";
// dragHandlersBuilt is read through the module, not imported by name: the build from before the renderer work
// lacks it, and this file's other cases run against that build too (benchmarks/compare/parity-vs-reference.mjs).
import * as nodeBehavior from "../../src/NodeBehavior";
import type { SourceExpanded } from "../../src/session/sources/types";
import { loadRecordedSeed, PEOPLE_SEED } from "../../stories/fixtures/expand/source";
import { click, hover, type Point, wheel } from "../helpers/real-input";

const WIDTH = 400;
const HEIGHT = 300;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A mounted 2D element on one render path.
 * @param path - The path.
 * @returns The element.
 */
async function mounted(path: RenderPath): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = path;
    element.style.display = "block";
    element.style.width = `${String(WIDTH)}px`;
    element.style.height = `${String(HEIGHT)}px`;
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    return element;
}

/**
 * Settle the element after a change.
 * @param element - The element.
 */
async function settled(element: Graphty): Promise<void> {
    await element.graph.setLayout("fixed", { dim: 2 });
    await element.setViewMode("2d");
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
}

/**
 * A settled element drawing a node smaller than a pixel, "tiny", between two others.
 * @param path - The render path.
 * @returns The element.
 */
async function tinyBetweenTwo(path: RenderPath): Promise<Graphty> {
    const element = await mounted(path);
    await element.session.data.addNodes([
        { id: "left", position: { x: -6, y: -4, z: 0 } },
        { id: "right", position: { x: 6, y: 4, z: 0 } },
        { id: "tiny", position: { x: 0, y: 0, z: 0 } },
    ]);
    await element.session.styles.add({
        name: "Tiny",
        target: "node",
        selector: { match: "everything" },
        set: { "node.size": 0.01 },
    });
    await settled(element);
    return element;
}

/**
 * Where a node is drawn.
 * @param element - The element.
 * @param id - The node.
 * @returns Its center in CSS pixels from the element's top-left corner.
 */
function at(element: Graphty, id: string | number): Point {
    const position = element.nodeScreenPosition(id);
    assert.isDefined(position, `node ${String(id)} is drawn`);
    return { x: position.x, y: position.y };
}

/**
 * Say which path draws every node, so a check below is about the path it names.
 * @param element - The element.
 * @param path - The path.
 * @param nodes - How many nodes the graph holds.
 */
function drawnOn(element: Graphty, path: RenderPath, nodes: number): void {
    const { batchedNodes, objectNodes } = element.rowCounts;
    assert.deepEqual(
        { batchedNodes, objectNodes },
        path === "batched" ? { batchedNodes: nodes, objectNodes: 0 } : { batchedNodes: 0, objectNodes: nodes },
    );
}

describe("pointer on rows", () => {
    for (const path of ["objects", "batched"] as const) {
        describe(`on the ${path} path`, () => {
            it("builds a drag handler only for the node the pointer reaches", async () => {
                const element = await mounted(path);
                const before = nodeBehavior.dragHandlersBuilt();
                await element.session.data.addNodes(
                    Array.from({ length: 20 }, (_, id) => ({
                        id,
                        position: { x: (id % 5) * 3 - 6, y: Math.floor(id / 5) * 3 - 4, z: 0 },
                    })),
                );
                await settled(element);
                drawnOn(element, path, 20);
                assert.equal(
                    nodeBehavior.dragHandlersBuilt() - before,
                    0,
                    "no node has a handler before the pointer comes",
                );

                await hover(element, at(element, 7));
                await element.waitForStableFrame();

                // A batched row is hovered as a row, with no `Node` and so no handler (issue #11213).
                assert.equal(
                    nodeBehavior.dragHandlersBuilt() - before,
                    path === "batched" ? 0 : 1,
                    path === "batched" ? "the hovered row has none" : "the hovered node has one",
                );
                assert.equal(element.session.selection.hovered, 7);
            });

            it("expands a node once on a click, a batched row through the roster", async () => {
                const element = await mounted(path);
                await loadRecordedSeed(element.session, "recorded", { position: { x: 0, y: 0, z: 0 } });
                await settled(element);
                drawnOn(element, path, 1);
                if (path === "batched") {
                    // A batched row answers without its mesh's actions, which go with the mesh in
                    // stage 11: take them off the hidden proxy now, so only the roster can answer.
                    // Through `drawnPickMesh`: a read of `mesh` would make the seed an object row.
                    const seed = element.graph.getNode(PEOPLE_SEED.id);
                    assert.isDefined(seed);
                    const own = seed.drawnPickMesh;
                    if (own !== null) {
                        own.actionManager = null;
                    }
                }

                element.layoutBehavior = { expand: { trigger: "click" } };
                let expansions = 0;
                const expanded = new Promise<SourceExpanded>((resolve) => {
                    element.session.on("source:expanded", (detail) => {
                        expansions++;
                        resolve(detail);
                    });
                });

                await click(element, at(element, PEOPLE_SEED.id));
                await expanded;
                await operationQueueOf(element.graph).waitForCompletion();
                await element.waitForStableFrame();

                assert.equal(expansions, 1);
                const snapshot = element.session.data.store.getSnapshot();
                assert.deepEqual([snapshot.nodeCount, snapshot.edgeCount], [5, 4]);
            });

            // Issue #9915: hover, a click and elementAt agree about a node smaller than a pixel. Issue #10553: each
            // finds it within NODE_PICK_MIN_RADIUS_PX of its center, and none finds it past that.
            it("hovers a node smaller than a pixel only where a click finds it", async () => {
                const element = await tinyBetweenTwo(path);
                drawnOn(element, path, 3);
                const tiny = element.nodeScreenPosition("tiny");
                assert.isDefined(tiny);
                assert.isBelow(tiny.radius ?? Infinity, 0.3, "the node is smaller than a pixel");

                await hover(element, { x: tiny.x, y: tiny.y });
                await element.waitForStableFrame();
                assert.equal(element.session.selection.hovered, "tiny", "its center hovers it");

                await hover(element, { x: tiny.x + 1, y: tiny.y });
                await element.waitForStableFrame();
                assert.equal(element.session.selection.hovered, "tiny", "a point a pixel off hovers it");
                assert.deepEqual(element.elementAt({ x: tiny.x + 1, y: tiny.y }), { kind: "node", id: "tiny" });

                // NODE_PICK_MIN_RADIUS_PX is 1.5 (src/render/PickService.ts); not imported, as the reference build lacks it.
                const beside = { x: tiny.x + 3, y: tiny.y };
                await hover(element, beside);
                await element.waitForStableFrame();
                assert.isNull(element.elementAt(beside), "elementAt finds nothing beside it");
                assert.isNull(element.session.selection.hovered, "hover finds nothing there either");
                await click(element, beside);
                await element.waitForStableFrame();
                assert.deepEqual(element.session.selection.nodes, [], "a click there selects nothing");
            });

            // Issue #11211 re-picks the hover when the camera moves under a still pointer; that re-pick finds a node
            // smaller than a pixel where a click does, or a zoom drops the hover a click would still find.
            it("keeps the hover on a node smaller than a pixel a zoom leaves under a still pointer", async () => {
                const element = await tinyBetweenTwo(path);
                const tiny = element.nodeScreenPosition("tiny");
                assert.isDefined(tiny);
                const point = { x: tiny.x + 1, y: tiny.y };
                await hover(element, point);
                await element.waitForStableFrame();
                assert.equal(element.session.selection.hovered, "tiny", "a point a pixel off hovers it");

                await wheel(element, point, -1);
                await element.waitForStableFrame();
                assert.deepEqual(
                    element.elementAt(point),
                    { kind: "node", id: "tiny" },
                    "a click there still finds it",
                );
                assert.equal(element.session.selection.hovered, "tiny", "the zoom keeps the hover a click would find");
            });

            it("runs an action a consumer put on a node's mesh", async () => {
                const element = await mounted(path);
                await element.session.data.addNodes([{ id: "a", position: { x: 0, y: 0, z: 0 } }]);
                await settled(element);
                drawnOn(element, path, 1);
                const picked: string[] = [];
                const node = element.graph.getNode("a");
                assert.isDefined(node);
                const actions = node.mesh.actionManager;
                assert.instanceOf(actions, ActionManager, "the node's mesh carries the shared actions");
                actions.registerAction(
                    new ExecuteCodeAction({ trigger: ActionManager.OnPickTrigger }, (event) => {
                        const meta = event.source as { metadata?: { graphNode?: { id: unknown } } };
                        picked.push(String(meta.metadata?.graphNode?.id));
                    }),
                );

                await click(element, at(element, "a"));

                assert.deepEqual(picked, ["a"]);
                assert.equal(element.graph.rowCounts.objectNodes, 1, "a read of the mesh keeps the node on it");
            });
        });
    }
});
