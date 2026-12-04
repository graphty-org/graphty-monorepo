/**
 * The layout manager asks an engine what it can take, rather than checking its class: d3 and
 * ngraph take rows as bodies and start from the arrangement on a 2D/3D switch, and an engine that
 * does not say so (a static one here) gets neither.
 */
import { assert, describe, it } from "vitest";

import { CircularLayout } from "../../src/layout/CircularLayoutEngine";
import { D3GraphEngine } from "../../src/layout/D3GraphLayoutEngine";
import { layoutEngineInternals, type RowBodies } from "../../src/layout/LayoutEngine";
import { NGraphEngine } from "../../src/layout/NGraphLayoutEngine";

describe("layout engine row capabilities", () => {
    it("d3 and ngraph take rows and start from the arrangement", () => {
        for (const engine of [new D3GraphEngine({}), new NGraphEngine({})]) {
            assert.strictEqual(layoutEngineInternals.rowTaker(engine), engine);
            assert.isTrue(engine.startsFromArrangement);
        }
    });

    it("an engine that does not opt in takes no rows", () => {
        const engine = new CircularLayout({});
        assert.isNull(layoutEngineInternals.rowTaker(engine));
        assert.isFalse(engine.startsFromArrangement);
    });

    it("an engine that overrides rowTaker reaches the manager's probe", () => {
        const bodies: RowBodies = {
            addRows: () => undefined,
            removeRows: () => undefined,
            addEdgeRows: () => undefined,
            removeEdgeRows: () => undefined,
            adoptEdgeRow: () => false,
        };
        class RowCircular extends CircularLayout {
            protected override get rowTaker(): RowBodies {
                return bodies;
            }
        }
        assert.strictEqual(layoutEngineInternals.rowTaker(new RowCircular({})), bodies);
    });
});
