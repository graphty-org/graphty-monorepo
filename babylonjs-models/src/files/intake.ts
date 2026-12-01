/**
 * @file Turning a model source -- files, bytes or a URL -- into a checked file set.
 *
 * read bytes (limits first) -> unpack a .zip -> pick the main file and detect its format by
 * bytes -> check references and structure -> summary. Nothing here decodes geometry or images,
 * and nothing reaches Babylon.js or the DOM (design/rendering/node-models.md section 3).
 */

import {
    BUILT_IN_MODEL_FORMATS,
    detectModelFormat,
    imageFormatOf,
    isZip,
    type ModelFormat,
    splatExtensionOf,
    splatKind,
} from "./detect.js";
import { findFbxParts, scanFbx } from "./fbxChecks.js";
import { checkGltf, findGltfParts, parseGltfJson, readGlb } from "./gltfChecks.js";
import { DEFAULT_MODEL_LIMITS } from "./limits.js";
import { isPrivateHost } from "./privateHost.js";
import { isGltf1, readGlb1, upgradeGltf1 } from "./readers/gltf1.js";
import {
    baseName,
    cut,
    type Findings,
    imageSize,
    ModelError,
    normalizePath,
    refuse,
    refuseAll,
    resolveReference,
    roleOfName,
} from "./references.js";
import {
    findBabylonParts,
    findObjParts,
    findPlyParts,
    scanBabylon,
    scanObj,
    scanPly,
    scanStl,
    withSkips,
} from "./textFormats.js";
import type {
    ModelFact,
    ModelFileOptions,
    ModelLimits,
    ModelPart,
    ModelProgressListener,
    ModelSource,
    ModelSummary,
    NamedBlob,
} from "./types.js";
import { unzipModel } from "./unzip.js";
import { findUsdParts, scanUsd } from "./usdChecks.js";

/** Something with bytes to read: a Blob, a File, or anything shaped like one. */
interface BlobLike {
    readonly size: number;
    arrayBuffer(): Promise<ArrayBuffer>;
}

/** The key a bare byte array is stored under. */
const BYTES_KEY = "model";

/**
 * Whether a value is shaped like a Blob.
 * @param value - The value.
 * @returns True when it has `size` and `arrayBuffer()`.
 */
function isBlobLike(value: unknown): value is BlobLike {
    return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as BlobLike).arrayBuffer === "function" &&
        typeof (value as BlobLike).size === "number"
    );
}

/**
 * Drop the folder every path shares, so the same model gets the same paths (and id) whichever
 * folder it was dropped from.
 * @param files - Path to bytes.
 * @returns The same files with the common leading folder removed.
 */
function stripCommonFolder(files: Map<string, Uint8Array>): Map<string, Uint8Array> {
    let current = files;
    for (;;) {
        const paths = [...current.keys()];
        const first = paths[0]?.split("/")[0];
        if (first === undefined || !paths.every((p) => p.startsWith(`${first}/`))) {
            return current;
        }

        current = new Map(paths.map((p) => [p.slice(first.length + 1), current.get(p) as Uint8Array]));
    }
}

/** A file of a source before it is read: its name and its bytes or blob. */
type SourceEntry = [string, BlobLike | Uint8Array];

/**
 * The files a source holds, unread, and the main file it named.
 * @param source - The source.
 * @returns The entries and the main file, if any.
 */
function entriesOfSource(source: Exclude<ModelSource, string>): { entries: SourceEntry[]; main?: string } {
    if (source instanceof Uint8Array) {
        return { entries: [[BYTES_KEY, source]] };
    }

    if (source instanceof ArrayBuffer) {
        return { entries: [[BYTES_KEY, new Uint8Array(source)]] };
    }

    if ("files" in source && source.files instanceof Map) {
        return { entries: [...source.files.entries()], main: source.main };
    }

    if (isBlobLike(source) && typeof source.name === "string") {
        return { entries: [[source.webkitRelativePath || source.name, source]] };
    }

    const many = source as Iterable<NamedBlob> | ArrayLike<NamedBlob>;
    const blobs = Symbol.iterator in many ? [...many] : Array.from(many);
    return { entries: blobs.map((blob) => [blob.webkitRelativePath || blob.name, blob]) };
}

/**
 * Read entries into path to bytes, refusing a bad path and two paths that differ only by case.
 * @param entries - The entries.
 * @param total - Their bytes in all.
 * @param onProgress - Hears the bytes read so far.
 * @returns Normalized path to a copy of the bytes.
 */
async function readEntries(
    entries: readonly SourceEntry[],
    total: number,
    onProgress?: ModelProgressListener,
): Promise<Map<string, Uint8Array>> {
    const given = new Map<string, Uint8Array>();
    const lower = new Map<string, string>();
    let loaded = 0;
    for (const [name, value] of entries) {
        const path = normalizePath(name);
        if (path === undefined || path === "") {
            refuse("E_MODEL_STRUCTURE", { rule: "path", name: cut(name) });
        }

        const other = lower.get(path.toLowerCase());
        if (other !== undefined) {
            refuse("E_MODEL_AMBIGUOUS", { candidates: [cut(other), cut(path)] });
        }

        lower.set(path.toLowerCase(), path);
        // A copy, so the caller changing its array later cannot change what the digest covers.
        onProgress?.({ stage: "reading", loaded, total, part: path });
        const bytes = value instanceof Uint8Array ? value.slice() : new Uint8Array(await value.arrayBuffer());
        given.set(path, bytes);
        loaded += bytes.length;
        onProgress?.({ stage: "reading", loaded, total, part: path });
    }

    return given;
}

/**
 * Read every shape of {@link ModelSource} except a URL into path to bytes, checking the byte
 * limit before reading anything.
 * @param source - The source.
 * @param limits - The limits in force.
 * @param onProgress - Hears the bytes read so far, file by file (stage `"reading"`).
 * @returns The file set as given, and the main file the source named.
 */
export async function readModelFiles(
    source: Exclude<ModelSource, string>,
    limits: ModelLimits,
    onProgress?: ModelProgressListener,
): Promise<{ given: Map<string, Uint8Array>; main?: string }> {
    const read = entriesOfSource(source);
    const { entries } = read;
    let { main } = read;
    if (entries.length === 0) {
        refuse("E_MODEL_FORMAT_UNKNOWN", { fileName: null });
    }

    const total = entries.reduce(
        (sum, [, value]) => sum + (value instanceof Uint8Array ? value.length : value.size),
        0,
    );
    if (total > limits.maxBytes) {
        refuse("E_MODEL_TOO_LARGE", { what: "bytes", found: total, limit: limits.maxBytes });
    }

    const given = await readEntries(entries, total, onProgress);
    const stripped = stripCommonFolder(given);
    if (main !== undefined && stripped !== given) {
        const prefix = [...given.keys()][0].slice(0, [...given.keys()][0].length - [...stripped.keys()][0].length);
        main = main.startsWith(prefix) ? main.slice(prefix.length) : main;
    }

    return { given: stripped, ...(main === undefined ? {} : { main }) };
}

/**
 * A set that is one `.zip` as its entries (design 3.1), so a model's id covers the files it holds
 * however they arrived: a zip, a folder or parts supplied one by one.
 * @param given - The set as given.
 * @param limits - The limits in force.
 * @param onProgress - Hears the zip being unpacked (stage `"unpacking"`).
 * @returns The zip's entries without their common folder, or the set unchanged.
 * @throws ModelError `E_MODEL_ZIP` or `E_MODEL_TOO_LARGE` for a zip that cannot be read safely.
 */
export async function unpackZip(
    given: ReadonlyMap<string, Uint8Array>,
    limits: ModelLimits,
    onProgress?: ModelProgressListener,
): Promise<ReadonlyMap<string, Uint8Array>> {
    if (given.size !== 1) {
        return given;
    }

    const [[name, only]] = given;
    const format = isZip(only) ? detectModelFormat({ filename: name, head: only })?.format : undefined;
    if (format !== "zip") {
        return given;
    }

    onProgress?.({ stage: "unpacking", loaded: 0, total: only.length, part: name });
    const unpacked = stripCommonFolder(await unzipModel(only, limits.maxBytes));
    onProgress?.({ stage: "unpacking", loaded: only.length, total: only.length, part: name });
    return unpacked;
}

/**
 * The URL as it may appear in a fact: no query, no fragment, no credentials.
 * @param url - The URL.
 * @returns origin + path.
 */
function shownUrl(url: URL): string {
    return cut(url.origin === "null" ? `${url.protocol}${url.pathname}` : `${url.origin}${url.pathname}`);
}

/** The fetch this module calls, typed without the DOM. */
type FetchLike = (
    url: string,
    init: Record<string, unknown>,
) => Promise<{
    ok: boolean;
    status: number;
    /** True when the answer came from another address than the one asked for. */
    redirected?: boolean;
    /** The address that answered. */
    url?: string;
    headers: { get(name: string): string | null };
    body: {
        getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> };
        cancel?(): Promise<void>;
    } | null;
    arrayBuffer(): Promise<ArrayBuffer>;
}>;

/**
 * What a fetch asks when an answer was redirected to another host: undefined to read the answer
 * as it is, else a question whose answer is why not, or undefined to fetch the address it was
 * sent to once the reader allowed it.
 */
export type RedirectGate = (from: URL, to: URL) => Promise<ModelFact | undefined> | undefined;

/**
 * What {@link fetchModelSet} asks before it fetches a part the model names by an address on
 * another origin: resolves true to fetch it, false to leave it missing. Asked only for a web
 * address with no login that is not a private host reached from a public one.
 */
export type OtherOriginGate = (part: URL, kind: "model" | "texture") => Promise<boolean> | boolean;

/** The most redirects to another host one fetch follows, each asked about again. */
const MAX_REDIRECT_HOPS = 4;

/**
 * Why an answer redirected from one address to another is not read, whoever asked: an address
 * that is not a web address, or a private, loopback or link-local one reached from one that is not.
 * @param from - The address asked for.
 * @param to - The address that answered.
 * @returns The refusal, or undefined.
 */
function redirectRefusal(from: URL, to: URL): ModelFact | undefined {
    if (to.protocol !== "https:" && to.protocol !== "http:") {
        return {
            code: "E_MODEL_URL_BLOCKED",
            params: { hosts: [cut(to.host)], scheme: to.protocol, redirected: true },
        };
    }

    if (isPrivateHost(to.hostname) && !isPrivateHost(from.hostname)) {
        return { code: "E_MODEL_URL_BLOCKED", params: { hosts: [cut(to.host)], redirected: true } };
    }

    return undefined;
}

/** What the fetch this module calls answers. */
type FetchResponse = Awaited<ReturnType<FetchLike>>;

/** What a fetch carries into the redirect it follows. */
interface FetchContext {
    readonly limits: ModelLimits;
    readonly signal: AbortSignal | undefined;
    readonly gate: RedirectGate | undefined;
    readonly hops: number;
    readonly shown: string;
    readonly onProgress: ModelProgressListener | undefined;
}

/**
 * Whether the browser says it is offline.
 * @returns True only when `navigator.onLine` is false.
 */
function isOffline(): boolean {
    return (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false;
}

/**
 * Refuse an address a model is never fetched from: not a web address, or one with credentials.
 * @param url - The URL.
 */
function checkFetchable(url: URL): void {
    if (url.protocol !== "https:" && url.protocol !== "http:") {
        refuse("E_MODEL_URL_BLOCKED", { hosts: [cut(url.host)], scheme: url.protocol });
    }

    if (url.username !== "" || url.password !== "") {
        refuse("E_MODEL_URL_BLOCKED", { hosts: [cut(url.host)], credentials: true });
    }
}

/**
 * Send the request: no credentials, no referrer, redirects followed.
 * @param url - The URL.
 * @param abort - The signal that ends the request.
 * @param signal - The caller's signal.
 * @param shown - The URL as a fact shows it.
 * @returns The answer.
 */
async function send(
    url: URL,
    abort: AbortSignal,
    signal: AbortSignal | undefined,
    shown: string,
): Promise<FetchResponse> {
    const fetchFn = (globalThis as unknown as { fetch: FetchLike }).fetch;
    try {
        return await fetchFn(url.href, {
            mode: "cors",
            credentials: "omit",
            referrerPolicy: "no-referrer",
            redirect: "follow",
            signal: abort,
        });
    } catch {
        signal?.throwIfAborted();
        return refuse("E_MODEL_FETCH", { url: shown, status: null, offline: isOffline() });
    }
}

/**
 * Parse an address.
 * @param text - The address.
 * @returns The URL, or undefined when it does not parse.
 */
function parseUrl(text: string): URL | undefined {
    try {
        return new URL(text);
    } catch {
        return undefined;
    }
}

/**
 * Handle an answer from another address than the one asked for (design 2.6): never a private one
 * from a public one, and another host only as `gate` says.
 * @param response - The answer.
 * @param url - The address asked for.
 * @param context - The fetch's limits, signal, gate, hops and shown URL.
 * @returns The file set fetched from the address the reader allowed, or undefined to read this answer.
 */
async function followRedirect(
    response: FetchResponse,
    url: URL,
    context: FetchContext,
): Promise<Map<string, Uint8Array> | undefined> {
    if (response.redirected !== true || typeof response.url !== "string" || response.url === url.href) {
        return undefined;
    }

    // ponytail: the redirected request has already been sent; redirect "manual" would stop it
    // but breaks every host that hands its files to a CDN.
    const to = parseUrl(response.url);
    const refusal = to === undefined ? undefined : redirectRefusal(url, to);
    const asking = to === undefined || to.host === url.host ? undefined : context.gate?.(url, to);
    if (to !== undefined && refusal === undefined && asking === undefined) {
        return undefined;
    }

    await response.body?.cancel?.().catch(() => undefined);
    const why = refusal ?? (await asking);
    if (why !== undefined) {
        refuse(why.code, why.params);
    }

    if (to === undefined || context.hops >= MAX_REDIRECT_HOPS) {
        refuse("E_MODEL_FETCH", { url: context.shown, status: "redirect", offline: false });
    }

    // The reader allowed the host it was sent to: fetch that address.
    return await fetchModel(to, context.limits, context.signal, context.gate, context.hops + 1, context.onProgress);
}

/**
 * Read a stream until it ends or passes the byte cap, canceling it then.
 * @param reader - The stream's reader.
 * @param maxBytes - The byte cap.
 * @param onChunk - Hears the bytes counted after each chunk.
 * @returns The chunks kept, and the bytes counted (past the cap when it was passed).
 */
async function readChunks(
    reader: ReturnType<NonNullable<FetchResponse["body"]>["getReader"]>,
    maxBytes: number,
    onChunk: (total: number) => void,
): Promise<{ chunks: Uint8Array[]; total: number }> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }

        total += value?.length ?? 0;
        if (total > maxBytes) {
            await reader.cancel();
            break;
        }

        if (value !== undefined) {
            chunks.push(value);
        }

        onChunk(total);
    }

    return { chunks, total };
}

/**
 * Read an answer's body, holding it to the byte cap while it streams.
 * @param response - The answer.
 * @param limits - The limits in force.
 * @param signal - The caller's signal.
 * @param shown - The URL as a fact shows it.
 * @param onChunk - Hears the bytes read after each chunk.
 * @returns The bytes.
 */
async function readBody(
    response: FetchResponse,
    limits: ModelLimits,
    signal: AbortSignal | undefined,
    shown: string,
    onChunk: (total: number) => void,
): Promise<Uint8Array> {
    let read: { chunks: Uint8Array[]; total: number };
    try {
        if (response.body === null) {
            const whole = new Uint8Array(await response.arrayBuffer());
            read = { chunks: [whole], total: whole.length };
        } else {
            // A stop ends the read itself: a body that does not end with its request (a fetch
            // stand-in, a service worker's stream) kept the download waiting after it was stopped.
            const reader = response.body.getReader();
            const stop = (): void => {
                reader.cancel().catch(() => undefined);
            };
            signal?.addEventListener("abort", stop, { once: true });
            if (signal?.aborted === true) {
                stop();
            }
            try {
                read = await readChunks(reader, limits.maxBytes, onChunk);
            } finally {
                signal?.removeEventListener("abort", stop);
            }
        }
    } catch {
        signal?.throwIfAborted();
        refuse("E_MODEL_FETCH", { url: shown, status: null, offline: isOffline() });
    }

    signal?.throwIfAborted();

    if (read.total > limits.maxBytes) {
        refuse("E_MODEL_TOO_LARGE", { what: "bytes", found: read.total, limit: limits.maxBytes });
    }

    const bytes = new Uint8Array(read.total);
    let at = 0;
    for (const chunk of read.chunks) {
        bytes.set(chunk, at);
        at += chunk.length;
    }

    return bytes;
}

/**
 * The name a fetched file is stored under: the URL's last path segment, decoded.
 * @param url - The URL.
 * @returns The normalized name, or {@link BYTES_KEY} when there is none.
 */
function fetchedName(url: URL): string {
    let name = BYTES_KEY;
    try {
        name = decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf("/") + 1)) || BYTES_KEY;
    } catch {
        // A malformed escape in the path: keep the plain key.
    }

    return normalizePath(name) || BYTES_KEY;
}

/** The longest delay setTimeout honors; a longer one fires at once. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Fetch a model with no credentials, no referrer, an idle time limit and a byte cap enforced while
 * the body streams.
 * @param url - The URL.
 * @param limits - The limits in force; `fetchTimeoutMs` is how long the fetch may receive nothing.
 * @param signal - The caller's signal.
 * @param gate - What to ask when the answer comes from another host; none reads it.
 * @param hops - Redirects to another host followed so far.
 * @param onProgress - Hears the bytes received so far (stage `"downloading"`).
 * @returns The file set: the one fetched file, named after the URL's last path segment.
 */
export async function fetchModel(
    url: URL,
    limits: ModelLimits,
    signal?: AbortSignal,
    gate?: RedirectGate,
    hops = 0,
    onProgress?: ModelProgressListener,
): Promise<Map<string, Uint8Array>> {
    checkFetchable(url);
    const shown = shownUrl(url);
    const controller = new AbortController();
    // setTimeout fires at once for a delay past 2^31 - 1 ms (Infinity too): such a wait is no wait.
    const idle = (): ReturnType<typeof setTimeout> | undefined =>
        limits.fetchTimeoutMs > MAX_TIMER_MS
            ? undefined
            : setTimeout(() => {
                  controller.abort();
              }, limits.fetchTimeoutMs);
    let timer = idle();
    const onAbort = (): void => {
        controller.abort();
    };
    signal?.addEventListener("abort", onAbort);
    try {
        const response = await send(url, controller.signal, signal, shown);
        const redirected = await followRedirect(response, url, { limits, signal, gate, hops, shown, onProgress });
        if (redirected !== undefined) {
            return redirected;
        }

        if (!response.ok) {
            refuse("E_MODEL_FETCH", { url: shown, status: response.status, offline: false });
        }

        const declared = Number(response.headers.get("content-length"));
        if (Number.isFinite(declared) && declared > limits.maxBytes) {
            refuse("E_MODEL_TOO_LARGE", { what: "bytes", found: declared, limit: limits.maxBytes });
        }

        // A body compressed on the way is longer than its declared length once read.
        const encoded = (response.headers.get("content-encoding") ?? "") !== "";
        const total = Number.isFinite(declared) && declared > 0 && !encoded ? declared : null;
        const part = fetchedName(url);
        onProgress?.({ stage: "downloading", loaded: 0, total, part });
        const bytes = await readBody(response, limits, signal, shown, (loaded) => {
            // Each chunk starts the idle wait again: the time limit is for a fetch that stalls.
            clearTimeout(timer);
            timer = idle();
            onProgress?.({ stage: "downloading", loaded, total, part });
        });
        return new Map([[part, bytes]]);
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
    }
}

/** The most requests the automatic tries make for one part beyond its first (design 12.2). */
const MAX_EXTRA_REQUESTS = 16;

/** The most addresses `E_MODEL_MISSING_FILE.tried` lists. */
const MAX_TRIED_SHOWN = 4;

/**
 * Whether a file is a web page (design 12.6): after a byte order mark and whitespace, within its
 * first 1,024 bytes, it opens with `<!doctype html`, `<html`, `<head` or `<body`, and its bytes
 * match no model or picture format. The type header decides nothing.
 * @param bytes - The file.
 * @returns True for an HTML page.
 */
export function isWebPage(bytes: Uint8Array): boolean {
    if (isZip(bytes) || imageFormatOf(bytes) !== undefined) {
        return false;
    }

    let at = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    while (at < 1024 && at < bytes.length && [0x20, 0x09, 0x0a, 0x0d, 0x0c].includes(bytes[at])) {
        at++;
    }

    if (at >= 1024) {
        return false;
    }

    const head = String.fromCodePoint(...bytes.subarray(at, at + 14)).toLowerCase();
    return /^(?:<!doctype html|<html|<head|<body)/.test(head);
}

/**
 * Whether an address is a page about a file rather than the file, known by its address alone: a
 * GitHub or GitLab `blob` page, a Sketchfab model page or a Poly Pizza model page. Such hosts
 * answer a page with no cross-origin header, so a browser fetch of one fails before its bytes
 * could tell (design 12.6).
 * @param url - The address.
 * @returns True for such a page.
 */
export function isKnownWebPage(url: URL): boolean {
    const host = url.hostname.toLowerCase();
    return (
        (host === "github.com" && /^\/[^/]+\/[^/]+\/blob\//.test(url.pathname)) ||
        url.pathname.includes("/-/blob/") ||
        ((host === "sketchfab.com" || host === "www.sketchfab.com") && url.pathname.startsWith("/3d-models/")) ||
        ((host === "poly.pizza" || host === "www.poly.pizza") && url.pathname.startsWith("/m/"))
    );
}

/**
 * The params of `E_MODEL_WEB_PAGE`, with `suggested` when the file behind the page is known by
 * the page's address alone: a GitHub or GitLab `blob` page's raw file. Nothing is fetched.
 * @param url - The address that answered with a page.
 * @param part - The part's name, for a part.
 * @returns The params.
 */
export function webPageParams(url: URL, part?: string): Record<string, string> {
    let suggested: string | undefined;
    const github = /^\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(url.pathname);
    const gitlab = url.pathname.indexOf("/-/blob/");
    if (url.hostname === "github.com" && github !== null) {
        suggested = `https://raw.githubusercontent.com/${github[1]}/${github[2]}/${github[3]}`;
    } else if (gitlab > 0) {
        suggested = `${url.origin}${url.pathname.slice(0, gitlab)}/-/raw/${url.pathname.slice(gitlab + 8)}`;
    }

    return {
        url: shownUrl(url),
        host: cut(url.host),
        ...(part === undefined ? {} : { part: cut(part) }),
        ...(suggested === undefined ? {} : { suggested: cut(suggested) }),
    };
}

/**
 * Where the automatic tries look for a missing part, in order, as the key each file is held under
 * and the address it is fetched from. A part inside the main file's folder (design 12.2): beside
 * the main file, then for a picture its base name beside the main file and in `textures/` and
 * `Textures/` below it. A part outside the folder (its fact carries `url`, design 3.3): its own
 * address, on the main file's origin or, once `otherOrigin` allows it, on another.
 * @param fact - The part's `E_MODEL_MISSING_FILE`.
 * @param main - The main file's URL.
 * @param otherOrigin - Whether a part on another origin may be fetched, already asked.
 * @returns The keys and addresses, each once.
 */
function triesFor(fact: ModelFact, main: URL, otherOrigin: boolean): (readonly [string, URL])[] {
    const name = String(fact.params.name);
    if (typeof fact.params.url === "string") {
        const url = parseUrl(fact.params.url);
        return url !== undefined && (url.origin === main.origin || otherOrigin) ? [[name, url]] : [];
    }

    const base = baseName(name);
    const paths = fact.params.role === "texture" ? [name, base, `textures/${base}`, `Textures/${base}`] : [name];
    // Each path is normalized with no ".." left: the URL it resolves to is on the same origin and
    // inside the main file's folder.
    return [...new Set(paths)].map((path) => [path, new URL(path.split("/").map(encodeURIComponent).join("/"), main)]);
}

/** What fetching a model's parts shares: the main URL, the limits, and the set as it grows. */
interface PartFetch {
    readonly url: URL;
    readonly limits: ModelLimits;
    signal: AbortSignal | undefined;
    readonly gate: RedirectGate | undefined;
    readonly otherOrigin: OtherOriginGate | undefined;
    readonly given: Map<string, Uint8Array>;
    /** The bytes fetched so far, misses included. */
    total: number;
    readonly onProgress: ModelProgressListener | undefined;
}

/**
 * The problems the checks find in a set.
 * @param given - The set.
 * @param main - Its main file.
 * @param limits - The limits in force.
 * @param base - The main file's URL.
 * @returns The facts, or undefined when the set passes.
 */
async function problemsOf(
    given: ReadonlyMap<string, Uint8Array>,
    main: string,
    limits: ModelLimits,
    base: string,
): Promise<readonly ModelFact[] | undefined> {
    try {
        await checkFileSet(given, { main }, limits, base);
        return undefined;
    } catch (error) {
        if (!(error instanceof ModelError)) {
            throw error;
        }

        return error.facts;
    }
}

/**
 * Whether a fact is about a part: one missing, or one several files match.
 * @param fact - The fact.
 * @returns True for `E_MODEL_MISSING_FILE` and `E_MODEL_PART_AMBIGUOUS`.
 */
function isPartProblem(fact: ModelFact): boolean {
    return fact.code === "E_MODEL_MISSING_FILE" || fact.code === "E_MODEL_PART_AMBIGUOUS";
}

/**
 * The refusal reported once the tries are over: every fact, a missing part's with the addresses
 * tried, and the set held when only parts are missing.
 * @param facts - The facts the checks found.
 * @param tried - The addresses tried, by part name.
 * @param parts - Whether only parts are missing.
 * @param held - The set fetched so far and its main file.
 * @param held.given - The set.
 * @param held.main - Its main file.
 * @returns The refusal.
 */
function finalRefusal(
    facts: readonly ModelFact[],
    tried: ReadonlyMap<string, string[]>,
    parts: boolean,
    held: { readonly given: Map<string, Uint8Array>; readonly main: string },
): ModelError {
    const [lead, ...more] = facts.map((f) => {
        const shown = f.code === "E_MODEL_MISSING_FILE" ? tried.get(String(f.params.name)) : undefined;
        return shown === undefined || shown.length === 0 ? f : { code: f.code, params: { ...f.params, tried: shown } };
    });
    const refusal = new ModelError(lead.code, { ...lead.params }, more);
    // Only parts are missing: the session holds what was fetched, for supply (design 12.4).
    if (parts) {
        refusal.held = held;
    }

    return refusal;
}

/**
 * Fetch one address of a part.
 * @param attempt - The address.
 * @param fetching - The shared state.
 * @returns The bytes, "retry" when the host refused it (401 or 403), or "stop" for another miss.
 */
async function fetchAttempt(attempt: URL, fetching: PartFetch): Promise<Uint8Array | "retry" | "stop"> {
    const { limits } = fetching;
    try {
        const [bytes] = (
            await fetchModel(
                attempt,
                { ...limits, maxBytes: Math.max(0, limits.maxBytes - fetching.total) },
                fetching.signal,
                fetching.gate,
                0,
                fetching.onProgress === undefined
                    ? undefined
                    : (progress) => {
                          // A part's bytes add to the set's; the set's size is not known ahead.
                          fetching.onProgress?.({ ...progress, loaded: fetching.total + progress.loaded, total: null });
                      },
            )
        ).values();
        return bytes;
    } catch (error) {
        if (!(error instanceof ModelError) || error.fact.code !== "E_MODEL_FETCH") {
            throw error;
        }

        const { status } = error.fact.params;
        return status === 401 || status === 403 ? "retry" : "stop";
    }
}

/**
 * Fetch a part at one address: as written, then with the main URL's query once, when a signed
 * URL's companion on the same origin is refused without it.
 * @param address - The address.
 * @param fetching - The shared state.
 * @param budget - The requests made for this part so far.
 * @param budget.requests - The count, raised by each request.
 * @returns The bytes, or undefined when none came.
 */
async function fetchAt(
    address: URL,
    fetching: PartFetch,
    budget: { requests: number },
): Promise<Uint8Array | undefined> {
    const signed = new URL(address);
    signed.search = fetching.url.search;
    // The main URL's query (a signature) goes only to its own origin, never to another site.
    const attempts =
        fetching.url.search === "" || address.origin !== fetching.url.origin ? [address] : [address, signed];
    for (const attempt of attempts) {
        if (budget.requests > MAX_EXTRA_REQUESTS) {
            return undefined;
        }

        budget.requests++;
        const outcome = await fetchAttempt(attempt, fetching);
        if (outcome === "stop") {
            return undefined;
        }

        if (outcome !== "retry") {
            return outcome;
        }
    }

    return undefined;
}

/**
 * Try a missing part at every address of design 12.2, adding the first that holds it to the set.
 * @param fact - The part's `E_MODEL_MISSING_FILE`.
 * @param fetching - The shared state.
 * @param tried - The addresses tried, by part name; this part's are recorded.
 */
async function fetchPart(fact: ModelFact, fetching: PartFetch, tried: Map<string, string[]>): Promise<void> {
    const name = String(fact.params.name);
    const shown: string[] = [];
    tried.set(name, shown);
    const budget = { requests: 0 };
    const allowed = await otherOriginAllowed(fact, fetching);
    for (const [path, address] of triesFor(fact, fetching.url, allowed)) {
        if (fetching.given.size > fetching.limits.maxFiles) {
            refuse("E_MODEL_TOO_LARGE", {
                what: "count",
                item: "files",
                found: fetching.given.size,
                limit: fetching.limits.maxFiles,
            });
        }

        if (shown.length < MAX_TRIED_SHOWN) {
            shown.push(shownUrl(address));
        }

        const bytes = await fetchAt(address, fetching, budget);
        if (bytes === undefined) {
            continue;
        }

        fetching.total += bytes.length;
        // A host that answers every miss with its own page has not got the file.
        if (!isWebPage(bytes)) {
            fetching.given.set(path, bytes);
            return;
        }
    }
}

/**
 * Whether a part named by an address on another origin may be fetched: never a scheme other than
 * the web's, an address with a login, or a private host reached from a public one; else as
 * `otherOrigin` answers, and never without one. A stop while it is asked leaves the part missing.
 * @param fact - The part's `E_MODEL_MISSING_FILE`.
 * @param fetching - The shared state.
 * @returns True to fetch it.
 */
async function otherOriginAllowed(fact: ModelFact, fetching: PartFetch): Promise<boolean> {
    const url = typeof fact.params.url === "string" ? parseUrl(fact.params.url) : undefined;
    const gate = fetching.otherOrigin;
    if (url === undefined || url.origin === fetching.url.origin || gate === undefined) {
        return false;
    }

    if (redirectRefusal(fetching.url, url) !== undefined || url.username !== "" || url.password !== "") {
        return false;
    }

    const kind = fact.params.role === "texture" ? "texture" : "model";
    const { signal } = fetching;
    if (signal?.aborted === true) {
        return false;
    }

    const stopped = new Promise<false>((resolve) => {
        signal?.addEventListener(
            "abort",
            () => {
                resolve(false);
            },
            { once: true },
        );
    });
    return await Promise.race([Promise.resolve(gate(url, kind)), stopped]);
}

/**
 * Fetch a model by URL with the files it references: a .gltf's .bin and images, an .obj's .mtl
 * and the images the .mtl names. Each is tried at the addresses of design 12.2, all on the main
 * file's origin: in its folder or below, or at the address a reference outside the folder names
 * (design 3.3); the set's total, misses included, is held to `maxBytes`, at most
 * `maxFiles` files are added and at most {@link MAX_EXTRA_REQUESTS} requests
 * beyond the first are made for one part. A reference to another origin is fetched only once
 * `otherOrigin` allows it; else it stays a missing part carrying its `url`, for the reader to
 * supply. Every part still missing
 * after its tries is reported at once, with the addresses tried.
 * @param url - The main file's URL.
 * @param limits - The limits in force.
 * @param signal - The caller's signal.
 * @param gate - What to ask when an answer comes from another host.
 * @param onProgress - Hears the bytes received so far, the main file's and then its parts'.
 * @param pictures - Pictures may arrive last: `onWaiting` hears the set once only pictures are
 *     still to fetch (a copy, with the facts naming them), and `signal` stops fetching pictures:
 *     those not fetched are then reported missing, as if they had not been found.
 * @param otherOrigin - What to ask before fetching a part named by an address on another origin;
 *     none leaves every such part missing, with its `url`.
 * @returns The file set and its main file (none for a zip, whose main file is inside it).
 */
export async function fetchModelSet(
    url: URL,
    limits: ModelLimits,
    signal?: AbortSignal,
    gate?: RedirectGate,
    onProgress?: ModelProgressListener,
    pictures?: PictureFetch,
    otherOrigin?: OtherOriginGate,
): Promise<{ given: Map<string, Uint8Array>; main?: string }> {
    if (isKnownWebPage(url)) {
        refuse("E_MODEL_WEB_PAGE", webPageParams(url));
    }

    const given = await fetchModel(url, limits, signal, gate, 0, onProgress);
    const [[main, first]] = given;
    if (isWebPage(first)) {
        refuse("E_MODEL_WEB_PAGE", webPageParams(url));
    }

    // A zip is unpacked by the checks as a dropped one is, and never triggers the tries.
    if (isZip(first)) {
        return { given };
    }

    if (imageFormatOf(first) !== undefined) {
        return { given, main };
    }

    const fetching: PartFetch = { url, limits, signal, gate, otherOrigin, given, total: first.length, onProgress };
    const tried = new Map<string, string[]>();
    for (;;) {
        const facts = await problemsOf(given, main, limits, url.href);
        if (facts === undefined) {
            return { given, main };
        }

        const parts = facts.every(isPartProblem);
        const fresh = facts.filter((f) => f.code === "E_MODEL_MISSING_FILE" && !tried.has(String(f.params.name)));
        if (!parts || fresh.length === 0) {
            throw finalRefusal(facts, tried, parts, { given, main });
        }

        const others = notPictures(fresh, pictures);
        if (others.length > 0) {
            for (const fact of others) {
                await fetchPart(fact, fetching, tried);
            }

            continue;
        }

        pictures?.onWaiting?.({ given: new Map(given), main }, facts);
        await fetchPictures(fresh, fetching, tried, pictures?.signal, pictures?.part);
    }
}

/**
 * The missing parts to fetch before the pictures: with `pictures`, everything but them, so the
 * model can be held without them; without, every part.
 * @param fresh - The parts not tried yet.
 * @param pictures - How pictures are fetched, if they may arrive last.
 * @returns The parts to fetch now; none when only pictures are left.
 */
function notPictures(fresh: readonly ModelFact[], pictures: PictureFetch | undefined): readonly ModelFact[] {
    return pictures === undefined ? fresh : fresh.filter((f) => roleOfName(String(f.params.name)) !== "texture");
}

/** How {@link fetchModelSet} fetches a model's pictures, which a reader may go without. */
export interface PictureFetch {
    /** Stops fetching pictures; the rest of the set is kept. */
    readonly signal?: AbortSignal;
    /**
     * Stops fetching one picture, by its name in the set's facts: it is then reported missing, as
     * one stopped by `signal` is, and the other pictures go on.
     */
    readonly part?: (name: string) => AbortSignal | undefined;
    /** Hears the set once only pictures are left to fetch, and the facts naming them. */
    readonly onWaiting?: (
        held: { readonly given: Map<string, Uint8Array>; readonly main: string },
        facts: readonly ModelFact[],
    ) => void;
}

/**
 * Fetch a model's missing pictures until `stop` aborts: one in flight then stops, and the rest are
 * marked tried, so they are reported missing.
 * @param facts - The missing pictures.
 * @param fetching - The shared state.
 * @param tried - The addresses tried, by part name.
 * @param stop - Stops fetching pictures.
 * @param part - Stops fetching one picture, by name.
 */
async function fetchPictures(
    facts: readonly ModelFact[],
    fetching: PartFetch,
    tried: Map<string, string[]>,
    stop: AbortSignal | undefined,
    part?: (name: string) => AbortSignal | undefined,
): Promise<void> {
    const outer = fetching.signal;
    try {
        for (const fact of facts) {
            const name = String(fact.params.name);
            const one = part?.(name);
            // Read afresh after each await: a reader may stop the pictures, or this one, while it downloads.
            const stopped = (): boolean => stop?.aborted === true || one?.aborted === true;
            if (stopped()) {
                tried.set(name, tried.get(name) ?? []);
                continue;
            }

            const signals = [outer, stop, one].filter((s): s is AbortSignal => s !== undefined);
            fetching.signal = signals.length <= 1 ? signals[0] : AbortSignal.any(signals);
            try {
                await fetchPart(fact, fetching, tried);
            } catch (error) {
                if (!stopped() || outer?.aborted === true) {
                    throw error;
                }
            }
        }
    } finally {
        fetching.signal = outer;
    }
}

/**
 * Run every check on a file set: one picture is an image asset (a texture), anything else a model.
 * A picture is checked from its header: its size must be readable, and its decoded bytes are held
 * to `maxTextureBytes`; one wider or taller than `maxTextureSize` is drawn smaller.
 * @param given - The file set as given.
 * @param options - The caller's main file and format, if any.
 * @param limits - The limits in force.
 * @param base - The main file's web address, for a model fetched by URL.
 * @returns The checked asset and its kind.
 * @throws ModelError for the first problem found.
 */
export async function checkModelFiles(
    given: ReadonlyMap<string, Uint8Array>,
    options: Pick<ModelFileOptions, "main" | "format" | "skipped">,
    limits: ModelLimits,
    base?: string,
): Promise<CheckedModel & { readonly kind: "model" | "image" }> {
    const [[path, bytes]] = given;
    const format = given.size === 1 ? imageFormatOf(bytes) : undefined;
    if (format === undefined) {
        const skipped = options.skipped ?? [];
        const checked = await checkFileSet(withSkips(given, skipped), options, limits, base);
        return {
            kind: "model",
            ...checked,
            warnings: [
                ...checked.warnings,
                ...skipped.map((name) => ({
                    code: "W_MODEL_PART_SKIPPED",
                    params: { name: cut(name), role: roleOfName(name) },
                })),
            ],
        };
    }

    const size = imageSize(bytes);
    if (size === undefined || size.width === 0 || size.height === 0) {
        refuse("E_MODEL_STRUCTURE", { rule: "image", name: cut(path) });
    }

    const textureBytes = Math.ceil((size.width * size.height * 4 * 4) / 3);
    if (textureBytes > limits.maxTextureBytes) {
        refuse("E_MODEL_TOO_LARGE", { what: "textureBytes", found: textureBytes, limit: limits.maxTextureBytes });
    }

    const largest = Math.max(size.width, size.height);
    return {
        kind: "image",
        files: given,
        main: path,
        format,
        summary: {
            format,
            triangles: 0,
            meshes: 0,
            materials: [],
            textures: 1,
            textureBytes,
            upAxis: "unknown",
            animations: [],
            pictures: [],
            skinned: false,
            morphTargets: 0,
            transparent: false,
            extensionsRequired: [],
        },
        warnings:
            largest > limits.maxTextureSize
                ? [{ code: "W_MODEL_TEXTURES_REDUCED", params: { from: largest, to: limits.maxTextureSize } }]
                : [],
    };
}

/** A file set that passed every check. */
export interface CheckedModel {
    /** The files the checks read: the given set, or a zip's entries. */
    readonly files: ReadonlyMap<string, Uint8Array>;
    /** The main file's path in `files`. */
    readonly main: string;
    readonly format: ModelFormat;
    readonly summary: ModelSummary;
    readonly warnings: readonly ModelFact[];
}

/**
 * The main file of a set that could not be checked yet (it waits for parts): the one named, else
 * the one the checks would choose.
 * @param files - The set, a zip already unpacked.
 * @param options - The caller's main file and format.
 * @returns Its path, or undefined when none can be told.
 */
export function mainFileOf(
    files: ReadonlyMap<string, Uint8Array>,
    options: Pick<ModelFileOptions, "main" | "format">,
): string | undefined {
    if (options.main !== undefined) {
        return normalizePath(options.main);
    }

    try {
        return chooseMain(files, options.format).path;
    } catch {
        return undefined;
    }
}

/** The most candidates `E_MODEL_AMBIGUOUS` lists; `more` counts the rest. */
const MAX_CANDIDATES = 64;

/** Ranks of formats this package recognizes but does not load: after every built-in one. */
const UNSUPPORTED_RANK = BUILT_IN_MODEL_FORMATS.length;

/** A main file chosen: its path, its format, and whether the element loads that format. */
type MainFile = { path: string; format: ModelFormat; supported: boolean };

/** A file that could be the main one, with its rank (lower is better). */
type Candidate = MainFile & { rank: number };

/**
 * Order two strings by UTF-16 code units, as the default `sort` does.
 * @param a - One string.
 * @param b - The other.
 * @returns Negative, zero or positive.
 */
function byCodeUnits(a: string, b: string): number {
    return a < b ? -1 : Number(a > b);
}

/**
 * Every file of a set whose bytes or name tell a model format other than zip, ranked.
 * @param files - The set.
 * @returns The candidates.
 */
function rankedCandidates(files: ReadonlyMap<string, Uint8Array>): Candidate[] {
    const candidates: Candidate[] = [];
    for (const [path, bytes] of files) {
        const found = detectModelFormat({ filename: path, head: bytes });
        if (found === undefined || found.format === "zip") {
            continue;
        }

        const rank = found.supported
            ? (BUILT_IN_MODEL_FORMATS as readonly string[]).indexOf(found.format)
            : UNSUPPORTED_RANK;
        candidates.push({ path, ...found, rank: rank < 0 ? UNSUPPORTED_RANK : rank });
    }

    return candidates;
}

/**
 * Of candidates with the same base name (rack.glb, rack.obj, rack.fbx), the best ranked.
 * @param candidates - The candidates.
 * @returns One per base name, the first best ranked.
 */
function bestOfEachBase(candidates: readonly Candidate[]): Candidate[] {
    const byBase = new Map<string, Candidate>();
    for (const candidate of candidates) {
        const base = candidate.path.replace(/\.[^./]*$/, "").toLowerCase();
        const held = byBase.get(base);
        if (held === undefined || candidate.rank < held.rank) {
            byBase.set(base, candidate);
        }
    }

    return [...byBase.values()];
}

/**
 * Of candidates, those no other candidate names as a part: a USD stage's root layer, not the
 * layers or packages it references (its payloads and sublayers are USD files too).
 * @param top - The candidates.
 * @param files - The set.
 * @returns The candidates left; all of them when that would leave none.
 */
function withoutParts(top: Candidate[], files: ReadonlyMap<string, Uint8Array>): Candidate[] {
    if (top.length < 2) {
        return top;
    }

    const parts = new Set<string>();
    for (const candidate of top) {
        const findings: Findings = { warnings: [], missing: [], found: [] };
        try {
            findPartsByFormat(candidate, files.get(candidate.path), files, DEFAULT_MODEL_LIMITS, findings);
        } catch (error) {
            if (!(error instanceof ModelError)) {
                throw error;
            }
        }
        for (const part of findings.found ?? []) {
            if (part.file !== candidate.path) {
                parts.add(part.file);
            }
        }
    }

    const roots = top.filter((c) => !parts.has(c.path));
    return roots.length > 0 ? roots : top;
}

/**
 * Choose the main file of a set (design 3.2): ranked GLB, glTF, OBJ, STL, PLY, .babylon, then
 * formats the element does not load; of files sharing a base name only the best ranked counts; two different
 * candidates of the best rank are ambiguous.
 * @param files - The set.
 * @param forced - A format the caller forced.
 * @returns The main path and its format.
 */
function chooseMain(files: ReadonlyMap<string, Uint8Array>, forced?: ModelFormat): MainFile {
    const candidates = rankedCandidates(files);
    if (candidates.length === 0) {
        if (forced !== undefined && files.size === 1) {
            const [path] = files.keys();
            return { path, format: forced, supported: true };
        }

        refuse("E_MODEL_FORMAT_UNKNOWN", { fileName: cut([...files.keys()][0] ?? "") });
    }

    // A file another candidate names as a part is never the main one, whatever its rank: a USD root
    // layer beside the .usdz package it references.
    const kept = withoutParts(bestOfEachBase(candidates), files);
    const best = Math.min(...kept.map((c) => c.rank));
    const top = kept.filter((c) => c.rank === best);
    if (top.length > 1) {
        const names = top.map((c) => cut(c.path)).sort(byCodeUnits);
        refuse("E_MODEL_AMBIGUOUS", {
            candidates: names.slice(0, MAX_CANDIDATES),
            ...(names.length > MAX_CANDIDATES ? { more: names.length - MAX_CANDIDATES } : {}),
        });
    }

    return { ...top[0], ...(forced === undefined ? {} : { format: forced, supported: true }) };
}

/**
 * The main file the caller named, refused when the set does not hold it.
 * @param files - The set.
 * @param named - The caller's main file.
 * @param format - A format the caller forced.
 * @returns The main file.
 */
function namedMain(files: ReadonlyMap<string, Uint8Array>, named: string, format?: ModelFormat): MainFile {
    const path = normalizePath(named);
    if (path === undefined || !files.has(path)) {
        refuse("E_MODEL_MISSING_FILE", { name: cut(named), referencedBy: null });
    }

    if (format !== undefined) {
        return { path, format, supported: true };
    }

    const found = detectModelFormat({ filename: path, head: files.get(path) });
    return { path, format: found?.format ?? "", supported: found?.supported ?? false };
}

/**
 * Refuse every part found missing, at once.
 * @param findings - What the lookups found.
 */
function refuseMissing(findings: Findings): void {
    if (findings.missing.length > 0) {
        refuseAll(findings.missing);
    }
}

/**
 * Decode a .gltf's JSON text.
 * @param bytes - The file.
 * @returns The text.
 */
function gltfText(bytes: Uint8Array): string {
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        return refuse("E_MODEL_STRUCTURE", { rule: "json" });
    }
}

/** A glTF's JSON, upgraded to 2.0 when it was 1.0, and a GLB's binary chunk. */
interface GltfJson {
    readonly json: Record<string, unknown>;
    readonly bin?: Uint8Array;
    readonly upgraded: boolean;
}

/**
 * A glTF 1.0 buffer's bytes, for its upgrade: a GLB version 1's body, a file in the set or a
 * `data:` URL; undefined for one that cannot be found (the checks report it).
 * @param path - The main file's path.
 * @param files - The set.
 * @param body - A GLB's body.
 * @returns The reader {@link upgradeGltf1} takes.
 */
export function gltf1Bytes(
    path: string,
    files: ReadonlyMap<string, Uint8Array>,
    body: Uint8Array | undefined,
): (id: string, buffer: Record<string, unknown>) => Uint8Array | undefined {
    return (id, buffer) => {
        if (id === "binary_glTF") {
            return body;
        }
        try {
            return typeof buffer.uri === "string" ? resolveReference(buffer.uri, path, files).bytes : undefined;
        } catch {
            return undefined;
        }
    };
}

/**
 * Read a glTF or GLB's JSON with the strict rules, upgrading glTF 1.0 (and a GLB version 1) to
 * glTF 2.0 JSON, so one checker reads both.
 * @param bytes - The main file.
 * @param format - `glb` or `gltf`.
 * @param path - The main file's path.
 * @param files - The set, for a glTF 1.0's buffers.
 * @returns The JSON and the binary chunk.
 */
function gltfJsonOf(
    bytes: Uint8Array,
    format: "glb" | "gltf",
    path: string,
    files: ReadonlyMap<string, Uint8Array>,
): GltfJson {
    if (
        format === "glb" &&
        bytes.length >= 8 &&
        new DataView(bytes.buffer, bytes.byteOffset, 8).getUint32(4, true) === 1
    ) {
        let glb1: { text: string; body: Uint8Array };
        try {
            glb1 = readGlb1(bytes);
        } catch {
            return refuse("E_MODEL_STRUCTURE", { rule: "json" });
        }

        return {
            json: upgradeGltf1(parseGltfJson(glb1.text), undefined, gltf1Bytes(path, files, glb1.body)),
            bin: glb1.body,
            upgraded: true,
        };
    }

    const { text, bin } = format === "glb" ? readGlb(bytes) : { text: gltfText(bytes), bin: undefined };
    const json = parseGltfJson(text);
    return isGltf1(json)
        ? {
              json: upgradeGltf1(json, undefined, gltf1Bytes(path, files, bin)),
              ...(bin === undefined ? {} : { bin }),
              upgraded: true,
          }
        : { json, ...(bin === undefined ? {} : { bin }), upgraded: false };
}

/**
 * Run the checks of the main file's format. Every part the model names is looked up first, so
 * every missing one is reported at once.
 * @param main - The main file, of a format the element loads.
 * @param files - The set.
 * @param limits - The limits in force.
 * @param findings - Where lookups record substitutions and missing parts.
 * @returns The summary and the format's warnings.
 */
function checkByFormat(
    main: MainFile,
    files: ReadonlyMap<string, Uint8Array>,
    limits: ModelLimits,
    findings: Findings,
): { summary: ModelSummary; warnings: readonly ModelFact[] } {
    const bytes = files.get(main.path) as Uint8Array;
    switch (main.format) {
        case "glb":
        case "gltf": {
            const { json, bin, upgraded } = gltfJsonOf(bytes, main.format, main.path, files);
            findGltfParts(json, main.path, files, findings);
            refuseMissing(findings);
            return checkGltf({
                json,
                ...(bin === undefined ? {} : { bin }),
                path: main.path,
                files,
                limits,
                format: main.format,
                upgraded,
            });
        }
        case "obj":
            findObjParts(main.path, files, limits, findings);
            refuseMissing(findings);
            return scanObj(main.path, files, limits);
        case "stl":
            return scanStl(bytes, limits);
        case "ply":
            findPlyParts(main.path, files, findings);
            refuseMissing(findings);
            return scanPly(main.path, files, limits);
        case "babylon":
            findBabylonParts(main.path, files, limits, findings);
            refuseMissing(findings);
            return scanBabylon(main.path, files, limits);
        case "fbx":
            findFbxParts(main.path, files, limits, findings);
            refuseMissing(findings);
            return scanFbx(main.path, files, limits);
        case "usd":
        case "usdz":
            findUsdParts(main.path, files, limits, findings);
            refuseMissing(findings);
            return scanUsd(main.path, main.format, files, limits);
        default:
            return refuse("E_MODEL_FORMAT_UNSUPPORTED", { format: main.format, fileName: cut(main.path) });
    }
}

/**
 * Run every check on a file set.
 * @param given - The file set as given.
 * @param options - The caller's main file and format, if any.
 * @param limits - The limits in force.
 * @param base - The main file's web address, for a model fetched by URL: what a reference climbing
 *     above its folder resolves against.
 * @returns The checked model.
 * @throws ModelError for the first problem found.
 */
async function checkFileSet(
    given: ReadonlyMap<string, Uint8Array>,
    options: Pick<ModelFileOptions, "main" | "format">,
    limits: ModelLimits,
    base?: string,
): Promise<CheckedModel> {
    const files = await unpackZip(given, limits);
    const main =
        options.main === undefined ? chooseMain(files, options.format) : namedMain(files, options.main, options.format);
    if (!main.supported || !(BUILT_IN_MODEL_FORMATS as readonly string[]).includes(main.format)) {
        if (main.format === "") {
            refuse("E_MODEL_FORMAT_UNKNOWN", { fileName: cut(main.path) });
        }

        const bytes = files.get(main.path);
        const splat =
            main.format === "glb" || main.format === "gltf" ? splatExtensionOf(bytes ?? new Uint8Array()) : undefined;
        refuse("E_MODEL_FORMAT_UNSUPPORTED", {
            // A splat glTF or GLB is refused the way checkGltf refuses an extension it does not read.
            format: splat === undefined ? main.format : "gltf",
            fileName: cut(main.path),
            ...(splat === undefined ? {} : { extension: cut(splat) }),
            ...splatKind(main.format, splat),
        });
    }

    const findings: Findings = {
        warnings: [],
        missing: [],
        ...(base === undefined ? {} : { base, outside: new Map() }),
    };
    const checked = checkByFormat(main, files, limits, findings);
    return {
        files,
        main: main.path,
        format: main.format,
        summary: checked.summary,
        warnings: [...findings.warnings, ...checked.warnings],
    };
}

/**
 * Look up every file a model names, by its format, for its parts list.
 * @param main - The main file.
 * @param bytes - Its bytes.
 * @param files - The set.
 * @param limits - The limits in force.
 * @param findings - Where found, missing and ambiguous parts go.
 */
function findPartsByFormat(
    main: MainFile,
    bytes: Uint8Array | undefined,
    files: ReadonlyMap<string, Uint8Array>,
    limits: ModelLimits,
    findings: Findings,
): void {
    if (bytes === undefined) {
        return;
    }

    switch (main.format) {
        case "glb":
        case "gltf":
            findGltfParts(gltfJsonOf(bytes, main.format, main.path, files).json, main.path, files, findings);
            break;
        case "obj":
            findObjParts(main.path, files, limits, findings);
            break;
        case "ply":
            findPlyParts(main.path, files, findings);
            break;
        case "babylon":
            findBabylonParts(main.path, files, limits, findings);
            break;
        case "fbx":
            findFbxParts(main.path, files, limits, findings);
            break;
        case "usd":
        case "usdz":
            findUsdParts(main.path, files, limits, findings);
            break;
        default:
            break;
    }
}

/**
 * The parts of a model (node-models design 14.4): the main file, each
 * file it names (found ones, then missing ones), then the set's files nothing names. Read from the
 * files alone, so a model waiting for parts lists them too.
 * @param files - The set, a zip already unpacked.
 * @param options - The caller's main file, format and skips.
 * @param limits - The limits in force.
 * @returns The parts, or undefined when no main file can be told.
 */
export function listParts(
    files: ReadonlyMap<string, Uint8Array>,
    options: Pick<ModelFileOptions, "main" | "format" | "skipped">,
    limits: ModelLimits,
): ModelPart[] | undefined {
    let main: MainFile;
    try {
        main =
            options.main === undefined
                ? chooseMain(files, options.format)
                : namedMain(files, options.main, options.format);
    } catch {
        return undefined;
    }

    const findings: Findings = { warnings: [], missing: [], found: [] };
    const bytes = files.get(main.path);
    try {
        findPartsByFormat(main, bytes, files, limits, findings);
    } catch (error) {
        // A file that cannot be read says why in the record's problems; its parts are what was found.
        if (!(error instanceof ModelError)) {
            throw error;
        }
    }

    return partsFound(main.path, findings, files, new Set(options.skipped ?? []));
}

/**
 * The parts list of {@link listParts}, from what the lookups found.
 * @param main - The main file's path.
 * @param findings - What the lookups found.
 * @param files - The set.
 * @param skipped - The parts loaded without.
 * @returns The main file, the found parts, the missing ones, then the files nothing names.
 */
function partsFound(
    main: string,
    findings: Findings,
    files: ReadonlyMap<string, Uint8Array>,
    skipped: ReadonlySet<string>,
): ModelPart[] {
    const parts: ModelPart[] = [{ name: main, role: "model", state: "found", file: main }];
    const used = new Set([main]);
    const named = new Set([main]);
    for (const part of findings.found ?? []) {
        used.add(part.file);
        if (!named.has(part.name)) {
            named.add(part.name);
            parts.push({ ...part, state: part.name === part.file ? "found" : "substituted" });
        }
    }

    for (const fact of findings.missing) {
        const name = String(fact.params.name);
        const missing = fact.code === "E_MODEL_PART_AMBIGUOUS" ? "ambiguous" : "missing";
        parts.push({ name, role: roleOfName(name), state: skipped.has(name) ? "skipped" : missing });
    }

    for (const path of files.keys()) {
        if (!used.has(path)) {
            parts.push({ name: path, role: "other", state: "unused" });
        }
    }

    return parts;
}

/** One model of a file set, as {@link listModels} finds it. */
export interface ModelInSet {
    /** The model's own file: its path in the set. */
    readonly main: string;
    readonly format: ModelFormat;
    /** Every file of the set it uses: its main file first, then each part it names that the set holds. */
    readonly files: readonly string[];
}

/**
 * Every model a file set holds that this package loads, each with the files it uses, so a folder,
 * a .zip or a drop of several models can be added one model at a time. Of files sharing a base
 * name (rack.glb, rack.obj) only the best ranked counts, and a file another model uses as a part
 * is not a model of its own. A set of one model lists it alone; `mainFileOf` and the checks are
 * unchanged.
 * @param files - The set, a zip already unpacked.
 * @param limits - The limits in force.
 * @returns The models, by path.
 * @example
 * ```ts
 * for (const model of listModels(files, DEFAULT_MODEL_LIMITS)) {
 *     const own = new Map(model.files.map((path) => [path, files.get(path)!]));
 *     await checkModelFiles(own, { main: model.main }, DEFAULT_MODEL_LIMITS);
 * }
 * ```
 */
export function listModels(files: ReadonlyMap<string, Uint8Array>, limits: ModelLimits): ModelInSet[] {
    const models = bestOfEachBase(rankedCandidates(files))
        .filter((c) => c.supported && c.rank < UNSUPPORTED_RANK)
        .sort((a, b) => byCodeUnits(a.path, b.path))
        .map((main) => {
            const findings: Findings = { warnings: [], missing: [], found: [] };
            try {
                findPartsByFormat(main, files.get(main.path), files, limits, findings);
            } catch (error) {
                // A model that cannot be read is still listed; its checks say why.
                if (!(error instanceof ModelError)) {
                    throw error;
                }
            }
            const used = [main.path, ...(findings.found ?? []).map((part) => part.file)];
            return { main: main.path, format: main.format, files: [...new Set(used)] };
        });
    const parts = new Set(models.flatMap((m) => m.files.slice(1)));
    return models.filter((m) => !parts.has(m.main));
}
