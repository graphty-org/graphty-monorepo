import type { ExportResult } from "@graphty/graphty-element";
import { FORMAT_DESCRIPTORS, formatDescriptor, SCREENSHOT_PRESET_DESCRIPTORS } from "@graphty/graphty-element/catalog";
import { GraphtyError, type GraphtyErrorCode } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";

import {
    backgroundRefusal,
    cameraScreenshotOptions,
    dataExportOptions,
    DEFAULT_CAMERA_IMAGE,
    exportScope,
    factWords,
    failureWords,
    fileName,
    formatRows,
    framesWords,
    presetChoices,
    previewOf,
    refusalWords,
    slug,
    tourAnimationOptions,
    waitingWords,
    writerOptions,
} from "../choices";

/**
 * A GraphtyError as the element throws one.
 * @param code - its code.
 * @param details - its details.
 * @returns the error.
 */
function thrown(code: GraphtyErrorCode, details: Record<string, unknown> = {}): GraphtyError {
    return new GraphtyError({ code, message: "for developers", source: "data", details });
}

describe("the Export dialog's choices", () => {
    it("lists one row per file type the element writes, Graphty JSON first", () => {
        const rows = formatRows(FORMAT_DESCRIPTORS);
        assert.equal(rows[0]?.plainName, "Graphty JSON");
        for (const format of FORMAT_DESCRIPTORS) {
            const own = rows.filter((row) => row.format === format.id);
            const expected = format.canExport ? (format.exportVariants?.length ?? 1) : 0;
            assert.lengthOf(own, expected, format.id);
        }
        assert.include(
            rows.map((row) => row.plainName),
            "Gephi CSV",
        );
    });

    it("previews the first six lines from the first chunks, never the whole text", async () => {
        const encoder = new TextEncoder();
        let pulled = 0;
        /**
         * A file far longer than the preview, one line per chunk.
         * @yields each line's bytes.
         */
        async function* manyLines(): AsyncIterable<Uint8Array> {
            for (let i = 0; i < 10_000; i++) {
                pulled++;
                await Promise.resolve();
                yield encoder.encode(`line ${String(i)}\n`);
            }
        }
        let whole = 0;
        const result: ExportResult = {
            format: "csv",
            losses: [],
            text: () => {
                whole++;
                return Promise.reject(new Error("read the whole file"));
            },
            bytes: manyLines(),
        };
        assert.equal(await previewOf(result), ["line 0", "line 1", "line 2", "line 3", "line 4", "line 5"].join("\n"));
        assert.equal(whole, 0);
        assert.equal(pulled, 6, "stops at the chunk that ends the sixth line");
    });

    it("keeps the picked preset when the background changes", () => {
        assert.equal(DEFAULT_CAMERA_IMAGE.preset, "web-share");
        for (const preset of SCREENSHOT_PRESET_DESCRIPTORS) {
            assert.equal(presetChoices(preset).format, preset.format);
        }
        const transparent = cameraScreenshotOptions({ ...DEFAULT_CAMERA_IMAGE, background: "transparent" }, {});
        assert.isTrue(transparent.transparentBackground);
        assert.isUndefined(transparent.enhanceQuality, "still To share, not another preset");
    });

    it("turns choices into screenshot options", () => {
        assert.deepEqual(cameraScreenshotOptions(DEFAULT_CAMERA_IMAGE, { download: true }, "a_b.png"), {
            format: "png",
            multiplier: 2,
            transparentBackground: false,
            showSelection: false,
            destination: { download: true },
            downloadFilename: "a_b.png",
        });
        const thumbnail = cameraScreenshotOptions(
            {
                ...DEFAULT_CAMERA_IMAGE,
                preset: "thumbnail",
                format: "jpeg",
                size: "400x300",
                background: "canvas",
                view: "topView",
            },
            {},
        );
        assert.equal(thumbnail.width, 400);
        assert.equal(thumbnail.height, 300);
        assert.equal(thumbnail.quality, 0.85);
        assert.isUndefined(thumbnail.multiplier);
        assert.deepEqual(thumbnail.camera, { view: "topView" });
        assert.deepEqual(cameraScreenshotOptions({ ...DEFAULT_CAMERA_IMAGE, view: "Hub cluster" }, {}).camera, {
            view: "Hub cluster",
        });
        assert.isUndefined(cameraScreenshotOptions(DEFAULT_CAMERA_IMAGE, {}).camera, "the reader's camera");
        assert.deepEqual(cameraScreenshotOptions({ ...DEFAULT_CAMERA_IMAGE, view: "fitToGraph" }, {}).camera, {
            view: "fitToGraph",
            params: { keepAngle: true },
        });
        assert.isTrue(
            cameraScreenshotOptions({ ...DEFAULT_CAMERA_IMAGE, preset: "print", size: "4x" }, {}).enhanceQuality,
        );
        assert.isUndefined(cameraScreenshotOptions({ ...DEFAULT_CAMERA_IMAGE, preset: null }, {}).enhanceQuality);
    });

    it("refuses a transparent background in a format that cannot keep it", () => {
        assert.isNull(backgroundRefusal("png", "transparent"));
        assert.isString(backgroundRefusal("jpeg", "transparent"));
        assert.isNull(backgroundRefusal("jpeg", "canvas"));
    });

    it("names files <project>_<what>.<ext>", () => {
        assert.equal(fileName("Les Miserables", "Front", "png"), "les-miserables_front.png");
        assert.equal(fileName("  ", "nodes", "csv"), "untitled_nodes.csv");
        assert.equal(slug("Current view!"), "current-view");
    });

    it("writes a partition's group as its rank by size unless the reader turns it off", () => {
        const csv = formatDescriptor("csv");
        assert.isDefined(csv);
        const [row] = formatRows(csv === undefined ? [] : [csv]);
        assert.isTrue(writerOptions(row, {}).groupRanks);
        assert.isFalse(writerOptions(row, { groupRanks: false }).groupRanks);
    });

    it("asks every data export that can hold styles for them, with ids the format cannot hold rewritten", () => {
        const graphml = formatDescriptor("graphml");
        assert.isDefined(graphml);
        const [row] = formatRows(graphml === undefined ? [] : [graphml]);
        const options = writerOptions(row, {});
        assert.isTrue(options.styles);
        assert.strictEqual(options.sanitizeIds, "mangle");
    });

    it("asks for no styles where a format offers no styles option", () => {
        const graphml = formatDescriptor("graphml");
        assert.isDefined(graphml);
        if (graphml === undefined) {
            return;
        }
        // A format whose writer takes no styles option.
        const { styles: _styles, ...plain } = graphml;
        const off = { ...plain, writerOptions: (graphml.writerOptions ?? []).filter((o) => o.name !== "styles") };
        const [row] = formatRows([off]);
        assert.isFalse(row.options.some((option) => option.name === "styles"));
        assert.notProperty(writerOptions(row, {}), "styles");
    });

    it("offers no Include styles for CSV, which writes the same file with it on (R14)", () => {
        const csv = formatDescriptor("csv");
        assert.isDefined(csv);
        for (const row of formatRows(csv === undefined ? [] : [csv])) {
            assert.isFalse(
                row.options.some((option) => option.name === "styles"),
                row.id,
            );
            assert.notProperty(writerOptions(row, {}), "styles", row.id);
        }
    });

    it("hands the element the scope and columns the reader chose", () => {
        // All names the whole graph: with no scope the element writes the working graph the app reads.
        assert.equal(exportScope("all"), "all");
        assert.equal(exportScope("shown"), "shown");
        assert.equal(exportScope("selection"), "selection");
        assert.deepEqual(exportScope("set:hubs"), { set: "hubs" });
        assert.deepEqual(exportScope("source:s2"), { kind: "source", sources: ["s2"] });
        const csv = formatDescriptor("csv");
        assert.isDefined(csv);
        const [row] = formatRows(csv === undefined ? [] : [csv]);
        const choices = { format: "csv", variant: row.variant, values: {}, scope: "shown" } as const;
        const options = dataExportOptions(row, choices, ["name"]);
        assert.equal(options.scope, "shown");
        assert.deepEqual(options.columns, ["name"]);
    });

    it("records a saved tour by name for its own length, and a still view for its seconds", () => {
        const tour = tourAnimationOptions(
            { camera: "tour", tour: "Supply walk", view: "topView", seconds: 3, fps: 30 },
            "a.webm",
        );
        assert.equal(tour.tour, "Supply walk");
        assert.equal(tour.motion, "authored");
        assert.isUndefined(tour.duration, "a tour lasts as long as the tour");
        assert.isUndefined(tour.cameraMode);
        assert.isUndefined(tour.camera);
        assert.deepEqual(tour.destination, { download: true, filename: "a.webm" });
        const still = tourAnimationOptions({
            camera: "still",
            tour: "Supply walk",
            view: "Overview",
            seconds: 5,
            fps: 60,
        });
        assert.equal(still.cameraMode, "stationary");
        assert.equal(still.duration, 5000);
        assert.deepEqual(still.camera, { view: "Overview" });
        assert.isUndefined(still.tour);
        assert.isUndefined(still.destination);
        const current = tourAnimationOptions({ camera: "still", tour: null, view: null, seconds: 3, fps: 30 });
        assert.isUndefined(current.camera, "the reader's camera");
    });

    it("words why a recording failed by its reason, and dropped frames as a warning", () => {
        for (const [reason, words] of [
            ["hidden", "The tab was hidden, so the recording stopped."],
            ["resized", "The canvas changed size, so the recording stopped."],
            ["interrupted", "The camera was moved, so the recording stopped."],
            ["replaced", "Another camera move took over, so the recording stopped."],
            ["mode-changed", "The drawing mode changed, so the recording stopped."],
            ["removed", "The tour was deleted, so the recording stopped."],
        ] as const) {
            assert.equal(failureWords(thrown("E_CAPTURE_FAILED", { reason })), words);
        }
        assert.equal(failureWords(thrown("E_UNSUPPORTED", { reason: "xr", mode: "vr" })), "Not while in VR or AR.");
        assert.equal(
            failureWords(thrown("E_UNSUPPORTED", { reason: "mode", modes: ["3d"], mode: "2d" })),
            "A view does not fit this drawing mode.",
        );
        assert.equal(failureWords(thrown("E_BAD_COMMAND", { reason: "no-stops" })), "The tour has no stops.");
        assert.equal(failureWords(thrown("E_BAD_COMMAND", { reason: "name-taken", name: "a" })), "That name is taken.");
        assert.deepEqual(framesWords({ totalFrames: 420, likelyToDropFrames: false }), {
            value: "420 frames",
            warning: null,
        });
        assert.deepEqual(framesWords({ totalFrames: 840, likelyToDropFrames: true, recommendedFps: 30 }), {
            value: "840 frames",
            warning: "This browser may drop frames at this rate. 30 fps is recommended.",
        });
    });

    it("words a capture's codes as being about the image, and the same codes elsewhere as before", () => {
        assert.equal(failureWords(thrown("E_TOO_LARGE"), true), "The image is too large for this browser.");
        assert.equal(failureWords(thrown("E_TOO_LARGE")), "The graph is too large for this format.");
        assert.equal(
            failureWords(thrown("E_UNSUPPORTED", { reason: "format", format: "mp4" })),
            "This browser cannot write this image format.",
        );
        assert.equal(failureWords(thrown("E_UNSUPPORTED", { reason: "other" })), "This browser cannot do this.");
        assert.equal(
            failureWords(thrown("E_CAPTURE_FAILED", { media: "video" })),
            "The drawing could not be captured.",
        );
        assert.equal(
            refusalWords({ code: "E_TOO_LARGE", params: { of: "pixels" } }),
            "this browser cannot make an image this size",
        );
        assert.equal(
            refusalWords({ code: "E_UNSUPPORTED", params: { reason: "format", format: "webp" } }),
            "this browser cannot write this image format",
        );
        assert.equal(
            factWords({ code: "E_BAD_COMMAND", params: { format: "jpeg" } }),
            "Only PNG and WebP keep a transparent background.",
        );
        assert.equal(failureWords({ code: "E_TOO_LARGE" }, true), "Something went wrong.");
    });
});

describe("waitingWords", () => {
    const fact = (operations: number, category: "layout-set" | null, percent: number | null) =>
        ({ code: "PENDING_WORK", params: { operations, category, percent } }) as const;

    it("names how many graph tasks are ahead and how far the running one is", () => {
        assert.isNull(waitingWords(null));
        assert.isNull(waitingWords(fact(0, null, null)));
        assert.equal(waitingWords(fact(1, null, null)), "Waiting on 1 graph task");
        assert.equal(waitingWords(fact(3, "layout-set", 0)), "Waiting on 3 graph tasks: layout");
        assert.equal(waitingWords(fact(2, "layout-set", 41.6)), "Waiting on 2 graph tasks: layout 42%");
    });

    it("leaves out the call's own turn", () => {
        assert.isNull(waitingWords(fact(1, "layout-set", 50), 1));
        assert.equal(waitingWords(fact(2, "layout-set", 50), 1), "Waiting on 1 graph task: layout 50%");
    });
});
