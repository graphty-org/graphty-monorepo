/**
 * @file The one path every change to project state takes.
 *
 * A command is looked up by its op, its arguments are copied and frozen, and it joins a group: a
 * plain dispatch is a group of its own, and a dispatch through a transaction's `tx` joins that
 * transaction's group. An undoable command writes through the group's draft; an exempt command
 * gets no draft at all. When a group seals, its patch becomes one step in the history. When it
 * fails or is canceled, its writes are reverted through the same `applyBackward` that undo uses,
 * and nothing is recorded. See design/undo/undo-design.md sections 4 to 6.1.
 *
 * Two lanes. An immediate command executes synchronously inside `dispatch`, so a write is visible
 * to a getter as soon as `dispatch` returns. A queued command takes a slot on the session's queue
 * (through a {@link Scheduler}) and executes when its turn comes; until it has committed it is
 * pending work, listed in `pending` and cancelable.
 *
 * Op-log keys (node and edge ids, or a whole `graph` or `pins` slice) cannot be handed from one
 * open group to another the way value keys are, so a group holds the op-log keys it touched until
 * it seals. A command needing a key an open transaction holds fails at once with
 * `E_HELD_BY_TRANSACTION`; one needing a key any other open group holds waits for it, and runs
 * when that group commits or is dropped when it rolls back.
 *
 * Every change reaches the screen through the derivation lane (`./derive.ts`), and is published
 * in one order (design section 9.3): the state changes and a pass is scheduled; `project` and
 * `history` events fire synchronously; the pass runs; the `derived` events (the per-domain
 * events) fire; the caller's promise settles last. Undo, redo and restore act at call time, and
 * one called from inside a listener runs after the current call has returned.
 */

import type { ShaderProblem } from "../../catalog/shaders";
import type { NodeId } from "../../catalog/types";
import { GraphtyError } from "../../errors/GraphtyError";
import { GraphtyLogger } from "../../logging/GraphtyLogger";
import type { OperationCategory } from "../../managers/OperationQueueManager";
import type { LegacyService, RunService } from "../commands/algo";
import type { DataService, EdgeIdentityService } from "../commands/data";
import type { DataDeriveCommand } from "../commands/derive";
import type { LayoutAdvice, LayoutService } from "../commands/layout";
import type { NoteService } from "../commands/notes";
import type { SetService } from "../commands/sets";
import type { StyleService } from "../commands/style";
import type { CameraService } from "../commands/view";
import type { VisibilityService } from "../commands/visibility";
import type { JournalEntry } from "../journal";
import type { CodedFact, ProgressChange } from "../shared";
import type { HistoryCode, HistoryStepId, ProjectConfig } from "../types";
import { Arrangement, type ArrangementOp, mergeRowPatches } from "./arrangement";
import { DerivationLane } from "./derive";
import {
    createProjectStore,
    deepFreezeArgs,
    type Draft,
    isEmptyPatch,
    mergePatches,
    type Patch,
    patchBytes,
    patchCharge,
    type ProjectStore,
    type Slice,
    touchedBy,
    withoutNoOps,
} from "./draft";
import { createdNodes, GraphOps, type GraphPass, nodeKey, reshapes, restoresNodes, TouchedIds } from "./graphOps";
import { frozenFact, History, type HistoryChangeReason, type OpenArrangement } from "./History";
import { retainedVersion } from "./retained";
import { createProjectState, type ProjectState } from "./state";
import { checkInlineKey, checkSoleHolder, strictStateEnabled, verifyRetainedArrays } from "./strict";

/** The part of a command the dispatcher reads: its op. */
interface CommandLike {
    readonly op: string;
}

/** A key a command writes: a whole slice (`styles`, `graph`) or one key of one (`graph/n1`). */
type SliceKey = string;

/** The slices written as op-logs, whose keys are held rather than handed over. */
const OP_LOG_SLICES: ReadonlySet<string> = new Set(["graph", "pins"]);

/** Above this many ids in one slice, a command holds the whole slice instead of each id. */
const MAX_HELD_IDS = 1024;

/** The queue category of a run, whose work may outlive its transaction as a deferred member. */
const RUN_CATEGORY: OperationCategory = "algorithm-run";

/**
 * The per-session parts a definition's `execute` reaches, such as the style compiler. Each
 * slice's API sets its own part when it is built.
 */
interface CommandServices {
    data?: DataService;
    /** Stable edge identity: what a replacing load maps a hand-picked layer's edges through. */
    edgeIdentity?: EdgeIdentityService;
    /** The arrangement: where `positions.*` write. Always present. */
    positions?: Arrangement;
    runs?: RunService;
    /** A renderer's: constructs a plugin algorithm that has no descriptor, for `algo.legacy`. */
    legacy?: LegacyService;
    styles?: StyleService;
    visibility?: VisibilityService;
    sets?: SetService;
    notes?: NoteService;
    camera?: CameraService;
    /** The element's legend switch, which a saved view keeps and brings back; absent with no element. */
    legend?: { shown(): boolean; show(on: boolean): void };
    /** A renderer's: the size of the canvas it draws on, in CSS px, or null before it has one. */
    viewport?: () => { readonly width: number; readonly height: number } | null;
    /** The renderer's layout engine and scene: what `layout.set` and `view.dimension` build. */
    layout?: LayoutService;
    /** Which layout suits the graph held now, for an import that asks for one. */
    layoutAdvice?: LayoutAdvice;
    /** Settles once everything `layoutAdvice` reads about the loaded graph is known. */
    layoutPrepare?: () => Promise<void>;
    /** The project settings in effect, with every unset key at its default. */
    config?: () => ProjectConfig;
    /** Whether the rows are drawn on the `"batched"` render path; absent reads `false`. */
    batched?: () => boolean;
    /** Whether the file styles experiment is on; absent reads on, as a store with no session has no switch. */
    fileStyles?: () => boolean;
    /** Whether the source-steps experiment is on; absent reads on, as a store with no session has no switch. */
    sourceSteps?: () => boolean;
    /**
     * The text to copy into the project for a shader id a write names that the project does not
     * hold: a catalog entry's canonical text, the problem when its body has not loaded, or
     * undefined when the project holds it or nothing lists it.
     */
    shaderCopy?: (id: string) => string | ShaderProblem | undefined;
    /** Whether the project holds this id as an unchanged copy of the catalog shader of the same id. */
    shaderIsCopy?: (id: string) => boolean;
    /** Whether the project holds a shader under this id whose text reads; a use naming any other is dropped on open. */
    shaderReadable?: (id: string) => boolean;
    /**
     * The catalog's text for a shader id, its body loaded first: what a file saved before files
     * carried their shaders meant by that id. Undefined when the catalog lists no such shader.
     */
    legacyShaderText?: (id: string) => Promise<string | undefined>;
    /** Tells `time:field` listeners the designated field changed other than through `time.setField`. */
    timeFieldChanged?: () => void;
    /** Where a data source's ingest reports how far a load has got; the session publishes it. */
    progress?: (change: ProgressChange) => void;
    /** The command that brings the computed columns up to date now, or null when nothing changes. */
    derive?: () => DataDeriveCommand | null;
    /**
     * Why a command, or an undo, redo or restore (`"history"`), is refused now, or null: a draft
     * of the sources and steps holds the data while it is open.
     */
    refuse?: (command: CommandLike | "history") => Error | null;
}

/** What the queue hands a queued command when its slot comes up. */
interface SlotContext {
    /** Where the queue's own progress events are written, when the queue publishes any. */
    readonly progress?: {
        setProgress(percent: number): void;
        setMessage(message: string): void;
        setPhase(phase: string): void;
    };
    /** The queue's id for the slot. */
    readonly id?: string;
}

/** Each step a command recorded and each command that failed, for whoever reads the log afterwards. */
const commandLog = GraphtyLogger.getLogger(["graphty", "command"]);

/** How one dispatch is made, beyond the command itself. */
interface DispatchOptions {
    /** Aborting it withdraws the command: off the queue if it waits, stopped if it runs. */
    readonly signal?: AbortSignal;
    /** A queued command that starts at once, beside the queue, instead of taking a slot. */
    readonly beside?: boolean;
    /** Why the session ran it, when it was not a direct call: its journal entry's `trigger`. */
    readonly trigger?: JournalTrigger;
    /** The caller's own key for the work it started: its journal entry's `callerKey`. */
    readonly callerKey?: string;
}

/** Why the session ran a command: {@link JournalEntry.trigger}. */
export type JournalTrigger = NonNullable<JournalEntry["trigger"]>;

/** Dispatch one command, as a transaction's scope or a deferred member's origin does. */
export type DispatchFunction = <C extends CommandLike>(
    command: Dispatchable<C>,
    options?: DispatchOptions,
) => Promise<unknown>;

/** What an undoable command executes with: the state to read, and the draft that writes it. */
export interface UndoableContext {
    readonly state: ProjectState;
    readonly services: CommandServices;
    /** The group's draft. Read it when writing, after any await: it can change underneath. */
    readonly draft: Draft;
    /** Fires when the command is canceled or made obsolete; a queued command stops on it. */
    readonly signal: AbortSignal;
    /** What the queue handed the slot; empty for an immediate command or one started beside it. */
    readonly slot: SlotContext;
    /** Settles, never rejecting, once the command has finished and the pass drawing it has run. */
    readonly done: Promise<void>;
    /**
     * Start work on behalf of this command once its group has been recorded, as deferred members
     * of its step: each merges into the step while it is on top. Registered once per key and
     * group, so a batch of two adding commands starts it once. Dropped when the group rolls back.
     * Its arguments: what the work is, so a second registration of it is ignored, and what starts
     * it through the dispatch it is handed.
     */
    readonly after: (key: string, start: (dispatch: DispatchFunction) => void) => void;
    /**
     * Dispatch into this command's own group, now, whatever the dispatched command's lane: what
     * `algo.legacy` hands the plugin it runs, through the graph facade (design section 4.5). The
     * command writes only keys that are free or this group's own; one another group holds fails.
     */
    readonly inline: DispatchFunction;
}

/** What an exempt command executes with. No draft, so it cannot write project state. */
interface ExemptContext {
    readonly state: ProjectState;
    readonly services: CommandServices;
}

/** Which lane a command runs on. */
type Lane<C extends CommandLike> =
    | { readonly kind: "immediate" }
    | {
          readonly kind: "queued";
          /** The queue category, which decides the queue's obsolescence rules for it. */
          readonly category: OperationCategory;
          /** For an op whose commands differ (an add, an update, a removal): each one's category. */
          categoryOf?(command: C): OperationCategory;
          /** Two commands with one key collapse into one slot while the first has not started. */
          coalesce?(command: C): string | null;
      };

/** What every definition declares, whether or not it is undoable. */
interface DefinitionBase<C extends CommandLike> {
    readonly op: C["op"];
    /**
     * Takes a before-arrangement when it starts (design section 6.4): it sets coordinates on
     * purpose, or holds its slot while a layout can move the lane (a chunked import).
     */
    readonly moves: boolean;
    /**
     * For an op only some of whose commands take one (`clear` among the data mutations), or that
     * takes one only while a service says it moves nodes (a filter edit a layout follows).
     */
    movesWhen?(command: C, services: CommandServices): boolean;
    /** The keys it will write, known before it runs. */
    keys(command: C, state: ProjectState): readonly SliceKey[];
    readonly lane: Lane<C>;
    /** Changes what is drawn, so its round trip is checked on a renderer as well. */
    readonly draws?: boolean;
    /**
     * The values of its argument's discriminant (each `style.patch` action, each `data.apply`
     * kind), each of which needs its own round-trip fixture. Absent when it has none.
     */
    readonly variants?: readonly string[];
    /**
     * Argument keys kept as the caller's own objects wherever they appear, never copied or
     * frozen (a style layer's `userData`). Everything else is copied and frozen at dispatch.
     */
    readonly byReference?: readonly string[];
    /**
     * The command as it is kept (by its job, its step and the journal), made from the dispatch
     * copy when its job starts. `data.apply` freezes its records here, so one copy serves the
     * command and the graph.
     */
    kept?(command: C): C;
    /**
     * For a compound op (`batch`): the commands it is made of. It runs as a transaction of
     * them, one step, and its own `execute` is never called.
     */
    members?(command: C): {
        readonly label: string;
        readonly fact: CodedFact<HistoryCode>;
        readonly steps: readonly CommandLike[];
    };
    /** Settling, whether it commits or fails, closes the baseline window (an import). */
    readonly closesBaseline?: boolean;
    /**
     * Carried out only on a renderer, which registers the service it needs: a headless session
     * refuses it, so its round trip is checked on a renderer only.
     */
    readonly renderer?: boolean;
}

/** A command that changes project state: one step, labeled. */
export interface UndoableDefinition<C extends CommandLike> extends DefinitionBase<C> {
    readonly undo: {
        readonly kind: "undoable";
        /**
         * What the step is called in the history ("Changed colour of Hubs"). `services` reaches
         * what sits beside the state, such as a removed set's name. Optional: a step without one
         * is labeled with its fact's code, which an application words.
         */
        label?(command: C, state: ProjectState, services: CommandServices): string;
        /** What the step did, as a code and its values, for an application to word. */
        fact(command: C, state: ProjectState, services: CommandServices): CodedFact<HistoryCode>;
        /** Steps with equal keys recorded close together become one step. */
        coalesce?(command: C): string | null;
    };
    /** Compute first, write last. */
    execute(command: C, ctx: UndoableContext): unknown;
}

/**
 * What an undoable step is called: its definition's label, or else its fact's code.
 * @param undo - The definition's undo half.
 * @param command - The command.
 * @param state - Project state.
 * @param services - What sits beside the state.
 * @returns The label.
 */
function stepLabel<C extends CommandLike>(
    undo: UndoableDefinition<C>["undo"],
    command: C,
    state: ProjectState,
    services: CommandServices,
): string {
    return undo.label?.(command, state, services) ?? undo.fact(command, state, services).code;
}

/** A command that changes nothing a project file saves, and why. */
export interface ExemptDefinition<C extends CommandLike> extends DefinitionBase<C> {
    readonly undo: { readonly kind: "exempt"; readonly reason: string };
    execute(command: C, ctx: ExemptContext): unknown;
}

/**
 * How one op behaves under undo, and what it does. Write a definition against
 * `UndoableDefinition` or `ExemptDefinition`, so `execute` gets the context of its kind.
 */
export type CommandDefinition<C extends CommandLike> = UndoableDefinition<C> | ExemptDefinition<C>;

/**
 * A command, or a function from state to one, called at dispatch. The late form is for doors
 * whose meaning depends on state at that moment; history records the concrete command.
 */
type Dispatchable<C extends CommandLike = CommandLike> = C | ((state: ProjectState) => C);

/** The handle a transaction's callback dispatches through; what it dispatches joins the step. */
export interface TransactionScope {
    dispatch<C extends CommandLike>(command: Dispatchable<C>, options?: DispatchOptions): Promise<unknown>;
    /** Nested transactions flatten into the outermost one: `fn` runs with this same scope. */
    transaction<T>(label: string, fn: TransactionBody<T>, options?: TransactionOptions): Promise<T>;
}

type TransactionBody<T> = (tx: TransactionScope, signal: AbortSignal) => T | Promise<T>;

export interface TransactionOptions {
    /** Stamped on the recorded step, e.g. `{ via: "assistant" }`. */
    readonly provenance?: Readonly<Record<string, string>>;
    /** What the step did; `{ code: "transaction", params: { label } }` when absent. */
    readonly fact?: CodedFact<HistoryCode>;
    /** Declared at construction: while the baseline window is open it commits into the baseline. */
    readonly setup?: boolean;
    /** Starts the history: never undone or canceled by undo, and the steps before it go when it commits. */
    readonly starts?: boolean;
    /**
     * A batch's transaction: its members are known when it opens and it settles by itself, so a
     * command needing a key it holds waits for it instead of being refused.
     */
    readonly compound?: boolean;
    /**
     * Takes its before-arrangement when it opens, not at its first graph write: a node drag, whose
     * pointer moves write the lane before anything is dispatched (design section 5.3).
     */
    readonly moves?: boolean;
    /**
     * Work nobody is to see as pending (a source draft's After, drawn while it is shown): never
     * listed in `pending`, never what undo, `cancel` or a restore cancels, and never canceled
     * with work it shares a key with. Only its own abort, or a clear, ends it.
     */
    readonly unlisted?: boolean;
    /**
     * A step this transaction continues: its patch merges into that step while the step is the
     * newest applied one, and otherwise records as its own step with `provenance.after` set to it,
     * as a deferred member does.
     */
    readonly after?: HistoryStepId;
    /** Stamped on every member's journal entry: why the session ran them. */
    readonly trigger?: JournalTrigger;
    /** Stamped on every member's journal entry: the caller's own key for the work. */
    readonly callerKey?: string;
}

/** What moved live project state. */
type HistoryCause = "command" | "undo" | "redo" | "restore" | "rollback";

/** A change to live project state. */
interface ProjectChange {
    readonly slices: readonly string[];
    readonly cause: HistoryCause;
    /**
     * The note ids a command wrote, so the `note:changed` publisher compares those alone. Absent
     * when the change does not say (an undo, a redo, a restore, a rollback): compare the slice.
     */
    readonly notes?: readonly string[];
    /** The graph op logs the change applied, in order, for the `data:changed` publisher. */
    readonly graph?: readonly GraphPass[];
}

/** Why the history, or what the next undo will do, changed. */
type HistoryReason = HistoryChangeReason | "pending";

/** Where the dispatcher publishes; the session turns these into its events. */
interface DispatcherEvents {
    /** `project:changed`: synchronously, as soon as the state has changed. */
    project?: (change: ProjectChange) => void;
    /** `history:changed`: synchronously, after `project`. */
    history?: (reason: HistoryReason) => void;
    /** After the derivation pass: the per-domain events. One per step an undo or restore passes. */
    derived?: (change: ProjectChange) => void;
    /**
     * `project:derived`: once the lane is idle -- every pass has run, whatever scheduled it, and
     * none waits -- after the `derived` events, so a read of any derived value (the legend, the
     * counts) is current. Carries every slice changed or derived since the last one; changes in
     * one burst share one.
     */
    caughtUp?: (change: ProjectChange) => void;
    /** Every command dispatched, as it arrives, before it runs; the doors test spies here. */
    dispatched?: (command: CommandLike) => void;
    /**
     * A command dispatched on its own, or as a member of a transaction or a batch, finished
     * executing: called synchronously, before its promise resolves; a transaction's members
     * are called, in order, when the transaction records, and never when it rolls back. Not
     * called for a command that failed or was canceled, for one a running command dispatched
     * inline, or for an exempt one. The journal appends here.
     */
    executed?: (done: ExecutedCommand) => void;
    /**
     * After an undo, a redo or a restore that touched node or edge ids: the session selects them
     * (design section 8). Not called when the steps touched none, or {@link TouchedIds.skip}.
     */
    touched?: {
        /** The most ids worth selecting. */
        readonly cap: () => number;
        select(ids: TouchedIds): void;
    };
}

/** A command that finished executing, as {@link DispatcherEvents.executed} hears it. */
export interface ExecutedCommand {
    readonly command: CommandLike;
    /** What its `execute` returned. */
    readonly value: unknown;
    /** Its undo coalescing key, or null. */
    readonly coalesceKey: string | null;
    /** How long it executed, in milliseconds of the dispatcher's clock. */
    readonly durationMs: number;
    /** Why the session ran it, when it was not a direct call. */
    readonly trigger?: JournalTrigger;
    /** The caller's own key for the work it belongs to. */
    readonly callerKey?: string;
    /** The step its change was recorded in; absent when it recorded none. */
    readonly step?: string;
}

/** One slot a queued command holds on the queue. */
interface ScheduledSlot {
    /** Fires when the queue drops or stops the slot, including when `cancel` is called. */
    readonly signal: AbortSignal;
    /** Give the slot up: removed when it has not started, aborted when it has. */
    cancel(): void;
}

/** The queue queued commands take their turn on. */
export interface Scheduler {
    /**
     * Take a slot. The slot is held from the start of `onTurn` until the promise it returns
     * settles. `onTurn` is never called from inside `enqueue`.
     * @param category - The queue category, for the queue's ordering and obsolescence rules.
     * @param onTurn - Called when the slot comes up.
     * @returns The slot.
     */
    enqueue(
        category: OperationCategory,
        onTurn: (context?: SlotContext) => Promise<void>,
        description?: string,
    ): ScheduledSlot;
}

/** The part of the element's `OperationQueueManager` a scheduler needs. */
interface OperationQueue {
    queueOperation(
        category: OperationCategory,
        execute: (context: SlotContext) => Promise<void>,
        options?: { description?: string },
    ): string;
    getOperationController(operationId: string): AbortController | undefined;
    cancelOperation(operationId: string): boolean;
}

/**
 * The scheduler over the session's `OperationQueueManager`: a queued command takes its turn
 * among the loads, layouts and runs already on it, and the queue's obsolescence rules reach it
 * as a cancellation with reason "obsolete".
 * @param queue - The queue.
 * @returns The scheduler.
 */
export function queueScheduler(queue: OperationQueue): Scheduler {
    return {
        enqueue(category, onTurn, description) {
            const id = queue.queueOperation(category, onTurn, description === undefined ? undefined : { description });
            const controller = queue.getOperationController(id) ?? new AbortController();

            return {
                signal: controller.signal,
                cancel: () => {
                    queue.cancelOperation(id);
                },
            };
        },
    };
}

/** The part of a session's run queue a scheduler needs. */
interface RunQueueLike {
    queueOperation(
        category: "algorithm-run",
        execute: (context: SlotContext & { readonly signal: AbortSignal }) => Promise<void> | void,
        options?: { description?: string },
    ): string;
    cancelOperation(operationId: string): boolean;
}

/**
 * The scheduler over a headless session's run queue, which has no categories and no
 * obsolescence: a queued command takes its turn among the runs, in the order it was dispatched.
 * @param queue - The queue.
 * @returns The scheduler.
 */
export function runQueueScheduler(queue: RunQueueLike): Scheduler {
    return {
        enqueue(_category, onTurn, description) {
            const controller = new AbortController();
            const id = queue.queueOperation(
                "algorithm-run",
                (context) => {
                    context.signal.addEventListener(
                        "abort",
                        () => {
                            controller.abort(context.signal.reason);
                        },
                        { once: true },
                    );
                    return onTurn({
                        ...(context.progress === undefined ? {} : { progress: context.progress }),
                        id: context.id,
                    });
                },
                description === undefined ? undefined : { description },
            );

            return {
                signal: controller.signal,
                cancel: () => {
                    controller.abort();
                    queue.cancelOperation(id);
                },
            };
        },
    };
}

/**
 * The scheduler of a dispatcher handed none: every queued command fails, naming what is missing.
 */
const NO_SCHEDULER: Scheduler = {
    enqueue() {
        throw new GraphtyError({
            code: "E_INTERNAL",
            message: "This dispatcher was created without a queue, so it cannot run a queued command.",
            source: "history",
        });
    },
};

/** Pending undoable work, as the history lists it. Frozen. */
interface PendingStep {
    readonly id: string;
    readonly fact: CodedFact<HistoryCode>;
    /** ISO 8601 of the dispatch. */
    readonly since: string;
    readonly runIds: readonly string[];
}

/** What the next undo will do. */
type NextUndo =
    | { readonly kind: "cancel"; readonly pending: readonly PendingStep[] }
    | { readonly kind: "undo"; readonly step: HistoryStepView }
    | null;

/** A recorded step as the history publishes it. */
type HistoryStepView = History<Patch>["steps"][number];

/** What an undo, a redo or a restore did. */
type HistoryOutcome =
    | { readonly kind: "undone" | "redone" | "restored"; readonly steps: readonly HistoryStepView[] }
    | { readonly kind: "canceled"; readonly pending: readonly PendingStep[] }
    | { readonly kind: "nothing" };

/** Why pending work stopped without committing. */
type CancelReason = "undo" | "redo" | "cancel" | "obsolete" | "rollback";

/** Where a cancellation's error carries its reason. */
const CANCEL_REASON: unique symbol = Symbol("cancel reason");

/**
 * Why pending work was canceled, read from the error its signal was aborted with.
 * @param error - The abort reason.
 * @returns The reason, or undefined when the error is not a cancellation of the dispatcher's.
 */
export function cancelReasonOf(error: unknown): CancelReason | undefined {
    return (error as { readonly [CANCEL_REASON]?: CancelReason } | null)?.[CANCEL_REASON];
}

interface DispatcherOptions {
    // Each definition's `execute` is checked against its own command type where it is written
    // (method parameters are bivariant), and the dispatcher only hands a definition its own op.
    readonly definitions: readonly CommandDefinition<CommandLike>[];
    /** The baseline; an empty project when absent. */
    readonly state?: ProjectState;
    /** The clock of how long a command executed. */
    readonly now?: () => number;
    /** Where changes are published; replaceable later through `events`. */
    readonly events?: DispatcherEvents;
    /** The queue of queued commands: the session's, through {@link queueScheduler}. */
    readonly scheduler?: Scheduler;
    /**
     * Open the baseline window (design section 3.3): until the first graph write records or the
     * first import settles, what commits becomes the baseline instead of a step. A renderer's
     * session opens it, so what the page declared is not undoable.
     */
    readonly baselineWindow?: boolean;
}

/** One execution of one undoable command. */
interface Job {
    /** Dispatch order. */
    readonly seq: number;
    /** Replaced by a later command coalescing into the slot while it is queued. */
    command: CommandLike;
    keys: readonly SliceKey[];
    readonly definition: UndoableDefinition<CommandLike>;
    /** The group it writes into; a run outliving its transaction moves to a group of its own. */
    group: Group;
    status: "new" | "queued" | "waiting" | "running" | "done" | "canceled";
    readonly queuedKey: string | null;
    /** A run, which a transaction does not wait for. */
    readonly run: boolean;
    /** Dispatched inline by a running member of its group: it neither seals nor rolls back the group. */
    readonly inline: boolean;
    /** Why the session ran it, when it was not a direct call. */
    readonly trigger: JournalTrigger | undefined;
    /** The caller's own key for the work it belongs to. */
    readonly callerKey: string | undefined;
    readonly controller: AbortController;
    slot: ScheduledSlot | null;
    /** The group whose hold it is waiting on. */
    blockedBy: Group | null;
    /** A transaction member's revert of its own writes. */
    revert: (() => readonly Slice[]) | null;
    /** What the queue handed its slot. */
    slotContext: SlotContext;
    /** When it started executing, on the dispatcher's clock. */
    startedAt: number;
    readonly promise: Promise<unknown>;
    resolve(value: unknown): void;
    reject(error: unknown): void;
}

/** Commands that become one step. */
interface Group {
    /** Dispatch order. */
    readonly seq: number;
    /** Its id in `pending`. */
    readonly id: string;
    readonly since: string;
    label: string;
    fact: CodedFact<HistoryCode>;
    key: string | null;
    readonly provenance: Readonly<Record<string, string>>;
    readonly draft: Draft;
    readonly ops: string[];
    /** Every key its members declared, for the cancellation cascade. */
    readonly keys: Set<SliceKey>;
    /** The op-log keys it holds, each with the tick it was acquired at. */
    readonly holds: Map<SliceKey, number>;
    /** Members queued, waiting on a key, or running. */
    readonly jobs: Set<Job>;
    /** A deferred member's transaction step, which it merges into when that step is still on top. */
    readonly after: string | null;
    /** Labeled by its transaction, whose only work it is: its member starting does not rename it. */
    named?: true;
    /** Set on a transaction's group. Open until `fn` settles; aborted when it rolled back. */
    readonly tx: { status: "open" | "closed" | "aborted"; readonly controller: AbortController } | null;
    /** Sealed or rolled back. */
    done: boolean;
    view: PendingStep | undefined;
    /** Declared at construction: commits into the baseline while the window is open. */
    readonly setup: boolean;
    /**
     * The dispatch order of the load that starts the history (`ImportOptions.history`), when this
     * group is that load or work it deferred; null otherwise. Undo passes over it, and it commits
     * into the baseline.
     */
    readonly starts: number | null;
    /** A batch's transaction, which a command needing its keys waits for. */
    readonly compound: boolean;
    /** Work to start once it is recorded, by key; see `UndoableContext.after`. */
    readonly onSeal: Map<string, (dispatch: DispatchFunction) => void>;
    /** A transaction's finished members, published to the journal when it records. */
    readonly executed: ExecutedCommand[];
    /** Why the session ran its members, when it was not a direct call; their deferred work inherits it. */
    readonly trigger: JournalTrigger | undefined;
    /** The caller's own key for its members; their deferred work inherits it. */
    readonly callerKey: string | undefined;
    /** Its before-arrangement, once a member that needs one has started; see `History.open`. */
    arrangement: OpenArrangement | null;
    /** Not listed as pending; see `TransactionOptions.unlisted`. */
    readonly unlisted: boolean;
    /** The graph epoch when it took its before-arrangement. */
    epoch: number;
}

/** The step a deferred member's work belongs to, and whether its origin was declared at construction. */
interface DeferredOrigin {
    readonly step: string | null;
    readonly setup: boolean;
    /** The origin's `Group.starts`: work a start load deferred is part of that load. */
    readonly starts: number | null;
    /** The origin's `Group.trigger`. */
    readonly trigger: JournalTrigger | undefined;
    /** The origin's `Group.callerKey`. */
    readonly callerKey: string | undefined;
}

/** When a step was recorded and undone, and the op-log keys its group held. */
interface StepMeta {
    recorded: number;
    undone: number;
    oplog: SliceKey[];
    /**
     * It removed nodes while a layout had moved the lane since the last rest point, so undoing it
     * puts them back where they were in flight rather than where the step below came to rest.
     */
    removedInFlight: boolean;
}

/**
 * The slice of a key: `graph` for `graph/n1`.
 * @param key - The key.
 * @returns The slice.
 */
function sliceOf(key: SliceKey): string {
    const slash = key.indexOf("/");
    return slash === -1 ? key : key.slice(0, slash);
}

/**
 * Whether two keys can touch the same thing. Conservative for op-logs: any two keys of one
 * op-log slice do, because a later graph writer may depend on an earlier one's rows.
 * @param a - A key.
 * @param b - Another.
 * @returns True when they may conflict.
 */
function conflicts(a: SliceKey, b: SliceKey): boolean {
    const slice = sliceOf(a);
    if (slice !== sliceOf(b)) {
        return false;
    }

    return OP_LOG_SLICES.has(slice) || a === b || a === slice || b === slice;
}

/**
 * Whether two op-log keys name the same id, or one is the whole slice holding the other.
 * @param a - A held key.
 * @param b - Another.
 * @returns True when they overlap.
 */
function overlaps(a: SliceKey, b: SliceKey): boolean {
    const slice = sliceOf(a);
    return slice === sliceOf(b) && (a === b || a === slice || b === slice);
}

/**
 * The op-log keys among a command's keys, with more than {@link MAX_HELD_IDS} ids of one slice
 * coarsened to the whole slice.
 * @param keys - The declared keys.
 * @returns The keys to hold.
 */
function opLogKeys(keys: readonly SliceKey[]): SliceKey[] {
    const bySlice = new Map<string, SliceKey[]>();
    for (const key of keys) {
        const slice = sliceOf(key);
        if (OP_LOG_SLICES.has(slice)) {
            const list = bySlice.get(slice) ?? [];
            list.push(key);
            bySlice.set(slice, list);
        }
    }

    return [...bySlice].flatMap(([slice, list]) =>
        list.length > MAX_HELD_IDS || list.includes(slice) ? [slice] : list,
    );
}

/**
 * The slices a patch touches, each once, in the order first written.
 * @param patch - The patch.
 * @returns The slices.
 */
function slicesOf(patch: Patch): readonly Slice[] {
    return [
        ...new Set<Slice>([
            // The view order is part of the `views` slice to every reader.
            ...patch.entries.map((entry) => (entry.slice === "viewOrder" ? "views" : entry.slice)),
            ...patch.log.map((entry) => entry.slice),
            ...(patch.rows === null ? [] : ["arrangement" as const]),
        ]),
    ];
}

/**
 * What a command's change says beyond its slices: the note ids its patch wrote, each once (absent
 * when it wrote no note), and its op log, for `data:changed`.
 * @param patch - The patch.
 * @returns The change's `notes` and `graph`.
 */
function detailsOf(patch: Patch): Pick<ProjectChange, "notes" | "graph"> {
    const notes = [...new Set(patch.entries.filter((entry) => entry.slice === "notes").map((entry) => entry.key))];
    return {
        ...(notes.length === 0 ? {} : { notes }),
        ...graphOf(
            patch.log.some((entry) => entry.slice === "graph"),
            [{ log: patch.log, undo: false }],
        ),
    };
}

/**
 * A change's `graph`, only when it wrote the graph slice.
 * @param wrote - Whether it did.
 * @param passes - The op logs it applied.
 * @returns The change's `graph`, or an empty object.
 */
function graphOf(wrote: boolean, passes: readonly GraphPass[]): Pick<ProjectChange, "graph"> {
    return wrote ? { graph: passes } : {};
}

/**
 * The error a `tx` dispatch gets once its transaction has been aborted or has failed.
 * @param label - The transaction.
 * @returns An `AbortError`.
 */
function abortError(label: string): DOMException {
    return new DOMException(`The transaction "${label}" was aborted and rolled back.`, "AbortError");
}

/**
 * What pending work that stopped without committing settles with.
 * @param label - The work.
 * @param reason - Why it stopped.
 * @returns An `AbortError` naming the reason.
 */
function canceledError(label: string, reason: CancelReason): DOMException {
    return Object.assign(new DOMException(`"${label}" was canceled (${reason}).`, "AbortError"), {
        [CANCEL_REASON]: reason,
    });
}

/**
 * The error of a command needing a key an open transaction holds.
 * @param op - The command's op.
 * @param key - The held key.
 * @param holder - The transaction.
 * @returns The error.
 */
function heldError(op: string, key: SliceKey, holder: Group): GraphtyError {
    return new GraphtyError({
        code: "E_HELD_BY_TRANSACTION",
        message:
            `"${op}" needs ${key}, which the open transaction "${holder.label}" holds until it is recorded. ` +
            "Dispatch it through that transaction's tx, or again once the transaction has settled.",
        source: "history",
        details: { transaction: holder.label, key },
    });
}

/**
 * Whether a group refuses a command needing a key it holds, rather than making it wait: an open
 * transaction whose caller is still dispatching into it. A batch settles by itself, so it waits.
 * @param group - The holder.
 * @returns True when the command fails at once with `E_HELD_BY_TRANSACTION`.
 */
function refuses(group: Group): boolean {
    return group.tx !== null && !group.compound;
}

/**
 * Whether a command was declared at construction: `setup: true` among its arguments.
 * @param command - The command.
 * @returns True for a setup command.
 */
function isSetup(command: CommandLike): boolean {
    return (command as { readonly setup?: unknown }).setup === true;
}

/**
 * Whether a command starts the history: `startsHistory: true` among its arguments.
 * @param command - The command.
 * @returns True for a command that starts the history.
 */
function startsHistory(command: CommandLike): boolean {
    return (command as { readonly startsHistory?: unknown }).startsHistory === true;
}

/**
 * Run `work` now and hand back a promise of its result, rejected when it throws.
 * @param work - The synchronous work.
 * @returns Its result, or its throw as a rejection.
 */
function settle<T>(work: () => T): Promise<Awaited<T>> {
    return new Promise((resolve) => {
        resolve(work() as Awaited<T>);
    });
}

/**
 * Whether a value is a promise or another thenable.
 * @param value - The value.
 * @returns True when it has a `then` method.
 */
function isThenable(value: unknown): value is PromiseLike<unknown> {
    return typeof (value as { then?: unknown } | null)?.then === "function";
}

/** The one mutation path: groups, drafts, rollback, transactions and pending work. */
export class Dispatcher {
    readonly history: History<Patch>;
    /** Where every change is derived to the picture; hooks register here. */
    readonly lane: DerivationLane;
    /** The listeners; the session sets them. */
    readonly events: DispatcherEvents;
    /** What definitions reach besides state; see {@link CommandServices}. */
    readonly services: CommandServices = {};
    /** The graph primitives over this dispatcher's `graph` and `pins` slices. */
    readonly graph: GraphOps;
    /** Node coordinates at rest: captures, the `arrangement` and `pins` hooks, rest points. */
    readonly arrangement: Arrangement;
    private readonly store: ProjectStore;
    /** The clock of how long a command executed. */
    private readonly clock: () => number;
    private readonly definitions = new Map<string, CommandDefinition<CommandLike>>();
    private readonly scheduler: Scheduler;
    private readonly strict = strictStateEnabled();
    private readonly scopes = new WeakMap<TransactionScope, Group>();
    /** Pending groups: queued, waiting, running, open transactions and deferred members. */
    private readonly open = new Set<Group>();
    /** Which group holds each op-log key. */
    private readonly holders = new Map<SliceKey, Group>();
    /** The groups holding any key of each op-log slice. */
    private readonly bySlice = new Map<string, Set<Group>>();
    /** Jobs waiting on a key another group holds. */
    private readonly waiters = new Set<Job>();
    /** Writes on their way to the queue, not yet dispatched: see {@link Dispatcher.ahead}. */
    private readonly coming = new Set<Promise<unknown>>();
    private readonly steps = new Map<string, StepMeta>();
    /** Orders dispatches, records, undos and hold acquisitions against each other. */
    private tick = 0;
    /** The newest `seq` ever listed as pending: no pending group is newer. */
    private newestEntered = -1;
    /** How many pending groups amend a recorded step (`after` set). */
    private openAfter = 0;
    /** Moves whenever the pending list changes. */
    private changes = 0;
    /** Moves whenever a hold is taken, which can change what the next undo does. */
    private holdChanges = 0;
    private pendingCache: { key: number; value: readonly PendingStep[] } | undefined;
    private nextCache: { key: string; value: NextUndo } | undefined;
    /** `history` reasons not yet published. */
    private readonly reasons: HistoryReason[] = [];
    /** What the history's charges were last measured against: the resident token and the retained version. */
    private charged = { token: Number.NaN, retained: -1 };
    /** What `caughtUp` owes: the slices changed or derived since it last fired, and the cause. */
    private owed: { slices: Set<string>; cause: HistoryCause } | null = null;
    /** The token of every snapshot id index a charged run result reads through. */
    private readonly indexTokens = new Set<number>();
    /** Above zero while a listener runs: a history call made then waits for a microtask. */
    private emitting = 0;
    /** The ids the steps passed by the history call under way touched; null outside one. */
    private touching: TouchedIds | null = null;
    /** The op logs the history call under way applied, in order. */
    private passing: GraphPass[] = [];
    /** What an immediate command threw synchronously, for {@link Dispatcher.dispatchNow}. */
    private syncFailure: { error: unknown } | null = null;
    /** Whether commits still become the baseline rather than steps (design section 3.3). */
    private baselineOpen: boolean;
    /** Where an untagged dispatch goes during a call through a group-tagged facade; see {@link Dispatcher.routed}. */
    private route: DispatchFunction | null = null;
    /** Why the session runs what the call on the stack starts; see {@link Dispatcher.triggered}. */
    private trigger: JournalTrigger | undefined = undefined;
    /**
     * Stamped on every step as it is recorded, under the step's own provenance: the renderer
     * stamps `xr` while an immersive session is active (design section 5.3).
     */
    ambientProvenance: (() => Readonly<Record<string, string>>) | null = null;

    /**
     * Create a dispatcher over a state it alone will write.
     * @param options - The definitions, the baseline, the clock, the change listener and the queue.
     */
    constructor(options: DispatcherOptions) {
        for (const definition of options.definitions) {
            this.definitions.set(definition.op, definition);
        }

        this.store = createProjectStore(options.state ?? createProjectState(), (slice, key) => {
            // The view order is derived and reported with the `views` slice.
            this.lane.touch(slice === "viewOrder" ? "views" : slice, key);
        });
        this.lane = new DerivationLane(this.store.state);
        const state = this.store.state as { graph: ProjectState["graph"] };
        // The store's own set (`createProjectState`), typed read-only for every other reader.
        const pins = this.store.state.pins as Set<NodeId>;
        this.graph = new GraphOps({
            read: () => state.graph,
            write: (slice) => {
                state.graph = slice;
            },
            touch: (key) => {
                this.lane.touch("graph", key);
            },
            pins: () => pins,
            touchPin: (id) => {
                this.lane.touch("pins", nodeKey(id));
            },
            strict: this.strict,
            session: true,
            batched: () => this.services.batched?.() === true,
            touchLater: (key) => {
                this.lane.touchLater("graph", key);
            },
        });
        this.events = { ...options.events };
        // A pass with no commit behind it (a deferred repaint, an import's end) is owed an event
        // too: its paint is what a reader of the legend waits for.
        this.lane.drained = (slices) => {
            this.owe(slices, this.lane.passCause);
            void Promise.resolve().then(() => {
                this.catchUp();
            });
        };
        this.clock = options.now ?? Date.now;
        this.scheduler = options.scheduler ?? NO_SCHEDULER;
        this.baselineOpen = options.baselineWindow === true;
        this.history = new History<Patch>({
            forward: (patch) => {
                this.store.applyForward(patch);
                this.passing.push({ log: patch.log, undo: false });
                this.collect(patch);
            },
            backward: (patch) => {
                this.store.applyBackward(patch);
                this.passing.push({ log: patch.log, undo: true });
                this.collect(patch);
            },
            merge: mergePatches,
            onChange: (reason) => {
                this.note(reason);
            },
            rows: (patch) => patch.rows,
            restoresRows: (id) => this.steps.get(id)?.removedInFlight === true,
            reshapes: (patch) => reshapes(patch.log),
        });
        this.arrangement = new Arrangement(this.store.state, this.lane, this.history, this.graph);
        this.services.positions = this.arrangement;
    }

    /**
     * The live project state. Read-only; only commands write it.
     * @returns The state.
     */
    get state(): ProjectState {
        return this.store.state;
    }

    /**
     * Undoable work dispatched and not yet committed, oldest first: queued commands, commands
     * waiting on a key, open transactions and deferred members. The identical array between
     * changes.
     * @returns The frozen list.
     */
    get pending(): readonly PendingStep[] {
        if (this.pendingCache?.key !== this.changes) {
            this.pendingCache = {
                key: this.changes,
                value: Object.freeze(this.listed().map((group) => this.view(group))),
            };
        }

        return this.pendingCache.value;
    }

    /**
     * What the next {@link Dispatcher.undo} will do: cancel pending work, undo a step, or nothing.
     * @returns The frozen answer, identical between changes.
     */
    get nextUndo(): NextUndo {
        const key = `${this.history.version}/${this.changes}/${this.holdChanges}`;
        if (this.nextCache?.key !== key) {
            const plan = this.plan("undo");
            let value: NextUndo = null;
            if (plan !== null) {
                value =
                    "step" in plan
                        ? Object.freeze({ kind: "undo", step: plan.step })
                        : Object.freeze({
                              kind: "cancel",
                              pending: Object.freeze(plan.cancel.map((g) => this.view(g))),
                          });
            }

            this.nextCache = { key, value };
        }

        return this.nextCache.value;
    }

    /**
     * Dispatch one command as its own step. An immediate command executes before this returns; a
     * queued one when its turn comes.
     * @param command - The command, or a function from state to one.
     * @param options - Its signal, and whether a queued command starts beside the queue.
     * @returns What `execute` returned; rejects with what it threw, after reverting its writes,
     * or with an `AbortError` when it was canceled.
     */
    dispatch<C extends CommandLike>(command: Dispatchable<C>, options: DispatchOptions = {}): Promise<unknown> {
        if (this.route !== null) {
            return this.route(command, options);
        }

        return settle(() => this.submit(command, null, options));
    }

    /**
     * A dispatch that goes where one made now would -- to the transaction or running command a
     * routed verb is inside, or to this dispatcher -- for a verb that dispatches after an await,
     * when the routing, which lasts for the synchronous part of the call only, has ended.
     * @param options - How each dispatch it makes is made: its signal, for one.
     * @returns The dispatch.
     */
    capturedDispatch(
        options: DispatchOptions = {},
    ): <C extends CommandLike>(command: Dispatchable<C>) => Promise<unknown> {
        const via = this.route;
        return via === null ? (command) => this.dispatch(command, options) : (command) => via(command, options);
    }

    /**
     * Whether no group is open: nothing is executing, and no transaction or queued command is
     * waiting to seal. What a minted id not yet sealed is told apart from one a rollback dropped by.
     * @returns True when none is.
     */
    get idle(): boolean {
        return this.open.size === 0;
    }

    /**
     * Whether a transaction is open: its writes are in the state but in no step yet, so the
     * state is ahead of every done step.
     * @returns True while one is.
     */
    get transacting(): boolean {
        for (const group of this.open) {
            if (group.tx !== null && !group.done) {
                return true;
            }
        }

        return false;
    }

    /**
     * Whether a call through a group-tagged facade is on the stack, so a door that would take a
     * turn on the operation queue dispatches at once instead: the queue's slot is the running
     * command's own, and waiting for it would never end.
     * @returns True during such a call.
     */
    get routing(): boolean {
        return this.route !== null;
    }

    /**
     * Run `fn` with every untagged dispatch, transaction and immediate dispatch it makes routed
     * to `via`. Membership is by origin: the routing lasts for the synchronous part of `fn` only,
     * which is where a door dispatches, so nothing dispatched from anywhere else joins.
     * @param via - Where the dispatches go: a running command's `inline`.
     * @param fn - The call.
     * @returns What `fn` returned.
     */
    routed<T>(via: DispatchFunction, fn: () => T): T {
        const previous = this.route;
        this.route = via;
        try {
            return fn();
        } finally {
            this.route = previous;
        }
    }

    /**
     * Why the session is running the work a call on the stack starts, when it is not a direct
     * call: what a run started now carries as `RunChange.trigger`. Lasts for the synchronous
     * part of a `triggered` call only, as a routing does.
     * @returns The trigger, or undefined.
     */
    get startingTrigger(): JournalTrigger | undefined {
        return this.trigger;
    }

    /**
     * Run `fn` with `startingTrigger` set to `trigger`.
     * @param trigger - Why the session runs what `fn` starts; undefined leaves the current one.
     * @param fn - The call.
     * @returns What `fn` returned.
     */
    triggered<T>(trigger: JournalTrigger | undefined, fn: () => T): T {
        if (trigger === undefined) {
            return fn();
        }

        const previous = this.trigger;
        this.trigger = trigger;
        try {
            return fn();
        } finally {
            this.trigger = previous;
        }
    }

    /**
     * The trigger a transaction was opened with: what its members' journal entries carry.
     * @param tx - The transaction's scope.
     * @returns Its trigger, or undefined.
     */
    triggerOf(tx: TransactionScope): JournalTrigger | undefined {
        return this.scopes.get(tx)?.trigger;
    }

    /**
     * Run `fn`, and record every command it dispatches through `tx` as one step once it settles
     * and every non-run command it dispatched has executed. Runs still going then are deferred
     * members: each merges into the step when it commits while the step is on top, and records
     * as its own step otherwise.
     *
     * Membership is by origin: a dispatch made any other way while `fn` runs is its own step. If
     * such a dispatch writes a value key the transaction wrote, it takes the key over, so the
     * transaction's rollback leaves it alone; if it needs an op-log key the transaction holds, it
     * fails at once with `E_HELD_BY_TRANSACTION`. If `fn` throws, or the transaction is aborted,
     * everything it wrote is reverted, its pending members are canceled, nothing is recorded,
     * and the error is rethrown; until `fn` settles, and after, `tx` dispatches reject with an
     * `AbortError`. After a clean settle they reject with `E_TRANSACTION_CLOSED`. A transaction
     * that wrote nothing records nothing.
     * @param label - The step's label.
     * @param fn - The body. `signal` fires when the transaction is aborted.
     * @param options - The provenance stamped on the step.
     * @returns What `fn` returned.
     */
    transaction<T>(label: string, fn: TransactionBody<T>, options: TransactionOptions = {}): Promise<T> {
        const via = this.route;
        if (via !== null) {
            // Already inside one command's group: the transaction's members join it.
            const scope: TransactionScope = {
                dispatch: (command, dispatched) =>
                    via(command, {
                        ...(options.trigger === undefined ? {} : { trigger: options.trigger }),
                        ...(options.callerKey === undefined ? {} : { callerKey: options.callerKey }),
                        ...dispatched,
                    }),
                transaction: (_label, body) => settle(() => body(scope, new AbortController().signal)),
            };
            return settle(() => fn(scope, new AbortController().signal));
        }

        const controller = new AbortController();
        const group = this.group(
            { label, fact: options.fact ?? { code: "transaction", params: { label } } },
            null,
            options.provenance ?? {},
            options.after ?? null,
            this.tick++,
            {
                status: "open",
                controller,
            },
            {
                setup: options.setup === true,
                compound: options.compound === true,
                starts: options.starts === true,
                unlisted: options.unlisted === true,
                trigger: options.trigger,
                callerKey: options.callerKey,
            },
        );
        this.enter(group);
        if (options.moves === true) {
            this.takeBefore(group);
        }

        const tx = this.scope(group);
        const { signal } = controller;

        const settled = settle(() => fn(tx, signal)).then(
            async (value) => {
                if (group.tx?.status === "open") {
                    group.tx.status = "closed";
                    await this.drain(group);
                    if (!group.done) {
                        this.sealTransaction(group);
                    }
                }

                await this.lane.settled();
                return value;
            },
            async (error: unknown) => {
                this.cancelGroup(group, error);
                await this.lane.settled();
                throw error;
            },
        );
        let onAbort = (): void => undefined;
        const aborted = new Promise<never>((_, reject) => {
            onAbort = (): void => {
                void this.lane.settled().then(() => {
                    reject(signal.reason as Error);
                });
            };
            signal.addEventListener("abort", onAbort, { once: true });
        });
        // Stop listening once the body settles: the signal outlives it (the group keeps its
        // controller), and the listener would keep this call's closure, and the records its
        // commands carried, alive.
        const off = (): void => {
            signal.removeEventListener("abort", onAbort);
        };
        settled.then(off, off);

        return Promise.race([settled, aborted]);
    }

    /**
     * Abort an open transaction: revert what it wrote now, cancel its pending members, fire its
     * signal, and reject it. Its `fn` keeps running until it notices, and every `tx` dispatch
     * meanwhile rejects.
     * @param tx - The transaction's scope.
     */
    abort(tx: TransactionScope): void {
        const group = this.scopes.get(tx);
        if (group !== undefined) {
            this.cancelGroup(group, abortError(group.label));
        }
    }

    /**
     * Undo, acting on the first of these that applies (design section 6.1):
     * 0. an open group holding an op-log key the top step touched, or holding graph keys taken
     *    since the top step was recorded, is aborted, with its dependents;
     * 1. otherwise the newest pending work dispatched after the top step, or deferred from it, is
     *    canceled, with every later-dispatched pending item that shares a key with it;
     * 2. otherwise the top step is undone. Pending work dispatched before it keeps running.
     *
     * Acts at call time; called from inside a listener, it acts after the current call returns.
     * @returns What was done, once the picture has caught up.
     */
    undo(): Promise<HistoryOutcome> {
        return this.historyCall(() => this.move("undo"));
    }

    /**
     * Redo, by the rules of {@link Dispatcher.undo} checked against the step being redone: only
     * pending work dispatched after that step was undone is canceled first.
     * @returns What was done, once the picture has caught up.
     */
    redo(): Promise<HistoryOutcome> {
        return this.historyCall(() => this.move("redo"));
    }

    /**
     * Move to the state just after a step, or to the baseline, as the equivalent sequence of undos
     * or redos: their cancellation rules apply for each step passed, the state changes all at
     * once. Back to the baseline (null) cancels all pending work and aborts every open
     * transaction.
     * @param id - The step, or null for the baseline.
     * @param dropRedo - Discard the redo tail once there, so nothing passed can be redone.
     * @returns What was done, once the picture has caught up.
     */
    restoreTo(id: string | null, dropRedo = false): Promise<HistoryOutcome> {
        return this.historyCall(() => {
            const outcome = this.restore(id);
            if (dropRedo) {
                this.history.dropRedo();
            }
            return outcome;
        });
    }

    /**
     * Whether `seed` can write the baseline now: nothing is recorded and nothing is pending.
     * @returns True when it can.
     */
    get seedable(): boolean {
        return this.history.length === 0 && this.open.size === 0;
    }

    /**
     * Write the baseline: what `write` sets is the state history starts from, recorded as no step
     * and published as no change. Only before anything has been recorded or is pending.
     * @param write - Writes through a draft of its own.
     */
    seed(write: (draft: Draft) => void): void {
        if (!this.seedable) {
            throw new GraphtyError({
                code: "E_INTERNAL",
                message: "The baseline can only be written before anything is recorded or pending.",
                source: "history",
            });
        }

        const draft = this.store.open();
        write(draft);
        draft.seal();
        this.lane.adoptBaseline();
    }

    /**
     * Drop every step: the current state becomes the baseline. Pending work that has already
     * changed something (a value, the graph, or the lane it took a before-arrangement of) is
     * canceled, open transactions aborted, along with the work queued behind it: its step would
     * undo to a state older than the baseline. Unless `keepPending`, the rest is canceled too;
     * kept, it records its step over the new baseline when it seals.
     * @param keepPending - Leave pending work that has changed nothing yet to finish.
     */
    clear(keepPending = false): void {
        const pending = this.ordered();
        const cancel = keepPending
            ? pending.filter((group) => group.arrangement !== null || group.draft.written())
            : pending;
        this.cancelAll(this.cascade(cancel), "cancel");
        this.arrangement.flush();
        this.history.clear(this.arrangement.capture());
        this.steps.clear();
        this.flushHistory();
    }

    /**
     * The command of the newest pending work queued under a queued coalesce key, until it
     * commits: what a door assigned and its getter reads back while the slot waits.
     * @param key - The queued coalesce key.
     * @returns The command, or undefined when nothing under that key is pending.
     */
    pendingCommand(key: string): CommandLike | undefined {
        let found: Job | undefined;
        for (const group of this.open) {
            for (const job of group.jobs) {
                if (job.queuedKey === key && (found === undefined || job.seq > found.seq)) {
                    found = job;
                }
            }
        }

        return found?.command;
    }

    /**
     * Whether any command with this op is dispatched and not yet done or canceled.
     * @param op - The op, such as `layout.set`.
     * @returns True while one is pending.
     */
    hasPendingOp(op: string): boolean {
        for (const group of this.open) {
            for (const job of group.jobs) {
                if (job.command.op === op && job.status !== "done" && job.status !== "canceled") {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * Do one command now, and throw what it throws, for a synchronous door. A queued command
     * starts beside the queue rather than waiting for a turn, as `skipQueue` always did. Routed
     * into a transaction, an immediate command that is refused throws here too, having reverted
     * only its own writes; the transaction goes on.
     * @param command - The command.
     * @returns What `execute` returned.
     */
    dispatchNow<C extends CommandLike>(command: Dispatchable<C>): unknown {
        this.syncFailure = null;
        const promise = (
            this.route === null ? this.submit(command, null, { beside: true }) : this.route(command)
        ) as Promise<unknown>;
        const failure = this.syncFailure as { error: unknown } | null;
        this.syncFailure = null;
        if (failure !== null) {
            // Thrown here instead; the same failure must not also surface as an unhandled rejection.
            if (isThenable(promise)) {
                promise.then(undefined, () => undefined);
            }

            throw failure.error;
        }

        return promise;
    }

    /**
     * Cancel one pending item, and every later-dispatched pending item that shares a key with it.
     * @param id - The item's id in `pending`.
     * @returns Every item canceled; empty when the id is not pending.
     */
    cancel(id: string): readonly PendingStep[] {
        const group = this.listed().find((open) => open.id === id);
        return group === undefined ? Object.freeze([]) : this.cancelAll(this.cascade([group]), "cancel");
    }

    /**
     * Whether a job's group takes a before-arrangement as it starts: the job's command moves, or
     * it is a transaction's first graph write.
     * @param job - The job starting.
     * @returns True when it does.
     */
    private takesBefore(job: Job): boolean {
        const { definition, command } = job;
        if (definition.moves || definition.movesWhen?.(command, this.services) === true) {
            return true;
        }

        return job.group.tx !== null && job.keys.some((key) => sliceOf(key) === "graph");
    }

    /**
     * Give a group its before-arrangement: where the lane is now (design section 6.4).
     * @param group - The group.
     */
    private takeBefore(group: Group): void {
        const before = this.arrangement.before();
        if (before !== null) {
            group.arrangement = this.history.open(before);
            group.epoch = this.store.state.graph.epoch;
        }
    }

    /**
     * A patch that created rows for nodes an arrangement the history holds places -- other nodes
     * of the same ids, removed since -- with those rows as the lane has them now. Without it a
     * restore through that older arrangement would put the earlier nodes' coordinates on the new
     * ones, and so would the baseline eviction folds it into.
     * @param patch - The patch.
     * @returns The patch, with the rows added to its row patch when there are any.
     */
    private withRecreatedRows(patch: Patch): Patch {
        const recreated = this.history.placed(createdNodes(patch.log));
        const rows = recreated.length === 0 ? null : this.arrangement.rowsNow(recreated);
        if (rows === null) {
            return patch;
        }

        return Object.freeze({ ...patch, rows: patch.rows === null ? rows : mergeRowPatches(rows, patch.rows) });
    }

    /**
     * Act now, or after the current call when called from inside a listener, and settle once the
     * pass that derives the change has run.
     * @param act - The history call.
     * @returns Its outcome.
     */
    private historyCall(act: () => HistoryOutcome): Promise<HistoryOutcome> {
        if (this.emitting > 0) {
            return new Promise((resolve) => {
                queueMicrotask(() => {
                    resolve(this.historyCall(act));
                });
            });
        }

        let outcome: HistoryOutcome;
        try {
            const refusal = this.services.refuse?.("history") ?? null;
            if (refusal !== null) {
                throw refusal;
            }
            outcome = act();
        } catch (error) {
            return Promise.reject(error);
        }

        return this.lane.settled().then(() => {
            // Strict state: once the picture has caught up, the pin bytes are what the pins slice
            // at this history position says.
            this.arrangement.checkPins();
            return outcome;
        });
    }

    /**
     * One undo or redo, now.
     * @param direction - Which.
     * @returns What was done.
     */
    private move(direction: "undo" | "redo"): HistoryOutcome {
        const plan = this.plan(direction);
        if (plan === null) {
            return { kind: "nothing" };
        }

        if ("cancel" in plan) {
            return { kind: "canceled", pending: this.cancelAll(plan.cancel, direction) };
        }

        const step = this.history.moveAs(() => {
            // Sealed before the cursor moves, so an arrangement in flight is not given to the
            // step below (design section 6.2).
            this.arrangement.seal();
            this.lane.restore(direction);
            this.arrangement.stop();
            this.touching = this.startTouching();
            this.passing = [];
            const moved = direction === "undo" ? this.history.undo() : this.history.redo();
            if (moved !== null) {
                this.arrangement.restore(this.history.takeArrangement());
            }

            return moved;
        });
        if (step === null) {
            this.touching = null;
            return { kind: "nothing" };
        }

        this.markUndone(direction, [step]);
        const change = {
            slices: step.slices,
            cause: direction,
            ...graphOf(step.slices.includes("graph"), this.takePassing()),
        };
        // The derived event is told later and reads no op log: it does not keep one alive.
        this.emit(change, [{ slices: step.slices, cause: direction }]);
        this.selectTouched();
        return { kind: direction === "undo" ? "undone" : "redone", steps: Object.freeze([step]) };
    }

    /**
     * One restore, now.
     * @param id - The step, or null for the baseline.
     * @returns What was done.
     */
    private restore(id: string | null): HistoryOutcome {
        const { steps, position } = this.history;
        const target = id === null ? 0 : steps.findIndex((step) => step.id === id) + 1;
        if (id !== null && target === 0) {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message: `The history has no step "${id}".`,
                source: "history",
                details: { step: id },
            });
        }

        const canceled: PendingStep[] = [];
        if (id === null) {
            // A load that starts the history is not canceled, as undo does not cancel it.
            const pending = this.listed().filter((group) => group.starts === null);
            canceled.push(...this.cancelAll(this.cascade(pending), "undo"));
        }

        const direction = target < position ? "undo" : "redo";
        const passing = target < position ? steps.slice(target, position).reverse() : steps.slice(position, target);
        const passed = this.passable(direction, passing, canceled);
        // A step a pending start load will drop stops the jump, as it stops undo.
        const reached = direction === "undo" ? position - passed : position + passed;
        return this.restoreAt(reached === 0 ? null : steps[reached - 1].id, reached, position, canceled);
    }

    /**
     * How many of the steps a history jump passes it can pass, canceling for each what undo or
     * redo would: it stops at a step with nothing to move.
     * @param direction - Which way the jump goes.
     * @param passing - The steps, in the order they would be passed.
     * @param canceled - Collects what was canceled.
     * @returns How many, from the first.
     */
    private passable(direction: "undo" | "redo", passing: readonly HistoryStepView[], canceled: PendingStep[]): number {
        let count = 0;
        for (const step of passing) {
            let plan = this.plan(direction, step);
            while (plan !== null && "cancel" in plan) {
                canceled.push(...this.cancelAll(plan.cancel, direction));
                plan = this.plan(direction, step);
            }
            if (plan === null) {
                break;
            }
            count++;
        }

        return count;
    }

    /**
     * The jump itself, once what it cancels is canceled.
     * @param id - The step it lands just after, or null for the baseline.
     * @param target - Its index: how many steps are done there.
     * @param position - How many are done now.
     * @param canceled - What it canceled.
     * @returns What was done.
     */
    private restoreAt(id: string | null, target: number, position: number, canceled: PendingStep[]): HistoryOutcome {
        if (target === position) {
            return canceled.length > 0 ? { kind: "canceled", pending: Object.freeze(canceled) } : { kind: "nothing" };
        }

        const passed = this.history.moveAs(() => {
            this.arrangement.seal();
            this.lane.restore();
            this.arrangement.stop();
            this.touching = this.startTouching();
            this.passing = [];
            const steps = this.history.restoreTo(id);
            this.arrangement.restore(this.history.takeArrangement());
            return steps;
        });
        this.markUndone(target < position ? "undo" : "redo", passed);
        const slices = [...new Set(passed.flatMap((step) => step.slices))];
        this.emit(
            { slices, cause: "restore", ...graphOf(slices.includes("graph"), this.takePassing()) },
            passed.map((step) => ({ slices: step.slices, cause: "restore" as const })),
        );
        this.selectTouched();
        return { kind: "restored", steps: passed };
    }

    /**
     * The op logs the history call just applied, let go of here: the change that carries them is
     * all that holds them once it has been told, so a replaced graph an undo passed is not kept
     * until the next history call.
     * @returns The op logs, in order.
     */
    private takePassing(): GraphPass[] {
        const { passing } = this;
        this.passing = [];
        return passing;
    }

    /**
     * A collection for the history call starting, when anyone selects what it touched.
     * @returns The collection, or null.
     */
    private startTouching(): TouchedIds | null {
        const { touched } = this.events;
        return touched === undefined ? null : new TouchedIds(touched.cap());
    }

    /**
     * Report what a patch the history just applied touched, during a history call.
     * @param patch - The patch.
     */
    private collect(patch: Patch): void {
        if (this.touching !== null && !this.touching.skip) {
            touchedBy(patch, this.touching);
        }
    }

    /**
     * Stop collecting, and hand what the history call touched to the session to select once the
     * pass that derives the change has run.
     */
    private selectTouched(): void {
        const ids = this.touching;
        this.touching = null;
        if (ids !== null && !ids.skip && ids.nodes.size + ids.edges.size > 0) {
            void this.lane.settled().then(() => {
                this.notify(() => this.events.touched?.select(ids));
            });
        }
    }

    /**
     * Remember when steps were undone, for the redo rules.
     * @param direction - How they were passed.
     * @param steps - The steps.
     */
    private markUndone(direction: "undo" | "redo", steps: readonly HistoryStepView[]): void {
        if (direction !== "undo") {
            return;
        }

        for (const step of steps) {
            const meta = this.steps.get(step.id);
            if (meta !== undefined) {
                meta.undone = this.tick++;
            }
        }
    }

    /**
     * Publish a change: `project` and the pending `history` reasons now, the `derived` events
     * once the pass has run, and `caughtUp` once the lane is idle.
     * @param change - What changed, for `project`.
     * @param derived - The per-domain changes, one per step.
     */
    private emit(change: ProjectChange, derived: readonly ProjectChange[]): void {
        if (["graph", "runs", "sets", "notes"].some((slice) => change.slices.includes(slice))) {
            // What run results and their id indexes cost depends on which snapshot is resident:
            // a new one moves the charge of an index of the old or the new snapshot. And what
            // something held by reference retains can grow after it was charged.
            const { token } = this.store.state.graph;
            const retained = retainedVersion();
            const before = this.charged;
            const full =
                retained !== before.retained ||
                (token !== before.token && (this.indexTokens.has(token) || this.indexTokens.has(before.token)));
            this.charged = { token, retained };
            this.history.recharge((patch, seen) => patchCharge(patch, token, seen, this.indexTokens), full);
        }

        this.owed = { slices: new Set([...(this.owed?.slices ?? []), ...change.slices]), cause: change.cause };
        this.notify(() => this.events.project?.(change));
        this.flushHistory();
        void this.lane.settled().then(() => {
            // A session disposed meanwhile has no reader left to tell, and its data answers nothing.
            if (this.lane.isClosed) {
                return;
            }

            for (const each of derived) {
                this.notify(() => this.events.derived?.(each));
            }
            this.catchUp();
        });
    }

    /**
     * A repaint the element made on its own, outside any pass: a live layer's members moved when
     * a run, a filter's base or a step's own computation landed. It is owed a `caughtUp` like a
     * pass, so a reader of the legend and the counts hears that the picture moved.
     * @param slices - The slices it repainted.
     */
    repaintedOutsidePass(slices: Iterable<string>): void {
        this.owe(slices, this.lane.passCause);
        void Promise.resolve().then(() => {
            this.catchUp();
        });
    }

    /**
     * Add slices to what `caughtUp` owes.
     * @param slices - The slices.
     * @param cause - What moved them; a commit's cause wins over a pass's.
     */
    private owe(slices: Iterable<string>, cause: HistoryCause): void {
        this.owed ??= { slices: new Set(), cause };
        for (const slice of slices) {
            this.owed.slices.add(slice);
        }
    }

    /**
     * Fire the owed `caughtUp` once the lane is idle and no repaint is owed; the pass still to
     * run, or the one that pays the owed repaint (`graphWriteEnded`), fires it when it ends.
     */
    private catchUp(): void {
        const { owed } = this;
        if (owed === null || this.lane.deriving || this.paintOwed) {
            return;
        }

        this.owed = null;
        this.notify(() => this.events.caughtUp?.({ slices: [...owed.slices], cause: owed.cause }));
    }

    /**
     * Queue a `history` reason, published at the next emit or in a microtask, whichever is first.
     * @param reason - Why.
     */
    private note(reason: HistoryReason): void {
        if (reason === "pending" && this.reasons.at(-1) === "pending") {
            return;
        }

        if (this.reasons.length === 0) {
            queueMicrotask(() => {
                this.flushHistory();
            });
        }

        this.reasons.push(reason);
    }

    /** Publish every queued `history` reason, in order. */
    private flushHistory(): void {
        for (const reason of this.reasons.splice(0)) {
            this.notify(() => this.events.history?.(reason));
        }
    }

    /**
     * Call a listener. A history call it makes waits; what it throws is rethrown unhandled, so
     * it cannot leave the dispatcher half way through a change.
     * @param listener - The call.
     */
    private notify(listener: () => void): void {
        this.emitting++;
        try {
            listener();
        } catch (error) {
            queueMicrotask(() => {
                throw error;
            });
        } finally {
            this.emitting--;
        }
    }

    /**
     * The scope a transaction's `fn` dispatches through.
     * @param group - The transaction's group.
     * @returns The scope.
     */
    private scope(group: Group): TransactionScope {
        const refused = (): void => {
            if (group.tx?.status === "aborted") {
                throw abortError(group.label);
            }

            if (group.tx?.status === "closed") {
                throw new GraphtyError({
                    code: "E_TRANSACTION_CLOSED",
                    message:
                        `The transaction "${group.label}" has already been recorded; dispatch through its tx ` +
                        "before its callback returns, or through the session as a step of its own.",
                    source: "history",
                    details: { transaction: group.label },
                });
            }
        };

        const tx: TransactionScope = {
            dispatch: (command, options) =>
                settle(() => {
                    refused();
                    return this.submit(command, group, options);
                }),
            transaction: <T>(_label: string, fn: TransactionBody<T>) =>
                settle(() => {
                    refused();
                    return fn(tx, group.tx?.controller.signal ?? new AbortController().signal);
                }),
        };
        this.scopes.set(tx, group);
        return tx;
    }

    /**
     * Resolve and freeze one command and send it down its lane, in its own group or in `tx`'s.
     * @param command - The command, or a function from state to one.
     * @param tx - The transaction it joins, or null for a group of its own.
     * @param options - Its signal, and whether a queued command starts beside the queue.
     * @param origin - For a deferred member, the step it belongs to.
     * @returns What an exempt command returned, or the undoable command's promise.
     */
    private submit(
        command: Dispatchable,
        tx: Group | null,
        options: DispatchOptions = {},
        origin: DeferredOrigin | null = null,
    ): unknown {
        const { state, definition, concrete } = this.resolve(command);
        const refusal = this.services.refuse?.(concrete) ?? null;
        if (refusal !== null) {
            throw refusal;
        }

        if (definition.undo.kind === "exempt") {
            return (definition as ExemptDefinition<CommandLike>).execute(concrete, { state, services: this.services });
        }

        const compound = definition.members?.(concrete);
        if (compound !== undefined) {
            return this.compound(
                compound,
                tx,
                isSetup(concrete),
                options.beside === true,
                startsHistory(concrete),
                options.trigger,
                options.callerKey,
            );
        }

        const undoable = definition as UndoableDefinition<CommandLike>;
        const keys = undoable.keys(concrete, state);
        const { lane } = undoable;
        const queuedKey = lane.kind === "queued" ? (lane.coalesce?.(concrete) ?? null) : null;

        const slot = queuedKey === null ? undefined : this.queuedWith(queuedKey, tx);
        if (slot !== undefined) {
            // Coalesce while queued: the new arguments take over the slot not yet started.
            slot.command = concrete;
            slot.keys = keys;
            for (const key of keys) {
                slot.group.keys.add(key);
            }

            this.changed();
            return slot.promise;
        }

        if (lane.kind === "immediate") {
            // A key held by a transaction fails before anything is opened.
            const blocker = this.blocker(opLogKeys(keys), tx);
            if (blocker !== null && refuses(blocker.group)) {
                throw heldError(concrete.op, blocker.key, blocker.group);
            }
        }

        const group = tx ?? this.groupOf(concrete, undoable, origin, state);
        const job = this.job(concrete, keys, undoable, group, queuedKey, false, {
            trigger: options.trigger ?? group.trigger,
            callerKey: options.callerKey ?? group.callerKey,
        });
        for (const key of keys) {
            group.keys.add(key);
        }

        this.cancelOnAbort(job, options.signal);
        this.launch(job, concrete, group, options.beside === true, state);
        if (options.signal?.aborted === true) {
            this.obsolete(job, "cancel");
        }

        return job.promise;
    }

    /**
     * Cancel a job when its caller's signal aborts, and stop listening once it settles: a signal
     * that outlives the job would otherwise keep it, and its command's records, alive.
     * @param job - The job.
     * @param signal - The caller's signal, if it passed one.
     */
    private cancelOnAbort(job: Job, signal: AbortSignal | undefined): void {
        if (signal === undefined) {
            return;
        }

        const cancel = (): void => {
            this.obsolete(job, "cancel");
        };
        const off = (): void => {
            signal.removeEventListener("abort", cancel);
        };
        signal.addEventListener("abort", cancel, { once: true });
        job.promise.then(off, off);
    }

    /**
     * Run a compound command's members as one transaction, or inside the one dispatching it.
     * Every member is dispatched before any is awaited, so immediate members run now, in order.
     * @param name - The step's label and fact.
     * @param name.label - The step's label.
     * @param name.fact - The step's fact.
     * @param name.steps - The members.
     * @param tx - The transaction it was dispatched in, or null.
     * @param setup - Whether it was declared at construction.
     * @param beside - Whether its queued members start at once, beside the queue, as a
     *     synchronous door's must.
     * @param starts - Whether it starts the history.
     * @param trigger - Why the session ran it, stamped on each member's journal entry.
     * @param callerKey - The caller's own key for it, stamped on each member's journal entry.
     * @returns Settles when every member has.
     */
    private compound(
        { label, fact, steps }: { label: string; fact: CodedFact<HistoryCode>; steps: readonly CommandLike[] },
        tx: Group | null,
        setup: boolean,
        beside: boolean,
        starts = false,
        trigger?: JournalTrigger,
        callerKey?: string,
    ): Promise<unknown> {
        const options: DispatchOptions = {
            ...(beside ? { beside } : {}),
            ...(trigger === undefined ? {} : { trigger }),
            ...(callerKey === undefined ? {} : { callerKey }),
        };
        if (tx !== null) {
            return Promise.all(steps.map((step) => settle(() => this.submit(step, tx, options))));
        }

        const done = this.transaction(
            label,
            (scope) => Promise.all(steps.map((step) => scope.dispatch(step, options))),
            {
                setup,
                compound: true,
                fact,
                starts,
                trigger,
                callerKey,
            },
        );
        // As a single command's promise is: a batch nobody awaited, canceled, is not an unhandled
        // rejection.
        done.catch(() => undefined);
        return done;
    }

    /**
     * A dispatched command made concrete against state now, copied as its definition says, and
     * announced; the start of both {@link Dispatcher.submit} and {@link Dispatcher.inline}.
     * @param command - The command, or a function from state to one.
     * @returns The state it was resolved against, its definition and the command as copied.
     * @throws `E_BAD_COMMAND` when no definition has its op.
     */
    private resolve(command: Dispatchable): {
        state: ProjectState;
        definition: CommandDefinition<CommandLike>;
        concrete: CommandLike;
    } {
        this.checkStrict();
        const { state } = this.store;
        const raw = typeof command === "function" ? command(state) : command;
        const definition = this.definitions.get(raw.op);
        const concrete = deepFreezeArgs(raw, definition?.byReference);
        this.events.dispatched?.(concrete);
        if (definition === undefined) {
            throw new GraphtyError({
                code: "E_BAD_COMMAND",
                message: `There is no command "${concrete.op}".`,
                source: "history",
                details: { op: concrete.op },
            });
        }

        return { state, definition, concrete };
    }

    /**
     * Execute one command now in a running job's group, whatever its lane: `UndoableContext.inline`.
     * It seals nothing and rolls back only its own writes when it fails; the group seals when the
     * job that dispatched it does.
     * @param command - The command, or a function from state to one.
     * @param parent - The running job.
     * @returns What an exempt command returned, or the command's promise.
     */
    private inline(command: Dispatchable, parent: Job): unknown {
        if (parent.status !== "running") {
            throw canceledError(parent.group.label, "cancel");
        }

        const { state, definition, concrete } = this.resolve(command);

        if (definition.undo.kind === "exempt") {
            return (definition as ExemptDefinition<CommandLike>).execute(concrete, { state, services: this.services });
        }

        const compound = definition.members?.(concrete);
        if (compound !== undefined) {
            return Promise.all(compound.steps.map((step) => settle(() => this.inline(step, parent))));
        }

        const undoable = definition as UndoableDefinition<CommandLike>;
        const keys = undoable.keys(concrete, state);
        const { group } = parent;
        const blocker = this.blocker(opLogKeys(keys), group);
        if (blocker !== null) {
            if (this.strict) {
                checkInlineKey(concrete.op, blocker.key, blocker.group.label);
            }

            throw heldError(concrete.op, blocker.key, blocker.group);
        }

        const job = this.job(concrete, keys, undoable, group, null, true);
        for (const key of keys) {
            group.keys.add(key);
        }

        group.jobs.add(job);
        this.start(job);
        return job.promise;
    }

    /**
     * Open the group of its own an undoable command outside a transaction writes into.
     * @param concrete - The command.
     * @param undoable - Its definition.
     * @param origin - For a deferred member, the step it belongs to.
     * @param state - The state it was dispatched against.
     * @returns The group.
     */
    private groupOf(
        concrete: CommandLike,
        undoable: UndoableDefinition<CommandLike>,
        origin: DeferredOrigin | null,
        state: ProjectState,
    ): Group {
        return this.group(
            {
                label: stepLabel(undoable.undo, concrete, state, this.services),
                fact: undoable.undo.fact(concrete, state, this.services),
            },
            origin === null ? (undoable.undo.coalesce?.(concrete) ?? null) : null,
            {},
            origin?.step ?? null,
            this.tick,
            null,
            {
                setup: isSetup(concrete) || origin?.setup === true,
                starts: startsHistory(concrete),
                startsAt: origin?.starts ?? null,
                trigger: origin?.trigger,
                callerKey: origin?.callerKey,
            },
        );
    }

    /**
     * Start a new job down its lane: beside the queue, given a queue slot, or admitted at once.
     * @param job - The job.
     * @param concrete - Its command.
     * @param group - The group it writes into.
     * @param beside - Whether a queued command starts beside the queue.
     * @param state - The state it was dispatched against, for its label.
     */
    private launch(job: Job, concrete: CommandLike, group: Group, beside: boolean, state: ProjectState): void {
        const { lane } = job.definition;
        if (lane.kind === "queued" && beside) {
            // Beside the queue: pending from now, and started at once rather than given a slot.
            job.status = "queued";
            group.jobs.add(job);
            this.enter(group);
            this.admit(job);
        } else if (lane.kind === "queued") {
            job.slot = this.scheduler.enqueue(
                lane.categoryOf?.(concrete) ?? lane.category,
                (context) => this.turn(job, context),
                stepLabel(job.definition.undo, concrete, state, this.services),
            );
            job.status = "queued";
            group.jobs.add(job);
            this.enter(group);
            // Stop listening once the job settles, as cancelOnAbort does: the slot's signal would
            // otherwise keep the job, and its command's records, alive.
            const { signal } = job.slot;
            const obsolete = (): void => {
                this.obsolete(job, "obsolete");
            };
            const off = (): void => {
                signal.removeEventListener("abort", obsolete);
            };
            signal.addEventListener("abort", obsolete, { once: true });
            job.promise.then(off, off);
        } else {
            this.admit(job);
        }
    }

    /**
     * A queued job whose slot is not yet started and whose queued coalesce key is `key`.
     * @param key - The queued coalesce key.
     * @param tx - The transaction dispatching, or null.
     * @returns The job, or undefined.
     */
    private queuedWith(key: string, tx: Group | null): Job | undefined {
        for (const group of this.open) {
            for (const job of group.jobs) {
                if (job.status === "queued" && job.queuedKey === key && (job.group === tx || job.group.tx === null)) {
                    return job;
                }
            }
        }

        return undefined;
    }

    /**
     * A queued job's turn has come: start it, or put it on the wait list off the queue.
     * @param job - The job.
     * @param context - What the queue handed the slot.
     * @returns Settles when the slot can be given up.
     */
    private turn(job: Job, context: SlotContext = {}): Promise<void> {
        if (job.status !== "queued") {
            return Promise.resolve();
        }

        job.slotContext = context;
        // Waiting on a key, the job gives the slot up; it runs off the queue when the key frees.
        // Keeping it would hang a batch whose queued member is behind it on the queue while the
        // batch holds the key. The queue is then idle with the command still owed, so a settle
        // wait also waits for `waitersSettled`.
        return this.admit(job) === "waiting"
            ? Promise.resolve()
            : job.promise.then(
                  () => undefined,
                  () => undefined,
              );
    }

    /**
     * Start a job whose keys are free; make it wait when another group holds one; fail it when a
     * transaction holds one.
     * @param job - The job.
     * @returns Whether it started, failed or waits.
     */
    private admit(job: Job): "started" | "failed" | "waiting" {
        const blocker = this.blocker(opLogKeys(job.keys), job.group);
        if (blocker === null) {
            this.start(job);
            return "started";
        }

        if (refuses(blocker.group)) {
            const error = heldError(job.command.op, blocker.key, blocker.group);
            // A synchronous door starting a queued command beside the queue throws it.
            this.syncFailure = { error };
            this.fail(job, error);
            return "failed";
        }

        job.status = "waiting";
        job.blockedBy = blocker.group;
        job.group.jobs.add(job);
        this.waiters.add(job);
        this.enter(job.group);
        return "waiting";
    }

    /**
     * Execute a job with its keys held. Its result settles through `finish` or `fail`.
     * @param job - The job.
     */
    private start(job: Job): void {
        const { state } = this.store;
        const { command, definition } = job;
        const { group } = job;
        job.status = "running";
        job.startedAt = this.clock();
        job.blockedBy = null;
        this.acquire(group, opLogKeys(job.keys));
        if (group.arrangement === null && this.takesBefore(job)) {
            this.takeBefore(group);
        }

        if (job.inline) {
            // Its own writes, reverted when it fails; the job that dispatched it goes on.
            job.revert = group.draft.checkpoint();
        } else if (group.tx === null && group.after === null && group.named === undefined) {
            group.label = stepLabel(definition.undo, command, state, this.services);
            group.fact = definition.undo.fact(command, state, this.services);
            group.key = definition.undo.coalesce?.(command) ?? null;
            if (this.open.has(group)) {
                group.view = undefined;
                this.changed();
            }
        } else if (group.tx !== null && !job.run) {
            // A failing member reverts only its own writes; the transaction goes on. A run writes
            // only in its synchronous commit tail, which reverts itself, so a long run in a batch
            // never takes back what the members beside it wrote meanwhile.
            job.revert = group.draft.checkpoint();
        }

        const ctx: UndoableContext = {
            state,
            services: this.services,
            signal: job.controller.signal,
            slot: job.slotContext,
            done: job.promise.then(
                () => undefined,
                () => undefined,
            ),
            get draft() {
                if (job.status !== "running") {
                    throw canceledError(job.group.label, "cancel");
                }

                return job.group.draft;
            },
            after: (key, start) => {
                if (!job.group.onSeal.has(key)) {
                    job.group.onSeal.set(key, start);
                }
            },
            inline: (inner) => settle(() => this.inline(inner, job)),
        };
        let out: unknown;
        try {
            // Made into the command as kept when it runs, not at dispatch: `data.apply` freezes its
            // records in `kept`, which at a million records would hold the caller's synchronous
            // setter for half a second. A record it cannot copy fails the job, as ingest's did.
            job.command = definition.kept?.(command) ?? command;
            out = definition.execute(job.command, ctx);
        } catch (error) {
            this.syncFailure = { error };
            this.fail(job, error);
            return;
        }

        if (isThenable(out)) {
            out.then(
                (value) => {
                    this.finish(job, value);
                },
                (error: unknown) => {
                    this.fail(job, error);
                },
            );
        } else {
            this.finish(job, out);
        }
    }

    /**
     * A job has executed. A transaction member stays in the transaction's draft; any other group
     * seals. A job canceled meanwhile is ignored: its late value is discarded.
     * @param job - The job.
     * @param value - What `execute` returned.
     */
    private finish(job: Job, value: unknown): void {
        if (job.status !== "running") {
            return;
        }

        job.status = "done";
        const { group } = job;
        group.jobs.delete(job);
        group.ops.push(job.command.op);
        const step = group.tx === null && !job.inline ? this.seal(group) : null;

        this.graphWriteEnded(job);

        if (job.definition.closesBaseline === true) {
            this.baselineOpen = false;
        }

        if (!job.inline) {
            const done: ExecutedCommand = {
                command: job.command,
                value,
                coalesceKey: job.definition.undo.coalesce?.(job.command) ?? null,
                durationMs: this.clock() - job.startedAt,
                ...(job.trigger === undefined ? {} : { trigger: job.trigger }),
                ...(job.callerKey === undefined ? {} : { callerKey: job.callerKey }),
                ...(step === null ? {} : { step }),
            };
            // A transaction member is published when the transaction records, and never when it
            // rolls back: what it did is undone then, so it did not happen.
            if (group.tx === null) {
                this.events.executed?.(done);
            } else {
                group.executed.push(done);
            }
        }

        job.resolve(value);
    }

    /**
     * A job threw, or could not start. A transaction member reverts its own writes; any other
     * group rolls back.
     * @param job - The job.
     * @param error - Why.
     */
    private fail(job: Job, error: unknown): void {
        if (job.status === "done" || job.status === "canceled") {
            return;
        }

        job.status = "done";
        // Info, not warn: the caller already gets the rejection, and an unconfigured page prints warnings.
        commandLog.info("command failed", {
            op: job.command.op,
            message: error instanceof Error ? error.message : String(error),
            ...(error instanceof GraphtyError ? { code: error.code } : {}),
        });
        const { group } = job;
        group.jobs.delete(job);
        this.waiters.delete(job);
        if (group.tx === null && !job.inline) {
            this.rollback(group);
        } else {
            this.reverted(job.revert?.() ?? []);
        }

        this.graphWriteEnded(job);

        if (job.definition.closesBaseline === true) {
            this.baselineOpen = false;
        }

        job.reject(error);
    }

    /**
     * The queue dropped or stopped a job's slot (reason "obsolete"), or its dispatcher withdrew
     * it (reason "cancel"). The job's group rolls back, or for a transaction member only the
     * member's own writes.
     * @param job - The job.
     * @param reason - Why.
     */
    private obsolete(job: Job, reason: CancelReason): void {
        if (job.status !== "queued" && job.status !== "running" && job.status !== "waiting") {
            return;
        }

        const error = canceledError(job.group.label, reason);
        if (job.group.tx === null) {
            this.cancelGroup(job.group, error);
            return;
        }

        this.reverted(job.status === "running" ? (job.revert?.() ?? []) : []);

        this.stop(job, error);
    }

    /**
     * Wait for every non-run member of a closed transaction, including ones dispatched while
     * waiting.
     * @param group - The transaction's group.
     */
    private async drain(group: Group): Promise<void> {
        for (;;) {
            const members = [...group.jobs].filter((job) => !job.run);
            if (members.length === 0 || group.done) {
                return;
            }

            await Promise.allSettled(members.map((job) => job.promise));
        }
    }

    /**
     * Record a transaction, and give each run still going a group of its own: a deferred member
     * of the transaction's step.
     * @param group - The transaction's group.
     */
    private sealTransaction(group: Group): void {
        const runs = [...group.jobs];
        group.jobs.clear();
        const recorded = this.seal(group);
        // A transaction that wrote nothing before its runs went on still continues the step it
        // was told to (`after`): its runs join that step, not one of their own beside it.
        const stepId = recorded ?? group.after;
        for (const done of group.executed.splice(0)) {
            this.events.executed?.(recorded === null ? done : { ...done, step: recorded });
        }
        for (const job of runs) {
            const deferred = this.group(
                // A run that is all the transaction did is the transaction's step, under its label.
                recorded === null
                    ? { label: group.label, fact: group.fact }
                    : {
                          label: stepLabel(job.definition.undo, job.command, this.store.state, this.services),
                          fact: job.definition.undo.fact(job.command, this.store.state, this.services),
                      },
                null,
                // Recorded as its own step when the transaction's is no longer on top: it is
                // still the transaction's work, by the same hand.
                group.provenance,
                stepId,
                job.seq,
                null,
                { trigger: group.trigger, callerKey: group.callerKey },
            );
            if (recorded === null) {
                deferred.named = true;
            }

            job.group = deferred;
            deferred.jobs.add(job);
            for (const key of job.keys) {
                deferred.keys.add(key);
            }

            this.enter(deferred);
        }
    }

    /**
     * Strict: nothing wrote state around the dispatcher since the last check -- the builder
     * behind the `graph` slice, and every typed array state still keeps (design section 12.1).
     */
    private checkStrict(): void {
        if (this.strict) {
            this.graph.checkStore();
            verifyRetainedArrays([], [this.state.arrangement?.coords, ...this.history.arrangementArrays()]);
        }
    }

    /**
     * Record a group's patch as one step, or nothing when it wrote nothing, then release its
     * holds. A deferred member merges into its transaction's step while that step is on top.
     * @param group - The group.
     * @returns The step the patch is in, or null.
     */
    private seal(group: Group): string | null {
        this.leave(group);
        const open = group.arrangement;
        // A group that took a before-arrangement records even when it wrote the value it found: a
        // `layout.set` of the current layout runs it again, and where it lands is the step.
        const sealed = group.draft.seal();
        let patch = open === null ? withoutNoOps(sealed) : sealed;
        this.checkStrict();
        const oplog = [...group.holds.keys()];
        if (open !== null) {
            this.history.close(open);
        }

        // A replacing import or a clear began a new dataset: its step ends at the new graph's
        // seeded coordinates, so no later restore maps the dataset it replaced onto it.
        const newEpoch =
            open !== null && this.store.state.graph.epoch !== group.epoch ? this.arrangement.settledCapture() : null;
        if (newEpoch === null) {
            patch = this.withRecreatedRows(patch);
        }
        let id: string | null = null;
        const baseline = !isEmptyPatch(patch) && this.intoBaseline(group, slicesOf(patch));
        if (isEmptyPatch(patch) || baseline) {
            // No step of its own: where the lane came to rest while it was open is the seal
            // target's now. Rows the baseline itself wrote are where it ends, so undoing
            // everything returns them there, not to wherever a later step left them.
            const rows = baseline && slicesOf(patch).includes("graph") ? this.arrangement.settledCapture() : null;
            const rest = newEpoch ?? open?.provisional ?? rows;
            if (rest !== null) {
                this.history.seal(rest);
            }
        }

        if (baseline) {
            const change = { slices: slicesOf(patch), cause: "command" as const, ...detailsOf(patch) };
            this.emit(change, [change]);
            this.release(group, true);
            this.startDeferred(group, null);
            return null;
        }

        if (!isEmptyPatch(patch)) {
            id = this.recordStep(group, patch, newEpoch, open, oplog);
        }

        this.release(group, true);
        this.startDeferred(group, id);
        return id;
    }

    /**
     * Record a group's non-empty patch as a step, or amend the step it was dispatched after.
     * @param group - The group sealing.
     * @param patch - What it wrote.
     * @param newEpoch - Where a new dataset's step ends, or null when it began none.
     * @param open - The arrangement the group took, or null.
     * @param oplog - The keys it held.
     * @returns The step the patch is in.
     */
    private recordStep(
        group: Group,
        patch: Patch,
        newEpoch: ReturnType<Arrangement["settledCapture"]>,
        open: OpenArrangement | null,
        oplog: SliceKey[],
    ): string {
        const slices = slicesOf(patch);
        const removedInFlight = this.arrangement.moved && restoresNodes(patch.log);
        // A `positions.set` over more than a third of the rows keeps a capture instead of its
        // row patch: the capture holds every row it wrote, so the step keeps the one, not both.
        const captured = newEpoch === null && patch.rows !== null && this.arrangement.wantsCapture(patch.rows);
        const kept = captured ? Object.freeze({ ...patch, rows: null }) : patch;
        const bytes = patchBytes(kept);
        const input = {
            label: group.label,
            fact: group.fact,
            patch: kept,
            key: group.key,
            ops: group.ops,
            slices,
            bytes: { done: bytes, undone: bytes },
            after: newEpoch ?? (captured ? this.arrangement.capture() : (open?.provisional ?? null)),
            before: open?.before ?? null,
        };
        const id = this.recordInHistory(group, input);

        const meta = this.steps.get(id);
        const recorded = this.tick++;
        if (meta === undefined) {
            // A new step only: an edit coalescing into the step on top (a slider drag) is not logged again.
            commandLog.info("step", { id, label: group.label, ...group.fact, ops: group.ops });
            this.steps.set(id, { recorded, undone: -1, oplog, removedInFlight });
        } else {
            meta.recorded = recorded;
            meta.oplog.push(...oplog);
            meta.removedInFlight ||= removedInFlight;
        }

        this.prune();
        // Every commit, not only one that wrote the pins slice: a pin byte changed by anything
        // else is a pin no step records.
        this.arrangement.checkPins();

        const change = { slices, cause: "command" as const, ...detailsOf(patch) };
        this.emit(change, [change]);
        return id;
    }

    /**
     * Amend the step a group was dispatched after, or record a new step.
     * @param group - The group sealing.
     * @param input - The step.
     * @returns The step's id.
     */
    private recordInHistory(group: Group, input: Parameters<History<Patch>["amend"]>[1]): string {
        if (group.after !== null && this.history.amend(group.after, input)) {
            return group.after;
        }

        const provenance = {
            ...this.ambientProvenance?.(),
            ...group.provenance,
            ...(group.after === null ? {} : { after: group.after }),
        };
        // Work dispatched after the top step and still pending keeps a coalescing edit
        // out of that step: merged, the step would be newer than the work and older at
        // once (design section 5.2).
        const top = this.adjacent("undo");
        const since = top === undefined ? undefined : this.steps.get(top.id)?.recorded;
        const pendingSinceTop = since !== undefined && this.openSince(since, group);
        return this.history.record({ ...input, provenance, pendingSinceTop });
    }

    /**
     * Start the work a sealed group registered with `after`, as deferred members of its step.
     * @param group - The group, sealed.
     * @param step - The step it recorded, or null when it recorded none.
     */
    private startDeferred(group: Group, step: string | null): void {
        const origin: DeferredOrigin = {
            step,
            setup: group.setup,
            starts: group.starts,
            trigger: group.trigger,
            callerKey: group.callerKey,
        };
        const starts = [...group.onSeal.values()];
        group.onSeal.clear();
        for (const start of starts) {
            start((command, options) => settle(() => this.submit(command, null, options, origin)));
        }
    }

    /**
     * Whether a group's writes become the baseline rather than a step (design section 3.3), and
     * close the baseline window at the first graph write. What the page declared at construction
     * is baseline for as long as nothing has been recorded; anything else is while the window is
     * open and it does not write the graph. The first graph write that is not declared is the
     * first step.
     * @param group - The group sealing.
     * @param slices - The slices it wrote.
     * @returns True when it records no step.
     */
    private intoBaseline(group: Group, slices: readonly string[]): boolean {
        const graph = slices.includes("graph");
        const open = this.baselineOpen;
        if (graph) {
            this.baselineOpen = false;
        }

        if (group.starts !== null) {
            if (group.starts === group.seq) {
                this.dropBefore(group.seq);
            }
            return true;
        }

        if (group.setup) {
            return this.history.length === 0;
        }

        return open && !graph;
    }

    /**
     * The load that starts the history has committed: every step recorded before it was
     * dispatched goes, published as a clear (the project starts here); work dispatched while it
     * was pending stays as its own steps.
     * @param seq - The load's dispatch order.
     */
    private dropBefore(seq: number): void {
        const { steps } = this.history;
        let before = 0;
        while (before < steps.length && (this.steps.get(steps[before].id)?.recorded ?? -1) < seq) {
            this.steps.delete(steps[before].id);
            before++;
        }
        this.history.dropOldest(before);
    }

    /**
     * Revert everything a group still holds, and say so when anything live changed.
     * @param group - The group.
     */
    private rollback(group: Group): void {
        this.leave(group);
        const patch = group.draft.rollback();
        const slices = slicesOf(patch);
        const open = group.arrangement;
        if (open !== null) {
            this.history.close(open);
        }

        if (slices.length > 0 || open !== null) {
            // Where things were when the group began, not where a half-run layout pushed them;
            // written in restore mode, and not a rest point (design section 6.4). A group that
            // took a before-arrangement and wrote nothing is written back too: an aborted drag
            // has moved the lane without dispatching anything.
            let ops: ArrangementOp[] = [];
            if (open !== null) {
                // For a source draft's After, then the rows steps recorded meanwhile placed: a
                // reader's moves are theirs, not After's. Any other group puts back its before only.
                ops = group.unlisted
                    ? [{ capture: open.before }, ...this.history.since(open)]
                    : [{ capture: open.before }];
            } else if (patch.rows !== null) {
                ops = [{ patch: patch.rows, forward: false }];
            }

            if (slices.length === 0) {
                this.lane.restore("rollback");
            }

            // A group that neither took a before-arrangement nor wrote rows or the graph -- a
            // style transaction that threw -- has nothing of the arrangement to put back, and
            // stopping the layout for it would drop a moving layout's next rest point: the moves
            // stay in flight and are sealed where the layout comes to rest, as without the group.
            if (ops.length > 0 || slices.includes("graph")) {
                this.arrangement.restore(ops);
            }
        }

        this.reverted(slices);
        this.release(group, false);
    }

    /**
     * Live writes were reverted: derive them in restore mode, and say so.
     * @param slices - The slices reverted; nothing happens when empty.
     */
    private reverted(slices: readonly string[]): void {
        if (slices.length > 0) {
            this.lane.restore("rollback");
            const change = { slices, cause: "rollback" as const };
            this.emit(change, [change]);
        }
    }

    /**
     * Cancel a group: stop its members, roll it back, and for a transaction, mark it aborted and
     * fire its signal.
     * @param group - The group.
     * @param reason - What the group's caller rejects with: a plain group's job, or the transaction.
     * @param why - Why a transaction's members were stopped, for their own rejections.
     */
    private cancelGroup(group: Group, reason: unknown, why: CancelReason = "rollback"): void {
        if (group.done) {
            return;
        }

        if (group.tx !== null) {
            group.tx.status = "aborted";
        }

        group.executed.length = 0;
        for (const job of [...group.jobs]) {
            this.stop(job, group.tx === null ? reason : canceledError(job.command.op, why));
        }

        this.rollback(group);
        group.tx?.controller.abort(reason);
    }

    /**
     * Stop one job: off the queue, off the wait list, its signal fired, its caller rejected. Its
     * writes are its group's to revert.
     * @param job - The job.
     * @param reason - What its caller's promise rejects with.
     */
    private stop(job: Job, reason: unknown): void {
        if (job.status === "done" || job.status === "canceled") {
            return;
        }

        job.status = "canceled";
        job.group.jobs.delete(job);
        this.waiters.delete(job);
        job.controller.abort(reason);
        job.slot?.cancel();
        job.reject(reason);
        this.graphWriteEnded(job);
    }

    /**
     * A graph-writing job has ended, however it ended. When a pass left its paint to a later one
     * while this was waiting or running (`paintOwed`) and nothing is waiting now, the lane is told,
     * so a pass paints what the run wrote -- even when this one wrote nothing.
     * @param job - The job.
     */
    private graphWriteEnded(job: Job): void {
        if (this.paintOwed && job.keys.some((key) => sliceOf(key) === "graph") && !this.graphWritesWaiting) {
            this.paintOwed = false;
            this.graph.touch("paint");
        }
    }

    /**
     * Set by the renderer's `graph` hook when a pass left its whole-graph repaint to a later one
     * because a graph write was waiting (`graphWritesWaiting`); cleared once one is scheduled.
     *
     * The hook decides "a write is waiting" when its pass starts and owes the repaint only after
     * painting the rows the pass added. A write that ended in between (an import's last chunk)
     * found nothing owed in `graphWriteEnded` and scheduled nothing, so the repaint stayed owed for
     * good and `caughtUp` never fired after the import (issue #11498). Owed with no graph write
     * left to end, the pass that pays it is scheduled at once instead.
     * @returns Whether a repaint is owed to a graph write still running.
     */
    get paintOwed(): boolean {
        return this.owedPaint;
    }

    /**
     * Owe the whole-graph repaint to the graph write still running, or clear it.
     * @param owed - Whether it is owed.
     */
    set paintOwed(owed: boolean) {
        if (owed && !this.graphWritesWaiting) {
            this.owedPaint = false;
            this.graph.touch("paint");
            return;
        }

        this.owedPaint = owed;
    }

    /** See {@link Dispatcher.paintOwed}. */
    private owedPaint = false;

    /**
     * Whether a command that writes the graph is dispatched and not finished. The pass deriving a
     * graph write leaves the whole-graph repaint to a pass once none is, so a run of queued adds
     * -- `addEdge` in a loop -- repaints once rather than once per add; the last such command to
     * end, however it ends, schedules that pass (`paintOwed`).
     * @returns True while one is.
     */
    get graphWritesWaiting(): boolean {
        return this.waiting((job) => job.keys.some((key) => sliceOf(key) === "graph"));
    }

    /**
     * Whether a queued command is waiting off the queue for a key; see
     * {@link Dispatcher.waitersSettled}.
     * @returns True while one is.
     */
    get hasWaiters(): boolean {
        return this.waiters.size > 0 || this.coming.size > 0;
    }

    /**
     * Settles once no queued command is waiting off the queue for a key, and no write announced
     * with {@link Dispatcher.ahead} is still on its way: each such command gave its queue slot up,
     * or has not reached the queue yet, so an idle queue does not mean it has run.
     * @returns Whether there was one to wait for; what it ran may have queued more work.
     */
    async waitersSettled(): Promise<boolean> {
        let waited = false;
        while (this.waiters.size > 0 || this.coming.size > 0) {
            waited = true;
            await Promise.allSettled([...[...this.waiters].map((job) => job.promise), ...this.coming]);
        }

        return waited;
    }

    /**
     * Whether a write announced with {@link Dispatcher.ahead} is still on its way to the queue.
     * @returns True while one is.
     */
    get writesAhead(): boolean {
        return this.coming.size > 0;
    }

    /**
     * Count a write that must wait before it can be dispatched -- a style edit loading the body of
     * a catalog shader it names -- as owed, so a wait for the picture to settle waits for it
     * rather than finding the queue idle and photographing the graph without it.
     * @param work - Settles once the write has been dispatched and has run, or has failed.
     * @returns The same promise.
     */
    ahead<T>(work: Promise<T>): Promise<T> {
        this.coming.add(work);
        const done = (): void => {
            this.coming.delete(work);
        };
        work.then(done, done);
        return work;
    }

    /**
     * Whether a dispatched, unfinished command matches.
     * @param match - Tests one command.
     * @returns True while one does.
     */
    commandWaiting(match: (command: CommandLike) => boolean): boolean {
        return this.waiting((job) => match(job.command));
    }

    private waiting(match: (job: Job) => boolean): boolean {
        for (const group of this.open) {
            for (const job of group.jobs) {
                if (job.status !== "done" && job.status !== "canceled" && match(job)) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * Whether a command that writes the graph is dispatched and has not started: a write still to
     * come after whatever is running now. A command that is running is not counted, so the pass
     * deriving a write (an import's included, which runs until its rows are placed) can tell
     * "another write follows" from "this is the write".
     * @returns True while one is.
     */
    get graphWritesQueued(): boolean {
        for (const group of this.open) {
            for (const job of group.jobs) {
                if (
                    (job.status === "new" || job.status === "queued" || job.status === "waiting") &&
                    job.keys.some((key) => sliceOf(key) === "graph")
                ) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * Cancel groups, newest first.
     * @param groups - The groups, in dispatch order.
     * @param reason - Why.
     * @returns Their pending views, in dispatch order.
     */
    private cancelAll(groups: readonly Group[], reason: CancelReason): readonly PendingStep[] {
        const views = Object.freeze(groups.map((group) => this.view(group)));
        for (const group of [...groups].reverse()) {
            this.cancelGroup(
                group,
                group.tx === null ? canceledError(group.label, reason) : abortError(group.label),
                reason,
            );
        }

        return views;
    }

    /**
     * What an undo or a redo will act on (design section 6.1).
     * @param direction - Which.
     * @param target - The step it would pass; by default the one next to the cursor.
     * @returns The groups to cancel, the step to move over, or null for nothing.
     */
    private plan(
        direction: "undo" | "redo",
        target: HistoryStepView | undefined = this.adjacent(direction),
    ): { cancel: readonly Group[] } | { step: HistoryStepView } | null {
        if (direction === "redo" && target === undefined) {
            return null;
        }

        const meta = target === undefined ? undefined : this.steps.get(target.id);
        const since = (direction === "undo" ? meta?.recorded : meta?.undone) ?? -1;

        // Rule 0: an open group in the way of the step. Only a group holding a key of a slice the
        // step touched can be, so only those are looked at, not every pending group.
        if (meta !== undefined && meta.oplog.length > 0) {
            const touchesGraph = meta.oplog.some((key) => sliceOf(key) === "graph");
            const inWay = this.holdingAny(meta.oplog).filter(
                (group) =>
                    group.starts === null &&
                    !group.unlisted &&
                    [...group.holds].some(
                        ([key, at]) =>
                            meta.oplog.some((touched) => overlaps(key, touched)) ||
                            (touchesGraph && sliceOf(key) === "graph" && at > since),
                    ),
            );
            if (inWay.length > 0) {
                return { cancel: this.cascade(inWay) };
            }
        }

        // Rule 1: pending work newer than the step. None was listed after it, and no pending
        // group amends it: a run of queued commands behind the step is not walked on every read.
        if (this.newestEntered <= since && (direction !== "undo" || this.openAfter === 0)) {
            return this.movable(target, meta?.recorded);
        }

        // A load that starts the history is never canceled by undo or redo.
        const newer = this.listed().filter(
            (group) =>
                group.starts === null && (group.seq > since || (direction === "undo" && group.after === target?.id)),
        );
        const newest = newer.at(-1);
        if (newest !== undefined) {
            return { cancel: this.cascade([newest]) };
        }

        // Rule 2.
        return this.movable(target, meta?.recorded);
    }

    /**
     * The step undo or redo would move, unless a pending load that starts the history was
     * dispatched after it was recorded: that load drops it, so it is not the reader's to move.
     * @param target - The step next to the cursor.
     * @param recorded - When it was recorded.
     * @returns The step, or null when there is nothing to move.
     */
    private movable(target: HistoryStepView | undefined, recorded = -1): { step: HistoryStepView } | null {
        if (target === undefined) {
            return null;
        }

        for (const group of this.open) {
            if (group.starts !== null && group.starts > recorded) {
                return null;
            }
        }

        return { step: target };
    }

    /**
     * The step next to the cursor.
     * @param direction - Which side: the top done step, or the next undone one.
     * @returns The step, or undefined at the end of the history.
     */
    private adjacent(direction: "undo" | "redo"): HistoryStepView | undefined {
        const { history } = this;
        const { position } = history;
        if (direction === "redo") {
            return history.stepAt(position);
        }

        return position === 0 ? undefined : history.stepAt(position - 1);
    }

    /**
     * The groups to cancel with `roots`: every later-dispatched pending group sharing a key with
     * one of them, transitively.
     * @param roots - The groups being canceled.
     * @returns Them and their dependents, in dispatch order.
     */
    private cascade(roots: readonly Group[]): readonly Group[] {
        const out = new Set(roots);
        const keysOf = (group: Group): SliceKey[] => [...group.keys, ...group.holds.keys()];
        for (const group of this.listed()) {
            if (out.has(group)) {
                continue;
            }

            const mine = keysOf(group);
            for (const earlier of out) {
                if (earlier.seq < group.seq && keysOf(earlier).some((a) => mine.some((b) => conflicts(a, b)))) {
                    out.add(group);
                    break;
                }
            }
        }

        return [...out].sort((a, b) => a.seq - b.seq);
    }

    /**
     * The group holding one of `keys`, other than `self`.
     * @param keys - Op-log keys.
     * @param self - The group asking, whose own holds do not block it.
     * @returns The holder and the key, or null when every key is free.
     */
    private blocker(keys: readonly SliceKey[], self: Group | null): { group: Group; key: SliceKey } | null {
        for (const key of keys) {
            const slice = sliceOf(key);
            if (key === slice) {
                for (const group of this.bySlice.get(slice) ?? []) {
                    if (group !== self) {
                        return { group, key };
                    }
                }
            } else {
                const group = this.holders.get(key) ?? this.holders.get(slice);
                if (group !== undefined && group !== self) {
                    return { group, key };
                }
            }
        }

        return null;
    }

    /**
     * Hold op-log keys for a group until it seals or rolls back.
     * @param group - The group.
     * @param keys - The keys.
     */
    private acquire(group: Group, keys: readonly SliceKey[]): void {
        for (const key of keys) {
            if (group.holds.has(key)) {
                continue;
            }

            if (this.strict) {
                checkSoleHolder(key, this.blocker([key], group)?.group.label ?? null);
            }

            group.holds.set(key, this.tick++);
            this.holders.set(key, group);
            const slice = sliceOf(key);
            const holding = this.bySlice.get(slice) ?? new Set();
            holding.add(group);
            this.bySlice.set(slice, holding);
        }

        if (keys.length > 0) {
            this.holdChanges++;
        }
    }

    /**
     * Release a group's holds, and wake what waited on them: on commit it runs, on rollback it is
     * dropped.
     * @param group - The group.
     * @param committed - Whether the group sealed rather than rolled back.
     */
    private release(group: Group, committed: boolean): void {
        for (const key of group.holds.keys()) {
            if (this.holders.get(key) === group) {
                this.holders.delete(key);
            }

            this.bySlice.get(sliceOf(key))?.delete(group);
        }

        group.holds.clear();
        for (const job of [...this.waiters]) {
            if (job.blockedBy !== group) {
                continue;
            }

            this.waiters.delete(job);
            if (committed) {
                this.admit(job);
            } else if (job.group.tx === null) {
                this.cancelGroup(job.group, canceledError(job.group.label, "rollback"));
            } else {
                this.stop(job, canceledError(job.command.op, "rollback"));
            }
        }
    }

    /**
     * A new group, with its draft open.
     * @param name - What it is called.
     * @param name.label - Its label.
     * @param name.fact - Its fact.
     * @param key - Its history coalesce key.
     * @param provenance - Stamped on its step.
     * @param after - The step it is a deferred member of, or null.
     * @param seq - Its dispatch order.
     * @param tx - Its transaction state, for a transaction's group.
     * @param flags - What kind of group it is.
     * @param flags.setup - Declared at construction.
     * @param flags.compound - A batch's transaction.
     * @param flags.starts - It is the load that starts the history.
     * @param flags.startsAt - For work a start load deferred, that load's `Group.starts`.
     * @param flags.unlisted - Not listed as pending.
     * @param flags.trigger - Why the session ran its members, when it was not a direct call.
     * @param flags.callerKey - The caller's own key for its members.
     * @returns The group.
     */
    private group(
        { label, fact }: { readonly label: string; readonly fact: CodedFact<HistoryCode> },
        key: string | null,
        provenance: Readonly<Record<string, string>>,
        after: string | null,
        seq: number,
        tx: Group["tx"],
        {
            setup = false,
            compound = false,
            starts = false,
            startsAt = null,
            unlisted = false,
            trigger,
            callerKey,
        }: {
            readonly setup?: boolean;
            readonly compound?: boolean;
            readonly starts?: boolean;
            readonly startsAt?: number | null;
            readonly unlisted?: boolean;
            readonly trigger?: JournalTrigger;
            readonly callerKey?: string;
        } = {},
    ): Group {
        return {
            seq,
            id: `pending-${seq}`,
            since: new Date().toISOString(),
            label,
            fact,
            key,
            provenance: Object.freeze({ ...provenance }),
            draft: this.store.open(),
            ops: [],
            keys: new Set(),
            holds: new Map(),
            jobs: new Set(),
            after,
            tx,
            done: false,
            view: undefined,
            setup,
            compound,
            starts: starts ? seq : startsAt,
            onSeal: new Map(),
            executed: [],
            trigger,
            callerKey,
            arrangement: null,
            epoch: 0,
            unlisted,
        };
    }

    /**
     * A new job, not yet on any lane.
     * @param command - The concrete command.
     * @param keys - Its declared keys.
     * @param definition - Its definition.
     * @param group - The group it writes into.
     * @param queuedKey - Its queued coalesce key.
     * @param inline - Dispatched inline by a running job of its group.
     * @param stamp - What its journal entry carries beside the command: why the session ran it,
     *     when it was not a direct call, and the caller's own key for it.
     * @param stamp.trigger - Why the session ran it.
     * @param stamp.callerKey - The caller's own key.
     * @returns The job.
     */
    private job(
        command: CommandLike,
        keys: readonly SliceKey[],
        definition: UndoableDefinition<CommandLike>,
        group: Group,
        queuedKey: string | null,
        inline = false,
        { trigger, callerKey }: { trigger: JournalTrigger | undefined; callerKey: string | undefined } = group,
    ): Job {
        let yes: (value: unknown) => void = () => undefined;
        let no: (error: unknown) => void = () => undefined;
        const promise = new Promise<unknown>((resolve, reject) => {
            yes = resolve;
            no = reject;
        });
        // A canceled job nobody awaited must not surface as an unhandled rejection.
        promise.catch(() => undefined);

        return {
            seq: this.tick++,
            command,
            keys,
            definition,
            group,
            status: "new",
            queuedKey,
            run: !inline && definition.lane.kind === "queued" && definition.lane.category === RUN_CATEGORY,
            inline,
            trigger,
            callerKey,
            controller: new AbortController(),
            slot: null,
            blockedBy: null,
            revert: null,
            startedAt: 0,
            slotContext: {},
            promise,
            // The caller hears last, after the pass and the events it publishes.
            resolve: (value) => {
                this.afterPass(() => {
                    yes(value);
                });
            },
            reject: (error) => {
                this.afterPass(() => {
                    no(error);
                });
            },
        };
    }

    /**
     * List a group as pending.
     * @param group - The group.
     */
    private enter(group: Group): void {
        if (!this.open.has(group)) {
            this.open.add(group);
            this.newestEntered = Math.max(this.newestEntered, group.seq);
            this.openAfter += group.after === null ? 0 : 1;
            this.changed();
        }
    }

    /**
     * Whether a pending group other than `self` was dispatched after `since`. Answered without
     * walking the pending list when nothing listed since then is newer, so a run of queued
     * commands -- `addNode` in a loop -- does not cost the whole run at every commit.
     * @param since - A tick.
     * @param self - The group to leave out.
     * @returns True when one was.
     */
    private openSince(since: number, self: Group): boolean {
        if (this.newestEntered <= since) {
            return false;
        }

        for (const other of this.open) {
            if (other !== self && other.seq > since) {
                return true;
            }
        }

        return false;
    }

    /**
     * Stop listing a group as pending, and mark it done.
     * @param group - The group.
     */
    private leave(group: Group): void {
        group.done = true;
        if (this.open.delete(group)) {
            this.openAfter -= group.after === null ? 0 : 1;
            this.changed();
        }
    }

    /**
     * The pending groups holding a key of a slice one of `keys` names.
     * @param keys - Op-log keys.
     * @returns The groups, each once.
     */
    private holdingAny(keys: readonly SliceKey[]): Group[] {
        const out = new Set<Group>();
        for (const slice of new Set(keys.map(sliceOf))) {
            for (const group of this.bySlice.get(slice) ?? []) {
                if (this.open.has(group)) {
                    out.add(group);
                }
            }
        }

        return [...out];
    }

    /**
     * The pending groups in dispatch order.
     * @returns The groups.
     */
    private ordered(): Group[] {
        return [...this.open].sort((a, b) => a.seq - b.seq);
    }

    /**
     * The pending groups the history lists, cancels and undoes, in dispatch order.
     * @returns The groups.
     */
    private listed(): Group[] {
        return this.ordered().filter((group) => !group.unlisted);
    }

    /**
     * A group as `pending` lists it.
     * @param group - The group.
     * @returns The frozen view.
     */
    private view(group: Group): PendingStep {
        group.view ??= Object.freeze({
            id: group.id,
            fact: frozenFact(group.fact),
            since: group.since,
            runIds: Object.freeze([]),
        });
        return group.view;
    }

    /**
     * Run `settle` once the change being made now has been derived. The lane is asked at the end
     * of the current synchronous work, when every write of it has been marked.
     * @param settle - What to run.
     */
    private afterPass(settle: () => void): void {
        queueMicrotask(() => {
            void this.lane.settled().then(settle);
        });
    }

    /** The pending list changed. */
    private changed(): void {
        this.changes++;
        this.note("pending");
    }

    /** Forget the record times of steps the history no longer has. */
    private prune(): void {
        if (this.steps.size <= this.history.length * 2) {
            return;
        }

        const kept = new Set(this.history.steps.map((step) => step.id));
        for (const id of this.steps.keys()) {
            if (!kept.has(id)) {
                this.steps.delete(id);
            }
        }
    }
}
