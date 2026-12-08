/**
 * @file The small shapes every session API names things with: a data column, a run's result
 * column, a coded fact in place of a sentence, and a progress report.
 *
 * They live in one place so that every verb that takes a column takes it the same way, and every
 * read that has something to say about the graph says it the same way. Types only.
 */

import type { RunId } from "../catalog/types";
import type { RunRef } from "./results/types";

/**
 * A data column, named literally: whether it is on nodes or on edges, and the key the records
 * carry it under.
 *
 * The name is the column's own name, exactly as the file spelled it -- `shared chapters`,
 * `a.b` and `w || x` are all ordinary names here -- and never an expression. An
 * `AttributeDescriptor` from `session.data.attributes()` has both fields, so it can be passed
 * wherever a `ColumnRef` is asked for.
 *
 * ```ts
 * const department = session.data.attributes().find((a) => a.kind === "node" && a.name === "department");
 * ```
 */
export interface ColumnRef {
    /** Whether the column is carried by nodes or by edges. A node and an edge column may share a name. */
    readonly kind: "node" | "edge";
    /** The column's name, literally. */
    readonly name: string;
}

/**
 * One column of a run's result: the run, and optionally which of its fields.
 *
 * With no `field` the run's primary field is meant -- `value` for a metric, `group` for a
 * partition -- so a caller who just ran something never has to know what that algorithm calls its
 * number. `run` is anything that names a run: the handle `runs.start()` returned, its awaited
 * result, or its id.
 *
 * ```ts
 * const run = session.runs.start("pagerank");
 * await session.selection.apply({ top: { run, n: 10 } });
 * ```
 */
export interface ResultRef {
    /** The run. */
    readonly run: RunRef;
    /** One of the fields the run publishes; the run's primary field when absent. */
    readonly field?: string;
}

/** One parameter of a {@link CodedFact}: a plain value, or a list of them. */
export type CodedFactParam = string | number | boolean | null | readonly (string | number | boolean | null)[];

/**
 * Something the element has to say, as a code and the values it is about -- never as words.
 *
 * graphty-element does not write sentences, headings or labels for a reader: how a fact is worded,
 * in which language, and whether it is shown at all is the application's decision. Every API that
 * reports such a fact hands it over in this shape, and documents its codes and what each
 * parameter holds. Switch on `code`; treat an unknown code as something to leave out, because
 * new codes may be added in a minor release.
 *
 * Every parameter is a plain value, so a fact survives `structuredClone` and `JSON.stringify`.
 * A parameter that came from the data (a column name, a value) is the data's own text: escape it
 * before putting it into HTML.
 */
export interface CodedFact<Code extends string = string> {
    /** What kind of fact this is. Stable: a code is renamed or removed only in a major release. */
    readonly code: Code;
    /**
     * The values the fact is about, by name. Each code documents its own names; a name a code
     * marks optional is absent when it does not apply, so read it as possibly `undefined`.
     */
    readonly params: Readonly<Partial<Record<string, CodedFactParam>>>;
}

/**
 * How far a piece of the element's work has got, published as `progress:changed` on the session
 * and as `graphty-progress-change` on the element.
 *
 * Sent while the work runs (`phase: "progress"`) and once when it stops (`phase: "end"`). A load or
 * a prepare sends its first change as it begins, before it reads anything (`completed: 0`), and
 * its end carries `outcome`, saying how it stopped. A run's end does not; the call that started
 * it says how. A session with no view reports progress exactly as one with a view does.
 */
export interface ProgressChange {
    /**
     * What is making progress: `"load"` for a data import, `"prepare"` for `data.prepare()`
     * reading a source into a load draft, and `"run"` for an algorithm run. A prepare is sent like
     * a load: a first change before anything is read, the rows read so far, and an end with its
     * `outcome`.
     *
     * `"asset"` is a model or picture being read by `session.assets` (`AddAssetOptions.onProgress`),
     * counted in bytes.
     *
     * `"dimension"` is a switch between 2D and 3D rebuilding every node and edge, and `"layout"` a
     * change of layout placing every node again (undo and redo of either included). Each is sent
     * only on a graph large enough for the work to keep the page busy for a noticeable time (50,000
     * nodes and edges together), as one change before the work starts and one `phase: "end"` change,
     * with its `outcome`, once the first frame showing the result is drawn. Neither counts its work:
     * `completed` is 0 and `total` and `fraction` are null. The element lets the page present one
     * frame between the first change and the work, so a progress indicator shown on the first
     * change is on screen while the work runs, even when the work keeps the main thread throughout.
     *
     * `"paint"` is a change of look (a style edit, labels turned on, a run's style) that takes the
     * renderer more than one frame to draw, counted in nodes and edges drawn in their new look. A
     * repaint drawn in one frame sends nothing; one that spans frames sends a change on each frame
     * that leaves some still to draw, and an end once every one is drawn. Its `total` may grow
     * while it runs, when another change of look arrives before it finishes.
     *
     * OPEN UNION: later releases add tasks. Show a generic bar for one you do not know.
     */
    readonly task: "load" | "prepare" | "run" | "asset" | "dimension" | "layout" | "paint";
    /** The run, when `task` is `"run"`. */
    readonly run?: RunId;
    /** Whether the work is still going, or has stopped. */
    readonly phase: "progress" | "end";
    /**
     * How many units are done. For a load, the records read so far (nodes and edges); for a
     * prepare, the rows read so far, counted while a CSV file is read; for a run,
     * whatever unit the algorithm counts in; for a paint, the nodes and edges drawn in their new look.
     */
    readonly completed: number;
    /** How many units there are in all, or null when that is not known in advance. */
    readonly total: number | null;
    /**
     * How far along, from 0 to 1, or null when it is not known. Never an invented number. For a
     * prepare reading a CSV file, the share of the file's text read so far (`total` stays null,
     * since the row count is not known until the file has been read).
     */
    readonly fraction: number | null;
    /**
     * What is being read, on every change of a load or a prepare: the name the source was given or its file's
     * name or URL's last part, and the URL when it was read from one. Absent for a run.
     */
    readonly source?: {
        /** The source's name, its file's name, or its URL's last part. */
        readonly name?: string;
        /** The URL it was read from, when it was read from one. */
        readonly url?: string;
    };
    /**
     * How a load, a prepare, a 2D/3D switch or a change of layout stopped, on its `phase: "end"`
     * change only.
     *
     * OPEN UNION: later releases may add outcomes.
     */
    readonly outcome?: "succeeded" | "failed" | "canceled";
    /**
     * Why a load or a prepare failed, on its `phase: "end"` change when `outcome` is `"failed"` and the failure
     * carried a code: the code and the details the rejection carries (for `E_TOO_LARGE`, its
     * `limit`, `count` and `of`).
     */
    readonly error?: {
        /** The error code the rejection carried. */
        readonly code: string;
        /** The details the rejection carried. */
        readonly details: Readonly<Record<string, unknown>>;
    };
    /**
     * For an `"asset"` change: which step is under way, `"downloading"` a URL, `"reading"` files
     * or `"unpacking"` a zip, and the file being read, by its name in the set.
     *
     * OPEN UNION: later releases may add stages.
     */
    readonly asset?: {
        /** The step under way. */
        readonly stage: "downloading" | "reading" | "unpacking";
        /** The file being read, by its name in the set. */
        readonly part?: string;
    };
    /** What `completed` and `total` count, when it is not records or rows: `"bytes"` for an asset. */
    readonly unit?: "bytes";
}
