/**
 * A node batch keeps its slots in the order the objects path draws its rows: a source's rows after
 * the rows of every source drawn before it, each source's in row order. Draw order decides which of
 * two rows at one depth wins, so a batch in plain row order across sources draws another picture
 * wherever two rows of different sizes tie (#6287).
 */
import { MeshBuilder, NullEngine, RawTexture, Scene, StandardMaterial } from "@babylonjs/core";
import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";

import { NodeBatch } from "../../src/meshes/NodeBatch";

/** Babylon keeps a mesh's custom thin-instance buffers here; it has no public reader. */
interface ThinStorage {
    _userThinInstanceBuffersStorage?: { data: Record<string, Float32Array> };
}

describe("node batch draw order", () => {
    let scene: Scene;
    let batch: NodeBatch;

    beforeEach(() => {
        scene = new Scene(new NullEngine());
        const source = MeshBuilder.CreateBox("source", {}, scene);
        source.material = new StandardMaterial("look", scene);
        const positionTexture = RawTexture.CreateRGBATexture(new Float32Array(4), 1, 1, scene);
        batch = new NodeBatch(source, { positionTexture }, null);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
    });

    /**
     * The rows in slot order, as the GPU reads them.
     * @returns The rows of the live slots.
     */
    function slots(): number[] {
        const rows = (batch.mesh as unknown as ThinStorage)._userThinInstanceBuffersStorage?.data.graphtyRow;
        return Array.from(rows ?? []).slice(0, batch.slots);
    }

    it("draw a later source's rows after an earlier source's, whatever their rows", () => {
        batch.put(0, null, 1, 1);
        batch.put(2, null, 1, 1);
        batch.put(5, null, 0.5, 0);
        batch.put(1, null, 0.5, 0);
        batch.flush();

        assert.deepEqual(slots(), [1, 5, 0, 2]);
    });

    it("keep the order through a compaction", () => {
        for (const [row, rank] of [
            [1, 0],
            [3, 0],
            [0, 1],
            [2, 1],
            [4, 1],
        ] as const) {
            batch.put(row, null, 1, rank);
        }

        batch.flush();
        batch.free(3);
        batch.free(4);
        batch.flush();

        assert.equal(batch.holes, 0, "two holes in five slots compact");
        assert.deepEqual(slots(), [1, 0, 2]);
    });

    it("sort rows put out of order, each keeping its color, with no list of rows sorted (issue #11867)", () => {
        const rows = 1000;
        for (let row = rows - 1; row >= 0; row--) {
            batch.put(row, { r: row % 256, g: 0, b: 0, a: 1 }, 1, 0);
        }

        const sorted = vi.spyOn(Array.prototype, "sort");
        batch.flush();

        assert.strictEqual(sorted.mock.calls.length, 0, "the slots were ordered without sorting a list of rows");
        const order = slots();
        assert.deepEqual(
            order,
            Array.from({ length: rows }, (_, row) => row),
        );
        // the floats the batch hands Babylon as its color buffer
        const { colors } = batch as unknown as { colors: Float32Array };
        for (const [slot, row] of order.entries()) {
            assert.strictEqual(colors[slot * 4], Math.fround((row % 256) / 255), `row ${String(row)} keeps its color`);
        }
    });
});
