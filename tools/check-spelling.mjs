#!/usr/bin/env node
// American spelling in prose and comments (issue #671): the project is written in American English.
//
//   node tools/check-spelling.mjs [file...]        fail on a British spelling in these files (default: every tracked file)
//   node tools/check-spelling.mjs --fix [file...]  rewrite them in American spelling instead
//   node tools/check-spelling.mjs --diff <base>     fail only on the lines this branch adds since it left <base>
//                                                   (git diff <base>...HEAD), so spelling already in a file never blocks;
//                                                   CI checks every file instead when a pull request changes this check
//
// It reads Markdown whole (a block with no language whole, a markdown block as Markdown, in an html block the comments
// and the text between tags, in other code blocks only the comments), the comments of code (TypeScript and JavaScript),
// CSS, WGSL, YAML, shell and HTML, in code outside tests the words a reader sees in strings (sentences such as error
// messages, one capitalized word such as a label or a category) and the comments in strings that hold code (CSS, a
// shader), the text between JSX tags, and in JSON the values of prose members (description, title, caption, note,
// ...; never keys or data); other files (plain text, data, fixtures, test outputs) are not read. Left alone, as names and data that
// are not ours to respell: code and quotes (`...`, "...", code blocks, {@link ...}, JSDoc types and @param names), camelCase,
// snake_case and CONSTANT names (a word in capitals with no digit or "_", such as BEHAVIOUR, is prose; public names keep their spelling until they are renamed with an alias),
// URLs, link targets and file names, GitHub Actions' cancelled() and completed/cancelled, the Graph Modelling Language (GML's name), event names ending -cancelled, aria-labelledby, and
// the paths in SKIP (lockfiles, changelogs, transcripts, screenshots, fixtures and test corpora, and the
// files that guard the owner).
// Runs with --diff in CI's lint job and in .husky/pre-push, on the lines a branch adds (CI runs it whole when this file changes).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const OUR = [
    "colour",
    "behaviour",
    "neighbour",
    "honour",
    "favour",
    "flavour",
    "harbour",
    "labour",
    "humour",
    "rumour",
    "vapour",
    "armour",
    "odour",
    "endeavour",
    "vigour",
    "rigour",
    "tumour",
    "savour",
    "parlour",
    "clamour",
    "splendour",
];

// -ise / -isation words, by stem: normalise, normalised, normalisation, normaliser, ...
const ISE_STEMS = [
    "normal",
    "denormal",
    "serial",
    "deserial",
    "recogn",
    "organ",
    "initial",
    "optim",
    "visual",
    "summar",
    "priorit",
    "minim",
    "maxim",
    "custom",
    "final",
    "material",
    "random",
    "synchron",
    "standard",
    "categor",
    "emphas",
    "real",
    "util",
    "author",
    "capital",
    "character",
    "special",
    "general",
    "central",
    "stabil",
    "equal",
    "apolog",
    "critic",
    "memor",
    "memo",
    "symbol",
    "harmon",
    "modern",
    "neutral",
    "parallel",
    "personal",
    "polar",
    "quant",
    "regular",
    "token",
    "sanit",
    "local",
    "global",
    "linear",
    "discret",
    "vector",
    "raster",
    "binar",
    "canonical",
    "virtual",
    "contextual",
    "conceptual",
    "item",
    "scrutin",
    "theor",
    "hypothes",
    "legal",
    "mobil",
    "penal",
    "rational",
    "trivial",
    "parameter",
    "modular",
    "anonym",
    "digit",
    "magnet",
    "privat",
    "pressur",
    "subsid",
    "sympath",
    "synthes",
    "systemat",
    "familiar",
    "fertil",
    "steril",
    "vandal",
    "vocal",
    "monet",
    "industrial",
    "commercial",
    "internal",
    "external",
    "formal",
    "individual",
    "marginal",
    "metabol",
    "miniatur",
    "monopol",
    "oxid",
    "patron",
    "plagiar",
    "popular",
    "radical",
    "secular",
    "sensit",
    "social",
    "spiritual",
    "stigmat",
    "tranquil",
    "urban",
    "western",
    "jeopard",
    "colon",
    "crystal",
    "democrat",
    "econom",
    "energ",
    "epitom",
    "fantas",
    "homogen",
    "ideal",
    "idol",
    "immun",
    "journal",
    "legitim",
    "liberal",
    "mechan",
    "moral",
    "national",
    "natural",
    "nominal",
    "revolution",
    "satir",
    "scandal",
    "terror",
    "lemmat",
    "relativ",
    "templat",
    "container",
    "component",
    "amort",
    "agon",
    "trivial",
    "dramat",
    "symmetr",
    "rhapsod",
    "verbal",
    "victim",
    "tyrann",
    "unrecogn",
    "uninitial",
    "unoptim",
    "unnormal",
    "unauthor",
    "reorgan",
    "reinitial",
    "decentral",
    "desynchron",
    "desensit",
    "color",
];

const DOUBLE_L = [
    "cancel",
    "label",
    "model",
    "travel",
    "signal",
    "level",
    "channel",
    "tunnel",
    "fuel",
    "total",
    "marshal",
    "funnel",
    "panel",
    "counsel",
    "dial",
    "swivel",
    "unravel",
    "rival",
    "shovel",
    "grovel",
    "revel",
    "bevel",
    "pencil",
    "stencil",
    "equal",
];

/** @type {Array<[RegExp, string]>} */
export const RULES = [
    ...OUR.map((w) => [new RegExp(w, "gi"), w.replace(/our$/, "or")]),
    ...ISE_STEMS.map((s) => [new RegExp(String.raw`(?<=${s})is(?=e[sdr]?s?\b|ing|ation|able|ability)`, "gi"), "iz"]),
    ...DOUBLE_L.map((w) => [new RegExp(String.raw`(?<=${w})l(?=ed|ing|ers?\b)`, "gi"), ""]),
    [/(?<=analy|paraly|cataly)s(?=e[dr]?s?\b|e\b|ing)(?!es\b)/gi, "z"],
    [/catalogu(?=ed|ing)/gi, "catalog"],
    [/catalogue/gi, "catalog"],
    [/analogue/gi, "analog"],
    [/centred/gi, "centered"],
    [/centring/gi, "centering"],
    [/centre/gi, "center"],
    [/metre(?=s?\b)/gi, "meter"], // kilometre, not Demetrescu
    [/litre/gi, "liter"],
    [/fibre/gi, "fiber"],
    [/theatre/gi, "theater"],
    [/calibre/gi, "caliber"],
    [/meagre/gi, "meager"],
    [/sombre/gi, "somber"],
    [/grey/gi, "gray"],
    [/licenc(?=e|es|ed|ing)/gi, "licens"],
    [/defence/gi, "defense"],
    [/offence/gi, "offense"],
    [/pretence/gi, "pretense"],
    [/practis(?=e|ed|es|ing)/gi, "practic"],
    [/programme(?![dr])/gi, "program"],
    [/judgement/gi, "judgment"],
    [/acknowledgement/gi, "acknowledgment"],
    [/artefact/gi, "artifact"],
    [/sceptic/gi, "skeptic"],
    [/manoeuvred/gi, "maneuvered"],
    [/manoeuvring/gi, "maneuvering"],
    [/manoeuvre/gi, "maneuver"],
    [/fulfil(?!l)/gi, "fulfill"],
    [/instalment/gi, "installment"],
    [/skilful/gi, "skillful"],
    [/wilful/gi, "willful"],
    [/aluminium/gi, "aluminum"],
    [/ageing/gi, "aging"],
    [/focuss(?=ed|ing)/gi, "focus"],
    [/benefitt(?=ed|ing)/gi, "benefit"],
    [/targett(?=ed|ing)/gi, "target"],
    [/encyclopaedia/gi, "encyclopedia"],
    [/jewellery/gi, "jewelry"],
];

/**
 * The same text with the case of `like` (all capitals, a leading capital or as given).
 * @param to - the replacement
 * @param like - the text it replaces
 * @returns `to` in the case of `like`
 */
function keepCase(to, like) {
    if (to === "") return to;
    if (like.length > 1 && like === like.toUpperCase()) return to.toUpperCase();
    if (like[0] === like[0].toUpperCase() && like[0] !== like[0].toLowerCase())
        return to[0].toUpperCase() + to.slice(1);
    return to;
}

/**
 * `text` with every British spelling replaced by its American form.
 * @param text - any text
 * @returns the text in American spelling
 */
export function fix(text) {
    let out = text;
    for (const [re, to] of RULES) out = out.replace(re, (m) => keepCase(to, m));
    return out;
}

/**
 * Every British spelling in `text`, with the whole word it sits in.
 * @param text - any text
 * @returns one { index, word } per British spelling
 */
export function find(text) {
    const hits = [];
    for (const [re] of RULES) {
        for (const m of text.matchAll(re)) {
            let s = m.index;
            let e = m.index + m[0].length;
            while (s > 0 && /\w/.test(text[s - 1])) s--;
            while (e < text.length && /\w/.test(text[e])) e++;
            hits.push({ index: s, word: text.slice(s, e) });
        }
    }
    return hits;
}

export const SKIP = new RegExp(
    [
        String.raw`(^|/)pnpm-lock\.yaml$`,
        String.raw`package-lock\.json$`,
        "(^|/)CHANGELOG[^/]*$",
        String.raw`^\.claudehistory/`,
        "^visual-baselines/",
        "^visual-review-approvals/",
        "^visual-review/",
        "^visual-fonts/",
        "^graphty-element/test/saved-format/",
        "^graph-samples/data/", // place and stop names, as their sources spell them
        "^githerd/", // retired: its messages are pinned by its own tests and recorded fixtures
        String.raw`\.storybook/vitest\.setup\.`,
        String.raw`^\.claude/settings\.json$`,
        "^patches/",
        "(^|/)fixtures?/",
        "__fixtures__/",
        "/corpus/",
        "/specimens/",
        "^githerd/test/replay/data/",
        "^tmp/",
        "^graphty-element/api/",
        String.raw`^\.github/workflows/(release|pr-title)\.yml$`,
        String.raw`^tools/(check-test-integrity|test-quarantine)\.mjs$`,
        String.raw`^compact-mantine/(design/figma-spec\.md|tests/figma/|tests/harness/(figma|measure)\.ts|src/theme/(tokens|colors|styles/size-scale)\.ts)`,
        "^tools/check-spelling",
        // temporary: owned by another session; three British words in their shader comments (issue #10980)
        String.raw`^graphty-element/src/meshes/(CustomLineRenderer|pulledCurve)\.ts$`,
        String.raw`^graphty-element/jsx\.ts$`, // generated from graphty-element.ts by scripts/generate-jsx-types.ts
    ].join("|"),
);
const KEEP =
    /```[\s\S]*?```|@(?:param|arg|argument|property|prop|template|typeParam)\s+(?:\{(?:[^{}]|\{[^{}]*\})*\}\s*)?\[?[\w.$]+|@\w+\s+\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}|`[^`\n]*`|"[^"\n]*"|\{@link[^}]*\}|https?:\/\/[^\s)>\]"'`]+|\]\([^)\s]+\)|\b[\w./-]+\.(?:md|tsx?|mjs|js|json|png|html|ya?ml)\b|\b\w*(?:[a-z][A-Z]|_)\w*\b|\b(?![A-Z]+\b)[A-Z0-9]{2,}[A-Za-z0-9]*\b|\b[\w-]+-cancelled\b|\bcancelled\(\)|\bcompleted\/cancelled\b|Graph Modelling Language|[Ll]abelled[Bb]y|\b[a-z]+\/[\w.]*-[\w./-]*/g;

const MARK = String.fromCodePoint(0); // a character no text holds, around each kept piece
// its number, in control characters no KEEP pattern matches (a digit would be read again as a name: "10")
const DIGIT = Array.from({ length: 10 }, (_, d) => String.fromCodePoint(d + 14));
const KEPT = new RegExp(`${MARK}([${DIGIT.join("")}]+)${MARK}`, "g");

/** KEEP without its "..." quotes: Markdown decides quote by quote (MD_KEEP). */
const KEEP_MD = new RegExp(KEEP.source.replace(String.raw`|"[^"\n]*"`, ""), "g");
/**
 * In Markdown prose, what keeps its spelling besides KEEP_MD: a `>` block quote (someone else's words), and a quoted
 * span that is a name or a value (one lower-case word, code), a source quote (a link, a citation such as [3] or [^2],
 * a year "(1996)" or a venue such as IEEE follows it on its line), or a quote on a line about British spelling.
 * Other quotes are our own words, such as a UI label we designed ("Node Colour").
 */
const MD_KEEP = /^ {0,3}>[^\n]*|"([^"\n]*)"/gm;
/**
 * Markdown whose quotes are other people's words, kept as written: research notes quoting users, products and papers,
 * the design studio's personas, session transcripts and the owner's verbatim decisions, and recorded tool output.
 */
export const QUOTES_KEPT =
    /^design\/(user-research|ui\/framework\/research|ui\/studio)\/|^webgpu-graph-algorithms\/docs\/(research|decisions)\/|HEADLESS_GPU_REPORT\.md$/;
const CITED = /\]\(|https?:\/\/|\[\^?\w+\]|\(\d{4}\)|\b(?:IEEE|ACM)\b/;
const ABOUT_SPELLING = /british|spelling/i;

/**
 * Like fix, but leaves code, quotes, names and links alone.
 * @param text - prose
 * @param md - whether `text` is Markdown prose, whose own quoted words are read (MD_KEEP)
 * @returns the prose in American spelling
 */
export function fixProse(text, md = false) {
    if (!/[a-z]/i.test(text)) return text; // whitespace between HTML tags: most of a page's pieces
    const kept = [];
    const keep = (m) => {
        kept.push(m);
        return MARK + [...String(kept.length - 1)].map((d) => DIGIT[d]).join("") + MARK;
    };
    let masked = text;
    if (md) {
        masked = text.replaceAll(MD_KEEP, (m, inner, at) => {
            const rest = text.slice(at + m.length).split("\n", 1)[0];
            const line = text.slice(text.lastIndexOf("\n", at) + 1, at) + m + rest;
            const read = inner !== undefined && readerText(inner) && !CITED.test(rest) && !ABOUT_SPELLING.test(line);
            return read ? m : keep(m);
        });
    }
    masked = masked.replaceAll(md ? KEEP_MD : KEEP, keep);
    // a kept piece can hold an earlier one (a quote inside `code`), so restore until none is left
    const restore = (t) =>
        t.replaceAll(KEPT, (_, i) => restore(kept[Number([...i].map((c) => DIGIT.indexOf(c)).join(""))]));
    return restore(fix(masked));
}

/**
 * Whether the text of a string is words a reader sees: a sentence (it holds a space) that is not code or a table
 * (it holds none of = { }), or one capitalized word (a label, a heading, a Storybook category: "Colours").
 * A lower-case word with no space ("grey", "colour") is a name or a value.
 * @param s - the string's text, without its quotes
 * @returns whether it is prose
 */
const readerText = (s) => (/\s/.test(s) && !/[={}]/.test(s)) || /^[A-Z][a-z]{2,}$/.test(s);
/** The comments inside a string that holds code (CSS, a shader): `/* ... *\/`, and `//` after a space. */
const CODE_COMMENT = /\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/[^\n]*/gm;

/** A test, or a test's data: its names, messages and recorded outputs are read by us, not by a reader. */
const TEST_FILE = /(^|\/)(test|tests|__tests__)\/|\.(test|spec|bench)\.[cm]?[jt]sx?$/;

let ts;
function codeComments(file, text) {
    ts ??= createRequire(import.meta.url)("typescript");
    let kind = ts.ScriptKind.TS;
    if (/\.[tj]sx$/.test(file)) kind = ts.ScriptKind.TSX;
    else if (/\.[mc]?js$/.test(file)) kind = ts.ScriptKind.JS;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
    const seen = new Map();
    const add = (rs) => rs?.forEach((r) => seen.set(r.pos, r.end));
    // A string with a space in it is a sentence a reader sees (an error message, a label, a caption), and the text
    // between JSX tags is UI text: both are prose. A string with no space ("grey", "colour") is a name or a value,
    // and one holding = { or } is code or a table (a shader, "grey=808080 ...").
    const test = TEST_FILE.test(file);
    const lead = { [ts.SyntaxKind.TemplateMiddle]: 1, [ts.SyntaxKind.TemplateTail]: 1 };
    const tail = { [ts.SyntaxKind.TemplateHead]: 2, [ts.SyntaxKind.TemplateMiddle]: 2 };
    const visit = (n) => {
        add(ts.getLeadingCommentRanges(text, n.pos));
        add(ts.getTrailingCommentRanges(text, n.end));
        if (test) {
            // a test's names and messages are read by us, not by a reader of the docs or the app
        } else if (n.kind === ts.SyntaxKind.JsxText) seen.set(n.pos, n.end);
        else if (ts.isStringLiteralLike(n) || ts.isTemplateLiteralToken(n)) {
            const s = n.getStart(sf) + (lead[n.kind] ?? 1);
            const e = n.end - (tail[n.kind] ?? 1);
            const body = text.slice(s, e);
            if (readerText(body)) seen.set(s, e);
            else for (const [a, b] of spans(body, CODE_COMMENT)) seen.set(s + a, s + b);
        }
        for (const c of n.getChildren(sf)) visit(c);
    };
    visit(sf);
    return [...seen].sort((a, b) => a[0] - b[0]);
}
const spans = (text, re) => [...text.matchAll(re)].map((m) => [m.index, m.index + m[0].length]);

/**
 * The prose of a Markdown file: all of it outside code blocks (flagged true: its own quoted words are read, see
 * MD_KEEP); all of a block with no language (a quoted comment, a sketch of a screen, a draft); a markdown block read as
 * Markdown; a block of TypeScript or JavaScript read as such a file is (its comments and the words a reader sees in
 * its strings), of JSON its comments and prose members; and only the comments inside a block of other code or of
 * `text`, which is a program's recorded output (a guide's examples are read as closely as its paragraphs). A fence is three or more backticks or tildes, closed by a run of
 * the same character at least as long, so a four-backtick block can hold three-backtick ones.
 * @param text - the file's text
 * @param base - where `text` starts in the whole file
 * @returns [start, end) pairs
 */
function markdownRanges(text, base = 0) {
    const out = [];
    let at = 0;
    const open = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^\n]*$/gm;
    for (let m = open.exec(text); m; m = open.exec(text)) {
        const body = m.index + m[0].length + 1;
        const close = new RegExp(String.raw`^ {0,3}${m[1][0]}{${m[1].length},}[ \t]*$`, "m").exec(text.slice(body));
        const end = close ? body + close.index : text.length;
        out.push(
            [base + at, base + m.index, true],
            ...blockRanges(m[2].toLowerCase(), text.slice(body, end), base + body),
        );
        at = close ? end + close[0].length : text.length;
        open.lastIndex = at;
    }
    out.push([base + at, base + text.length, true]);
    return out;
}

/** Code that is a test: a describe, it or test call naming its case. */
const TEST_CODE = /\b(?:describe|it|test)\(\s*["'`]/;
/** A code block's language, and the kind of file it is read as (its strings and comments, as codeComments reads them). */
const CODE_LANG = {
    ts: "ts",
    typescript: "ts",
    mts: "ts",
    cts: "ts",
    tsx: "tsx",
    js: "js",
    javascript: "js",
    mjs: "js",
    cjs: "js",
    jsx: "jsx",
};

/**
 * The prose of one fenced block of Markdown, by its language.
 * @param lang - the block's language, in lower case ("" for none)
 * @param inner - the block's text
 * @param base - where `inner` starts in the whole file
 * @returns [start, end) pairs
 */
function blockRanges(lang, inner, base) {
    if (/^(md|mdx|markdown)$/.test(lang)) return markdownRanges(inner, base);
    if (lang === "") return [[base, base + inner.length]];
    const ext = CODE_LANG[lang];
    let local;
    // a block of test code is read as a test file is: its names and messages are ours, and it pins outside messages
    if (ext) local = codeComments(`example${TEST_CODE.test(inner) ? ".test" : ""}.${ext}`, inner);
    else if (/^(html?|xml|svg|vue)$/.test(lang)) local = htmlRanges(inner);
    else if (/^(css|scss)$/.test(lang)) local = spans(inner, /\/\*[\s\S]*?\*\//g);
    else {
        local = spans(inner, /(?<=^|\s)(?:\/\/|#)[^\n]*|\/\*[\s\S]*?\*\//gm);
        if (/^json[c5]?$/.test(lang)) local = [...local, ...jsonRanges(inner)].sort((a, b) => a[0] - b[0]);
    }
    return local.map(([s, e]) => [base + s, base + e]);
}

/**
 * The words a reader sees in HTML: its comments and the text between its tags, but not tag names, attributes or the
 * code inside script and style elements (only that code's comments).
 * @param text - the HTML
 * @returns [start, end) pairs
 */
function htmlRanges(text) {
    const out = [];
    for (const m of text.matchAll(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>|<[^>]*>|[^<]+/gi)) {
        if (m[0].startsWith("<!--") || !m[0].startsWith("<")) out.push([m.index, m.index + m[0].length]);
        else if (m[2]) {
            const s = m.index + m[0].indexOf(">") + 1;
            for (const [a, b] of spans(m[2], CODE_COMMENT)) out.push([s + a, s + b]);
        }
    }
    return out;
}

/**
 * The words a reader sees in a JSON file: the values of its prose members (a schema's descriptions, a title, a
 * caption, a note), never a key or a member that holds data (names in a dataset keep their spelling: Les
 * Miserables' Favourite).
 * @param text - the file's text
 * @returns [start, end) pairs
 */
function jsonRanges(text) {
    const out = [];
    for (const m of text.matchAll(JSON_PROSE)) {
        const s = m.index + m[0].length - m[1].length - 1;
        if (readerText(m[1])) out.push([s, s + m[1].length]);
    }
    return out;
}
const JSON_PROSE =
    /"(?:description|markdownDescription|title|subtitle|caption|text|note|notes|summary|message|comment|\$comment)"\s*:\s*"((?:[^"\\\n]|\\.)*)"/g;

/**
 * The ranges of `text` that are prose or comments.
 * @param file - the file's path, which picks its kind
 * @param text - the file's text
 * @returns [start, end) pairs (with true when the range is Markdown prose), or null for a file this check does not read
 */
export function proseRanges(file, text) {
    if (/\.(md|mdx|rst)$/i.test(file)) return markdownRanges(text);
    if (/\.json$/.test(file)) return TEST_FILE.test(file) ? [] : jsonRanges(text);
    if (/\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(file)) return codeComments(file, text);
    if (/\.(css|scss)$/.test(file)) return spans(text, /\/\*[\s\S]*?\*\//g);
    if (/\.wgsl$/.test(file)) return spans(text, /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g);
    if (
        /\.(ya?ml|sh|py|toml|bash)$|(^|\/)(\.\w*ignore|Dockerfile|Makefile|\.gitattributes)$|(^|\/)\.husky\//.test(file)
    ) {
        return spans(text, /(?<=^|\s)#[^\n]*/gm);
    }
    if (/\.html?$/.test(file)) return htmlRanges(text);
    return null;
}

/**
 * `text` with its prose and comments in American spelling.
 * @param file - the file's path, which picks its kind
 * @param text - the file's text
 * @returns the rewritten text
 */
export function fixFile(file, text) {
    let out = "";
    let at = 0;
    for (const [s, e, md] of proseRanges(file, text) ?? []) {
        if (s < at) continue;
        out += text.slice(at, s) + fixProse(text.slice(s, e), md && !QUOTES_KEPT.test(file));
        at = e;
    }
    return out + text.slice(at);
}

/**
 * Each line of `text` whose prose or comments hold a British spelling.
 * @param file - the file's path, which picks its kind
 * @param text - the file's text
 * @returns one { line, words } per line, numbered from 1
 */
export function problems(file, text) {
    const fixed = fixFile(file, text);
    if (fixed === text) return [];
    const a = text.split("\n");
    const b = fixed.split("\n");
    return a.flatMap((l, i) => (l === b[i] ? [] : [{ line: i + 1, words: [...new Set(find(l).map((h) => h.word))] }]));
}

/**
 * The lines each file gains in a diff.
 * @param diff - the output of `git diff --unified=0`
 * @returns Map from each file to the set of its new-side line numbers that the diff adds
 */
export function addedLines(diff) {
    const out = new Map();
    let lines = null;
    for (const l of diff.split("\n")) {
        if (l.startsWith("+++ ")) {
            lines = l === "+++ /dev/null" ? null : new Set();
            // git ends the line with a tab when the name holds a space
            if (lines) out.set(l.replace(/^\+\+\+ b\//, "").replace(/\t$/, ""), lines);
            continue;
        }
        const h = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(l);
        if (h && lines) for (let i = 0; i < Number(h[2] ?? 1); i++) lines.add(Number(h[1]) + i);
    }
    return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    if (args[0] === "--diff") {
        if (!args[1]) throw new Error("--diff needs a base ref");
        const diff = execFileSync(
            "git",
            [
                "-c",
                "core.quotePath=false",
                "diff",
                "--unified=0",
                "--no-color",
                "--no-ext-diff",
                "--diff-filter=d",
                `${args[1]}...HEAD`,
            ],
            { maxBuffer: 1 << 28 },
        ).toString();
        let bad = 0;
        for (const [f, lines] of addedLines(diff)) {
            if (SKIP.test(f)) continue;
            let text;
            try {
                text = readFileSync(f, "utf8");
            } catch {
                continue; // a directory or a submodule
            }
            if (text.includes("\u0000")) continue; // binary
            for (const p of problems(f, text).filter((q) => lines.has(q.line))) {
                bad++;
                console.error(
                    `${f}:${p.line}: British spelling ${p.words.join(", ")} on a line this branch adds (American English)`,
                );
            }
        }
        process.exit(bad ? 1 : 0);
    }
    const write = args[0] === "--fix";
    const named = write ? args.slice(1) : args;
    const files = (
        named.length
            ? named
            : execFileSync("git", ["ls-files"], { maxBuffer: 1 << 28 })
                  .toString()
                  .split("\n")
    ).filter((f) => f && !SKIP.test(f));
    let bad = 0;
    for (const f of files) {
        let text;
        try {
            text = readFileSync(f, "utf8");
        } catch {
            continue; // deleted, a directory or a submodule
        }
        if (text.includes("\u0000")) continue; // binary
        if (write) {
            const out = fixFile(f, text);
            if (out !== text) writeFileSync(f, out);
            continue;
        }
        for (const p of problems(f, text)) {
            bad++;
            console.error(
                `${f}:${p.line}: British spelling ${p.words.join(", ")} (American English: node tools/check-spelling.mjs --fix ${f})`,
            );
        }
    }
    if (bad) process.exit(1);
}
