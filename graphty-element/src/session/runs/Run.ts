/**
 * @file The run object: the addressable, watchable, cancelable handle a started computation
 * hands back.
 *
 * A run sits in front of the element's existing operation queue rather than beside it. The queue
 * still owns ordering, obsolescence, the abort controller and the progress events every other
 * operation emits; what a run adds is the half a caller cannot reach from an operation id -- an
 * identity, a label, the scope and caveats that qualify the numbers, a promise that resolves to
 * the result, and a `cancel()` a button can be wired to.
 *
 * Three behaviors here are contracts rather than implementation details, and each exists because
 * the alternative is a defect a consumer cannot work around:
 *
 * - **A run is a `PromiseLike`, not a `Promise` subclass, and the promise behind it always
 *   carries a rejection handler.** A run fired from a click handler and never awaited cannot
 *   reach the window as an unhandled rejection, while `await run` still throws.
 * - **Canceling rejects with a `DOMException` named `AbortError`.** Every consumer already knows
 *   how to test for that, and a timeout from `AbortSignal.timeout()` arrives as `TimeoutError`,
 *   so "somebody pressed Cancel" and "this took too long" stay distinguishable.
 * - **Stopping early is not failing.** A run that hits its time box RESOLVES with `partial` set
 *   and a reason in its caveats. A result somebody paid for is data, whatever stopped it.
 *
 * Nothing here reaches Babylon.js, Lit or the DOM beyond `AbortController`, `AbortSignal` and
 * `DOMException`, which Node has had since 18.
 */

import type { AlgorithmKey, FieldDescriptor, ResultShape, RunId } from "../../catalog/types";
import { GraphtyError } from "../../errors";
import { algorithmLog } from "../../logging/algorithmLog";
import type { JournalId } from "../journal";
import type { RunEntry } from "../project/state";
import { bindResultPath, type ResultSummary, type RunResult } from "../results/types";
import type { HeldCaptures } from "../sets/captures";
import type { CodedFact, CodedFactParam } from "../shared";
import { type StyleSuggestion, suggestStyles } from "../styles/derive";
import { combinedRule } from "../visibility/conditions";
import { caveat, type PartialCode } from "./caveatFacts";
import { keepGroupNumbers } from "./groupNumbers";
import {
    type Caveats,
    type EngineVersions,
    isTerminalRunStatus,
    type Progress,
    type ResolvedScope,
    type Run,
    type RunChange,
    type RunDistinction,
    type RunPhase,
    type RunRecord,
    type RunRepeat,
    type RunScopeFacts,
    type RunScopeRecord,
    type RunStatus,
    type RunStyle,
    type RunWindow,
    type StaleNote,
} from "./types";

/** No captures: a run never re-run, or whose entry holds none. */
const EMPTY_HELD: HeldCaptures = new Map();

// ---------------------------------------------------------------------------------------------
// What the queue gives a run, and what the run gives the queue
// ---------------------------------------------------------------------------------------------

/**
 * Where a run writes its progress so the element's existing operation events carry it.
 *
 * This is the shape `OperationQueueManager` already hands every operation. A run does not invent
 * a second progress channel: it writes to this one and publishes the richer {@link Progress} on
 * itself.
 */
export interface RunProgressSink {
    /**
     * Set how far along the operation is.
     * @param percent - The percentage, from 0 to 100.
     */
    setProgress(percent: number): void;
    /**
     * Set the sentence describing the current step.
     * @param message - The sentence.
     */
    setMessage(message: string): void;
    /**
     * Set the name of the current phase.
     * @param phase - The phase name.
     */
    setPhase(phase: string): void;
}

/** What the queue hands a run's body when its turn comes. */
export interface RunQueueContext {
    /** The signal the queue aborts when the operation is canceled or obsoleted. */
    readonly signal: AbortSignal;
    /** Where to write progress, so the queue's own events carry it. */
    readonly progress: RunProgressSink;
    /** The queue's operation id, which is not the run id. */
    readonly id: string;
}

/**
 * Write a finished run into project state: its entry in the `runs` slice and the layers it
 * paints, in the step of the command that ran it. Throws to refuse, before anything is written.
 * @param run - The run, finished and not yet settled: its record reads "succeeded".
 * @returns Settles once the step is recorded and drawn, which is when the run's promise resolves.
 */
type RunCommit = (run: ManagedRun) => Promise<void>;

/**
 * A run's work, as the queue takes it.
 * @param context - What the queue hands the operation.
 * @param commit - For a run that is project state, how it writes itself when it finishes.
 */
export type RunBody = (context: RunQueueContext, commit?: RunCommit) => Promise<void>;

/** A handle on work that has been handed to the queue. */
export interface RunTicket {
    /** Stop the work, whether it has started or is still waiting its turn. */
    cancel(): void;
}

// ---------------------------------------------------------------------------------------------
// What an algorithm's implementation sees
// ---------------------------------------------------------------------------------------------

/** One progress update, as the thing doing the work reports it. */
export interface RunProgressReport {
    /** What it is doing now, as a kebab-case code (see {@link Progress.phase}). Unchanged when absent. */
    readonly phase?: string;
    /**
     * The figures the phase is about (see {@link Progress.params}). Unchanged when absent; cleared
     * when the phase changes without them.
     */
    readonly params?: Readonly<Record<string, CodedFactParam>>;
    /** How many units are done. Unchanged when absent. */
    readonly completed?: number;
    /** How many units there are, or null when that is not knowable. Unchanged when absent. */
    readonly total?: number | null;
    /**
     * The algorithm's own text about the current step, passed through as written. Unchanged when
     * absent. graphty-element's own algorithms report `phase` and `params` and leave it unset.
     */
    readonly message?: string;
}

/**
 * What the thing doing the work is given.
 *
 * `signal` and `timeBox` are two different instructions and must not be folded together. An
 * aborted `signal` means stop and throw; an aborted `timeBox` means stop and RETURN what you
 * have, so the run can publish a partial result instead of a failure.
 */
export interface RunExecutionContext {
    /** The run this work belongs to. */
    readonly runId: RunId;
    /** Which algorithm to run. */
    readonly algorithm: AlgorithmKey;
    /** Its parameters, canonicalized. */
    readonly params: Readonly<Record<string, unknown>>;
    /** What it may look at, resolved against the graph as it stands now. */
    readonly scope: ResolvedScope;
    /** The seed a randomized or sampled method should use, or null. */
    readonly seed: number | null;
    /** Whether the caller refused approximation, or null when it did not say. */
    readonly exact: boolean | null;
    /** The sample size the caller asked for, or null. */
    readonly sample: number | null;
    /** The time box in milliseconds, or null when the run is not boxed. */
    readonly timeBoxMs: number | null;
    /** Aborted when the run is canceled. Throw from here; do not swallow it. */
    readonly signal: AbortSignal;
    /** Aborted when the time box expires. Stop and return what has been computed. */
    readonly timeBox: AbortSignal | null;
    /**
     * Report how far along the work is.
     * @param progress - What changed.
     */
    report(progress: RunProgressReport): void;
}

/**
 * What the thing doing the work hands back.
 *
 * The fields and caveats travel with the result rather than being restated by the run, because
 * only the implementation knows what it actually filled in and in what arithmetic.
 */
export interface RunOutcome<T = RunResult> {
    /** The result the run resolves to. */
    readonly result: T;
    /** What qualifies the numbers, merged over the defaults the run started with. */
    readonly caveats?: Partial<Caveats>;
    /** The fields this run actually published, which may be fewer than the algorithm declares. */
    readonly fields?: readonly FieldDescriptor[];
    /** The bounded form of the result, for the run's record. */
    readonly summary?: ResultSummary;
    /** Whether the work stopped before it finished. Taken from the time box when absent. */
    readonly partial?: boolean;
    /**
     * Why it stopped early, as a code and its values.
     * @since 3.18.0
     */
    readonly partialCause?: CodedFact<PartialCode>;
}

/** The thing that does the work. */
export type RunExecutor<T = RunResult> = (context: RunExecutionContext) => Promise<RunOutcome<T>>;

// ---------------------------------------------------------------------------------------------
// How a run is built
// ---------------------------------------------------------------------------------------------

/** Everything a run is, before it has done anything. */
export interface RunDefinition<T = RunResult> {
    /** The run id: author-assigned or derived, never counted. */
    readonly id: RunId;
    /** Which algorithm this run runs. */
    readonly algorithm: AlgorithmKey;
    /** Its parameters, canonicalized. */
    readonly params: Readonly<Record<string, unknown>>;
    /** The seed it uses, or null. */
    readonly seed: number | null;
    /** Whether approximation was refused, or null when the caller did not say. */
    readonly exact: boolean | null;
    /** The sample size asked for, or null. */
    readonly sample: number | null;
    /** How long it may take before it publishes what it has, or null when it is not boxed. */
    readonly timeBoxMs: number | null;
    /** What the element may paint on first completion; false for nothing. */
    readonly style: RunStyle;
    /** The shape of the result, which fixes its field names. */
    readonly shape: ResultShape;
    /** The fields the algorithm declares, until the run says which it actually filled. */
    readonly fields: readonly FieldDescriptor[];
    /** Which versions are about to produce the numbers. */
    readonly engine: EngineVersions;
    /** The caveats the run starts from, which the outcome refines. */
    readonly caveats: Caveats;
    /** The thing that does the work. */
    readonly execute: RunExecutor<T>;
    /** A caller's signal. Aborting it cancels the run. */
    readonly signal?: AbortSignal;
    /**
     * Called every time the run's progress changes.
     * @param progress - Where the run has got to.
     */
    readonly onProgress?: (progress: Progress) => void;
    /**
     * Whether canceling publishes what was computed instead of rejecting.
     *
     * False for one algorithm, which has nothing to publish once it is stopped. True for a batch,
     * whose completed members are results somebody paid for and which the element must not throw
     * away because a later member was stopped.
     */
    readonly publishOnCancel?: boolean;
}

/** What a run asks of whoever is holding it. */
export interface RunSurroundings {
    /**
     * What to call this run right now.
     *
     * A thunk rather than a string because the answer changes: a run is called by its algorithm's
     * plain name until a sibling run of the same algorithm exists, and then it gains the
     * parameter that tells them apart.
     * @returns The label.
     */
    label(): string;
    /**
     * The one option an unnamed run's algorithm names its result by, once it leaves its default.
     * Absent for work that is not an algorithm run, which has none.
     * @returns The option and its value, or null.
     */
    distinguishedBy?(): RunDistinction | null;
    /**
     * What tells this run apart from the other listed runs of its algorithm that share its name.
     * @returns The differing options, sorted, an empty list when only the scope differs, or null
     *   while no other run shares the name. Absent for work that is not an algorithm run.
     */
    siblingsDifferBy?(): readonly string[] | null;
    /**
     * Where this run sits among the runs still waiting.
     * @returns The position counting from 0, or null when it is not waiting.
     */
    queuePosition(): number | null;
    /**
     * Why this run's numbers no longer describe what is on screen.
     * @returns The note, or null when they still do.
     */
    stale(): StaleNote | null;
    /**
     * Resolve this run's scope against the graph as it stands now.
     * @returns The resolved scope.
     */
    resolveScope(): ResolvedScope;
    /**
     * What the run records about the set its scope names, read when the scope is resolved.
     * Optional: a run with nobody to ask records neither.
     * @returns The facts.
     */
    scopeFacts?(): RunScopeFacts;
    /**
     * Hand the run's work to the queue.
     * @param body - The work.
     * @returns A handle that can stop it.
     */
    enqueue(body: RunBody): RunTicket;
    /**
     * Say that the run reached one of the four moments a watcher is told about.
     *
     * Optional, because a run is usable with nobody watching it -- a test drives one directly --
     * and a run that had to be handed an observer in order to run would make the observer part of
     * the machinery rather than part of the session.
     * @param phase - Which moment.
     */
    notify?(phase: RunPhase): void;
    /**
     * The entry the `runs` slice holds for this run, for a run that is project state.
     *
     * Present, the run's result and record are read from the entry whenever no execution of it
     * is under way, so an undo or a redo that swaps the entry changes what the same handle
     * reports. Absent (a batch, a style edit), the handle reports its own last execution.
     * @returns The entry, or undefined when the slice holds none.
     */
    entry?(): RunEntry | undefined;
    /**
     * Mint the token that identifies one execution of this run (design/sets 5.2): a session nonce
     * plus a session-wide counter. Called once when the work starts. Optional for the same reason
     * as `notify`: a run driven directly by a test has no session to mint from.
     * @returns The token.
     */
    mintExecution?(): string;
    /**
     * Capture what live references hold of the result about to be replaced (design/sets 5.2).
     * Called when a finished run re-executes in place, before its result goes. Optional for the
     * same reason as `notify`.
     * @param prior - The captures the run keeps now.
     * @returns The captures the run keeps from now on.
     */
    captureHeld?(prior: HeldCaptures): HeldCaptures;
    /**
     * The result of another run of this algorithm over the same scope (other settings, or a run
     * removed and started again), whose group numbers a first execution keeps for the same groups.
     * Optional: absent, a first execution numbers its groups as its algorithm did.
     * @returns The result, or undefined when there is none.
     */
    numberedAfter?(): unknown;
    /**
     * The style layers reading this run now, which a re-execution draws its new result with as
     * they stand (the `layers.kept` caveat fact). Optional: absent, nothing is reported.
     * @returns The layer ids.
     */
    keptLayers?(): readonly string[];
}

// ---------------------------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------------------------

/** How far a run that has not started yet has got. */
const QUEUED_PROGRESS: Progress = Object.freeze({
    phase: "queued",
    determinate: false,
    completed: 0,
    total: null,
    fraction: null,
    etaMs: null,
});

/** How many percent a fraction of 1 is, for the queue's own progress channel. */
const PERCENT = 100;

/** A promise with its settlement handles kept to one side. */
interface Deferred<T> {
    /** The promise itself. */
    readonly promise: Promise<T>;
    /**
     * Settle it with a value.
     * @param value - The value.
     */
    resolve(value: T): void;
    /**
     * Settle it with a failure.
     * @param reason - Why.
     */
    reject(reason: unknown): void;
}

/**
 * Build a deferred whose promise can never become an unhandled rejection.
 *
 * The no-op handler attached here is what makes a fire-and-forget run safe: the promise is
 * already "handled" the moment it exists, so a failure nobody awaited stays inside the run
 * object, while a caller that does await still sees the rejection.
 * @returns The deferred.
 */
function createDeferred<T>(): Deferred<T> {
    let resolve: (value: T) => void = () => undefined;
    let reject: (reason: unknown) => void = () => undefined;
    const promise = new Promise<T>((settle, fail) => {
        resolve = settle;
        reject = fail;
    });

    void promise.catch(() => undefined);

    return { promise, resolve, reject };
}

/**
 * A run's fields with their paths naming this run. A catalog descriptor is written before any
 * run exists, so its paths say `results.$.value`; a consumer reading `run.fields` gets
 * `results.<runId>.value`, the path a layer or `session.results.path(run)` uses.
 * @param fields - The fields as the descriptor or the executor declared them.
 * @param runId - The run they belong to.
 * @returns The fields, each path bound.
 */
function boundFields(fields: readonly FieldDescriptor[], runId: RunId): readonly FieldDescriptor[] {
    return fields.map((field) => ({ ...field, path: bindResultPath(field.path, runId) }));
}

/**
 * The monotonic clock, for durations that a wall-clock change cannot corrupt.
 * @returns Milliseconds since an arbitrary origin.
 */
function nowMs(): number {
    return performance.now();
}

/**
 * Tell whether a thrown value is an abort rather than a failure.
 * @param error - The thrown value.
 * @returns True when it is an `AbortError` or a `TimeoutError`.
 */
export function isAbortLike(error: unknown): error is Error {
    return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

/**
 * Abort one controller when a signal aborts, carrying the reason across.
 * @param source - The signal to watch.
 * @param target - The controller to abort.
 * @returns A function that removes the listener, so a long-lived source does not keep the target.
 */
function forwardAbort(source: AbortSignal, target: AbortController): () => void {
    if (source.aborted) {
        target.abort(source.reason);

        return () => undefined;
    }

    const onAbort = (): void => {
        target.abort(source.reason);
    };
    source.addEventListener("abort", onAbort, { once: true });

    return () => {
        source.removeEventListener("abort", onAbort);
    };
}

/**
 * The `DOMException` a cancellation rejects with.
 * @param signal - The signal that carried the reason, when there was one.
 * @param fallback - The message to use when the reason is not an exception of its own.
 * @returns The exception.
 */
function abortError(signal: AbortSignal | null, fallback: string): Error {
    const reason: unknown = signal?.reason;

    if (reason instanceof DOMException) {
        return reason;
    }

    return new DOMException(typeof reason === "string" && reason !== "" ? reason : fallback, "AbortError");
}

// ---------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------

/**
 * A started computation.
 *
 * Built by the runs API rather than by a consumer: everything it needs to answer -- its label,
 * its place in the queue, whether it has gone stale -- is a fact about the session it belongs to,
 * and is supplied as {@link RunSurroundings}.
 */
export class ManagedRun<T = RunResult> implements Run<T> {
    readonly id: RunId;

    readonly algorithm: AlgorithmKey;

    readonly shape: ResultShape;

    readonly engine: EngineVersions;

    /**
     * Whether the element may apply the derived encoding layer when this run first completes.
     *
     * Read by the auto-apply policy, which is not this module's to enforce. Set again only when
     * a removed run is started anew under its id ({@link ManagedRun.restyle}).
     */
    style: RunStyle;

    /** The journal entry this run's latest command wrote; set by the session as the entry lands. */
    journalId: JournalId | null = null;

    /** What the run is. Replaced only by {@link ManagedRun.retune}, which changes the parameters and seed. */
    private definition: RunDefinition<T>;

    private readonly surroundings: RunSurroundings;

    private scopeValue: ResolvedScope;
    private scopeFactsValue: RunScopeFacts | undefined;

    private statusValue: RunStatus = "queued";

    private progressValue: Progress = QUEUED_PROGRESS;

    private caveatsValue: Caveats;

    private fieldsValue: readonly FieldDescriptor[];

    private resultValue: T | undefined = undefined;

    /** The token of the execution now running, minted when its work started. */
    private executionValue: string | null = null;

    /** The token of the execution that produced {@link resultValue}, written with it. */
    private resultExecutionValue: string | undefined = undefined;

    /** What held references keep of earlier executions: run state, written only by a re-run. */
    private heldValue: HeldCaptures = new Map();

    private summaryValue: ResultSummary | undefined = undefined;

    private errorValue: GraphtyError | undefined = undefined;

    private startedAtValue: string | null = null;

    private startedAtMs = 0;

    private durationValue: number | null = null;

    private partialValue = false;

    private deferred: Deferred<T> = createDeferred<T>();

    private ticket: RunTicket | null = null;

    private executionController: AbortController | null = null;

    private timeBoxTimer: ReturnType<typeof setTimeout> | null = null;

    private detachSignal: (() => void) | null = null;

    private queueSink: RunProgressSink | null = null;

    private settledFlag = false;

    /** Whether the latest execution wrote the run into project state. */
    private committed = false;

    /** How many executions this handle has started. */
    private generationValue = 0;

    /** Why the session started the latest execution by itself, when it did; see `RunChange.trigger`. */
    private triggerValue: RunChange["trigger"] = undefined;

    /** Why a cancel is being honored, when the run publishes what it has instead of rejecting. */
    private cancelReason: string | null = null;
    /** The reason the caller gave `cancel()`, when it gave one. */
    private cancelGiven: string | undefined;

    /**
     * Build a run that has not been handed to the queue yet.
     * @param definition - What the run is.
     * @param surroundings - What the run asks of the session holding it.
     */
    constructor(definition: RunDefinition<T>, surroundings: RunSurroundings) {
        this.definition = definition;
        this.surroundings = surroundings;
        this.id = definition.id;
        this.algorithm = definition.algorithm;
        this.shape = definition.shape;
        this.engine = definition.engine;
        this.style = definition.style;
        this.caveatsValue = definition.caveats;
        this.fieldsValue = boundFields(definition.fields, definition.id);
        this.scopeValue = surroundings.resolveScope();
        this.scopeFactsValue = surroundings.scopeFacts?.();
    }

    // -- the facts ----------------------------------------------------------------------------

    /**
     * The parameters the current execution uses, canonicalized.
     * @returns The parameters.
     */
    get params(): Readonly<Record<string, unknown>> {
        // An undo or a redo can put back another execution's entry: its record says what made it.
        return this.heldRecord()?.params ?? this.definition.params;
    }

    /**
     * The seed the current execution uses, or null.
     * @returns The seed.
     */
    get seed(): number | null {
        const held = this.heldRecord();
        return held === undefined ? this.definition.seed : held.seed;
    }

    /**
     * The data digest the run recorded when it resolved its scope, or undefined when none was.
     * @returns The digest.
     */
    get dataDigest(): string | undefined {
        return (this.heldRecord()?.scope ?? this.scopeFactsValue)?.dataDigest;
    }

    /**
     * The time window the run recorded when it resolved a scope over the visible graph: null for
     * none, undefined for another scope.
     * @returns The window.
     */
    get scopeWindow(): RunWindow | null | undefined {
        return (this.heldRecord()?.scope ?? this.scopeFactsValue)?.window;
    }

    /**
     * The name the layers this run paints are given by default, unless the caller names them.
     * Internal: no public type carries it, and an application words a run itself.
     * @returns The name.
     */
    get label(): string {
        return this.surroundings.label();
    }

    /**
     * The one option this run's name was suggested by, once it left its default.
     * @returns The option and its value, or null.
     */
    get distinguishedBy(): RunDistinction | null {
        return this.surroundings.distinguishedBy?.() ?? null;
    }

    /**
     * What tells this run apart from listed runs of its algorithm sharing its name.
     * @returns The differing options, an empty list for the scope alone, or null for no such run.
     */
    get siblingsDifferBy(): readonly string[] | null {
        return this.surroundings.siblingsDifferBy?.() ?? null;
    }

    /**
     * What this run may look at, as it stood when the work started.
     * @returns The resolved scope.
     */
    get scope(): ResolvedScope {
        return this.scopeValue;
    }

    /**
     * Where the run has got to.
     * @returns The status.
     */
    get status(): RunStatus {
        if (this.surroundings.entry === undefined || this.live || !this.committed) {
            return this.statusValue;
        }

        return this.surroundings.entry()?.record.status ?? "removed";
    }

    /**
     * How many executions this run has started: its own first, and one per re-run.
     * @returns The count.
     */
    get generation(): number {
        return this.generationValue;
    }

    /**
     * Why the session started the latest execution by itself, or undefined for one a caller asked
     * for: what `run:changed` carries as `trigger`.
     * @returns The trigger.
     */
    get trigger(): RunChange["trigger"] {
        return this.triggerValue;
    }

    /**
     * Whether an execution is waiting or working.
     * @returns True while queued or running.
     */
    private get live(): boolean {
        return this.statusValue === "queued" || this.statusValue === "running";
    }

    /**
     * The record the `runs` slice holds for this run, when that is what the handle reports: the
     * run is project state, nothing is executing, and the latest execution was recorded.
     * @returns The held record, or undefined.
     */
    private heldRecord(): RunRecord | undefined {
        return this.surroundings.entry === undefined || this.live || !this.committed
            ? undefined
            : this.surroundings.entry()?.record;
    }

    /**
     * How far along the run is.
     * @returns The progress.
     */
    get progress(): Progress {
        return this.progressValue;
    }

    /**
     * Whether the total is knowable, so a consumer can choose a bar over a spinner.
     * @returns True when the progress is determinate.
     */
    get determinate(): boolean {
        return this.progressValue.determinate;
    }

    /**
     * Whether the run can still be stopped. Not the same question as whether it has been.
     * @returns True while the run has not settled.
     */
    get cancelable(): boolean {
        return !this.settledFlag && !isTerminalRunStatus(this.statusValue);
    }

    /**
     * Where this run sits among the runs still waiting.
     * @returns The position counting from 0, or null when it is not waiting.
     */
    get queuePosition(): number | null {
        return this.statusValue === "queued" ? this.surroundings.queuePosition() : null;
    }

    /**
     * When the work started.
     * @returns An ISO 8601 timestamp, or null while the run is still queued.
     */
    get startedAt(): string | null {
        const held = this.heldRecord();

        return held === undefined ? this.startedAtValue : held.startedAt;
    }

    /**
     * How long the work took.
     * @returns Milliseconds, or null until the run finishes.
     */
    get durationMs(): number | null {
        const held = this.heldRecord();

        return held === undefined ? this.durationValue : held.durationMs;
    }

    /**
     * Whether the run stopped early and published what it had. Not a failure.
     * @returns True when the result is partial.
     */
    get partial(): boolean {
        return this.heldRecord()?.partial ?? this.partialValue;
    }

    /**
     * Why the run's numbers no longer describe what is on screen.
     *
     * Derived by comparing the scope digest the run recorded against what the same specification
     * resolves to now, so nothing has to be tracked for this answer to be available.
     * @returns The note, or null when the numbers still describe the graph.
     */
    get stale(): StaleNote | null {
        return this.status === "succeeded" ? this.surroundings.stale() : null;
    }

    /**
     * The fields this run publishes: what the algorithm declares until the run says otherwise.
     * @returns The field descriptors.
     */
    get fields(): readonly FieldDescriptor[] {
        return this.heldRecord()?.fields ?? this.fieldsValue;
    }

    /**
     * What qualifies the run's numbers.
     * @returns The caveats.
     */
    get caveats(): Caveats {
        return this.savedCaveats;
    }

    /**
     * The caveats as the `runs` slice saves them.
     * @returns The caveats.
     */
    private get savedCaveats(): Caveats {
        return this.heldRecord()?.caveats ?? this.caveatsValue;
    }

    /**
     * The result, once there is one.
     * @returns The result, or undefined until the run succeeds.
     */
    get result(): T | undefined {
        // A run that is project state reads its result from the slice, so the same handle reports
        // the previous result during a re-run and after undoing one, and none once removed.
        return this.surroundings.entry === undefined
            ? this.resultValue
            : (this.surroundings.entry()?.result as T | undefined);
    }

    /**
     * {@link ManagedRun.result}, or undefined once the run is removed: what `status` and `result`
     * read together, with the slice's entry looked up once. Internal: a style walk reads a run's
     * result once per element, and the two getters looked the entry up twice each time (issue
     * #11868).
     * @returns The result, or undefined when there is none or the run is removed.
     */
    resultUnlessRemoved(): T | undefined {
        if (this.surroundings.entry === undefined) {
            return this.statusValue === "removed" ? undefined : this.resultValue;
        }

        const entry = this.surroundings.entry();
        const status = this.live || !this.committed ? this.statusValue : (entry?.record.status ?? "removed");

        return status === "removed" ? undefined : (entry?.result as T | undefined);
    }

    /**
     * The result the latest execution produced, before it is recorded: what a commit writes.
     * @returns The result, or undefined when the execution produced none.
     */
    get computed(): T | undefined {
        return this.resultValue;
    }

    /**
     * The execution token of the current result: undefined until a result exists, and for a run
     * whose surroundings mint none. Internal: not on the published `Run` interface.
     * @returns The token.
     */
    get resultExecution(): string | undefined {
        return this.surroundings.entry === undefined ? this.resultExecutionValue : this.surroundings.entry()?.execution;
    }

    /**
     * The token of the execution that produced {@link ManagedRun.computed}, before it is recorded:
     * what a commit writes with it.
     * @returns The token.
     */
    get computedExecution(): string | undefined {
        return this.resultExecutionValue;
    }

    /**
     * The members of earlier executions' items that live references hold, by execution and item
     * key. Internal: not on the published `Run` interface.
     * @returns The captures.
     */
    get held(): HeldCaptures {
        // A run that is project state keeps them in its entry, so undoing a re-run puts back the
        // captures its layers painted from.
        return this.surroundings.entry === undefined ? this.heldValue : (this.surroundings.entry()?.held ?? EMPTY_HELD);
    }

    /**
     * The captures the latest execution holds, before it is recorded: what a commit writes.
     * @returns The captures.
     */
    get computedHeld(): HeldCaptures {
        return this.heldValue;
    }

    /**
     * Why the run failed.
     * @returns The error, or undefined when it did not.
     */
    get error(): GraphtyError | undefined {
        return this.errorValue;
    }

    /**
     * The frozen, structured-cloneable snapshot of everything above.
     * @returns The record.
     */
    get record(): RunRecord {
        return this.savedRecord;
    }

    /**
     * The record as the `runs` slice holds and saves it.
     * @returns The record.
     */
    get savedRecord(): RunRecord {
        const held = this.heldRecord();
        const scope: RunScopeRecord =
            held?.scope ??
            Object.freeze({
                spec: this.scopeValue.spec,
                nodes: this.scopeValue.nodeCount,
                edges: this.scopeValue.edgeCount,
                digest: this.scopeValue.digest,
                ...this.scopeFactsValue,
            });
        const summary = held === undefined ? this.summaryValue : held.summary;

        const record: RunRecord = {
            id: this.id,
            distinguishedBy: this.distinguishedBy,
            siblingsDifferBy: this.siblingsDifferBy,
            name: this.surroundings.entry?.()?.name ?? null,
            algorithm: this.algorithm,
            params: this.params,
            seed: this.seed,
            scope,
            status: this.status,
            startedAt: this.startedAt,
            durationMs: this.durationMs,
            partial: this.partial,
            stale: this.stale,
            // The hardware is known only once the work has run; until then, and for work that
            // never reaches an accelerator, it is the CPU.
            engine: { ...this.engine, accelerator: this.savedCaveats.accelerator ?? "cpu" },
            fields: this.fields,
            shape: this.shape,
            caveats: this.savedCaveats,
            ...(summary === undefined ? {} : { summary }),
            repeat: this.repeatOf(scope.spec),
        };

        return Object.freeze(record);
    }

    /**
     * What `runs.start()` takes to compute this run again identically: the seed is the one the
     * work reported using (drawn when none was given), else the one it was given.
     * @param scope - The scope as it was asked for.
     * @returns The repeat.
     */
    private repeatOf(scope: RunScopeRecord["spec"]): RunRepeat {
        const seed = this.savedCaveats.seed ?? this.seed;
        const { exact, sample } = this.definition;
        return Object.freeze({
            algorithm: this.algorithm,
            params: this.params,
            options: Object.freeze({
                scope,
                ...(seed === null || seed === undefined ? {} : { seed }),
                ...(exact === null ? {} : { exact }),
                ...(sample === null ? {} : { sample }),
            }),
        });
    }

    // -- the promise --------------------------------------------------------------------------

    /**
     * Await the run's result.
     *
     * Declared rather than inherited: a run is a `PromiseLike`, not a `Promise` subclass, so that
     * a run nobody awaited cannot reach the window as an unhandled rejection.
     * @param onfulfilled - Called with the result.
     * @param onrejected - Called with the failure.
     * @returns A promise for whatever the handlers return.
     */
    then<TResult1 = T, TResult2 = never>(
        onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): PromiseLike<TResult1 | TResult2> {
        return this.deferred.promise.then(onfulfilled, onrejected);
    }

    // -- the verbs ----------------------------------------------------------------------------

    /**
     * Hand the run's work to the queue. Calling this twice does nothing.
     * @param trigger - Why the session started this execution by itself, published as
     *     `RunChange.trigger`; absent for a caller's start.
     */
    start(trigger?: RunChange["trigger"]): void {
        if (this.ticket !== null || this.settledFlag) {
            return;
        }

        // Before "queued" is announced below: every phase of this execution carries it.
        this.triggerValue = trigger;

        const { signal } = this.definition;

        if (signal?.aborted) {
            this.finishAsCanceled(abortError(signal, `Run "${this.id}" was aborted before it started.`));

            return;
        }

        this.attachCallerSignal();
        this.generationValue++;
        // Announced BEFORE the work is handed over, because work handed to the "now" policy or to
        // a batch begins synchronously inside `enqueue` -- so a watcher told afterwards would see
        // the run start, report and finish before it heard that it was queued.
        this.surroundings.notify?.("queued");
        this.ticket = this.surroundings.enqueue(async (context, commit) => {
            await this.body(context, commit);
        });
    }

    /**
     * Stop the run.
     *
     * The promise rejects with a `DOMException` named `AbortError`, except for work declared with
     * `publishOnCancel` -- a batch -- where the promise instead resolves with whatever had been
     * computed. Calling this on a finished run does nothing.
     * @param reason - Why, for the message and for the journal.
     */
    cancel(reason?: string): void {
        if (!this.cancelable) {
            return;
        }

        const message = reason ?? `Run "${this.id}" was canceled.`;
        const error = new DOMException(message, "AbortError");

        if (this.definition.publishOnCancel === true && this.statusValue === "running") {
            // The work publishes what it has; `succeed` reads this and records the cancel.
            this.cancelReason = message;
            this.cancelGiven = reason;
            this.executionController?.abort(error);

            return;
        }

        this.statusValue = "canceled";
        this.durationValue = this.startedAtMs === 0 ? null : Math.round(nowMs() - this.startedAtMs);
        this.settle(() => {
            this.deferred.reject(error);
        });
        this.stopWork(error);
    }

    /**
     * Run it again, in place.
     *
     * The run keeps its id, so every style layer, legend and saved reference bound to it survives.
     * A run that has not finished is left alone rather than restarted.
     * @param trigger - Internal: why the session re-ran it by itself, published as
     *     `RunChange.trigger`; absent for a caller's re-run.
     * @returns This run, restarted.
     */
    rerun(trigger?: RunChange["trigger"]): Run<T> {
        if (!isTerminalRunStatus(this.status)) {
            return this;
        }

        // After an undo or a redo the entry may hold another execution's parameters: the run goes
        // on from what it reports.
        const held = this.heldRecord();
        if (held !== undefined) {
            this.definition = { ...this.definition, params: held.params, seed: held.seed };
        }

        return this.restart(trigger);
    }

    /**
     * Execute again with the definition as it stands.
     * @param trigger - Why the session re-ran it by itself, when it did.
     * @returns This run, restarted.
     */
    private restart(trigger?: RunChange["trigger"]): Run<T> {
        // Before the result goes: what held references keep of it is captured now.
        this.heldValue = this.surroundings.captureHeld?.(this.held) ?? this.heldValue;
        this.beginExecution();
        this.start(trigger);

        return this;
    }

    /**
     * Keep the run's promise from settling until other work done on its behalf has: a step that
     * applies the layers of a run that did not need computing again. The promise settles as it
     * would have, whatever that work does.
     * @param work - The work.
     */
    settleAfter(work: PromiseLike<unknown>): void {
        const previous = this.deferred;
        const next = createDeferred<T>();
        this.deferred = next;
        previous.promise.then(
            (value) => {
                const done = (): void => {
                    next.resolve(value);
                };
                work.then(done, done);
            },
            (error: unknown) => {
                next.reject(error);
            },
        );
    }

    /**
     * Take the styling choice of a new start of this run after it was removed: a removed run has
     * no first completion behind it, so what it paints when it next completes is what the new
     * start asked for, never what the start before the removal did.
     * @param style - The new start's `style`.
     * @internal
     */
    restyle(style: RunStyle): void {
        this.style = style;
    }

    /**
     * Run the same result again with other parameters or another seed, keeping its id, so every
     * style layer and reference bound to the result repaints from the new values. Work still
     * queued or running is canceled first: only the latest parameters' answer matters.
     * @param params - The new parameters, canonicalized.
     * @param seed - The new seed, or null.
     * @param caveats - The caveats the new execution starts from.
     * @param trigger - Why the session restarted it by itself, when it did.
     * @returns This run, restarted.
     * @internal
     */
    retune(
        params: Readonly<Record<string, unknown>>,
        seed: number | null,
        caveats: Caveats,
        trigger?: RunChange["trigger"],
    ): Run<T> {
        if (!isTerminalRunStatus(this.statusValue)) {
            this.cancel(`Run "${this.id}" was restarted with other parameters.`);
        }

        this.definition = { ...this.definition, params, seed, caveats };

        return isTerminalRunStatus(this.status) ? this.restart(trigger) : this;
    }

    /**
     * What this run suggests be drawn from it.
     *
     * Derived from the shape and the fields, so there is nothing per algorithm to get wrong and
     * nothing for a run to declare beyond what it already declares. The element applies these
     * itself on a first completion; a consumer reads them to show what would be painted, to paint
     * it at another moment, or to change the taste before it lands.
     * @returns The suggestions, empty when the result is read rather than painted.
     */
    suggestEncodings(): readonly StyleSuggestion[] {
        return suggestStyles(this, this.style);
    }

    // -- execution ----------------------------------------------------------------------------

    /**
     * The work, as the queue runs it.
     * @param context - What the queue hands the operation.
     * @param commit - For a run that is project state, how it writes itself once it finishes.
     */
    private async body(context: RunQueueContext, commit?: RunCommit): Promise<void> {
        if (this.settledFlag) {
            return;
        }

        const generation = this.generationValue;
        this.queueSink = context.progress;
        this.statusValue = "running";
        this.startedAtValue = new Date().toISOString();
        this.startedAtMs = nowMs();
        this.executionValue = this.surroundings.mintExecution?.() ?? null;
        try {
            // Resolved again as the work starts: the scope may have emptied, or its set been
            // removed, while the run waited in the queue.
            this.scopeValue = this.surroundings.resolveScope();
            this.scopeFactsValue = this.surroundings.scopeFacts?.();
        } catch (error) {
            this.fail(error);

            return;
        }

        const execution = new AbortController();
        this.executionController = execution;
        const detachQueue = forwardAbort(context.signal, execution);
        const { signal } = this.definition;
        const detachCaller = signal === undefined ? undefined : forwardAbort(signal, execution);

        const timeBox = this.startTimeBox();
        algorithmLog.info("run started", { algorithm: this.algorithm, id: this.id });
        this.surroundings.notify?.("start");
        this.report({ phase: "running", completed: 0 });

        try {
            const outcome = await this.definition.execute({
                runId: this.id,
                algorithm: this.algorithm,
                params: this.params,
                scope: this.scopeValue,
                seed: this.seed,
                exact: this.definition.exact,
                sample: this.definition.sample,
                timeBoxMs: this.definition.timeBoxMs,
                signal: execution.signal,
                timeBox,
                report: (progress) => {
                    this.report(progress);
                },
            });

            // A late value: the run was canceled, or re-run, while the work went on. Dropped,
            // so nothing it computed is written anywhere.
            if (this.settledFlag || generation !== this.generationValue) {
                return;
            }

            if (commit === undefined) {
                this.succeed(outcome, timeBox);

                return;
            }

            this.finishWork(outcome, timeBox);
            const recorded = commit(this as ManagedRun);
            this.committed = true;
            await recorded;
            this.settle(() => {
                this.deferred.resolve(outcome.result);
            });
        } catch (error) {
            if (generation === this.generationValue) {
                this.fail(error);
            }
        } finally {
            detachQueue();
            detachCaller?.();

            if (generation === this.generationValue) {
                this.clearTimeBox();
            }
        }
    }

    /**
     * Start the time box, if there is one.
     *
     * The box does NOT abort the execution signal: an expired box means "stop and publish what you
     * have", and aborting the work's own signal would turn a partial result into a failure.
     * @returns The box's signal, or null when the run is not boxed.
     */
    private startTimeBox(): AbortSignal | null {
        const { timeBoxMs } = this.definition;

        if (timeBoxMs === null) {
            return null;
        }

        const controller = new AbortController();
        this.timeBoxTimer = setTimeout(() => {
            controller.abort(
                new DOMException(`Run "${this.id}" reached its ${timeBoxMs} ms time box.`, "TimeoutError"),
            );
        }, timeBoxMs);

        return controller.signal;
    }

    /** Stop the time box's timer, whether or not it fired. */
    private clearTimeBox(): void {
        if (this.timeBoxTimer !== null) {
            clearTimeout(this.timeBoxTimer);
            this.timeBoxTimer = null;
        }
    }

    /**
     * Record a finished piece of work and settle the promise with its result.
     * @param outcome - What the work produced.
     * @param timeBox - The time box's signal, so an expired box becomes a partial result.
     */
    private succeed(outcome: RunOutcome<T>, timeBox: AbortSignal | null): void {
        if (this.settledFlag) {
            return;
        }

        this.finishWork(outcome, timeBox);
        this.settle(() => {
            this.deferred.resolve(outcome.result);
        });
    }

    /**
     * Take in what the work produced: the result, its caveats and fields, and the final status.
     * The promise is left for whoever settles it.
     * @param outcome - What the work produced.
     * @param timeBox - The time box's signal, so an expired box becomes a partial result.
     */
    private finishWork(outcome: RunOutcome<T>, timeBox: AbortSignal | null): void {
        const canceled = this.cancelReason !== null;
        const timedOut = timeBox?.aborted === true;
        // A result whose caveats say why it stopped early is partial whatever stopped it -- an
        // iteration cap as much as a time box -- so `partial` and the caveats never disagree.
        const statesReason = outcome.partialCause !== undefined || outcome.caveats?.partialCause !== undefined;
        const partial = (outcome.partial ?? (timedOut || canceled)) || statesReason;

        // What readers hold now, which a re-run's group numbers follow.
        const before = this.result ?? this.surroundings.numberedAfter?.();
        this.resultExecutionValue = this.executionValue ?? undefined;
        this.summaryValue = outcome.summary;
        // What the run published, with the facts the catalog declares of each field (that a
        // group's values are unstable names) kept.
        const declared = new Map(this.fieldsValue.map((field) => [field.name, field]));
        this.fieldsValue = outcome.fields
            ? boundFields(
                  outcome.fields.map((field) => ({ ...declared.get(field.name), ...field })),
                  this.id,
              )
            : this.fieldsValue;
        const unstable = new Set(
            [...declared.values(), ...this.fieldsValue]
                .filter((field) => field.kind === "node" && field.unstable === true)
                .map((field) => field.name),
        );
        const kept = keepGroupNumbers(before, outcome.result, unstable, this.mergeCaveats(outcome, partial, timedOut));
        // A re-execution paints nothing new: the layers already reading the run draw the new
        // result as they stand, with whatever was changed on them since, and the caveats say so.
        const layers = this.result === undefined ? [] : (this.surroundings.keptLayers?.() ?? []);
        this.resultValue = kept.result;
        this.caveatsValue =
            layers.length === 0
                ? kept.caveats
                : Object.freeze({
                      ...kept.caveats,
                      facts: Object.freeze([
                          ...(kept.caveats.facts ?? []),
                          caveat("layers.kept", { layers: [...layers] }),
                      ]),
                  });
        this.partialValue = partial;
        this.durationValue = Math.round(nowMs() - this.startedAtMs);
        this.statusValue = canceled ? "canceled" : "succeeded";
        const { total } = this.progressValue;
        this.report({ phase: canceled ? "canceled" : "done", completed: total ?? this.progressValue.completed, total });
    }

    /**
     * Record a piece of work that threw.
     * @param error - What it threw.
     */
    private fail(error: unknown): void {
        if (this.settledFlag) {
            return;
        }

        if (isAbortLike(error)) {
            this.finishAsCanceled(error);

            return;
        }

        const wrapped = GraphtyError.wrap(error, {
            code: "E_INTERNAL",
            source: "run",
            target: { kind: "run", id: this.id },
            details: { algorithm: this.algorithm, runId: this.id },
        });

        this.errorValue = wrapped;
        this.statusValue = "failed";
        this.durationValue = this.startedAtMs === 0 ? null : Math.round(nowMs() - this.startedAtMs);
        this.report({ phase: "failed" });
        this.settle(() => {
            this.deferred.reject(wrapped);
        });
    }

    /**
     * Settle the run as canceled, rejecting with the exception a consumer tests for.
     * @param error - The abort or timeout exception.
     */
    private finishAsCanceled(error: Error): void {
        if (this.settledFlag) {
            return;
        }

        this.statusValue = "canceled";
        this.durationValue = this.startedAtMs === 0 ? null : Math.round(nowMs() - this.startedAtMs);
        this.settle(() => {
            this.deferred.reject(error);
        });
    }

    /**
     * Fold what the work reported into the caveats the run started with.
     * @param outcome - What the work produced.
     * @param partial - Whether the run stopped early.
     * @param timedOut - Whether the time box is what stopped it.
     * @returns The caveats, frozen.
     */
    private mergeCaveats(outcome: RunOutcome<T>, partial: boolean, timedOut: boolean): Caveats {
        const reported = outcome.caveats ?? {};
        // The window the scope resolved in travels with the numbers, so a reader can say which
        // stretch of time a result describes.
        const window = this.scopeFactsValue?.window;
        // A run over the visible graph says whether a filter or a time window narrowed it.
        const visible = this.scopeFactsValue?.live?.visible;
        const merged: Caveats = {
            ...this.definition.caveats,
            ...(window === undefined || window === null ? {} : { window }),
            ...(visible === undefined
                ? {}
                : {
                      filterScope: combinedRule(visible.filter, visible.conditions) !== null,
                      windowScope: visible.window !== null,
                  }),
            ...reported,
        };

        if (!partial) {
            return Object.freeze(merged);
        }

        // The first of the outcome, what it reported and what the run started with that says why.
        const cause =
            outcome.partialCause ?? reported.partialCause ?? merged.partialCause ?? this.defaultPartialCause(timedOut);
        return Object.freeze({ ...merged, partialCause: cause });
    }

    /**
     * Why a run stopped early that did not say why itself.
     * @param timedOut - Whether the time box is what stopped it.
     * @returns The cause.
     */
    private defaultPartialCause(timedOut: boolean): CodedFact<PartialCode> {
        if (timedOut) {
            return { code: "partial.time-box", params: { ms: this.definition.timeBoxMs ?? 0 } };
        }

        if (this.cancelReason !== null) {
            return { code: "partial.canceled", params: { reason: this.cancelGiven ?? null, runId: this.id } };
        }

        return { code: "partial.stopped", params: {} };
    }

    // -- progress -----------------------------------------------------------------------------

    /**
     * Fold one update into the run's progress and publish it everywhere it is watched.
     * @param update - What changed.
     */
    private report(update: RunProgressReport): void {
        const previous = this.progressValue;
        const phase = update.phase ?? previous.phase;
        // A new phase starts with no figures unless it brings its own; the same phase keeps them.
        const params = update.params ?? (phase === previous.phase ? previous.params : undefined);
        const completed = update.completed ?? previous.completed;
        const total = update.total === undefined ? previous.total : update.total;
        const determinate = total !== null;
        const fraction = total === null ? null : fractionOf(completed, total);
        const message = update.message ?? previous.message;
        const next: Progress = Object.freeze({
            phase,
            determinate,
            completed,
            total,
            fraction,
            etaMs: this.estimateEta(fraction),
            ...(params === undefined ? {} : { params }),
            ...(message === undefined ? {} : { message }),
        });

        this.progressValue = next;
        this.pushToQueue(next);
        this.definition.onProgress?.(next);

        if (!this.settledFlag) {
            this.surroundings.notify?.("progress");
        }
    }

    /**
     * Write a progress update to the queue's own channel, so the element's operation events carry
     * it without a run inventing a second one.
     * @param progress - Where the run has got to.
     */
    private pushToQueue(progress: Progress): void {
        const sink = this.queueSink;

        if (sink === null) {
            return;
        }

        sink.setPhase(progress.phase);

        if (progress.message !== undefined) {
            sink.setMessage(progress.message);
        }

        if (progress.fraction !== null) {
            sink.setProgress(Math.round(progress.fraction * PERCENT));
        }
    }

    /**
     * How much longer the run has, projected from how long it has taken so far.
     * @param fraction - How far along it is, or null when that is unknown.
     * @returns Milliseconds, or null when nothing can honestly be projected.
     */
    private estimateEta(fraction: number | null): number | null {
        if (fraction === null || fraction <= 0 || fraction >= 1 || this.startedAtMs === 0) {
            return null;
        }

        const elapsed = nowMs() - this.startedAtMs;

        return Math.max(0, Math.round(elapsed / fraction - elapsed));
    }

    // -- lifecycle ----------------------------------------------------------------------------

    /** Watch the caller's signal, so aborting it cancels the run. */
    private attachCallerSignal(): void {
        const { signal } = this.definition;

        if (signal === undefined || this.detachSignal !== null) {
            return;
        }

        const listener = (): void => {
            this.cancelFromSignal(signal);
        };

        signal.addEventListener("abort", listener, { once: true });
        this.detachSignal = () => {
            signal.removeEventListener("abort", listener);
        };
    }

    /**
     * Cancel the run because the caller's signal aborted.
     *
     * The signal's own reason is carried through untouched where it is an exception, which is what
     * keeps `AbortSignal.timeout()` arriving as a `TimeoutError` rather than being flattened into
     * "somebody pressed Cancel".
     * @param signal - The signal that aborted.
     */
    private cancelFromSignal(signal: AbortSignal): void {
        if (!this.cancelable) {
            return;
        }

        const error = abortError(signal, `Run "${this.id}" was aborted.`);
        this.statusValue = "canceled";
        this.durationValue = this.startedAtMs === 0 ? null : Math.round(nowMs() - this.startedAtMs);
        this.settle(() => {
            this.deferred.reject(error);
        });
        this.stopWork(error);
    }

    /**
     * Tell the queue and the work itself to stop.
     * @param error - The reason, carried into the abort.
     */
    private stopWork(error: Error): void {
        this.ticket?.cancel();
        this.executionController?.abort(error);
    }

    /**
     * Mark the run settled and run the one action that settles its promise.
     * @param action - Resolve or reject.
     */
    private settle(action: () => void): void {
        algorithmLog.info(`run ${this.statusValue}`, {
            algorithm: this.algorithm,
            id: this.id,
            ms: this.durationValue,
            partial: this.partialValue,
            ...(this.errorValue === undefined ? {} : { code: this.errorValue.code, message: this.errorValue.message }),
        });
        this.settledFlag = true;
        this.clearTimeBox();
        this.detachSignal?.();
        this.detachSignal = null;
        this.queueSink = null;
        action();
        // After the promise settles, so that a watcher reading the record sees the status, the
        // duration and the summary the run finished with rather than the ones it had a line ago.
        this.surroundings.notify?.("end");
    }

    /**
     * Open a new execution under the same id. What the last one produced -- its result, fields,
     * caveats and timings -- stays readable until this one finishes: a re-run keeps what it had.
     */
    private beginExecution(): void {
        this.triggerValue = undefined;
        this.settledFlag = false;
        this.committed = false;
        this.cancelReason = null;
        this.cancelGiven = undefined;
        this.deferred = createDeferred<T>();
        this.statusValue = "queued";
        this.progressValue = QUEUED_PROGRESS;
        this.executionValue = null;
        this.errorValue = undefined;
        this.startedAtMs = 0;
        this.ticket = null;
        this.executionController = null;
    }
}

/**
 * How far along a determinate run is, with the empty case answered rather than divided.
 * @param completed - How many units are done.
 * @param total - How many there are.
 * @returns The fraction, from 0 to 1.
 */
function fractionOf(completed: number, total: number): number {
    if (total <= 0) {
        return 1;
    }

    return Math.min(1, Math.max(0, completed / total));
}
