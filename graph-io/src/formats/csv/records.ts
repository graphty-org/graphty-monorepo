/**
 * The one streaming CSV record reader of the package (design sections 8.2 and 8.4: hand-written
 * tokenizers per format; CSV and Neo4j CSV are line-oriented over a byte stream): RFC 4180 records
 * with a configurable single-character delimiter and quote, a doubled quote inside a quoted field,
 * quoted fields spanning lines, LF / CRLF / lone-CR terminators, read from the common text reader
 * one chunk at a time as a character state machine. Only the open field is ever held, so a field
 * spanning many chunks costs its length once and a multi-gigabyte file is never buffered.
 *
 * `RecordReader` (used by the Neo4j importer) keeps one reusable cell array and one reusable
 * "was quoted" array: a quoted empty field (`""`) is an empty string while an unquoted empty field
 * means "not set", and only the tokenizer can tell the two apart. `CsvRecordReader` (the CSV
 * importer) wraps it with delimiter sniffing over a bounded preview and yields a fresh cell array
 * per row. A malformed quoted field is fatal for both: an unterminated quote swallows the rest of
 * the file, and text after a closing quote makes every later cell boundary unreliable.
 */

import { GraphFormatError } from "@graphty/graph-format";

import { MAX_TEXT_LENGTH, type ReadOptions, textChunks, tooLarge } from "../../common/input.js";
import { type ImportReportBuilder } from "../../common/report.js";
import { type ImportInput } from "../../types.js";

/**
 * A quoted field is never closed; the import aborts (everything after it would be one cell).
 * @category Issue and loss codes
 */
export const UNCLOSED_QUOTE_CODE = "E_CSV_UNCLOSED_QUOTE";

/**
 * A closing quote is followed by text other than a delimiter or a line break; the import aborts.
 * @category Issue and loss codes
 */
export const BAD_QUOTE_CODE = "E_CSV_QUOTE";

/**
 * The delimiters tried, in priority order, when none is given.
 * @category Plugin helpers
 */
export const DELIMITER_CANDIDATES: readonly string[] = Object.freeze([",", "\t", ";", "|", " "]);

/** Rows the delimiter sniff looks at. */
const PREVIEW_ROWS = 10;

/** Characters buffered for the sniff when the input has fewer than PREVIEW_ROWS line breaks. */
const PREVIEW_CHARS = 64 * 1024;

const LF = 10;
const CR = 13;
const TAB = 9;
const SPACE = 32;

/** An Excel delimiter directive: a first line `sep=;` names the delimiter and is not a record. */
const SEP_DIRECTIVE = /^sep=([^\r\n])(?:\r\n|\n|\r|$)/i;

/** Tokenizer state: at the start of a field. */
const START = 0;
/** Tokenizer state: inside an unquoted field. */
const UNQUOTED = 1;
/** Tokenizer state: inside a quoted field. */
const QUOTED = 2;
/** Tokenizer state: just after a quote inside a quoted field (a second quote is a literal, anything else ends the field). */
const CLOSING = 3;
/** Tokenizer state: after a closed quoted field, before the delimiter (text here is malformed). */
const AFTER_QUOTED = 4;
/** Inside a leading comment line (skipped up to its line break). */
const COMMENT = 5;

type State = typeof START | typeof UNQUOTED | typeof QUOTED | typeof CLOSING | typeof AFTER_QUOTED | typeof COMMENT;

/**
 * The delimiter and quote of a reader.
 * @category Plugin helpers
 */
export interface RecordSyntax {
    /** The field delimiter, one character; null sniffs it from the first rows. */
    readonly delimiter: string | null;
    /** The quote character, one character. */
    readonly quote: string;
    /** The delimiters tried when `delimiter` is null; DELIMITER_CANDIDATES by default. */
    readonly candidates?: readonly string[] | undefined;
    /**
     * Characters that open a comment line while no record has been read yet (SNAP `#`, KONECT
     * `%`): such leading lines are skipped, kept in `leadingComments` and left out of the delimiter
     * sniff. A later line starting with one of them is an ordinary record. Default: none.
     */
    readonly comments?: readonly string[] | undefined;
    /**
     * Whether the delimiter sniff skips a candidate under which a closing quote is followed by
     * other text (see sniffDelimiter). False by default: that text then aborts the read.
     */
    readonly skipQuoteErrors?: boolean | undefined;
    /**
     * Whether a space delimiter means the whitespace dialect of SNAP / KONECT edge lists: any run of
     * spaces and tabs separates two fields, and whitespace at the start and end of a line is
     * ignored. False by default (every space is a delimiter).
     */
    readonly collapseSpaces?: boolean | undefined;
    /** Whether an Excel `sep=X` first line names the delimiter for the sniff. False by default. */
    readonly sepDirective?: boolean | undefined;
    /**
     * Called with the sniff preview (leading comment lines removed) and the line it starts on,
     * before any record is scanned, so a caller can refuse input that is not delimited text at all.
     * Only called when the delimiter is sniffed.
     */
    readonly inspect?: ((preview: string, line: number) => void) | undefined;
    /**
     * A format's own delimiter sniff over the same preview, used instead of the field-count sniff
     * (a format whose header row names the delimiter, where data rows must not decide). Only called
     * when the delimiter is sniffed.
     */
    readonly sniff?: ((preview: string) => string) | undefined;
}

/**
 * Check a delimiter or quote option: exactly one character that is not a line break, and the two
 * must differ.
 * @param syntax - the delimiter (or null for sniffing) and quote
 * @returns the syntax unchanged; E_UNSUPPORTED when invalid
 * @category Plugin helpers
 */
export function checkRecordSyntax(syntax: RecordSyntax): RecordSyntax {
    for (const [option, value] of [
        ["delimiter", syntax.delimiter],
        ["quote", syntax.quote],
    ] as const) {
        if (value === null) {
            continue;
        }
        if (value.length !== 1 || value === "\n" || value === "\r") {
            throw new GraphFormatError(
                "E_UNSUPPORTED",
                `option ${option}: ${JSON.stringify(value)} is not a single non-line-break character`,
                { option, found: value },
            );
        }
    }
    if (syntax.delimiter !== null && syntax.delimiter === syntax.quote) {
        throw new GraphFormatError("E_UNSUPPORTED", "options delimiter and quote must differ", {
            option: "delimiter",
            found: syntax.delimiter,
        });
    }
    return syntax;
}

/**
 * Sniff the line terminator of a text: a lone `\r` only when the text has `\r` and no `\n` at all
 * (classic Mac files); `\n` otherwise.
 * @param text - the preview text
 * @returns "\n" or "\r"
 * @category Plugin helpers
 */
export function sniffNewline(text: string): "\n" | "\r" {
    return !text.includes("\n") && text.includes("\r") ? "\r" : "\n";
}

/**
 * Split a text into records synchronously (the first `maxRows` of them), honoring quotes; for
 * the delimiter sniff and the registry's head sniff, where the input is a bounded preview.
 * @param text - the text
 * @param delimiter - the delimiter
 * @param quote - the quote character
 * @param maxRows - the most rows to return
 * @param strictQuotes - return null when a closing quote is followed by text other than the
 * delimiter or a line break (the import would abort under this delimiter)
 * @param collapse - the whitespace dialect (RecordSyntax.collapseSpaces) for a space delimiter
 * @returns the rows as cell arrays (blank lines skipped), or null (see strictQuotes)
 * @category Plugin helpers
 */
export function splitRecords(
    text: string,
    delimiter: string,
    quote: string,
    maxRows: number,
    strictQuotes = false,
    collapse = false,
): string[][] | null {
    const delimiterCode = delimiter.codePointAt(0);
    const splitter = new RecordSplitter(text, quote, delimiterCode, collapse && delimiterCode === SPACE, strictQuotes);
    let i = 0;
    while (i < text.length && splitter.rows.length < maxRows) {
        i = splitter.step(i);
        if (i < 0) {
            return null;
        }
    }
    if (splitter.rows.length < maxRows) {
        splitter.finish();
    }
    return splitter.rows;
}

/** The state machine of splitRecords(): one character at a time, quotes honored. */
class RecordSplitter {
    /** The rows read so far. */
    readonly rows: string[][] = [];

    private cells: string[] = [];

    private state: State = START;

    /** Where the unread part of the current field starts. */
    private segment = 0;

    private field = "";

    private readonly quoteCode: number | undefined;

    /**
     * Create a splitter.
     * @param text - the text
     * @param quote - the quote character
     * @param delimiterCode - the delimiter's code
     * @param whitespace - whether runs of spaces and tabs are one separator
     * @param strictQuotes - whether text after a closing quote gives up
     */
    constructor(
        private readonly text: string,
        private readonly quote: string,
        private readonly delimiterCode: number | undefined,
        private readonly whitespace: boolean,
        private readonly strictQuotes: boolean,
    ) {
        this.quoteCode = quote.codePointAt(0);
    }

    /**
     * Read one character.
     * @param i - its index
     * @returns the index of the next character to read, or -1 to give up (strictQuotes)
     */
    step(i: number): number {
        const c = this.text.codePointAt(i);
        if (this.state === QUOTED) {
            if (c === this.quoteCode) {
                this.field += this.text.slice(this.segment, i);
                this.state = CLOSING;
            }
            return i + 1;
        }
        const isDelimiter = c === this.delimiterCode || (this.whitespace && c === TAB);
        if (this.state === CLOSING) {
            const next = this.afterQuote(i, c, isDelimiter || c === LF || c === CR);
            if (next !== null) {
                return next;
            }
        }
        if (isDelimiter || c === LF || c === CR) {
            return this.separator(i, isDelimiter);
        }
        if (this.state === START) {
            const quoted = c === this.quoteCode;
            this.state = quoted ? QUOTED : UNQUOTED;
            this.segment = quoted ? i + 1 : i;
        }
        return i + 1;
    }

    /**
     * Read the character after a quote that may close a quoted field: a second quote is a quote
     * character in the field; anything else closes it.
     * @param i - its index
     * @param c - its code
     * @param separates - whether it is a delimiter or a line break
     * @returns the index of the next character to read, -1 to give up (strictQuotes), or null to
     * read this character as the one after the field
     */
    private afterQuote(i: number, c: number | undefined, separates: boolean): number | null {
        if (c === this.quoteCode) {
            this.field += this.quote;
            this.segment = i + 1;
            this.state = QUOTED;
            return i + 1;
        }
        if (this.strictQuotes && !separates) {
            return -1;
        }
        this.state = AFTER_QUOTED;
        this.segment = i;
        return null;
    }

    /**
     * Read a delimiter or a line break: end the field, and at a line break the row.
     * @param i - its index
     * @param isDelimiter - whether it is a delimiter
     * @returns the index of the next character to read
     */
    private separator(i: number, isDelimiter: boolean): number {
        if (this.state === UNQUOTED || this.state === AFTER_QUOTED) {
            this.field += this.text.slice(this.segment, i);
        }
        let next = i + 1;
        if (isDelimiter && this.whitespace && this.state === START) {
            // a run of whitespace, or indentation: one separator
        } else if (isDelimiter) {
            this.cells.push(this.field);
            this.field = "";
            this.state = START;
        } else {
            this.endRow();
            this.state = START;
            if (this.text.codePointAt(i) === CR && this.text.codePointAt(i + 1) === LF) {
                next = i + 2;
            }
        }
        this.segment = next;
        return next;
    }

    /** End the row at a line break; a blank line is no row. */
    private endRow(): void {
        if (this.state === START && this.cells.length === 0) {
            return;
        }
        if (!(this.whitespace && this.state === START)) {
            this.cells.push(this.field);
        }
        this.rows.push(this.cells);
        this.cells = [];
        this.field = "";
    }

    /** End the text: the last row, when it has no line break after it. */
    finish(): void {
        if (this.state === START && this.cells.length === 0) {
            return;
        }
        if (this.state === UNQUOTED || this.state === AFTER_QUOTED || this.state === QUOTED) {
            this.field += this.text.slice(this.segment);
        }
        if (!(this.whitespace && this.state === START)) {
            this.cells.push(this.field);
        }
        this.rows.push(this.cells);
    }
}

/**
 * The preview text without its leading comment lines (those starting with one of the comment
 * characters), so the sniff sees the records only.
 * @param text - the preview text
 * @param comments - the comment characters
 * @returns the text from the first non-comment line on
 * @category Plugin helpers
 */
export function stripLeadingComments(text: string, comments: readonly string[]): string {
    if (comments.length === 0) {
        return text;
    }
    let at = 0;
    while (at < text.length) {
        if (text[at] === "\n" || text[at] === "\r") {
            // a blank line among the leading comments (the scanner skips it too)
            at++;
            continue;
        }
        if (!comments.includes(text[at])) {
            break;
        }
        const lf = text.indexOf("\n", at);
        const cr = text.indexOf("\r", at);
        const end = Math.min(lf < 0 ? Infinity : lf, cr < 0 ? Infinity : cr);
        if (end === Infinity) {
            return "";
        }
        at = end;
    }
    return at === 0 ? text : text.slice(at);
}

/**
 * Sniff the delimiter of a text: every candidate is tried over the first rows and the one whose
 * field count is most consistent across rows wins (a tie goes to the earlier candidate, so a
 * space inside comma-separated cells never beats the comma); a
 * candidate that yields fewer than two fields per row on average is never chosen, and neither is
 * one that leaves the first row (a header, or the first record) one cell while it splits a later
 * row: a one-column list of names with spaces in them is not space-separated. `null` when no
 * candidate qualifies (a single-column file).
 * @param text - the preview text
 * @param newline - the sniffed line terminator (unused by the splitter, which reads every kind;
 * kept for callers that sniffed it)
 * @param candidates - the delimiters to try, in priority order
 * @param quote - the quote character
 * @param skipQuoteErrors - also never choose a candidate under which a closing quote is followed
 * by other text, and allow a one-cell first row. Only for inputs whose field counts say nothing
 * (an adjacency table's rows vary in width): elsewhere a stray character after a quote would make a worse candidate win silently
 * instead of aborting the read
 * @param collapse - read a space candidate in the whitespace dialect (RecordSyntax.collapseSpaces)
 * @returns the delimiter, or null
 * @category Plugin helpers
 */
export function sniffDelimiter(
    text: string,
    newline: "\n" | "\r" = "\n",
    candidates: readonly string[] = DELIMITER_CANDIDATES,
    quote = '"',
    skipQuoteErrors = false,
    collapse = false,
): string | null {
    let best: string | null = null;
    let bestDelta = Infinity;
    const terminated = text.endsWith("\n") || text.endsWith("\r");
    for (const delimiter of candidates) {
        if (delimiter === quote || delimiter === newline) {
            continue;
        }
        const split = splitRecords(text, delimiter, quote, PREVIEW_ROWS, skipQuoteErrors, collapse);
        if (split === null) {
            // a quoted cell this delimiter does not close: it is not the file's delimiter
            continue;
        }
        let rows = split.filter((row) => !isBlankRow(row));
        if (rows.length > 1 && !terminated) {
            // the preview is a prefix of the file: its last row may be cut short
            rows = rows.slice(0, -1);
        }
        // the first row is as wide as the rest; only a table whose widths say nothing differs
        if (rows.length === 0 || (!skipQuoteErrors && narrowHead(rows))) {
            continue;
        }
        const { average, delta } = rowWidths(rows);
        if (average > 1.99 && delta < bestDelta) {
            best = delimiter;
            bestDelta = delta;
        }
    }
    return best;
}

/**
 * Whether the first row is one cell while a later row is split.
 * @param rows - the rows (at least one)
 * @returns true when the first row is narrower than a split row after it
 */
function narrowHead(rows: readonly (readonly string[])[]): boolean {
    return rows[0].length === 1 && rows.some((row) => row.length > 1);
}

/**
 * The average width of the rows and the sum of the width changes from each row to the next.
 * @param rows - the rows (at least one)
 * @returns the average and the delta
 */
function rowWidths(rows: readonly (readonly string[])[]): { average: number; delta: number } {
    let total = 0;
    let delta = 0;
    for (let i = 0; i < rows.length; i++) {
        const count = rows[i].length;
        total += count;
        if (i > 0) {
            delta += Math.abs(count - rows[i - 1].length);
        }
    }
    return { average: total / rows.length, delta };
}

/**
 * Whether a parsed row is a blank line: one cell holding only whitespace.
 * @param row - the row
 * @returns true for a blank line
 */
function isBlankRow(row: readonly string[]): boolean {
    return row.length === 1 && row[0].trim().length === 0;
}

/**
 * Reads the records of one input. Iterate with `for await (const count of reader)`: each
 * iteration fills `reader.cells[0..count)` and `reader.quoted[0..count)` and sets `reader.line`
 * to the 1-based line the record started on. Blank lines (an empty unquoted record of one field)
 * are skipped. The arrays are reused between records. When the syntax gives no delimiter, the
 * first rows (PREVIEW_ROWS, or PREVIEW_CHARS characters) are buffered and the delimiter sniffed
 * from them before the first record is yielded.
 * @category Plugin helpers
 */
export class RecordReader implements AsyncIterable<number> {
    /** The cells of the record most recently yielded; only the first `count` entries are valid. */
    readonly cells: string[] = [];

    /** Whether each cell of the record most recently yielded was quoted. */
    readonly quoted: boolean[] = [];

    /** The leading comment lines (without their line breaks), in order; empty without `syntax.comments`. */
    readonly leadingComments: string[] = [];

    /** The 1-based line of each leading comment, parallel to `leadingComments`. */
    readonly leadingCommentLines: number[] = [];

    /** The line of the first quote inside an unquoted field (kept as text, RFC 4180 forbids it); 0 for none. */
    strayQuoteLine = 0;

    /** Whether the sniff took the delimiter from an Excel `sep=X` first line (yielded as the first record). */
    sepDirective = false;

    private readonly input: ImportInput;

    readonly report: ImportReportBuilder;

    private readonly readOptions: ReadOptions;

    /** The delimiter (null while unsniffed), quote and comment characters. */
    readonly syntax: RecordSyntax;

    private delimiterText: string | null;

    private recordLine = 0;

    /**
     * Create a reader; nothing is read until iteration starts.
     * @param input - the input (or an async iterable of already decoded text chunks)
     * @param report - the report decode and quoting errors are recorded in
     * @param syntax - the delimiter (null to sniff) and quote (already checked)
     * @param readOptions - cancellation and progress
     */
    constructor(input: ImportInput, report: ImportReportBuilder, syntax: RecordSyntax, readOptions: ReadOptions) {
        this.input = input;
        this.report = report;
        this.readOptions = readOptions;
        this.syntax = syntax;
        this.delimiterText = syntax.delimiter;
    }

    /**
     * The 1-based line the most recently yielded record started on.
     * @returns the line number; 0 before the first record
     */
    get line(): number {
        return this.recordLine;
    }

    /**
     * The delimiter in use.
     * @returns the given or sniffed delimiter; null before the sniff ran
     */
    get delimiter(): string | null {
        return this.delimiterText;
    }

    /**
     * Iterate the records.
     * @yields the number of cells of each record
     * @returns nothing
     */
    async *[Symbol.asyncIterator](): AsyncGenerator<number, void, undefined> {
        const scanner = new RecordScanner(this);
        for await (const chunk of this.chunks()) {
            // the first chunk arrives after the sniff (or with the given delimiter)
            scanner.setDelimiter((this.delimiterText ?? ",").charCodeAt(0));
            let i = 0;
            while (i < chunk.length) {
                i = scanner.scan(chunk, i);
                if (scanner.ready) {
                    scanner.ready = false;
                    this.recordLine = scanner.recordLine;
                    yield scanner.count;
                    scanner.count = 0;
                }
            }
            scanner.endChunk(chunk);
        }
        if (scanner.finish()) {
            this.recordLine = scanner.recordLine;
            yield scanner.count;
        }
    }

    /**
     * Record a text-after-quote error (fatal).
     * @param line - the line the field started on
     * @param field - the 1-based position of the field in its record
     * @returns never
     */
    badQuote(line: number, field: number): never {
        return this.report.fail(
            BAD_QUOTE_CODE,
            `text after the closing quote of quoted field ${field} (a quote inside a quoted field is written as two quotes)`,
            { line },
        );
    }

    /**
     * Record an unclosed-quote error (fatal).
     * @param line - the line the field started on
     * @returns never
     */
    unclosedQuote(line: number): never {
        return this.report.fail(UNCLOSED_QUOTE_CODE, `a quoted field starting on line ${line} is never closed`, {
            line,
        });
    }

    /**
     * The decoded text chunks of the input; when the delimiter is to be sniffed, the first rows
     * are buffered (bounded by PREVIEW_ROWS line breaks or PREVIEW_CHARS characters), the sniff
     * runs, and the buffered text is yielded as one chunk before the rest streams through.
     * @yields the text chunks
     * @returns nothing
     */
    private async *chunks(): AsyncGenerator<string, void, undefined> {
        const source = textChunks(this.input, this.report, this.readOptions);
        if (this.delimiterText !== null) {
            yield* source;
            return;
        }
        const pieces: string[] = [];
        let length = 0;
        let sniffed = false;
        const preview = new PreviewBreaks((this.syntax.comments ?? []).map((c) => c.codePointAt(0)));
        for await (const chunk of source) {
            if (sniffed) {
                yield chunk;
                continue;
            }
            pieces.push(chunk);
            length += chunk.length;
            preview.scan(chunk);
            if (preview.breaks < PREVIEW_ROWS && length < PREVIEW_CHARS) {
                continue;
            }
            const text = pieces.join("");
            pieces.length = 0;
            this.sniff(text);
            sniffed = true;
            yield text;
        }
        if (!sniffed) {
            const text = pieces.join("");
            if (text.length > 0) {
                this.sniff(text);
                yield text;
            }
        }
    }

    /**
     * Sniff the delimiter from the preview text and record it.
     * @param text - the preview
     */
    private sniff(text: string): void {
        // the sniff is a heuristic over the first rows: a single chunk holding a huge quoted cell
        // is capped so the candidate scans stay bounded
        const preview = text.slice(0, PREVIEW_CHARS);
        const body = stripLeadingComments(preview, this.syntax.comments ?? []);
        if (this.syntax.inspect !== undefined) {
            const skipped = preview.slice(0, preview.length - body.length).match(/\r\n|\r|\n/g)?.length ?? 0;
            this.syntax.inspect(body, skipped + 1);
        }
        const directive = this.syntax.sepDirective === true ? SEP_DIRECTIVE.exec(text) : null;
        if (directive !== null && directive[1] !== this.syntax.quote) {
            this.delimiterText = directive[1];
            this.sepDirective = true;
            return;
        }
        if (this.syntax.sniff !== undefined) {
            this.delimiterText = this.syntax.sniff(body);
            return;
        }
        const candidates = this.syntax.candidates ?? DELIMITER_CANDIDATES;
        this.delimiterText =
            sniffDelimiter(
                body,
                sniffNewline(body),
                candidates,
                this.syntax.quote,
                this.syntax.skipQuoteErrors,
                this.syntax.collapseSpaces,
            ) ?? candidates[0];
    }
}

/**
 * Counts the line breaks of the text buffered for the delimiter sniff, up to PREVIEW_ROWS. The
 * leading comment lines are left out of the sniff, so they do not count toward its rows.
 */
class PreviewBreaks {
    /** The line breaks counted so far (at most PREVIEW_ROWS). */
    breaks = 0;

    private readonly commentCodes: readonly (number | undefined)[];

    private lastWasCr = false;

    private leading: boolean;

    private lineStart = true;

    private inComment = false;

    /**
     * Start counting at the start of the input.
     * @param commentCodes - the code points of the comment characters
     */
    constructor(commentCodes: readonly (number | undefined)[]) {
        this.commentCodes = commentCodes;
        this.leading = commentCodes.length > 0;
    }

    /**
     * Count the line breaks of the next chunk, stopping at PREVIEW_ROWS.
     * @param chunk - the chunk
     */
    scan(chunk: string): void {
        for (let i = 0; i < chunk.length && this.breaks < PREVIEW_ROWS; i++) {
            const c = chunk.charCodeAt(i);
            if (c === LF || c === CR) {
                this.lineBreak(c);
            } else {
                this.character(c);
            }
            this.lastWasCr = c === CR;
        }
    }

    /**
     * A line break: counted unless it is the LF of a CR LF or ends a leading comment line.
     * @param c - LF or CR
     */
    private lineBreak(c: number): void {
        if (!(c === LF && this.lastWasCr) && !this.inComment) {
            this.breaks++;
        }
        this.inComment = false;
        this.lineStart = true;
    }

    /**
     * Any other character: the first of a line decides whether a leading comment line starts.
     * @param c - the character code
     */
    private character(c: number): void {
        if (this.lineStart && this.leading) {
            this.inComment = this.commentCodes.includes(c);
            this.leading = this.inComment;
        }
        this.lineStart = false;
    }
}

/**
 * The record state machine of RecordReader, resumable at every record end so the reader can
 * yield a record before the next one overwrites the shared cell arrays. Every state lives on the
 * instance; `scan()` runs the per-character loop over one chunk from a position and returns where
 * it stopped (after the character that completed a record, with `ready` set, or the chunk end).
 */
class RecordScanner {
    /** Whether a record just completed. */
    ready = false;

    /** The cell count of the record in progress (the completed one while `ready`). */
    count = 0;

    /** The line the completed record started on (valid while `ready`, and after finish()). */
    recordLine = 1;

    /** The line the record in progress started on. */
    private startLine = 1;

    private readonly reader: RecordReader;

    private readonly quoteCode: number;

    private readonly quoteText: string;

    private readonly commentCodes: readonly number[];

    private delimiterCode = -1;

    /** The whitespace dialect: the delimiter is a space and RecordSyntax.collapseSpaces is set. */
    private collapse = false;

    private state: State = START;

    private field = "";

    private fieldQuoted = false;

    private line = 1;

    private lastWasCr = false;

    /** Whether no record has started yet (comment lines are recognized until one does). */
    private leading: boolean;

    private comment = "";

    /** The start of the unconsumed run of the current chunk that belongs to the field or comment. */
    private segment = 0;

    /**
     * Create a scanner over a reader's cell arrays.
     * @param reader - the reader
     */
    constructor(reader: RecordReader) {
        this.reader = reader;
        this.quoteCode = reader.syntax.quote.charCodeAt(0);
        this.quoteText = reader.syntax.quote;
        this.commentCodes = (reader.syntax.comments ?? []).map((c) => c.charCodeAt(0));
        this.leading = this.commentCodes.length > 0;
    }

    /**
     * Set the delimiter once it is known (before the first chunk is scanned).
     * @param code - the delimiter's character code
     */
    setDelimiter(code: number): void {
        if (this.delimiterCode < 0) {
            this.delimiterCode = code;
            this.collapse = code === SPACE && this.reader.syntax.collapseSpaces === true;
        }
    }

    /**
     * Scan one chunk from a position until a record completes or the chunk ends.
     * @param chunk - the chunk
     * @param from - where to start
     * @returns the position after the last character consumed
     */
    scan(chunk: string, from: number): number {
        const { delimiterCode } = this;
        const n = chunk.length;
        let i = from;
        this.segment = from;
        while (i < n) {
            const c = chunk.charCodeAt(i);
            const { state } = this;
            if (state === COMMENT) {
                this.commentChar(chunk, i, c);
                i++;
                continue;
            }
            if (state === QUOTED) {
                i = this.quotedRun(chunk, i);
                continue;
            }
            const isDelimiter = c === delimiterCode || (this.collapse && c === TAB);
            if (state === CLOSING || isDelimiter || c === LF || c === CR) {
                i = this.boundary(chunk, i, c, isDelimiter);
                if (this.ready) {
                    return i;
                }
                continue;
            }
            this.fieldChar(c, i);
            i++;
        }
        return i;
    }

    /**
     * One character of a leading comment line: a line break ends the comment.
     * @param chunk - the chunk
     * @param i - the character's index
     * @param c - the character's code
     */
    private commentChar(chunk: string, i: number, c: number): void {
        if (c !== LF && c !== CR) {
            return;
        }
        this.comment = this.grow(this.comment, chunk.slice(this.segment, i));
        this.reader.leadingComments.push(this.comment);
        this.reader.leadingCommentLines.push(this.line);
        this.comment = "";
        this.state = START;
        this.endLine(c);
        this.segment = i + 1;
    }

    /**
     * Inside a quoted field: jump to the next quote; the run in between is field text whose line
     * breaks are counted.
     * @param chunk - the chunk
     * @param i - where the run starts
     * @returns the position after the quote, or the chunk end when there is none
     */
    private quotedRun(chunk: string, i: number): number {
        const q = chunk.indexOf(this.quoteText, i);
        const end = q < 0 ? chunk.length : q;
        if (end > i) {
            this.countLineBreaks(chunk, i, end);
        }
        if (q < 0) {
            return chunk.length;
        }
        this.field = this.grow(this.field, chunk.slice(this.segment, q));
        this.state = CLOSING;
        this.lastWasCr = false;
        return q + 1;
    }

    /**
     * The character after a quote inside a quoted field, a delimiter or a line break: a doubled
     * quote, the end of a field, or the end of a record.
     * @param chunk - the chunk
     * @param i - the character's index
     * @param c - the character's code
     * @param isDelimiter - whether it separates fields
     * @returns the position after the character
     */
    private boundary(chunk: string, i: number, c: number, isDelimiter: boolean): number {
        if (this.state === CLOSING) {
            if (c === this.quoteCode) {
                this.field = this.grow(this.field, this.quoteText);
                this.segment = i + 1;
                this.state = QUOTED;
                this.lastWasCr = false;
                return i + 1;
            }
            if (!isDelimiter && c !== LF && c !== CR) {
                this.reader.badQuote(this.startLine, this.count + 1);
            }
            this.state = AFTER_QUOTED;
            this.segment = i;
        }
        if (c === LF && this.lastWasCr) {
            // the second half of a CRLF already ended the record
            this.lastWasCr = false;
            this.segment = i + 1;
            return i + 1;
        }
        if (this.state === UNQUOTED) {
            this.field = this.grow(this.field, chunk.slice(this.segment, i));
        }
        if (isDelimiter) {
            // in the whitespace dialect a run of whitespace, or indentation, is one separator
            if (!(this.collapse && this.state === START)) {
                this.push();
                this.state = START;
            }
            this.lastWasCr = false;
            this.segment = i + 1;
            return i + 1;
        }
        this.lineEnd(c);
        this.segment = i + 1;
        return i + 1;
    }

    /**
     * A line break that ends a record (or a blank line).
     * @param c - the LF or CR
     */
    private lineEnd(c: number): void {
        // a line ending right after a whitespace run in the whitespace dialect ends no field
        if (!(this.state === START && (this.count === 0 || this.collapse))) {
            this.push();
        }
        if (this.count > 0) {
            this.ready = true;
            this.recordLine = this.startLine;
        }
        this.state = START;
        this.endLine(c);
    }

    /**
     * Any other character outside a quoted field: the start of a field or a comment, or field text.
     * @param c - the character's code
     * @param i - its index
     */
    private fieldChar(c: number, i: number): void {
        this.lastWasCr = false;
        if (this.state !== START) {
            if (c === this.quoteCode && this.state === UNQUOTED && this.reader.strayQuoteLine === 0) {
                this.reader.strayQuoteLine = this.startLine;
            }
            return;
        }
        if (this.leading && this.count === 0 && this.commentCodes.includes(c)) {
            this.state = COMMENT;
            this.segment = i;
            return;
        }
        this.leading = false;
        if (c === this.quoteCode) {
            this.state = QUOTED;
            this.fieldQuoted = true;
            this.segment = i + 1;
        } else {
            this.state = UNQUOTED;
            this.segment = i;
        }
    }

    /**
     * Keep the tail of a chunk that belongs to an open field or comment.
     * @param chunk - the chunk just scanned to its end
     */
    endChunk(chunk: string): void {
        const n = chunk.length;
        if (this.segment >= n) {
            return;
        }
        if (this.state === COMMENT) {
            this.comment = this.grow(this.comment, chunk.slice(this.segment, n));
        } else if (this.state === QUOTED || this.state === UNQUOTED) {
            this.field = this.grow(this.field, chunk.slice(this.segment, n));
        }
        this.segment = n;
    }

    /**
     * The end of the input: an open comment is kept, an open quote is fatal, an open record
     * (no trailing line break) is completed.
     * @returns true when a last record is ready
     */
    finish(): boolean {
        const { state } = this;
        if (state === COMMENT) {
            this.reader.leadingComments.push(this.comment);
            this.reader.leadingCommentLines.push(this.line);
            return false;
        }
        if (state === QUOTED) {
            this.reader.unclosedQuote(this.startLine);
        }
        if (state !== START || this.count > 0) {
            if (!(state === START && this.collapse)) {
                this.push();
            }
            this.recordLine = this.startLine;
            return true;
        }
        return false;
    }

    /**
     * Count the line breaks of a run of quoted text (a CRLF counts once, like the record loop).
     * @param chunk - the chunk
     * @param from - the first index of the run
     * @param to - the index after the run
     */
    private countLineBreaks(chunk: string, from: number, to: number): void {
        // indexOf, not a charCodeAt loop: a quoted cell may be hundreds of MiB, and a per-character
        // loop over it is the whole cost of reading it (and many times that under coverage)
        const run = chunk.slice(from, to);
        let { line } = this;
        // the index of the last CR seen; -1 is a CR just before the run, -2 none
        let lastCr = this.lastWasCr ? -1 : -2;
        let lf = run.indexOf("\n");
        let cr = run.indexOf("\r");
        while (lf >= 0 || cr >= 0) {
            if (lf < 0 || (cr >= 0 && cr < lf)) {
                line++;
                lastCr = cr;
                cr = run.indexOf("\r", cr + 1);
            } else {
                if (lf !== lastCr + 1) {
                    line++;
                }
                lf = run.indexOf("\n", lf + 1);
            }
        }
        this.line = line;
        this.lastWasCr = lastCr === run.length - 1;
    }

    /**
     * Append to the field or comment in progress, failing with E_TOO_LARGE instead of a RangeError
     * when the result would be longer than one JavaScript string can hold.
     * @param text - the text so far
     * @param piece - the text to append
     * @returns the joined text
     */
    private grow(text: string, piece: string): string {
        if (text.length + piece.length > MAX_TEXT_LENGTH) {
            tooLarge(
                this.reader.report,
                `a cell is longer than ${MAX_TEXT_LENGTH} characters, the most one JavaScript string holds`,
                this.startLine,
            );
        }
        return text + piece;
    }

    /** Store the field in progress as the next cell. */
    private push(): void {
        const { reader, count } = this;
        reader.cells[count] = this.field;
        reader.quoted[count] = this.fieldQuoted;
        this.count = count + 1;
        this.field = "";
        this.fieldQuoted = false;
    }

    /**
     * Count a line break that ends a record or a comment line.
     * @param c - the LF or CR
     */
    private endLine(c: number): void {
        if (!(c === LF && this.lastWasCr)) {
            this.line++;
        }
        this.startLine = this.line;
        this.lastWasCr = c === CR;
    }
}

/**
 * What the CSV importer's reader needs besides the input.
 * @category Plugin helpers
 */
export interface CsvReaderOptions extends ReadOptions {
    /** The delimiter; null or undefined sniffs it from the preview. */
    readonly delimiter?: string | null | undefined;
    /** The characters opening a leading comment line (RecordSyntax.comments); none by default. */
    readonly comments?: readonly string[] | undefined;
    /** RecordSyntax.skipQuoteErrors; false by default. */
    readonly skipQuoteErrors?: boolean | undefined;
    /** RecordSyntax.inspect; none by default. */
    readonly inspect?: ((preview: string, line: number) => void) | undefined;
    /**
     * A format's own delimiter sniff over the same preview, used instead of the field-count sniff
     * (a format whose header row names the delimiter, where data rows must not decide). Only called
     * when the delimiter is sniffed.
     */
    readonly sniff?: ((preview: string) => string) | undefined;
}

/**
 * Records of a CSV input, one string array per row, streamed: iterate with
 * `for await (const row of reader)` and read `reader.line` for the 1-based line the row starts
 * on. The delimiter is known after the first row (`reader.delimiter`). Rows come out as fresh
 * arrays of cell texts exactly as written (no trimming, no typing); `reader.quoted` tells, for
 * the row just yielded, which cells were quoted (a quoted empty cell is the empty string, an
 * unquoted one is "not set"). Blank lines, whitespace-only lines and rows of empty unquoted cells
 * are skipped. A space delimiter reads the whitespace dialect (RecordSyntax.collapseSpaces), and an
 * Excel `sep=X` first line names the delimiter when none is given.
 * @category Plugin helpers
 */
export class CsvRecordReader implements AsyncIterable<string[]> {
    private readonly inner: RecordReader;

    /**
     * Create a reader; nothing is read until iteration starts.
     * @param input - the input
     * @param report - the report parse errors are recorded in
     * @param options - the delimiter, cancellation and progress
     */
    constructor(input: ImportInput, report: ImportReportBuilder, options: CsvReaderOptions = {}) {
        this.inner = new RecordReader(
            input,
            report,
            {
                delimiter: options.delimiter ?? null,
                quote: '"',
                comments: options.comments,
                skipQuoteErrors: options.skipQuoteErrors,
                collapseSpaces: true,
                sepDirective: true,
                inspect: options.inspect,
            },
            {
                signal: options.signal,
                onProgress: options.onProgress,
                encoding: options.encoding,
                allowEmpty: options.allowEmpty,
                nulIsBinary: true,
            },
        );
    }

    /**
     * The leading comment lines the reader skipped (SNAP `#` lines, the KONECT `%` header), in order.
     * @returns the lines without their line breaks
     */
    get leadingComments(): readonly string[] {
        return this.inner.leadingComments;
    }

    /**
     * The 1-based line of each leading comment, parallel to `leadingComments`.
     * @returns the lines
     */
    get leadingCommentLines(): readonly number[] {
        return this.inner.leadingCommentLines;
    }

    /**
     * The 1-based line the most recently yielded row starts on.
     * @returns the line; 0 before the first row
     */
    get line(): number {
        return this.inner.line;
    }

    /**
     * The delimiter in use.
     * @returns the given or sniffed delimiter; null before the sniff ran
     */
    get delimiter(): string | null {
        return this.inner.delimiter;
    }

    /**
     * Whether each cell of the row most recently yielded was quoted.
     * @returns the flags (valid for the first `row.length` entries)
     */
    get quoted(): readonly boolean[] {
        return this.inner.quoted;
    }

    /**
     * The line of the first quote inside an unquoted field.
     * @returns the line, or 0 when there was none
     */
    get strayQuoteLine(): number {
        return this.inner.strayQuoteLine;
    }

    /**
     * Whether the first record is an Excel `sep=X` line the delimiter was taken from.
     * @returns true when it is
     */
    get sepDirective(): boolean {
        return this.inner.sepDirective;
    }

    /**
     * Iterate the rows.
     * @yields one row at a time as its cell texts
     * @returns nothing
     */
    async *[Symbol.asyncIterator](): AsyncGenerator<string[], void, undefined> {
        const { inner } = this;
        for await (const count of inner) {
            if (isBlankRecord(inner.cells, inner.quoted, count)) {
                continue;
            }
            yield inner.cells.slice(0, count);
        }
    }
}

/**
 * Whether a record holds nothing: every cell unquoted and blank (a blank line, a whitespace-only
 * line, or an Excel empty row `,,,`). A quoted empty cell is a value.
 * @param cells - the cells
 * @param quoted - whether each was quoted
 * @param count - the cell count
 * @returns true when the record carries no value
 */
function isBlankRecord(cells: readonly string[], quoted: readonly boolean[], count: number): boolean {
    for (let k = 0; k < count; k++) {
        if (quoted[k] || cells[k].trim().length > 0) {
            return false;
        }
    }
    return true;
}
