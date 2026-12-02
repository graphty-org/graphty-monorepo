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
