/**
 * @file Every graph-io-fidelity story's drawing is the same on both render paths.
 *
 * Each sample the graph-io-fidelity Storybook shows (graph-io/fidelity-stories/) loads as its story loads it -- file
 * styles, the oracle canvas size, the program's graph and reader options -- under `"objects"` and under `"batched"`,
 * and the two whole canvases are compared pixel by pixel at section 7's bar (design/rendering/row-renderer.md). A
 * sample that differs is loaded on `"objects"` once more, so a sample that is not stable between two loads says so
 * instead of blaming the batched path.
 *
 * A sample known to draw differently is listed in `graph-io-fidelity-paths.json` with the issue of its cause, and
 * reports as skipped with that reason; a listed sample that now draws the same fails, so the list only shrinks.
 *
 * `VITE_PARITY_FIDELITY_SLICE=<n>/<count>` runs one slice of the samples, as `GRAPHTY_ORACLE_SLICE` does for the
 * oracle report. The sweep loads several hundred samples, so it runs only when `VITE_PARITY_FIDELITY` is set and is
 * skipped in the ordinary render-parity shards:
 *
 *   VITE_PARITY_FIDELITY=1 npx vitest run --project=render-parity test/render-parity/graph-io-fidelity-paths.test.ts
 */
import { afterEach, assert, describe, it } from "vitest";

import { CORPUS_SAMPLES } from "../../../graph-io/test/fidelity/corpus-samples";
import { SAMPLES } from "../../../graph-io/test/fidelity/samples";
import { SPECIMEN_SAMPLES } from "../../../graph-io/test/fidelity/specimens/index";
import { renderPathDefault } from "../../src/meshes/NodeBatch";
import { mountSample, unmount } from "../fidelity/mount";
import { oracleSlice } from "../fidelity/oracle/floors";
import {
    ORACLE_CANVAS,
    ORACLE_IDS,
    oracleFormatOptions,
    oracleGraphName,
    oracleMeta,
} from "../fidelity/oracle/oracle-library";
import { assertSameFrame, type CanvasFrame, pixelsOverBar, readCanvas } from "../helpers/whole-canvas";
import known from "./graph-io-fidelity-paths.json";

/** The samples with a story but no oracle (graph-io/fidelity-stories/stories/fidelity.ts NO_ORACLE). */
const NO_ORACLE = new Set(["pajek-iliad", "cx2-imatinib-smpdb"]);
/** Left out of the Storybook (graph-io/fidelity-stories/README.md). */
const NO_STORY = new Set(["json-cyjs-synth-edges"]);

const KNOWN: Readonly<Record<string, string>> = known;
const ALL = [...SAMPLES, ...CORPUS_SAMPLES, ...SPECIMEN_SAMPLES].filter(
    (s) => (ORACLE_IDS.includes(s.id) || NO_ORACLE.has(s.id)) && !NO_STORY.has(s.id),
);
const SLICE = new Set(
    oracleSlice(
        ALL.map((s) => s.id),
        (import.meta.env as Record<string, string | undefined>).VITE_PARITY_FIDELITY_SLICE,
    ),
);

afterEach(() => {
    unmount();
    renderPathDefault.value = "objects";
});

/**
 * Load a sample as its story does and read the whole canvas.
 * @param sample - The sample.
 * @param path - The render path.
 * @returns The canvas.
 */
async function picture(sample: (typeof ALL)[number], path: "objects" | "batched"): Promise<CanvasFrame> {
    renderPathDefault.value = path;
    const meta = oracleMeta(sample.id);
    const { element } = await mountSample(
        sample,
        ORACLE_CANVAS,
        oracleGraphName(meta),
        oracleFormatOptions(meta, sample.format),
    );
    assert.equal(element.graph.renderPath, path);
    const frame = await readCanvas(element.graph);
    unmount();
    return frame;
}

/** Set by the graphty-element-render-parity-fidelity-<n> shards; the ordinary render-parity shards skip the sweep. */
const SWEEP = Boolean((import.meta.env as Record<string, string | undefined>).VITE_PARITY_FIDELITY);

describe.runIf(SWEEP)("graph-io-fidelity samples on both render paths", () => {
    it("lists only samples that have a story", () => {
        const ids = new Set(ALL.map((s) => s.id));
        assert.deepEqual(
            Object.keys(KNOWN).filter((id) => !ids.has(id)),
            [],
        );
    });

    it.for(ALL.filter((s) => SLICE.has(s.id)).map((s) => [s.id, s] as const))("%s", async ([id, sample], { skip }) => {
        const objects = await picture(sample, "objects");
        const batched = await picture(sample, "batched");
        const over = pixelsOverBar(objects, batched);
        const reason = KNOWN[id];
        if (reason !== undefined) {
            assert.isAbove(over, 0, `${id} draws the same on both paths now: take it off graph-io-fidelity-paths.json`);
            skip(reason);
        }

        if (over > 0) {
            assertSameFrame(objects, await picture(sample, "objects"), `${id} is not stable between two loads`);
        }

        assertSameFrame(objects, batched, `${id} differs on the batched path`);
    });
});
