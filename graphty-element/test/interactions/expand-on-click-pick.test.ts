/**
 * @file With `behavior.expand.trigger: "click"`, a click expands exactly the node it selects (issue
 * #11292). Selection takes the press's pick; the click's expansion used to take Babylon's pick at the
 * release, so a click whose hand drifted a few pixels from one node onto its neighbor selected the
 * first and expanded the second. Driven by the browser's own mouse (test/helpers/real-input.ts) and
 * read through the public API.
 */

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import { operationQueueOf } from "../../src/Graph";
import { pickNodeId } from "../../src/render/PickService";
import type { SourceExpanded } from "../../src/session/sources/types";
import { loadRecordedSeed, PEOPLE_SEED } from "../../stories/fixtures/expand/source";
import { mountElement, unmountElements } from "../helpers/mount-element";
import { type Point, shakyClick } from "../helpers/real-input";

afterEach(unmountElements);

/**
 * Where a node is drawn.
 * @param element - The element.
 * @param id - The node.
 * @returns Its center in CSS pixels from the element's top-left corner.
 */
function at(element: Graphty, id: string): Point {
    const position = element.nodeScreenPosition(id);
    assert.isDefined(position, `${id} is drawn`);
    assert.isTrue(position.visible, `${id} is on screen`);
    return { x: position.x, y: position.y };
}

/**
 * A 2D element holding the recorded source's seed with one of its neighbors drawn just touching it
 * on the right, and the other neighbors far away; expansion is on a single click.
 * @returns The element and the neighbor's id.
 */
async function touching(): Promise<{ element: Graphty; neighbor: string }> {
    const element = await mountElement();
    await loadRecordedSeed(element.session, "recorded", { position: { x: 0, y: 0, z: 0 } });
    await element.session.data.expand([PEOPLE_SEED.id]);
    const others = element.session.data
        .nodes()
        .map((node) => String(node.id))
        .filter((id) => id !== PEOPLE_SEED.id);
    const [neighbor] = others;
    assert.isDefined(neighbor, "the expansion brought a neighbor");
    await element.session.data.updateNodes([
        { id: neighbor, values: { position: { x: 1.05, y: 0, z: 0 } } },
        ...others.slice(1).map((id, i) => ({ id, values: { position: { x: -6 - i, y: 6, z: 0 } } })),
    ]);
    await element.graph.setLayout("fixed", { dim: 2 });
    await element.setViewMode("2d");
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    element.layoutBehavior = { expand: { trigger: "click" } };
    return { element, neighbor };
}

describe("a click with expand on click", () => {
    it("expands the node it selected when the release drifted onto a neighbor", async () => {
        const { element, neighbor } = await touching();
        const seed = at(element, PEOPLE_SEED.id);
        const other = at(element, neighbor);
        assert.isAbove(other.x, seed.x, "the neighbor is drawn to the seed's right");

        // The last pixel on the line between the two centers that still picks the seed.
        const { scene } = element.graph;
        let edge = seed.x;
        while (edge + 1 < other.x && pickNodeId(scene, edge + 1, seed.y) === PEOPLE_SEED.id) {
            edge++;
        }
        assert.strictEqual(pickNodeId(scene, edge + 3, seed.y), neighbor, "the neighbor starts within 3 px");

        const expanded = new Promise<SourceExpanded>((resolve) => {
            const off = element.session.on("source:expanded", (detail) => {
                off();
                resolve(detail);
            });
        });
        // 4 px of drift: within the 5 px a click tolerates, so it selects the node under the press.
        await shakyClick(element, { x: edge - 1, y: seed.y }, { x: edge + 3, y: seed.y });
        const detail = await expanded;

        assert.strictEqual(element.getSelectedNode()?.id, PEOPLE_SEED.id, "the click selected the seed");
        assert.deepEqual(detail.params.seeds, [PEOPLE_SEED.id], "and expanded the seed, not the neighbor");
    });
});
