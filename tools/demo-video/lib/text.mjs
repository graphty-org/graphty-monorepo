/**
 * The rules every word a viewer reads in a demo video obeys (README.md, "Writing the words"): a
 * caption, a card's lines, a chapter's name. Read in a glance: one line, a few words. A real em dash,
 * never "--". The right terms: nodes, never "dots".
 */

/** Words a viewer must never read, and the word to use instead. */
const WRONG_TERMS = [[/\bdots?\b/i, "dots", "nodes"]];

/**
 * Words that name a part of the screen instead of what a viewer does with it or learns from it (owner,
 * 2026-11-29: "'toolbar names every tool' isn't what a user needs to know").
 */
const SCREEN_PARTS = /\b(toolbar|menus?|panels?|buttons?|sidebar|dialogs?|inspector|tooltips?|every tool)\b/i;

/**
 * Words that tell a chapter by its keys or its speed instead of what the viewer gets from their data. A
 * chapter's subtitle says how graphty helps; a caption under a shot may still name a key.
 */
const HOW_NOT_WHAT = /\b(keys|keyboard|shortcuts?|hotkeys?|press|faster|quicker|for a talk)\b|\bkey\b(?!\s+nodes?)/i;

/** A line read in a glance: at most this many words and characters. */
const MAX_WORDS = 10;
const MAX_CHARS = 42;

/**
 * What is wrong with one line of on-screen text.
 * @param text - the line
 * @param [o] - options
 * @param [o.what] - what it is, for the message ("CAPTION", "card line")
 * @param [o.long] - a credit line (data sources, a package name): the length limits do not apply
 * @param [o.chapter] - a chapter's subtitle: it also names no key and no speed
 * @returns the problems, in words (none for a good line)
 */
export function textProblems(text, { what = "CAPTION", long = false, chapter = false } = {}) {
    const out = [];
    if (!long) {
        const words = text.split(/\s+/).filter((w) => w && w !== "\u2014").length;
        if (words > MAX_WORDS) out.push(`${what} ${words} words (at most ${MAX_WORDS}, aim at 3-7)`);
        if (text.length > MAX_CHARS) out.push(`${what} ${text.length} characters (at most ${MAX_CHARS})`);
    }
    if (text.includes("--")) out.push(`${what} uses "--": write the em dash as \u2014`);
    for (const [re, wrong, right] of WRONG_TERMS)
        if (re.test(text)) out.push(`${what} says "${wrong}": they are ${right}`);
    const part = SCREEN_PARTS.exec(text);
    if (part) out.push(`${what} names a part of the screen ("${part[0]}"): say what it does for the viewer`);
    const how = chapter && HOW_NOT_WHAT.exec(text);
    if (how) out.push(`${what} says how or how fast ("${how[0]}"): say what the viewer gets from their data`);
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
 * @param [clips] - the clip modules (allClips()): a clip the cut plays without a caption of its own shows
 *   the clip's caption, so that caption is the cut's too
 * @returns [{ where, text, long, chapter }]
 */
export function cutText(cut, clips = []) {
    const out = [];
    const captionOf = new Map(clips.map((c) => [c.id, c.caption]));
    // a field's text, or each line of a list of lines
    const add = (where, v, long = false, chapter = false) => {
        const lines = Array.isArray(v) ? v.map((l, j) => [`${where}[${j}]`, l]) : [[where, v]];
        for (const [w, text] of lines)
            if (typeof text === "string" && text) out.push({ where: w, text, long, chapter });
    };
    const addItem = (at, item) => {
        if (item.clip && !("caption" in item)) add(`${at}.clip ${item.clip}`, captionOf.get(item.clip));
        for (const k of ["caption", "big", "tag", "text", "lines", "laterLines"]) add(`${at}.${k}`, item[k]);
        add(`${at}.smallLines`, item.smallLines, true);
    };
    add("title", cut.title);
    for (const [s, sec] of (cut.sections ?? []).entries()) {
        const at = `sections[${s}]`;
        // a chapter's marker and title are the owner's outline (2026-11-26, "Keyboard and camera"); its subtitle
        // says what the viewer gets
        add(`${at}.marker`, sec.marker);
        for (const k of ["title", "sub"]) add(`${at}.chapter.${k}`, sec.chapter?.[k], false, k === "sub");
        for (const k of ["title", "subtitle"]) add(`${at}.name.${k}`, sec.name?.[k], false, k === "subtitle");
        for (const [i, item] of (sec.items ?? []).entries()) if (!item.skip) addItem(`${at}.items[${i}]`, item);
    }
    return out;
}

/**
 * The words of a line that carry meaning: lower case, short joining words left out.
 * @param text - the line
 * @returns its meaning words
 */
const contentWords = (text) =>
    new Set(
        text
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter((w) => w.length > 3 || ["map", "key", "ai", "3d", "2d", "vr", "ar"].includes(w)),
    );

/**
 * Chapter subtitles that say nearly the same thing: half or more of their meaning words shared. Each
 * chapter tells the viewer something new.
 * @param subtitles - the cut's chapter subtitles, in order
 * @returns the problems, in words
 */
export function repeatedSubtitles(subtitles) {
    const out = [];
    const sets = subtitles.map((t) => contentWords(t));
    for (let a = 0; a < sets.length; a++)
        for (let b = a + 1; b < sets.length; b++) {
            const shared = [...sets[a]].filter((w) => sets[b].has(w)).length;
            const union = new Set([...sets[a], ...sets[b]]).size;
            if (union && shared / union >= 0.5)
                out.push(`subtitles "${subtitles[a]}" and "${subtitles[b]}" say nearly the same thing`);
        }
    return out;
}

/**
 * What is wrong with the words of a cut.
 * @param cut - the cut's json
 * @param [clips] - the clip modules, so the captions of the clips it plays are held to the rules too
 * @returns the problems, each naming the field it is in
 */
export const cutTextProblems = (cut, clips = []) => [
    ...cutText(cut, clips).flatMap(({ where, text, long, chapter }) =>
        textProblems(text, { what: `${where} "${text}"`, long, chapter }),
    ),
    ...repeatedSubtitles((cut.sections ?? []).map((s) => s.name?.subtitle).filter(Boolean)),
];
