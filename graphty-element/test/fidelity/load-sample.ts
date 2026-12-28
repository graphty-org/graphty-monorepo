/**
 * Loading a style fidelity sample into a `<graphty-element>` and reading back what it drew, with
 * no test runner involved: the browser tests (`mount.ts`) and the side-by-side fidelity stories
 * (`graph-io/fidelity-stories/`) both load a sample this way, so a story shows exactly the
 * drawing the scored tests judge.
 */
import "../../src/graphty-element";

import { readZipDirectory, readZipEntry, startsLikeZip, writeZip } from "../../../graph-io/src/common/zip";
import samplePictures from "../../../graph-io/test/fidelity/pictures/pictures.json";
import type { Scene } from "../../../graph-io/test/fidelity/scene";
import type { Graphty } from "../../index.js";
import packageJson from "../../package.json";
import { readDrawn } from "./drawn-scene";
import { comparerEdgeIds, extractScene } from "./extract-scene";

/** The force layout's seed, for a sample whose file does not place every node. */
export const SEED = 42;
/** Layout steps run before the first frame. */
export const PRE_STEPS = 2000;

/**
 * Hex of a byte array.
 * @param bytes - the bytes
 * @returns lowercase hex
 */
function hex(bytes: ArrayBuffer): string {
    return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The committed copies of the pictures samples name on the internet, by file name, as the build serves them. */
const PICTURE_COPIES = import.meta.glob<string>("../../../graph-io/test/fidelity/pictures/*.png", {
    query: "?url",
    import: "default",
    eager: true,
});

/**
 * Each internet picture a sample names (graph-io/test/fidelity/pictures/pictures.json), mapped to where the page
 * serves its committed copy.
 * @returns the internet URL to the served copy's absolute URL
 */
export function samplePictureUrls(): Map<string, string> {
    const urls = new Map<string, string>();
    for (const [url, file] of Object.entries(samplePictures)) {
        const served = Object.entries(PICTURE_COPIES).find(([p]) => p.endsWith(`/${file}`))?.[1];
        if (served === undefined) {
            throw new Error(`no committed copy of ${url}: graph-io/test/fidelity/pictures/${file} is missing`);
        }
        urls.set(url, new URL(served, document.baseURI).href);
    }
    return urls;
}

/**
 * Text with every internet picture it names pointed at its committed copy.
 * @param text - the text
 * @returns the text, pointed at the copies
 */
function pointAtCopies(text: string): string {
    let local = text;
    for (const [url, copy] of samplePictureUrls()) {
        local = local.replaceAll(url, copy);
    }
    return local;
}

/**
 * A zip's entries (a .cys session) with every internet picture a text entry names pointed at its committed copy.
 * @param zip - the archive's bytes
 * @returns the rewritten archive (stored entries), or null when no entry named one
 */
async function pointZipAtCopies(zip: Uint8Array): Promise<Blob | null> {
    const limits = { maxBytes: Infinity, maxRatio: Infinity };
    const entries: { name: string; data: Uint8Array }[] = [];
    let changed = false;
    for (const entry of readZipDirectory(zip)) {
        const data = entry.directory ? new Uint8Array(0) : await readZipEntry(zip, entry, limits);
        let text: string;
        try {
            text = new TextDecoder("utf-8", { fatal: true }).decode(data);
        } catch {
            entries.push({ name: entry.name, data }); // a binary entry: nothing to point elsewhere
            continue;
        }
        const local = pointAtCopies(text);
        changed ||= local !== text;
        entries.push({ name: entry.name, data: local === text ? data : new TextEncoder().encode(local) });
    }
    return changed ? new Blob(Array.from(writeZip(entries), (part) => new Uint8Array(part))) : null;
}

/**
 * A sample file's sha256 as stored, and its bytes as the element should see them: gunzipped when
 * stored compressed, since nothing in graphty-element unzips a `.gz`, and with every picture it names
 * on the internet pointed at its committed copy, inside a .cys session's zip too. A picture loaded
 * from the internet made the drawing depend on that host answering: raw.githubusercontent.com
 * answering 503 once left the cytoscape.js logo out of one of two captures of the same story (#9247),
 * and failing to load it left it off a .cys sample's nodes in one of two captures (#12079).
 * @param stored - the file's bytes as stored
 * @param gzipped - whether the file is stored compressed
 * @returns the stored file's hash and the bytes to load
 */
export async function sampleData(
    stored: Uint8Array<ArrayBuffer>,
    gzipped: boolean,
): Promise<{ sha256: string; data: Blob }> {
    const sha256 = hex(await crypto.subtle.digest("SHA-256", stored));
    const blob = new Blob([stored]);
    const data = gzipped ? await new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).blob() : blob;
    const bytes = new Uint8Array(await data.arrayBuffer());
    if (startsLikeZip(bytes)) {
        return { sha256, data: (await pointZipAtCopies(bytes)) ?? data };
    }
    let text: string;
    try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        return { sha256, data }; // not text: nothing to point elsewhere
    }
    const local = pointAtCopies(text);
    return { sha256, data: local === text ? data : new Blob([local]) };
}

/**
 * A fresh element set up as every fidelity drawing is: 2D, a seeded layout run before the first
 * frame. Append it to the page, then call {@link importSample}.
 * @param width - CSS pixels
 * @param height - CSS pixels
 * @param view - the view it opens in: 2D unless given (the graphty app opens in 3D)
 * @returns the element
 */
export function createSampleElement(width: number, height: number, view: "2d" | "3d" = "2d"): Graphty {
    const element = document.createElement("graphty-element");
    element.style.cssText = `display:block;width:${String(width)}px;height:${String(height)}px`;
    // The samples are drawn with their file's styles, the file styles experiment.
    element.features = ["file-styles"];
    // The working graph off: the programs a file came from lay out and draw every element, hidden
    // ones included, so the drawing is compared over the whole graph.
    element.workingGraph = false;
    element.viewMode = view;
    element.layoutConfig = { seed: SEED };
    // Run the layout before the first frame, as the File Styles stories do: drawing every step
    // of a few hundred nodes in a software-rendered Chromium does not settle in
    // waitForStableFrame's 30 seconds.
    element.layoutBehavior = { layout: { preSteps: PRE_STEPS } };
    return element;
}

/**
 * Imports a sample into an element with the file's styles and waits for a stable frame.
 * @param element - an element from {@link createSampleElement}, already on the page
 * @param format - graph-io's format name
 * @param url - where the (uncompressed) file is
 * @param graphName - which graph to read from a file that holds several (a session's network title),
 *     when not its first
 * @param formatOptions - the reader's own options the program drew the file with (Gephi's Preview
 *     settings), when there are any
 * @param imageBaseUrl - where the sample file is served, which the pictures it names by relative paths are beside
 *     (`url` is a Blob's, which has no directory)
 * @param layout - the load's layout choice: `"placed"` is how the graphty app opens a file from its start page
 * @returns how it was loaded and placed, for the scene's provenance
 */
export async function importSample(
    element: Graphty,
    format: string,
    url: string,
    graphName?: string,
    formatOptions: Readonly<Record<string, unknown>> = {},
    imageBaseUrl?: string,
    layout: "recommended" | "placed" = "recommended",
): Promise<string> {
    await element.updateComplete;
    // session.data.import, which takes the format's own reader options (formatOptions) that
    // loadFromUrl does not. `layout: "recommended"` keeps a file's own coordinates (graphty-element
    // picks "fixed" when every node carries one, else a computed layout), so positions are scored
    // against references that keep them.
    const config = { ...formatOptions, ...(graphName === undefined ? { url } : { url, graphName }) };
    const named =
        (graphName === undefined ? "" : `, graphName: ${JSON.stringify(graphName)}`) +
        Object.entries(formatOptions)
            .map(([k, v]) => `, ${k}: ${JSON.stringify(v)}`)
            .join("");
    // Framed as the file's program frames it (sigma.js fits node centers 30 px in), as the scorecard judges how much
    // of the canvas the drawing fills against the program's own (issue #5367). Lengths are scaled as the graphty app
    // loads a file (its FILE_STYLE_OPTIONS): a file that stores no positions is laid out at the spacing its program's
    // own layout leaves, so its nodes are as large beside the gaps as the program draws them (issue #3168).
    const styleOptions = {
        framing: "file" as const,
        lengths: "spacing" as const,
        ...(imageBaseUrl === undefined ? {} : { imageBaseUrl }),
    };
    const based = imageBaseUrl === undefined ? "" : ", imageBaseUrl";
    const route = `session.data.import({ type: "${format}", config: { url${named} } }, { styles: "file", layout: "${layout}", styleOptions: { framing: "file", lengths: "spacing"${based} } })`;
    await element.session.data.import({ type: format, config }, { styles: "file", layout, styleOptions });
    await element.waitForSettled();
    await element.session.styles.settled();
    await element.waitForStableFrame();

    // Which layout drew it, and how many nodes the file placed: a position score is only
    // meaningful when the layout is "fixed" (every node carried a coordinate).
    const placement = `layout ${String(element.layout)}, ${String(element.session.seededNodeCount)} of ${String(element.session.status.counts.nodes)} nodes placed by the file`;
    return `${route}; ${placement}`;
}

/**
 * The scene a mounted element drew, read off its renderer.
 * @param element - the element
 * @param sha256 - the sample's hash
 * @param command - how it was loaded
 * @returns the scene
 */
export function drawnScene(element: Graphty, sha256: string, command: string): Scene {
    const scene = extractScene(element, readDrawn(element.graph), {
        version: `${packageJson.version} (source)`,
        command,
        sourceSha256: sha256,
    });
    const ids = comparerEdgeIds(element.session.data.edges());
    return { ...scene, edges: scene.edges.map((e) => ({ ...e, id: ids.get(e.id) ?? e.id })) };
}

/**
 * Each node's `name` and `label` columns, for routes that name nodes by them.
 * @param element - the mounted element
 * @returns graphty node id to each column's value
 */
export function nodeKeys(element: Graphty): { name: Map<string, string>; label: Map<string, string> } {
    const name = new Map<string, string>();
    const label = new Map<string, string>();
    for (const record of element.session.data.nodes()) {
        if (typeof record.name === "string" || typeof record.name === "number") {
            name.set(String(record.id), String(record.name));
        }
        if (typeof record.label === "string" || typeof record.label === "number") {
            label.set(String(record.id), String(record.label));
        }
    }
    return { name, label };
}
