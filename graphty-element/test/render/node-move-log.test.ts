import { INVALID_INDEX } from "@graphty/graph-format";
import { assert, describe, it } from "vitest";

import { NodeMoveLog } from "../../src/render/NodeMoveLog";

describe("NodeMoveLog", () => {
    it("starts as every row moved, then reads nothing until a write", () => {
        const log = new NodeMoveLog();
        assert.deepEqual(log.take(), { moved: true, rows: null });
        assert.deepEqual(log.take(), { moved: false, rows: false });
    });

    it("tells a Node's own move apart from rows with no Node", () => {
        const log = new NodeMoveLog();
        log.take();
        log.nodeMoved();
        assert.deepEqual(log.take(), { moved: true, rows: false });
        log.rowMoved(3);
        log.rowsMoved([5, 7]);
        assert.deepEqual(log.take(), { moved: true, rows: [3, 5, 7] });
    });

    it("says every row, at no cost, for a landing or past what a list is worth", () => {
        const log = new NodeMoveLog();
        log.take();
        log.rowMoved(1);
        log.everyRowMoved();
        log.rowMoved(2);
        assert.deepEqual(log.take(), { moved: true, rows: null });
        log.rowsMoved(Array.from({ length: 5000 }, (_, row) => row));
        assert.deepEqual(log.take(), { moved: true, rows: null });
    });

    it("renumbers listed rows after a freeze", () => {
        const log = new NodeMoveLog();
        log.take();
        log.rowsMoved([0, 2, 9]);
        log.renumber(new Uint32Array([1, INVALID_INDEX, 0]));
        assert.deepEqual(log.take(), { moved: true, rows: [1, 0, INVALID_INDEX] });
    });
});
