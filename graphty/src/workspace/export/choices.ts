/**
 * The Export dialog's choices and what they turn into: the options handed to graphty-element's
 * `captureScreenshot`, `captureAnimation` and `exportGraph`, and the file names. The screenshot
 * presets are the element's (`SCREENSHOT_PRESET_DESCRIPTORS`); only their names are the app's.
 * No React, so the rules are tested on their own.
 */

import type {
    AnimationOptions,
    CaptureEstimate,
    ExportResult,
    ExportScope,
    OperationCategory,
    PendingWorkProgress,
    ScreenshotLegendPosition,
    ScreenshotOptions,
} from "@graphty/graphty-element";
import {
    type FormatDescriptor,
    type OptionDescriptor,
    SCREENSHOT_PRESET_DESCRIPTORS,
} from "@graphty/graphty-element/catalog";
import {
    type CodedFact,
    type GraphtyErrorCode,
    isGraphtyError,
    type ScreenshotPreset,
} from "@graphty/graphty-element/session";

/** An image format `captureScreenshot` writes. */
export type ImageFormat = NonNullable<ScreenshotOptions["format"]>;

/** An image size: a multiple of the canvas, or the thumbnail's fixed 400 x 300. */
export type ImageSize = "1x" | "2x" | "4x" | "400x300";

/** What the image is drawn against. */
type ImageBackground = "canvas" | "transparent";

/** What a screenshot preset sets: the image's format, size and background. */
interface ImageLook {
    readonly format: ImageFormat;
    readonly size: ImageSize;
    readonly background: ImageBackground;
}

/** The Image output's choices: a camera's Export image... */
export interface CameraImageChoices {
    /**
     * The preset the reader picked, null for Custom. Picking one sets the format, size and
     * background; changing those afterwards leaves the pick alone, and the pick's other settings
     * (quality, enhancement) still apply.
     */
    readonly preset: PresetId | null;
    readonly format: ImageFormat;
    readonly size: ImageSize;
    readonly background: ImageBackground;
    /** Null for the reader's camera, else a view name: a camera view's id or a saved view's name. */
    readonly view: string | null;
    /** Whether the image carries the key; undefined follows whether the canvas shows the legend. */
    readonly legend?: boolean;
    /** The corner the key sits in. */
    readonly corner: ScreenshotLegendPosition;
}

/**
 * Which records a data export writes: everything, or one of the element's export scopes (a kept
 * set by id, a loaded source by key).
 */
export type DataScope = "all" | "shown" | "selection" | `set:${string}` | `source:${string}`;

/** The Data output's choices. */
export interface DataChoices {
    /** A format id from `session.catalog.formats()` that can be written. */
    readonly format: string;
    /** One of the format's `exportVariants`, by id, when it has them. */
    readonly variant?: string;
    /** The key options' values, by option name; a row reads only its own options from here. */
    readonly values: Readonly<Record<string, unknown>>;
    readonly scope: DataScope;
    /** The columns written, by name or result path; undefined writes every column not hidden. */
    readonly columns?: readonly string[];
}

/** The node table as CSV; every other row starts on its options' own defaults. */
const DEFAULT_DATA: DataChoices = { format: "csv", variant: "csv", values: { table: "nodes" }, scope: "all" };

/**
 * The element's export scope for a scope choice.
 * @param scope - the choice.
 * @returns the scope.
 */
export function exportScope(scope: DataScope): ExportScope {
    if (scope === "all") {
        return "all";
    }
    if (scope.startsWith("source:")) {
        return { kind: "source", sources: [scope.slice(7)] };
    }
    return scope.startsWith("set:") ? { set: scope.slice(4) } : (scope as "shown" | "selection");
}

/** One row of the Data output's Format list: a format, or one of its export variants. */
interface FormatRow {
    /** `<format>` or `<format>/<variant>`. */
    readonly id: string;
    readonly format: string;
    readonly variant?: string;
    readonly plainName: string;
    readonly extensions: readonly string[];
    /** The writer options the row fixes. */
    readonly preset: Readonly<Record<string, unknown>>;
    /** The writer options that apply to the row. */
    readonly options: readonly OptionDescriptor[];
}

/**
 * Whether a format's files hold no styles at all (`styles.write` "none", as CSV's): there the
 * `styles` option writes nothing -- a CSV is the same file with it on or off -- so its row leaves
 * the option out (tier 4, R14) and the export reports the layers as not written.
 * @param format - the format.
 * @returns true when its writer keeps no styles.
 */
export function writesNoStyles(format: FormatDescriptor | undefined): boolean {
    return (format?.styles?.write ?? "none") === "none";
}

/**
 * The Format list: one row per file type the element writes -- each format's export variants
 * when it has them, else the format -- Graphty JSON first, then catalog order. A format that
 * writes no styles offers no Include styles.
 * @param formats - `session.catalog.formats()`.
 * @returns the rows.
 */
export function formatRows(formats: readonly FormatDescriptor[]): FormatRow[] {
    return formats
        .filter((format) => format.canExport)
        .sort((a, b) => Number(b.id === "graphty") - Number(a.id === "graphty"))
        .flatMap((format) => {
            const own = (options: readonly OptionDescriptor[]): readonly OptionDescriptor[] =>
                writesNoStyles(format) ? options.filter((option) => option.name !== "styles") : options;
            return format.exportVariants === undefined
                ? [
                      {
                          id: format.id,
                          format: format.id,
                          plainName: format.plainName,
                          extensions: format.extensions,
                          preset: {},
                          options: own(format.writerOptions ?? []),
                      },
                  ]
                : format.exportVariants.map((variant) => ({
                      id: `${format.id}/${variant.id}`,
                      format: format.id,
                      variant: variant.id,
                      plainName: variant.plainName,
                      extensions: variant.extensions,
                      preset: variant.preset,
                      options: own(variant.options),
                  }));
        });
}

/**
 * The options a row shows under Format: the ones the element does not mark advanced (CSV's
 * Table, Neo4j's Tables).
 * @param row - the row.
 * @returns the key options.
 */
function keyOptions(row: FormatRow): readonly OptionDescriptor[] {
    return row.options.filter((option) => option.advanced !== true && option.type === "enum");
}

/**
 * The writer options for a row: the app's own defaults, its preset, each key option's value (the
 * first choice when none is set), then every other option of the row the reader set; the rest stay
 * the element's defaults. The app's one default of its own: a partition's group is written as its
 * rank by size (`groupRanks`), the "Group 2" the legend and the summaries name it by, so an
 * exported table joins the picture. Every export also asks for the graph's styles, so every
 * format that can hold them gets them and the losses name what it cannot, and rewrites node ids a
 * format cannot hold (text ids in GML), each original kept in the file for reading it back, so
 * every graph can be saved in every format.
 * @param row - the row.
 * @param values - the choices' values.
 * @returns the options for `exportGraph` / `downloadGraph`.
 */
export function writerOptions(row: FormatRow, values: DataChoices["values"]): Record<string, unknown> {
    const set = Object.fromEntries(
        row.options
            .filter((option) => values[option.name] !== undefined)
            .map((option) => [option.name, values[option.name]]),
    );
    const chosen = Object.fromEntries(
        keyOptions(row).map((option) => [
            option.name,
            values[option.name] ?? option.default ?? option.values?.[0]?.value,
        ]),
    );
    // Only where the row declares them: the project file (Graphty JSON) takes no options at all.
    const own = Object.fromEntries(
        Object.entries(APP_DEFAULTS).filter(([name]) => row.options.some((option) => option.name === name)),
    );
    return { ...own, ...row.preset, ...set, ...chosen };
}

/** The app's own writer defaults, each sent only to a row that declares it (see writerOptions). */
const APP_DEFAULTS: Readonly<Record<string, unknown>> = { styles: true, sanitizeIds: "mangle", groupRanks: true };

/**
 * The options for one data export, for the preview and the save alike: the row's writer options
 * (see writerOptions), then the scope and the columns written. The project file (Graphty JSON) is
 * the whole project, so it takes neither.
 * @param row - the format row.
 * @param choices - the data choices.
 * @param columns - the columns to write; every one when undefined.
 * @returns the `exportGraph` / `downloadGraph` options.
 */
export function dataExportOptions(
    row: FormatRow,
    choices: DataChoices,
    columns: readonly string[] | undefined = choices.columns,
): Record<string, unknown> {
    const options = writerOptions(row, choices.values);
    const scope = exportScope(choices.scope);
    if (row.format === "graphty") {
        return options;
    }
    return {
        ...options,
        scope,
        ...(columns === undefined ? {} : { columns }),
    };
}

/** The preview stops at this many lines or this many characters, whichever comes first. */
const PREVIEW_LINES = 6;
const PREVIEW_CHARS = 4096;

/**
 * The start of an export, read from its first chunks only: never the whole file.
 * @param result - the export.
 * @returns up to PREVIEW_LINES lines and PREVIEW_CHARS characters.
 */
export async function previewOf(result: ExportResult): Promise<string> {
    const decoder = new TextDecoder();
    let text = "";
    for await (const chunk of result.bytes) {
        text += decoder.decode(chunk, { stream: true });
        if (text.length >= PREVIEW_CHARS || text.split("\n").length > PREVIEW_LINES) {
            break;
        }
    }
    return text.slice(0, PREVIEW_CHARS).split("\n").slice(0, PREVIEW_LINES).join("\n");
}

/**
 * What went wrong, in the app's words, for the codes an export or a capture fails with. A key
 * `code/reason` words one `details.reason` of a code and wins over the code's own words.
 */
const FAILURE_WORDS: Partial<Readonly<Record<GraphtyErrorCode | `${GraphtyErrorCode}/${string}`, string>>> = {
    E_OUT_OF_MEMORY: "The browser ran out of memory.",
    E_TOO_LARGE: "The graph is too large for this format.",
    E_CAP_EXCEEDED: "The graph is too large for this format.",
    E_UNKNOWN_FORMAT: "This format is not available.",
    E_UNKNOWN_OPTION: "A setting is not one this format has.",
    E_OPTION_RANGE: "A setting is out of range.",
    E_UNSUPPORTED: "This browser cannot do this.",
    E_DISPOSED: "The graph was closed.",
    E_UNKNOWN_CAMERA: "This view is not available.",
    "E_UNSUPPORTED/format": "This browser cannot write this image format.",
    "E_UNSUPPORTED/mode": "A view does not fit this drawing mode.",
    "E_UNSUPPORTED/xr": "Not while in VR or AR.",
    "E_BAD_COMMAND/name-taken": "That name is taken.",
    "E_BAD_COMMAND/no-stops": "The tour has no stops.",
    E_CAPTURE_FAILED: "The drawing could not be captured.",
    "E_CAPTURE_FAILED/hidden": "The tab was hidden, so the recording stopped.",
    "E_CAPTURE_FAILED/resized": "The canvas changed size, so the recording stopped.",
    "E_CAPTURE_FAILED/interrupted": "The camera was moved, so the recording stopped.",
    "E_CAPTURE_FAILED/replaced": "Another camera move took over, so the recording stopped.",
    "E_CAPTURE_FAILED/mode-changed": "The drawing mode changed, so the recording stopped.",
    "E_CAPTURE_FAILED/removed": "The tour was deleted, so the recording stopped.",
};

/** The words for the codes a screenshot shares with other failures but means something else by. */
const IMAGE_WORDS: Partial<Readonly<Record<GraphtyErrorCode, string>>> = {
    E_TOO_LARGE: "The image is too large for this browser.",
    E_OUT_OF_MEMORY: "The browser ran out of memory for an image this size.",
    E_OPTION_RANGE: "The image size is not valid.",
    E_BAD_COMMAND: "Only PNG and WebP keep a transparent background.",
};

/**
 * The words for a code and its `reason`; a code the app has no words for shows as itself.
 * @param code - the code.
 * @param reason - its `reason` detail or param, when it has one.
 * @param image - whether it came from a screenshot, which words some codes as being about the image.
 * @returns the sentence.
 */
function codeWords(code: string, reason: unknown, image: boolean): string {
    const words: Readonly<Record<string, string | undefined>> = FAILURE_WORDS;
    const imageWords: Readonly<Record<string, string | undefined>> = image ? IMAGE_WORDS : {};
    const byReason = typeof reason === "string" ? words[`${code}/${reason}`] : undefined;
    return byReason ?? imageWords[code] ?? words[code] ?? `Something went wrong (${code}).`;
}

/**
 * What went wrong, worded by the error's code (and its `details.reason`); anything that is not a
 * GraphtyError has no code to word.
 * @param error - what the element threw.
 * @param image - whether it came from a screenshot, which words some codes as being about the image.
 * @returns the sentence.
 */
export function failureWords(error: unknown, image = false): string {
    return isGraphtyError(error) ? codeWords(error.code, error.details.reason, image) : "Something went wrong.";
}

/**
 * Why a screenshot with some options would fail, worded by `canCaptureScreenshot`'s coded reason
 * (and its `params.reason`).
 * @param fact - the coded reason.
 * @returns the sentence.
 */
export function factWords(fact: CodedFact): string {
    return codeWords(fact.code, fact.params.reason, true);
}

/**
 * Why a size cannot be captured, in a phrase that follows the size: the browser's limit on an
 * image, or the capture's own failure words.
 * @param reason - `canCaptureScreenshot`'s coded reason.
 * @returns the phrase.
 */
export function refusalWords(reason: CodedFact): string {
    if (reason.code === "E_TOO_LARGE") {
        return "this browser cannot make an image this size";
    }
    const words = factWords(reason).replace(/\.$/, "");
    return words.charAt(0).toLowerCase() + words.slice(1);
}

/** The id of one of graphty-element's screenshot presets. */
type PresetId = ScreenshotPreset["id"];

/** The app's words for the element's screenshot presets; the settings are the element's. */
export const PRESET_LABELS: Readonly<Record<PresetId, string>> = {
    "web-share": "To share",
    print: "For print",
    thumbnail: "Thumbnail",
    documentation: "For documentation",
};

/**
 * The image choices a screenshot preset sets.
 * @param preset - one of `SCREENSHOT_PRESET_DESCRIPTORS`.
 * @returns its format, size and background.
 */
export function presetChoices(preset: ScreenshotPreset): ImageLook {
    return {
        format: preset.format,
        size: (preset.multiplier === undefined
            ? `${String(preset.width)}x${String(preset.height)}`
            : `${String(preset.multiplier)}x`) as ImageSize,
        background: preset.transparentBackground === true ? "transparent" : "canvas",
    };
}

/** The label of the preset list's entry for no preset. */
export const CUSTOM = "Custom";

export const DEFAULT_CAMERA_IMAGE: CameraImageChoices = {
    preset: SCREENSHOT_PRESET_DESCRIPTORS[0].id,
    ...presetChoices(SCREENSHOT_PRESET_DESCRIPTORS[0]),
    view: null,
    corner: "bottom-right",
};

/**
 * Why a background cannot be used with a format, or null when it can.
 * @param format - the image format.
 * @param background - the background.
 * @returns the reason, or null.
 */
export function backgroundRefusal(format: ImageFormat, background: ImageBackground): string | null {
    return background === "transparent" && format !== "png" ? "Only PNG keeps a transparent background" : null;
}

/**
 * The camera a view choice asks for. Fit frames every node from the angle on screen, not from the
 * element's fixed diagonal, so the picture is the drawing the reader turned.
 * @param view - a camera view's id or a saved view's name.
 * @returns the screenshot's camera option.
 */
function cameraOf(view: string): NonNullable<ScreenshotOptions["camera"]> {
    return view === "fitToGraph" ? { view, params: { keepAngle: true } } : { view };
}

/**
 * The options for one capture from a camera, or from the reader's camera.
 * @param choices - the image choices.
 * @param view - the view to capture from; null for the reader's camera.
 * @param destination - where the element sends the image.
 * @param downloadFilename - the file name, for a download.
 * @returns the screenshot options.
 */
function captureOptions(
    choices: ImageLook & Pick<CameraImageChoices, "preset">,
    view: string | null,
    destination: NonNullable<ScreenshotOptions["destination"]>,
    downloadFilename?: string,
): ScreenshotOptions {
    const preset = SCREENSHOT_PRESET_DESCRIPTORS.find((entry) => entry.id === choices.preset);
    return {
        format: choices.format,
        ...(choices.size === "400x300" ? { width: 400, height: 300 } : { multiplier: Number.parseInt(choices.size) }),
        transparentBackground: choices.background === "transparent",
        // A picture shows the data, not what the reader happened to click.
        showSelection: false,
        ...(preset?.enhanceQuality === true ? { enhanceQuality: true } : {}),
        ...(preset?.quality === undefined ? {} : { quality: preset.quality }),
        ...(view === null ? {} : { camera: cameraOf(view) }),
        destination,
        ...(downloadFilename === undefined ? {} : { downloadFilename }),
    };
}

/**
 * The options for one capture from the Image output.
 * @param choices - the image choices.
 * @param destination - where the element sends the image.
 * @param downloadFilename - the file name, for a download.
 * @returns the screenshot options.
 */
export function cameraScreenshotOptions(
    choices: CameraImageChoices,
    destination: NonNullable<ScreenshotOptions["destination"]>,
    downloadFilename?: string,
): ScreenshotOptions {
    return captureOptions(choices, choices.view, destination, downloadFilename);
}

/**
 * A name as a file name part: lower case, runs of anything but letters and digits as one "-".
 * @param name - the name.
 * @returns the part; "untitled" when nothing is left.
 */
export function slug(name: string): string {
    const part = name
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/g, "-")
        .replaceAll(/(?:^-)|(?:-$)/g, "");
    return part === "" ? "untitled" : part;
}

/**
 * A file name, `<project>_<what>.<ext>` (tier1-design.md section T13).
 * @param project - the project's name.
 * @param what - the view or the table.
 * @param extension - the extension, without its dot.
 * @returns the file name.
 */
export function fileName(project: string, what: string, extension: string): string {
    return `${slug(project)}_${slug(what)}.${extension}`;
}

/** The extension of each image format. */
export const IMAGE_EXTENSIONS: Readonly<Record<ImageFormat, string>> = { png: "png", jpeg: "jpg", webp: "webp" };

/** The Video output's choices: a tour's Export video... */
export interface TourVideoChoices {
    /** Still: the camera holds on `view`; tour: the element plays the saved tour `tour`. */
    readonly camera: "still" | "tour";
    /** The saved tour a tour recording plays; null for the project's first. */
    readonly tour: string | null;
    /** The view a still recording holds: null for the reader's camera, else a view name. */
    readonly view: string | null;
    /** A still recording's length in seconds; a tour's length is the tour's own. */
    readonly seconds: number;
    readonly fps: 30 | 60;
}

const DEFAULT_TOUR_VIDEO: TourVideoChoices = { camera: "tour", tour: null, view: null, seconds: 5, fps: 30 };

/**
 * The options for one recording. A tour is named and its length is the element's plan of it, each
 * flight recorded as authored (the app covers the canvas when motion is reduced); a still holds a
 * view for its seconds.
 * @param choices - the video choices; a tour recording needs its tour named.
 * @param downloadFilename - the file name, for a download; none keeps the video as a blob.
 * @returns the `captureAnimation` options.
 */
export function tourAnimationOptions(choices: TourVideoChoices, downloadFilename?: string): AnimationOptions {
    const destination =
        downloadFilename === undefined ? {} : { destination: { download: true, filename: downloadFilename } };
    if (choices.camera === "tour" && choices.tour !== null) {
        return { tour: choices.tour, motion: "authored", fps: choices.fps, format: "auto", ...destination };
    }
    return {
        cameraMode: "stationary",
        duration: choices.seconds * 1000,
        fps: choices.fps,
        format: "auto",
        ...(choices.view === null ? {} : { camera: { view: choices.view } }),
        ...destination,
    };
}

/**
 * The element's frame estimate in the app's words: the frame count, and when the element expects
 * frames to drop, the warning that says so.
 * @param estimate - `estimateAnimationCapture`'s answer.
 * @returns the value and the warning, null when no frames are expected to drop.
 */
export function framesWords(estimate: CaptureEstimate): { value: string; warning: string | null } {
    const value = `${String(estimate.totalFrames)} frames`;
    if (!estimate.likelyToDropFrames) {
        return { value, warning: null };
    }
    const fps = estimate.recommendedFps === undefined ? "" : ` ${String(estimate.recommendedFps)} fps is recommended.`;
    return { value, warning: `This browser may drop frames at this rate.${fps}` };
}

/**
 * Hands the reader a file the page made (a data table, a style file, a recipe).
 * @param blob - the file's contents.
 * @param name - its name.
 */
export function saveBlob(blob: Blob, name: string): void {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    URL.revokeObjectURL(url);
}

/** The outputs, in the dialog's list order. */
export type OutputId = "image" | "video" | "data" | "report" | "styles" | "recipe" | "project";

/** One file exported in this visit, which Recent lists and opens again with its choices. */
export interface RecentExport {
    readonly output: OutputId;
    readonly name: string;
    readonly choices?: CameraImageChoices | TourVideoChoices | DataChoices;
}

/** A section the reader can put in the report or leave out. */
export type ReportSection = "image" | "notes" | "pinned" | "validation" | "changes" | "methods" | "tables";

/** The sections, in the report's order, with the checklist's names. */
export const REPORT_SECTIONS: readonly { readonly id: ReportSection; readonly name: string }[] = [
    { id: "image", name: "Image" },
    { id: "notes", name: "Notes" },
    { id: "pinned", name: "Pinned items" },
    { id: "validation", name: "Validation report" },
    { id: "changes", name: "Data changes" },
    { id: "methods", name: "Methods" },
    { id: "tables", name: "Data tables" },
];

/** The Report output's choices. */
export interface ReportChoices {
    readonly title: string;
    /** The most rows each data table shows. */
    readonly rowCap: number;
    readonly sections: readonly ReportSection[];
    /** The reader's own words, put in as written; left out when blank. */
    readonly summary: string;
    readonly findings: string;
}

/** Every section, the first 20 rows of each table, and no prose yet. */
export const DEFAULT_REPORT: ReportChoices = {
    title: "",
    rowCap: 20,
    sections: REPORT_SECTIONS.map((section) => section.id),
    summary: "",
    findings: "",
};

/** What the Export dialog holds: the output shown, each output's choices and the files exported so far. */
export interface ExportDraft {
    readonly output: OutputId;
    readonly cameraImage: CameraImageChoices;
    readonly tourVideo: TourVideoChoices;
    readonly data: DataChoices;
    readonly report: ReportChoices;
    readonly recent: readonly RecentExport[];
    /** The opening (what Export... was opened on) the dialog was last set up for; null once it closes. */
    readonly opening: string | null;
}

/** The Export dialog before the reader changes anything: Image, and each output's defaults. */
export const EXPORT_START: ExportDraft = {
    output: "image",
    cameraImage: DEFAULT_CAMERA_IMAGE,
    tourVideo: DEFAULT_TOUR_VIDEO,
    data: DEFAULT_DATA,
    report: DEFAULT_REPORT,
    recent: [],
    opening: null,
};

/** What each kind of queued graph work is called while an export waits behind it. */
const WORK_WORDS: Readonly<Record<OperationCategory, string>> = {
    "style-init": "styles",
    "style-apply": "styles",
    "style-edit": "styles",
    "data-add": "data",
    "data-remove": "data",
    "data-update": "data",
    "layout-set": "layout",
    "layout-update": "layout",
    "algorithm-run": "algorithm",
    "camera-update": "camera",
    "view-mode": "view",
    "render-update": "drawing",
};

/**
 * What an export or a capture is waiting behind, from the element's `PENDING_WORK` reading: how
 * many graph tasks are left and, when one is running, what kind and how far along.
 * @param fact - the latest reading, or null before any.
 * @param own - how many of the counted operations are the call's own turn (a capture counts itself).
 * @returns the words, or null when nothing else is ahead.
 */
export function waitingWords(fact: PendingWorkProgress | null, own = 0): string | null {
    const left = (fact?.params.operations ?? 0) - own;
    if (fact === null || left <= 0) {
        return null;
    }
    const { category, percent } = fact.params;
    const tasks = `Waiting on ${String(left)} graph ${left === 1 ? "task" : "tasks"}`;
    if (category === null) {
        return tasks;
    }
    const done = percent !== null && percent > 0 ? ` ${String(Math.round(percent))}%` : "";
    return `${tasks}: ${WORK_WORDS[category]}${done}`;
}
