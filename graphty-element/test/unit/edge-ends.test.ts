import { assert, describe, it } from "vitest";

import { type EdgeEnd, type EdgeEndHost, endForcesObjects, type StyleHiddenRows } from "../../src/edgeEnds";
import type { NodeBatches } from "../../src/meshes/NodeBatch";
import type { Node } from "../../src/Node";

const ROW = 7;

interface Look {
    zIndex?: number;
    opacity?: number;
    hidden?: boolean;
}

/** A built `Node` end drawn with a look. */
function nodeEnd(look: Look, is2D: boolean): EdgeEnd {
    const node = {
        isDrawnBehindEdges: is2D && (look.zIndex ?? 0) < 0,
        drawnOpacity: look.opacity ?? 1,
        hiddenByStyle: look.hidden ?? false,
    };
    return node as unknown as Node;
}

/** A host whose batches draw row {@link ROW} with no `Node`, with a look. */
function rowHost(look: Look, is2D: boolean): EdgeEndHost {
    const column = { paint: { style: { shape: { zIndex: look.zIndex ?? 0 } } } };
    const batches = {
        paintedBehindEdges: (look.zIndex ?? 0) < 0,
        lookOf: (row: number) => (row === ROW ? column : null),
        columnRowOf: (row: number) => (row === ROW ? column : undefined),
        columnOpacityOf: () => look.opacity ?? 1,
    };
    return { is2D: () => is2D, getNodeBatches: () => batches as unknown as NodeBatches };
}

function hiddenRows(look: Look): StyleHiddenRows {
    return { rowHiddenByStyle: (row) => row === ROW && look.hidden === true };
}

const cases: { name: string; look: Look; is2D: boolean; forces: boolean }[] = [
    { name: "a plain end", look: {}, is2D: true, forces: false },
    { name: "an end behind edges in 2D (zIndex < 0)", look: { zIndex: -1 }, is2D: true, forces: true },
    { name: "a zIndex < 0 end in 3D", look: { zIndex: -1 }, is2D: false, forces: false },
    { name: "an opacity 0 end (#8822)", look: { opacity: 0 }, is2D: true, forces: true },
    { name: "an end its style hides (#9675)", look: { hidden: true }, is2D: true, forces: true },
];

describe("endForcesObjects", () => {
    for (const { name, look, is2D, forces } of cases) {
        it(`${name}: ${forces ? "forces" : "keeps"} the fast path, read from a Node or a row`, () => {
            const host = rowHost(look, is2D);
            assert.strictEqual(endForcesObjects(nodeEnd(look, is2D), host, hiddenRows(look)), forces, "Node");
            assert.strictEqual(endForcesObjects(ROW, host, hiddenRows(look)), forces, "row");
        });
    }

    it("a row no batch draws yet holds the bootstrap paint, which forces nothing", () => {
        const host: EdgeEndHost = { is2D: () => true, getNodeBatches: () => null };
        assert.isFalse(endForcesObjects(ROW, host, undefined));
    });
});
