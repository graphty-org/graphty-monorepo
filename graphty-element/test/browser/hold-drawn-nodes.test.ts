/**
 * @file `behavior.layout.holdDrawnNodes`: the nodes the reader has been watching stay where they are
 * when a source already drawn grows, and the newcomers are laid out round them (issue #11626).
 * Without it, replacing a load with a newer copy that holds more nodes started a seeded layout over
 * from its seed over the whole graph, and an unseeded one stepped on over every node: either way
 * every node already drawn moved, with no way for a consumer to keep them.
 */
import "../../src/graphty-element";

import { afterEach, assert, describe, test } from "vitest";

import type { Graphty } from "../../index.js";

const mounted: Graphty[] = [];

afterEach(() => {
    for (const element of mounted.splice(0)) {
        element.remove();
    }
});

/** A ring of eight people, as an edge file. */
const RING = [
    "source,target",
    ...Array.from({ length: 8 }, (_, i) => `p0${String(i + 1)},p0${String(((i + 1) % 8) + 1)}`),
].join("\n");

/** The same ring with two newcomers, one hanging off p01 and one off p05: it only grows. */
const GROWN = [RING, "p01,p09", "p05,p10"].join("\n");

/** A file, as a dropped file arrives. */
const file = (text: string): { config: { file: File } } => ({ config: { file: new File([text], "people.csv") } });

/** Where each node is drawn. */
function places(element: Graphty): Map<string, [number, number, number]> {
    const out = new Map<string, [number, number, number]>();
    for (const node of element.session.data.nodes()) {
        const at = element.session.positions.get(node.id);
        if (at !== undefined) {
            out.set(String(node.id), [at.x, at.y, at.z ?? 0]);
        }
    }
    return out;
}

describe("holdDrawnNodes over a source that grows", () => {
    test.each([
        ["forceatlas2", 1],
        ["ngraph", 1],
        ["forceatlas2", undefined],
    ])("%s seed %s keeps the nodes already drawn when the load is replaced", async (layout, seed) => {
        const element = document.createElement("graphty-element");
        element.style.display = "block";
        element.style.width = "400px";
        element.style.height = "300px";
        if (seed !== undefined) {
            element.layoutConfig = { seed };
        }
        element.layoutBehavior = { layout: { holdDrawnNodes: true } };
        element.layout = layout;
        document.body.appendChild(element);
        mounted.push(element);

        await (await element.session.data.prepare(file(RING))).load();
        await element.session.layout.settle();
        await element.waitForStableFrame();
        const was = places(element);
        assert.strictEqual(was.size, 8);

        const [load] = element.session.data.sources();
        await element.session.data.replaceSource(load.key, file(GROWN));
        await element.session.layout.settle();
        await element.waitForStableFrame();
        const now = places(element);
        assert.strictEqual(now.size, 10);

        // Within a thousandth of the drawing's span: the newcomers' pull may nudge, never redraw.
        const xs = [...was.values()].map((at) => at[0]);
        const span = Math.max(...xs) - Math.min(...xs);
        for (const [id, at] of was) {
            const to = now.get(id);
            assert.isDefined(to, id);
            assert.isAtMost(Math.hypot(...at.map((v, i) => v - (to?.[i] ?? 0))), span * 1e-3, `${id} moved`);
        }

        // Each newcomer is laid out near the node it hangs off: within twice the ring's span, not flung off.
        for (const [id, near] of [
            ["p09", "p01"],
            ["p10", "p05"],
        ]) {
            const a = now.get(id) ?? [Infinity, 0, 0];
            const b = now.get(near) ?? [0, 0, 0];
            assert.isBelow(Math.hypot(...a.map((v, i) => v - b[i])), 2 * span, `${id} is near ${near}`);
        }
    });
});
