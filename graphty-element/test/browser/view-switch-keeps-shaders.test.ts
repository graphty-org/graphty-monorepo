/**
 * @file A switch between 2D and 3D keeps the shaders it stops drawing with compiled, so a switch back finds them
 * ready instead of compiling and linking every look's shaders again (issue #10226). Counted, never timed: after one
 * round trip, a second one creates no shader the first did not.
 *
 * Run (from graphty-element):
 *   ../tools/with-browser.sh ../tools/low-priority.sh npx vitest run --project=browser \
 *     test/browser/view-switch-keeps-shaders.test.ts
 * The file sets its render path itself.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";

const IDS = Array.from({ length: 12 }, (_, i) => `n${String(i)}`);

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * An element showing bordered nodes and their edges in 3D, at rest.
 * @param renderPath - The render path.
 * @returns The element.
 */
async function mounted(renderPath: "objects" | "batched"): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.renderPath = renderPath;
    element.style.display = "block";
    element.style.width = "400px";
    element.style.height = "300px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
    });
    await element.updateComplete;
    await element.session.styles.add({
        name: "Bordered",
        target: "node",
        selector: { match: "everything" },
        set: { "node.color": "#2040ff", "node.borderWidth": 2, "node.borderColor": "#ff8000" },
    });
    await element.session.data.addNodes(IDS.map((id, i) => ({ id, position: { x: i * 3 - 15, y: i % 3, z: i } })));
    await element.session.data.addEdges(IDS.slice(1).map((id, i) => ({ source: IDS[i], target: id })));
    await element.graph.setLayout("fixed", { dim: 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

/**
 * The shaders the element's engine holds compiled now.
 * @param element - The element.
 * @returns They.
 */
function compiledShaders(element: Graphty): Set<unknown> {
    const engine = element.graph.getScene().getEngine() as unknown as { _compiledEffects: Record<string, unknown> };
    return new Set(Object.values(engine._compiledEffects));
}

/**
 * Switch the view and wait for the frame that draws it.
 * @param element - The element.
 * @param view - The view.
 */
async function switchTo(element: Graphty, view: "2d" | "3d"): Promise<void> {
    await element.setViewMode(view);
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
}

describe("a switch between 2D and 3D", () => {
    it.each(["objects", "batched"] as const)("on the %s path compiles no shader a second time", async (path) => {
        const element = await mounted(path);
        await switchTo(element, "2d");
        await switchTo(element, "3d");
        const known = compiledShaders(element);

        await switchTo(element, "2d");
        await switchTo(element, "3d");
        const fresh = [...compiledShaders(element)].filter((effect) => !known.has(effect));
        assert.deepEqual(
            fresh.map((effect) => (effect as { _key?: string })._key?.slice(0, 300)),
            [],
            "a second round trip draws only shaders the first compiled",
        );
    });
});
