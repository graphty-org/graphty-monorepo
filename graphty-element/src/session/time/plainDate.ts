/**
 * @file Reading text that is plainly a date, in UTC, with no time zone machinery.
 *
 * Kept apart from `./parse` so the numeric scales, which read dates through
 * {@link plainDateInstant}, do not carry the zone arithmetic and the timeline parser into every
 * bundle that holds a scale (the catalog entry among them). `./parse` builds its strict reading on
 * {@link isoWall}.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM.
 */

/**
 * Strict ISO 8601: `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, a date-time with an optional offset or `Z`,
 * and the expanded signed year (`-000500`, `+012000`) for years before 1000 CE and BCE dates.
 */
const ISO =
    /^([+-]\d{6}|\d{4})(?:-(\d{2})(?:-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?)?)?$/; // one anchored pattern for the whole ISO 8601 subset; splitting it hides which forms are accepted

/** A plain decimal number written as text, such as a CSV cell holding an epoch. */
const NUMERIC = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** A month's name or its three-letter abbreviation, as a whole word. */
const MONTH_NAME = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/i;
/** A four-digit year, as a whole word. */
const FOUR_DIGIT_YEAR = /\b\d{4}\b/;

/**
 * Milliseconds since the epoch for a UTC calendar moment, including years 0 to 99 and BCE, which
 * `Date.UTC` maps into the twentieth century.
 * @param year - The proleptic Gregorian year.
 * @param month - The month, 0 to 11; it may overflow, as `Date` allows.
 * @param day - The day of the month, from 1.
 * @param ms - Milliseconds into that day.
 * @returns The instant.
 */
export function utc(year: number, month: number, day: number, ms = 0): number {
    const date = new Date(0);
    date.setUTCFullYear(year, month, day);

    return date.getTime() + ms;
}

/**
 * How many days a month holds.
 * @param year - The year.
 * @param month - The month, 0 to 11.
 * @returns The day count.
 */
export function daysIn(year: number, month: number): number {
    return new Date(utc(year, month + 1, 0)).getUTCDate();
}

/**
 * A strict ISO 8601 string read on a UTC wall clock: an offset or `Z` it names is applied, and
 * `zoned` says whether it named one, so a caller can read text with none in another zone.
 * @param text - The trimmed text.
 * @returns The instant and whether the text named its zone, or null when it is not strict ISO
 *   8601 or names no real date.
 */
export function isoWall(text: string): { readonly at: number; readonly zoned: boolean } | null {
    const match = ISO.exec(text);
    if (match === null) {
        return null;
    }

    const [, y, mo, d, h, mi, s, frac, offset] = match;
    const year = Number(y);
    const month = mo === undefined ? 1 : Number(mo);
    const day = d === undefined ? 1 : Number(d);
    const hour = h === undefined ? 0 : Number(h);
    const minute = mi === undefined ? 0 : Number(mi);
    const second = s === undefined ? 0 : Number(s);
    if (
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > daysIn(year, month - 1) ||
        hour > 23 ||
        minute > 59 ||
        second > 59 ||
        (y.length === 7 && year === 0 && y.startsWith("-"))
    ) {
        return null;
    }

    const millis = frac === undefined ? 0 : Math.floor(Number(`0.${frac}`) * 1000);
    let at = utc(year, month - 1, day, ((hour * 60 + minute) * 60 + second) * 1000 + millis);
    if (offset !== undefined && offset !== "Z") {
        const sign = offset.startsWith("-") ? -1 : 1;
        const digits = offset.slice(1).replace(":", "");
        at -= sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60_000;
    }

    return { at, zoned: offset !== undefined };
}

/**
 * Whether text is a plain decimal number, such as a CSV cell holding an epoch.
 * @param text - The text.
 * @returns True for a number written as text.
 */
export function isNumericText(text: string): boolean {
    return NUMERIC.test(text.trim());
}

/**
 * Text that is plainly a date, from the text alone, as an instant: ISO 8601 (a year and month at
 * least, such as `2026-01`, `2026-01-31` or `2026-01-31T09:30Z`), or a month's name with a
 * four-digit year that the platform reads (`Mar 9, 2025`, `9 March 2025`), read in UTC. A bare
 * number is never a date: `1995` could as well be a count, and `1.10` a version. This is what
 * makes a text column measure time, and how a numeric scale reads its values.
 * @param text - The value.
 * @returns Epoch milliseconds, or NaN when the text is not plainly a date.
 */
export function plainDateInstant(text: string): number {
    const trimmed = text.trim();
    if (trimmed.length < 7 || isNumericText(trimmed)) {
        return Number.NaN;
    }

    const strict = isoWall(trimmed);
    if (strict !== null) {
        return Number.isFinite(strict.at) ? strict.at : Number.NaN;
    }

    if (!MONTH_NAME.test(trimmed) || !FOUR_DIGIT_YEAR.test(trimmed)) {
        return Number.NaN;
    }

    // Read in UTC unless the text says its own zone, as the timeline reads a loose date.
    const inUtc = Date.parse(`${trimmed} UTC`);

    return Number.isNaN(inUtc) ? Date.parse(trimmed) : inUtc;
}
