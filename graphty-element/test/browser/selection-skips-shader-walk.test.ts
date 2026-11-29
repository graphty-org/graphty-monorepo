/**
 * @file A selection on a labeled graph asks every mesh whether its shader is ready once per change, not twice per
 * frame (issue #10295).
 *
 * Until a finished frame is drawn, graphty-element asks every drawn mesh `isReady(true)`. A yes read as a frame draws
 * is kept until the scene's content changes; a yes read in a pass was not kept at all. After a selection the label
 * textures are fitted over several frames, no draw asks while they are, and each pass walked every mesh twice (once
 * per question of the record of pending work): 13 walks of 2,000 meshes for one click on 2,000 labeled nodes.
 * Counted, not timed: every walk that answered yes, and that no walk asked the same question of an unchanged scene.
 */

import "../../src/graphty-element";

import type { Scene } from "@babylonjs/core";
import { afterEach, assert, describe, it } from "vitest";

import { operationQueueOf } from "../../src/Graph";
import { UpdateManager } from "../../src/managers/UpdateManager";
import { drawn, framedGrid } from "../helpers/first-selection";
import { click } from "../helpers/real-input";

/** More labels than one frame fits (256), so the fitting takes several frames. */
const COUNT = 1200;

/** The private members of UpdateManager this test watches. */
interface Watched {
    drawnMeshesAreReady(atDraw?: boolean): boolean;
    everyDrawnMeshIsReady(): boolean;
    graphContext: { getScene(): Scene };
    pending: { contentEpoch: number };
}

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * Record every readiness walk while installed: whether a draw asked it, the scene it answered for, and the answer.
 * @returns The walks so far, and the function that takes the watch off.
 */
function watchWalks(): { walks: string[]; restore: () => void } {
    const proto = UpdateManager.prototype as unknown as Watched;
    const { drawnMeshesAreReady, everyDrawnMeshIsReady } = proto;
    const walks: string[] = [];
    let asker = "";
    proto.drawnMeshesAreReady = function (this: Watched, atDraw?: boolean): boolean {
        asker = atDraw === true ? "draw" : "pass";
        return drawnMeshesAreReady.call(this, atDraw);
    };
    proto.everyDrawnMeshIsReady = function (this: Watched): boolean {
        const ready = everyDrawnMeshIsReady.call(this);
        const scene = this.graphContext.getScene();
        const key = [this.pending.contentEpoch, scene.meshes.length, scene.effectLayers.length].join("/");
        walks.push(`${asker} ${key} ${String(ready)}`);
        return ready;
    };
    return {
        walks,
        restore: () => {
            proto.drawnMeshesAreReady = drawnMeshesAreReady;
            proto.everyDrawnMeshIsReady = everyDrawnMeshIsReady;
        },
    };
}

describe("a selection and the shader readiness walk", () => {
    it("asks an unchanged scene no question it already answered yes", async () => {
        const { element, id } = await framedGrid(COUNT, "3d", cleanups);
        await element.session.styles.add({
            name: "labels",
            target: "node",
            selector: { match: "everything" },
            set: { "node.label": "a label" },
        });
        await drawn(element);
        const at = element.nodeScreenPosition(id);
        assert.isDefined(at);

        const watch = watchWalks();
        try {
            await click(element, at);
            await operationQueueOf(element.graph).waitForCompletion();
            await drawn(element);
        } finally {
            watch.restore();
        }

        assert.deepEqual(element.session.selection.nodes, [id], "the click selected the node");
        const yes = watch.walks.filter((walk) => walk.endsWith(" true"));
        assert.isAbove(yes.length, 0, "the selection asked the meshes again before its frame was final");
        const repeated = yes.filter((walk, at) => yes.indexOf(walk) !== at);
        assert.deepEqual(repeated, [], "a walk answered yes again for a scene whose content had not changed");
    });
});
