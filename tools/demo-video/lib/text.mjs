/**
 * The rules every word a viewer reads in a demo video obeys (README.md, "Writing the words"): a
 * caption, a card's lines, a chapter's name. Read in a glance: one line, a few words. A real em dash,
 * never "--". The right terms: nodes, never "dots".
 */

/** Words a viewer must never read, and the word to use instead. */
const WRONG_TERMS = [[/\bdots?\b/i, "dots", "nodes"]];

/** A line read in a glance: at most this many words and characters. */
const MAX_WORDS = 10;
const MAX_CHARS = 42;

/**
 * What is wrong with one line of on-screen text.
 * @param text - the line
 * @param [o] - options
 * @param [o.what] - what it is, for the message ("CAPTION", "card line")
 * @param [o.long] - a credit line (data sources, a package name): the length limits do not apply
 * @returns the problems, in words (none for a good line)
 */
export function textProblems(text, { what = "CAPTION", long = false } = {}) {
    const out = [];
    if (!long) {
        const words = text.split(/\s+/).filter((w) => w && w !== "\u2014").length;
        if (words > MAX_WORDS) out.push(`${what} ${words} words (at most ${MAX_WORDS}, aim at 3-7)`);
        if (text.length > MAX_CHARS) out.push(`${what} ${text.length} characters (at most ${MAX_CHARS})`);
    }
    if (text.includes("--")) out.push(`${what} uses "--": write the em dash as \u2014`);
    for (const [re, wrong, right] of WRONG_TERMS)
        if (re.test(text)) out.push(`${what} says "${wrong}": they are ${right}`);
    return out;
}

/**
 * What is wrong with a caption.
 * @param text - the caption
 * @returns the problems, in words
 */
export const captionProblems = (text) => textProblems(text);

/**
 * Every line of a cut a viewer reads, with the fields it came from: captions, card lines, chapter
 * names and the YouTube chapter list's markers. A skipped item is not in the video.
 * @param cut - the cut's json
 * @returns [{ where, text, long }]
 */
export function cutText(cut) {
    const out = [];
    // a field's text, or each line of a list of lines
    const add = (where, v, long = false) => {
        const lines = Array.isArray(v) ? v.map((l, j) => [`${where}[${j}]`, l]) : [[where, v]];
        for (const [w, text] of lines) if (typeof text === "string" && text) out.push({ where: w, text, long });
    };
    add("title", cut.title);
    for (const [s, sec] of (cut.sections ?? []).entries()) {
        const at = `sections[${s}]`;
        add(`${at}.marker`, sec.marker);
        for (const k of ["title", "sub"]) add(`${at}.chapter.${k}`, sec.chapter?.[k]);
        for (const k of ["title", "subtitle"]) add(`${at}.name.${k}`, sec.name?.[k]);
        for (const [i, item] of (sec.items ?? []).entries()) {
            if (item.skip) continue;
            for (const k of ["caption", "big", "tag", "text", "lines", "laterLines"])
                add(`${at}.items[${i}].${k}`, item[k]);
            add(`${at}.items[${i}].smallLines`, item.smallLines, true);
        }
    }
    return out;
}

/**
 * What is wrong with the words of a cut.
 * @param cut - the cut's json
 * @returns the problems, each naming the field it is in
 */
export const cutTextProblems = (cut) =>
    cutText(cut).flatMap(({ where, text, long }) => textProblems(text, { what: `${where} "${text}"`, long }));
