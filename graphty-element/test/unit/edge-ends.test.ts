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
function rowHost(look: Look, is2D: boolean, other: { behindEdges?: boolean; unbatched?: boolean } = {}): EdgeEndHost {
    const column = { paint: { style: { shape: { zIndex: look.zIndex ?? 0 } } } };
    const drawn = (row: number): boolean => row === ROW && other.unbatched !== true;
    const batches = {
        paintedBehindEdges: other.behindEdges ?? (look.zIndex ?? 0) < 0,
        lookOf: (row: number) => (drawn(row) ? column : null),
        columnRowOf: (row: number) => (drawn(row) ? column : undefined),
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

    it("another row painted behind edges does not pull in a z-index 0 row, in 2D or 3D", () => {
        for (const is2D of [true, false]) {
            assert.isFalse(endForcesObjects(ROW, rowHost({}, is2D, { behindEdges: true }), undefined), `is2D ${is2D}`);
        }
    });

    it("a row its style hides forces objects once unpainted from the batches, with no opacity read", () => {
        const look = { hidden: true };
        assert.isTrue(endForcesObjects(ROW, rowHost(look, true, { unbatched: true }), hiddenRows(look)));
    });

    it("an end its style hid stops forcing objects once its pending paint shows it (#10774), opacity still counts", () => {
        const look = { hidden: true };
        const host = rowHost(look, true);
        assert.isFalse(endForcesObjects(nodeEnd(look, true), host, hiddenRows(look), true), "Node");
        assert.isFalse(endForcesObjects(ROW, host, hiddenRows(look), true), "row");
        const faded = { hidden: true, opacity: 0 };
        assert.isTrue(endForcesObjects(ROW, rowHost(faded, true), hiddenRows(faded), true), "opacity 0 row");
    });

    it("a row no batch draws yet holds the bootstrap paint, which forces nothing", () => {
        const host: EdgeEndHost = { is2D: () => true, getNodeBatches: () => null };
        assert.isFalse(endForcesObjects(ROW, host, undefined));
    });
});
