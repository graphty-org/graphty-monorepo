/**
 * @file Reading the paint of rows that share a look but each carry a color of their own (a PageRank result's color
 * scale over 100,000 nodes) builds the look's identity once for a run of such rows, not once a row, and on a large
 * graph marks no copy of each row's style low detail: only the look's own paint is built at low detail (issue
 * #11868).
 *
 * Counted, never timed: lookups of a look by its identity, and styles marked low detail.
 */

import { afterEach, assert, describe, it, vi } from "vitest";

import type { Path } from "../../src/catalog/types";
import { StylePainter } from "../../src/managers/StylePainter";
import { createStylesApi, type RepaintContext } from "../../src/session/styles/index";
import type { SelectorSource } from "../../src/session/styles/predicate";
import { createLayerRepaint } from "../../src/session/styles/repaint";

/** Rows enough that a cost per row stands out from a cost per look. */
const ROWS = 1000;

const NODES: readonly Readonly<Record<Path, unknown>>[] = Array.from({ length: ROWS }, (_, at) => ({
    "data.id": `n${String(at)}`,
    "data.v": at,
}));

afterEach(() => {
    vi.restoreAllMocks();
});

/**
 * A context that never cancels and reports to nobody.
 * @returns The context.
 */
function quietContext(): RepaintContext {
    return { signal: new AbortController().signal, report: () => undefined };
}

/**
 * The rows, colored each by its own value on a linear scale, and a painter reading them.
 * @param large - Whether the graph is past the full-detail budget, read live.
 * @returns The painter.
 */
async function colored(large: () => boolean): Promise<StylePainter> {
    const elements: SelectorSource = {
        nodeValue: (index, path) => NODES[index]?.[path],
        edgeValue: () => undefined,
    };
    const engine = createLayerRepaint({
        nodeCount: () => NODES.length,
        edgeCount: () => 0,
        elements,
        measured: () => undefined,
    });
    const styles = createStylesApi({ elements, repaint: engine.repaint });
    const painter = new StylePainter(undefined, undefined, undefined, large);
    painter.bind(engine);
    await styles.add({
        name: "Value",
        target: "node",
        selector: { match: "everything" },
        encode: { "node.color": { by: "data.v", scale: "linear", palette: "viridis" } },
    });
    await engine.repaintAll(styles.compiled(), quietContext());
    return painter;
}

/**
 * Count the lookups of a look by its identity while reading every row's paint.
 * @param painter - The painter.
 * @returns How many lookups, and the paints.
 */
function lookupsReading(painter: StylePainter): { lookups: number; paints: ReturnType<StylePainter["rowPaint"]>[] } {
    const looks = (painter as unknown as { nodeLooks: Map<string, unknown> }).nodeLooks;
    const get = vi.spyOn(looks, "get");
    const paints = NODES.map((_, at) => painter.rowPaint(at));
    return { lookups: get.mock.calls.length, paints };
}

describe("reading the paint of rows of one look, each in its own color", () => {
    it("looks the look up once for the run of rows, and still gives each row its own color", async () => {
        const painter = await colored(() => false);

        const { lookups, paints } = lookupsReading(painter);

        assert.isAtMost(lookups, 2, "one lookup for the run, not one a row");
        const keys = new Set(paints.map((paint) => paint?.meshKey));
        assert.strictEqual(keys.size, 1, "every row is drawn with the one look");
        const first = paints[0]?.color;
        const last = paints[ROWS - 1]?.color;
        assert.isDefined(first);
        assert.isDefined(last);
        assert.notDeepEqual(first, last, "the first and last rows keep their own colors");
        assert.strictEqual(paints[ROWS - 1]?.style, paints[0]?.style, "rows of one look share its style");
    });

    it("on a large graph, marks only the look's own paint low detail, not a copy of each row's style", async () => {
        const painter = await colored(() => true);
        const marked = vi.spyOn(WeakSet.prototype, "add");

        const { paints } = lookupsReading(painter);

        assert.isAtMost(marked.mock.calls.length, 2, "one style marked low detail for the look, not one a row");
        assert.strictEqual(paints[0]?.style.shape?.detail, "low", "the look is drawn at low detail");
        assert.strictEqual(paints[ROWS - 1]?.style.shape?.detail, "low");
    });

    it("builds the look again once the rows' look changes under the same values", async () => {
        let large = false;
        const painter = await colored(() => large);

        const full = painter.rowPaint(1);
        large = true;
        const low = painter.rowPaint(2);

        assert.isUndefined(full?.style.shape?.detail);
        assert.strictEqual(low?.style.shape?.detail, "low", "the next row is not handed the last row's full look");
        assert.notStrictEqual(low?.meshKey, full?.meshKey);
    });
});
