// How long chapter text stays on screen, and how a cut's chapters are numbered. Pure, so the rules
// are checked without footage: node --test tools/demo-video/lib/chapters.test.mjs

/** The least a chapter's large text holds at full opacity (s): the same floor as a chapter card. */
export const CHAPTER_FLOOR = 4;
/** How long the large name takes to fade into the small one (s). */
export const NAME_FADE = 0.4;

/**
 * Long enough to find the text, read it and read it again: 1.0 s + 0.33 s a word + 0.8 s, a web
 * address counting three words.
 * @param text - every line shown, joined
 * @returns seconds at full opacity
 */
export function readingSeconds(text) {
    const words = text.split(/\s+/).filter((w) => /\w/.test(w));
    const count = words.length + 2 * words.filter((w) => /\w\.\w{2,}/.test(w)).length;
    return 1 + 0.33 * count + 0.8;
}

/**
 * How long a section's large name holds before it fades to the small one: its reading time, at
 * least the chapter floor; `bigSeconds` may ask for longer, never shorter.
 * @param name - { number?, title, subtitle?, bigSeconds? }
 * @returns seconds from the section's start to the end of the fade
 */
export function nameHoldSeconds(name) {
    const text = [name.number != null ? `Chapter ${name.number}` : "", name.title, name.subtitle ?? ""].join(" ");
    return Math.max(readingSeconds(text), CHAPTER_FLOOR, name.bigSeconds ?? 0) + NAME_FADE;
}

/**
 * Where the large name fades out within one part of the section. The name is timed across the
 * section, not per part, so it stays up over as many parts as it needs.
 * @param hold - nameHoldSeconds(name)
 * @param offset - when this part starts, s after the section's first part starts
 * @returns null when the large name is already gone, else { st, d }: the fade's start and length in
 *   the part (st past the part's end: the large name holds through the whole part)
 */
export function bigNameFade(hold, offset) {
    const left = hold - offset;
    if (left <= 0) return null;
    const d = Math.min(NAME_FADE, left);
    return { st: left - d, d };
}

/**
 * Numbers a cut's chapter names by their place, so moving a chapter never leaves a stale number.
 * A name that states a `number` must state its place.
 * @param sections - the cut's sections
 * @returns the sections, each `name` with its `number`
 */
export function numberNames(sections) {
    let n = 0;
    return sections.map((s) => {
        if (!s.name) return s;
        n++;
        if (s.name.number != null && s.name.number !== n)
            throw new Error(`chapter "${s.name.title}" says number ${s.name.number} but is chapter ${n}`);
        return { ...s, name: { ...s.name, number: n } };
    });
}

/**
 * Words that name a part of the screen instead of what a viewer does with it or learns from it
 * (owner, 2026-11-29: "'toolbar names every tool' isn't what a user needs to know").
 */
const SCREEN_PARTS = /\b(toolbar|menus?|panels?|buttons?|sidebar|dialogs?|every tool)\b/i;

/**
 * What is wrong with a caption, by the craft rules (research-craft.md, rule 9): one line a viewer reads
 * in a glance, a real em dash, never "--", and what the viewer does or gets, never which part of the
 * screen a feature sits in.
 * @param text - the caption
 * @returns the problems, in words (none for a good caption)
 */
export function captionProblems(text) {
    const out = [];
    const words = text.split(/\s+/).filter((w) => w && w !== "\u2014").length;
    if (words > 10) out.push(`CAPTION ${words} words (at most 10, aim at 3-7)`);
    if (text.length > 42) out.push(`CAPTION ${text.length} characters (at most 42)`);
    if (text.includes("--")) out.push(String.raw`CAPTION uses "--": write the em dash as \u2014`);
    if (/\bdots?\b/i.test(text)) out.push('CAPTION says "dots": they are nodes');
    if (SCREEN_PARTS.test(text))
        out.push(
            `CAPTION names a part of the screen ("${SCREEN_PARTS.exec(text)[0]}"): say what it does for the viewer`,
        );
    return out;
}

/**
 * What is wrong with a chapter subtitle: it says what graphty does for a viewer and their data, so it
 * names no part of the screen, no key, and no audience or speed in place of a result.
 * @param text - the subtitle
 * @returns the problems, in words (none for a good subtitle)
 */
export function subtitleProblems(text) {
    if (!text) return ["SUBTITLE missing"];
    const out = [];
    if (SCREEN_PARTS.test(text)) out.push(`SUBTITLE names a part of the screen ("${SCREEN_PARTS.exec(text)[0]}")`);
    const how = /\b(keys|keyboard|shortcuts?|hotkeys?|press|faster|quicker|for a talk)\b/i.exec(text);
    if (how) out.push(`SUBTITLE says how or how fast ("${how[0]}") instead of what the viewer gets`);
    if (text.split(/\s+/).length > 10) out.push("SUBTITLE over 10 words");
    return out;
}

/**
 * The cut items that play any of their footage faster than it was filmed: a `speed` above 1, or a
 * `ramp` with any stretch above 1. A `realTime` cut (the main demo: owner, 2026-11-26, "don't just
 * speed up the clips") is shortened by cutting footage (`drop`, `dropMarks`, `from`, `seconds`) or
 * whole clips and sections, never by racing through a shot.
 * @param sections - the cut's sections
 * @returns ["<clip>: <why>", ...], empty when every shot plays at 1x or slower
 */
export function fasterThanFilmed(sections) {
    const out = [];
    for (const item of sections.flatMap((s) => s.items ?? []).filter((i) => i.clip)) {
        if (item.speed > 1) out.push(`${item.clip}: "speed: ${item.speed}"`);
        const fast = (item.ramp ?? []).filter(([, s]) => s > 1).map(([, s]) => s);
        if (fast.length) out.push(`${item.clip}: ramp plays at ${fast.join("x, ")}x`);
    }
    return out;
}
