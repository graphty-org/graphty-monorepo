import PQueue from "p-queue";
import toposort from "toposort";

import { OBSOLESCENCE_RULES } from "../constants/obsolescence-rules";
import type { OperationCanceledEvent } from "../events";
import { GraphtyLogger, type Logger } from "../logging/GraphtyLogger.js";
import type { OperationMetadata, OperationProgress } from "../types/operations";
import type { EventManager } from "./EventManager";
import type { Manager } from "./interfaces";

// Constants for operation queue management
const PROGRESS_CANCELLATION_THRESHOLD = 90; // Progress threshold for respecting in-progress operations
const CLEANUP_DELAY_MS = 1000; // Delay before cleaning up operation progress tracking

interface ProgressContext {
    setProgress(percent: number): void;
    setMessage(message: string): void;
    setPhase(phase: string): void;
}

export interface OperationContext {
    signal: AbortSignal;
    progress: ProgressContext;
    id: string;
}

interface Operation {
    id: string;
    category: OperationCategory;
    execute: (context: OperationContext) => Promise<void> | void;
    abortController?: AbortController;
    metadata?: OperationMetadata;
    resolve?: (value: void | PromiseLike<void>) => void;
    reject?: (reason?: unknown) => void;
}

/** The kind of work a queued operation does, which the queue orders and obsoletes by. */
export type OperationCategory =
    | "style-init" // Initialize style template
    | "style-apply" // Apply styles to existing elements
    // One write to the session's style stack: add, update, remove, move, encode, highlight,
    // a template import. ITS OWN CATEGORY, and the reason is what a category is FOR: it is the
    // unit the obsolescence rules speak about, so two features sharing one category cannot be
    // given different rules. A style write is a standing instruction about how to paint whatever
    // the graph holds; an `algorithm-run` is a computation whose answer describes the data it
    // read. A load must cancel the second and must not touch the first, and while both were
    // called "algorithm-run" that was not expressible.
    | "style-edit" // Write to the session's style stack
    | "data-add" // Add nodes/edges
    | "data-remove" // Remove nodes/edges
    | "data-update" // Update node/edge properties
    | "layout-set" // Set layout engine
    | "layout-update" // Update layout positions
    | "algorithm-run" // Run graph algorithms
    | "camera-update" // Update camera position/mode
    // Switching between the 2D, 3D, VR and AR views. ITS OWN CATEGORY, for the same reason
    // `style-edit` is: a category is the unit the obsolescence rules speak about, so two features
    // that share one cannot be given different rules.
    //
    // A `camera-update` is a request about where the viewer STANDS -- a zoom-to-fit, a preset, an
    // animation -- and a new layout rightly cancels a pending one, because it was aimed at
    // positions that have moved. `layout-set` therefore obsoletes `camera-update`. A view-mode
    // switch is not that: it rebuilds every mesh, swaps a perspective camera for an orthographic
    // one and flattens the layout's third dimension, and it stays correct whatever the nodes do
    // next. While it shared the `camera-update` category, the ordinary thing a consumer writes --
    //
    //   element.viewMode = "2d";
    //   element.layout = "circular";
    //
    // -- queued the switch and then canceled it, and the element went on reporting "2d" from its
    // own property while the graph drew a perspective 3D scene. Reversing the two lines, or
    // setting the mode again a moment later, worked; nothing said why.
    | "view-mode" // Switch between the 2d, 3d, vr and ar views
    | "render-update"; // Update rendering settings

/**
 * One reading of the work an export or a screenshot is waiting behind, handed to their
 * `onProgress` option: `operations` queued or running (0 once the queue has drained), and the
 * `category` and `percent` (0 to 100) of the one running now, or null when none is.
 */
export interface PendingWorkProgress {
    /** Always `PENDING_WORK`. */
    readonly code: "PENDING_WORK";
    /** How much is left, and the running operation's category and percent. */
    readonly params: {
        /** How many operations are queued or running; 0 when none is left. */
        readonly operations: number;
        /** The running operation's category; null when none is running. */
        readonly category: OperationCategory | null;
        /** The running operation's progress, 0 to 100; null when none is running. */
        readonly percent: number | null;
    };
}

/**
 * Manages a queue of graph operations with dependency resolution and batching
 * Ensures operations execute in the correct order based on their dependencies
 */
export class OperationQueueManager implements Manager {
    private readonly queue: PQueue;
    private readonly pendingOperations = new Map<string, Operation>();
    private operationCounter = 0;
    private batchingEnabled = true;
    private readonly currentBatch = new Set<string>();
    private readonly logger: Logger = GraphtyLogger.getLogger(["graphty", "operation"]);

    // Progress tracking
    private readonly operationProgress = new Map<string, OperationProgress>();
    /** Who is watching the pending work: told on every start, finish and progress update. */
    private readonly workWatchers = new Set<() => void>();

    // Active operation controllers for cancellation
    private readonly activeControllers = new Map<string, AbortController>();

    // The delayed cleanups of finished operations. Cleared on dispose: each one holds this manager,
    // and through it the whole graph, until it fires (issue #3413).
    private readonly cleanupTimers = new Set<ReturnType<typeof setTimeout>>();

    // Track running vs queued operations
    private readonly runningOperations = new Map<string, Operation>();
    private readonly queuedOperations = new Map<string, Operation>();
    /**
     * Every operation by category, from when it is queued. An entry outlives its operation until
     * a lookup finds it in none of the maps above and drops it.
     */
    private readonly byCategory = new Map<string, Set<Operation>>();
    /** When each operation entered the map it is in now, which orders that map. */
    private readonly entered = new WeakMap<Operation, number>();
    private enteredCount = 0;

    // Track completed operation categories for cross-batch dependency resolution
    private readonly completedCategories = new Set<OperationCategory>();

    // Trigger system
    private readonly triggers = new Map<
        OperationCategory,
        ((metadata?: OperationMetadata) => {
            category: OperationCategory;
            execute: (context: OperationContext) => Promise<void> | void;
            description?: string;
        } | null)[]
    >();

    /**
     * Whether the graph has a layout engine, set by the graph; while it returns false, finished
     * operations do not trigger a layout update.
     */
    hasLayoutEngine?: () => boolean;

    // Dependency graph based on actual manager dependencies
    private static readonly CATEGORY_DEPENDENCIES: [OperationCategory, OperationCategory][] = [
        // Style must be initialized before applying
        ["style-apply", "style-init"],

        // Data operations depend on style being ready
        ["data-add", "style-init"],
        ["data-update", "style-init"],

        // Layout-set does NOT depend on data - it can create an empty layout engine
        // Data will be added to the layout engine when data-add runs later
        // ["layout-set", "data-add"], // REMOVED for stateless design

        // Layout-update DOES depend on data existing
        ["layout-update", "data-add"],
        // Layout-update depends on layout being set first
        ["layout-update", "layout-set"],

        // Algorithms depend on data
        ["algorithm-run", "data-add"],

        // Style application depends on algorithms (for calculated styles)
        ["style-apply", "algorithm-run"],

        // A style edit paints as part of committing, so when a load arrives beside it the rows
        // should exist first -- otherwise the edit repaints an empty graph and reports having
        // painted nothing, and only the load's own repaint makes the layer visible.
        ["style-edit", "data-add"],

        // Camera updates may depend on layout for zoom-to-fit
        ["camera-update", "layout-set"],

        // A view-mode switch rebuilds every node and edge mesh from the style the stack resolved,
        // so the style has to be there first. It deliberately depends on nothing else: it is
        // correct with no data, with no layout, and before either arrives.
        ["view-mode", "style-init"],

        // Render updates come last
        ["render-update", "style-apply"],
        ["render-update", "style-edit"],
        ["render-update", "data-add"],
        ["render-update", "layout-update"],
    ];

    // Post-execution triggers: operations that automatically trigger after other operations
    private static readonly POST_EXECUTION_TRIGGERS: Partial<Record<OperationCategory, OperationCategory[]>> = {
        "data-add": ["layout-update"],
        "data-remove": ["layout-update"],
        "data-update": ["layout-update"],
        "algorithm-run": ["style-apply"],
    };

    /**
     * Creates a new operation queue manager
     * @param eventManager - Event manager for emitting operation events
     * @param options - Queue configuration options
     * @param options.concurrency - Maximum concurrent operations (default: 1)
     * @param options.autoStart - Whether to auto-start the queue (default: true)
     * @param options.intervalCap - Maximum operations per interval
     * @param options.interval - Time interval in milliseconds
     */
    constructor(
        private readonly eventManager: EventManager,
        options: {
            concurrency?: number;
            autoStart?: boolean;
            intervalCap?: number;
            interval?: number;
        } = {},
    ) {
        const queueOptions: {
            concurrency?: number;
            autoStart?: boolean;
            intervalCap?: number;
            interval?: number;
        } = {
            concurrency: options.concurrency ?? 1, // Sequential by default
            autoStart: options.autoStart ?? true,
        };

        if (options.intervalCap !== undefined) {
            queueOptions.intervalCap = options.intervalCap;
        }

        if (options.interval !== undefined) {
            queueOptions.interval = options.interval;
        }

        this.queue = new PQueue(queueOptions);

        // Listen for queue events
        this.queue.on("active", () => {
            this.eventManager.emit("operation-queue-active", {
                size: this.queue.size,
                pending: this.queue.pending,
            });
        });

        this.queue.on("idle", () => {
            this.eventManager.emit("operation-queue-idle", {});
        });

        this.queue.on("active", this.tellWatchers);
        this.queue.on("next", this.tellWatchers);
    }

    /**
     * Initialize the operation queue manager
     */
    async init(): Promise<void> {
        // No initialization needed
    }

    /**
     * Dispose the operation queue and cancel all active operations
     */
    dispose(): void {
        // Cancel all active operations
        this.activeControllers.forEach((controller) => {
            controller.abort();
        });

        // A disposed graph is garbage at once, not a second after its last operation.
        this.cleanupTimers.forEach((timer) => {
            clearTimeout(timer);
        });
        this.cleanupTimers.clear();

        // Before the maps are emptied, because emptying them is what loses the resolvers.
        this.settleEveryOutstandingOperation();

        this.queue.clear();
        this.pendingOperations.clear();
        this.operationProgress.clear();
        this.workWatchers.clear();
        this.currentBatch.clear();
        this.activeControllers.clear();
        this.runningOperations.clear();
        this.byCategory.clear();
        this.queuedOperations.clear();
    }

    /**
     * Queue an operation for execution
     * Returns the operation ID
     * @param category - Category of the operation
     * @param execute - Function to execute for this operation
     * @param options - Optional metadata for the operation
     * @returns The unique operation ID
     */
    queueOperation(
        category: OperationCategory,
        execute: (context: OperationContext) => Promise<void> | void,
        options?: Partial<OperationMetadata>,
    ): string {
        const id = `op-${this.operationCounter++}`;
        const controller = new AbortController();

        // Initialize progress tracking with all fields
        this.operationProgress.set(id, {
            percent: 0,
            message: undefined,
            phase: undefined,
            startTime: Date.now(),
            lastUpdate: Date.now(),
        });

        const operation: Operation = {
            id,
            category,
            execute: async (ctx) => {
                const result = execute(ctx);
                if (result instanceof Promise) {
                    await result;
                }
            },
            abortController: controller,
            metadata: {
                ...options,
                timestamp: Date.now(),
            },
        };

        this.pendingOperations.set(id, operation);
        this.entered.set(operation, this.enteredCount++);
        this.activeControllers.set(id, controller);
        const sameCategory = this.byCategory.get(category) ?? new Set<Operation>();
        sameCategory.add(operation);
        this.byCategory.set(category, sameCategory);

        this.logger.debug("Operation queued", {
            id,
            category,
            description: options?.description,
        });

        this.currentBatch.add(id);

        // Apply obsolescence rules before scheduling
        this.applyObsolescenceRules(operation);

        // Schedule batch execution
        if (this.batchingEnabled) {
            // When batching is enabled, schedule batch execution on next microtask
            if (this.currentBatch.size === 1) {
                queueMicrotask(() => {
                    this.executeBatch();
                });
            }
        } else {
            // When batching is disabled, execute immediately
            queueMicrotask(() => {
                this.executeBatch();
            });
        }

        return id;
    }

    /**
     * Apply obsolescence rules for a new operation
     * @param newOperation - The new operation to check for obsolescence rules
     */
    private applyObsolescenceRules(newOperation: Operation): void {
        const { metadata } = newOperation;
        const defaultRule = OBSOLESCENCE_RULES[newOperation.category];
        // Only apply obsolescence if explicitly requested via metadata or default rules
        if (
            !metadata?.obsoletes &&
            !metadata?.shouldObsolete &&
            !metadata?.respectProgress &&
            !metadata?.skipRunning &&
            !defaultRule?.obsoletes
        ) {
            return;
        }

        // Get obsolescence rules from metadata or defaults
        const customObsoletes = metadata?.obsoletes ?? [];
        const defaultObsoletes = defaultRule?.obsoletes ?? [];

        const categoriesToObsolete = new Set([...customObsoletes, ...defaultObsoletes]);
        const shouldObsolete = metadata?.shouldObsolete;
        const skipRunning = metadata?.skipRunning ?? defaultRule?.skipRunning ?? false;
        const respectProgress = metadata?.respectProgress ?? defaultRule?.respectProgress ?? true;

        // Check all operations for obsolescence. With no `shouldObsolete`, only the operations of
        // the categories it obsoletes can be, so only those are looked at, in the same order: a
        // run of queued adds -- `addNode` in a loop -- would otherwise walk every add queued
        // before it, at every add.
        const allOperations = shouldObsolete
            ? [
                  ...this.pendingOperations.values(),
                  ...this.queuedOperations.values(),
                  ...(skipRunning ? [] : this.runningOperations.values()),
              ]
            : this.liveOf(categoriesToObsolete, skipRunning);

        for (const operation of allOperations) {
            // Skip if it's the same operation
            if (operation.id === newOperation.id) {
                continue;
            }

            // Category-based obsolescence, then the custom shouldObsolete function
            const shouldCancel =
                categoriesToObsolete.has(operation.category) ||
                (shouldObsolete?.({
                    category: operation.category,
                    id: operation.id,
                    metadata: operation.metadata,
                }) ??
                    false);

            // The queue's own follow-up work never cancels a caller's: a data write's triggered layout
            // update would otherwise swallow a `layout.rerun` queued behind the write (issue #11630).
            // Only a layout update against a layout update: what else a trigger obsoletes, it still does.
            const callersOwn =
                newOperation.category === "layout-update" &&
                operation.category === "layout-update" &&
                newOperation.metadata?.source === "trigger" &&
                operation.metadata?.source !== "trigger";
            if (shouldCancel && !callersOwn && !(respectProgress && this.nearlyDone(operation))) {
                this.obsolete(operation, newOperation);
            }
        }
    }

    /**
     * Whether a running operation is far enough along that it is not canceled.
     * @param operation - The operation.
     * @returns True when it is running and past the cancellation threshold.
     */
    private nearlyDone(operation: Operation): boolean {
        if (!this.runningOperations.has(operation.id)) {
            return false;
        }

        const progress = this.operationProgress.get(operation.id);
        return progress !== undefined && progress.percent >= PROGRESS_CANCELLATION_THRESHOLD;
    }

    /**
     * Cancel an operation a newer one made obsolete, and settle whoever awaits it.
     * @param operation - The obsolete operation.
     * @param newOperation - The operation that made it so.
     */
    private obsolete(operation: Operation, newOperation: Operation): void {
        const controller = this.activeControllers.get(operation.id);
        if (!controller || controller.signal.aborted) {
            return;
        }

        controller.abort();

        // Emit obsolescence event
        this.eventManager.emit("operation-obsoleted", {
            id: operation.id,
            category: operation.category,
            reason: `Obsoleted by ${newOperation.category} operation`,
            obsoletedBy: newOperation.id,
        });

        // Remove from pending/queued
        this.pendingOperations.delete(operation.id);
        this.queuedOperations.delete(operation.id);
        this.currentBatch.delete(operation.id);

        // AND SETTLE WHOEVER IS AWAITING IT. Aborting the controller stops the work;
        // it does not answer the caller. An operation dropped here never reaches
        // `executeOperation`, which is the only other place that settles, so without
        // this line `await graph.setViewMode("2d")` waits for ever whenever a second
        // view-mode switch arrives behind it -- no value, no error, no event the
        // caller can see. See `settleResolved` for why it resolves rather than throws.
        this.settleResolved(operation);
    }

    /**
     * Where an operation is, as {@link OperationQueueManager.liveOf} orders them: 0 pending,
     * 1 queued, 2 running, or -1 in none of them.
     * @param id - The operation's id.
     * @returns The rank.
     */
    private rankOf(id: string): number {
        if (this.pendingOperations.has(id)) {
            return 0;
        }

        if (this.queuedOperations.has(id)) {
            return 1;
        }

        return this.runningOperations.has(id) ? 2 : -1;
    }

    /**
     * The pending, queued and (unless `skipRunning`) running operations of some categories, in the
     * order the three maps hold them: pending, then queued, then running, each in the order it
     * entered that map. Drops the index entries of operations that are in none of them.
     * @param categories - The categories.
     * @param skipRunning - Whether to leave the running operations out.
     * @returns The operations.
     */
    private liveOf(categories: ReadonlySet<string>, skipRunning: boolean): Operation[] {
        const found: { operation: Operation; rank: number }[] = [];
        for (const category of categories) {
            const operations = this.byCategory.get(category) ?? new Set<Operation>();
            for (const operation of operations) {
                const rank = this.rankOf(operation.id);
                if (rank === -1) {
                    operations.delete(operation);
                } else if (rank < 2 || !skipRunning) {
                    found.push({ operation, rank });
                }
            }
        }

        const entered = (operation: Operation): number => this.entered.get(operation) ?? 0;
        found.sort((a, b) => a.rank - b.rank || entered(a.operation) - entered(b.operation));
        return found.map(({ operation }) => operation);
    }

    /**
     * Execute all operations in the current batch
     */
    private executeBatch(): void {
        // Get all operations in current batch
        const batchIds = Array.from(this.currentBatch);
        this.currentBatch.clear();

        const operations = batchIds
            .map((id) => this.pendingOperations.get(id))
            .filter((op): op is Operation => op !== undefined);

        if (operations.length > 0) {
            this.logger.debug("Executing operation batch", {
                operationCount: operations.length,
                categories: [...new Set(operations.map((op) => op.category))],
            });
        }

        // Remove from pending and add to queued
        batchIds.forEach((id) => {
            const op = this.pendingOperations.get(id);
            if (op) {
                this.queuedOperations.set(id, op);
                this.entered.set(op, this.enteredCount++);
            }

            this.pendingOperations.delete(id);
        });

        if (operations.length === 0) {
            return;
        }

        // Sort operations by dependency order
        const sortedOperations = this.sortOperations(operations);

        // Add to queue with p-queue's signal support
        for (const operation of sortedOperations) {
            // queue.add always returns a promise
            void this.queue
                .add(
                    async ({ signal }) => {
                        try {
                            const context: OperationContext = {
                                signal: signal ?? operation.abortController?.signal ?? new AbortController().signal,
                                progress: this.createProgressContext(operation.id, operation.category),
                                id: operation.id,
                            };
                            await this.executeOperation(operation, context);
                        } finally {
                            // Cleanup progress and controller after delay. Only the id is
                            // captured: the operation holds its work, and the work the graph.
                            const { id } = operation;
                            const timer = setTimeout(() => {
                                this.cleanupTimers.delete(timer);
                                this.operationProgress.delete(id);
                                this.activeControllers.delete(id);
                            }, CLEANUP_DELAY_MS);
                            this.cleanupTimers.add(timer);
                        }
                    },
                    {
                        signal: operation.abortController?.signal,
                    },
                )
                // p-queue rejects here only when the operation's signal aborted. Whoever aborted it
                // already said why: `obsolete()` emits `operation-obsoleted` with the operation that
                // replaced it, `cancelOperation()` and `clear()` emit `operation-canceled`, and a
                // disposed queue has nobody left to tell. Emitting again here reported every
                // obsoleted operation twice, and called a manual cancel an obsolescence.
                .catch(() => undefined);
        }

        // Emit batch complete event after all operations
        this.eventManager.emit("operation-batch-complete", {
            operationCount: sortedOperations.length,
            operations: sortedOperations.map((op) => ({
                id: op.id,
                category: op.category,
                description: op.metadata?.description,
            })),
        });
    }

    /**
     * Sort operations based on category dependencies
     * @param operations - Array of operations to sort
     * @returns Sorted array of operations in dependency order
     */
    private sortOperations(operations: Operation[]): Operation[] {
        // Group by category
        const operationsByCategory = new Map<OperationCategory, Operation[]>();
        operations.forEach((op) => {
            const ops = operationsByCategory.get(op.category) ?? [];
            ops.push(op);
            operationsByCategory.set(op.category, ops);
        });

        // Get unique categories
        const categories = Array.from(operationsByCategory.keys());

        // Build dependency edges for toposort
        const edges: [OperationCategory, OperationCategory][] = [];
        OperationQueueManager.CATEGORY_DEPENDENCIES.forEach(([dependent, dependency]) => {
            // Only add edge if:
            // 1. The dependent operation is in this batch
            // 2. The dependency hasn't already been completed in a previous batch
            // 3. The dependency is either in this batch OR needs to be waited for
            if (categories.includes(dependent) && !this.completedCategories.has(dependency)) {
                if (categories.includes(dependency)) {
                    // Both are in this batch - normal dependency
                    edges.push([dependency, dependent]); // toposort expects [from, to]
                }
                // If dependency is not in this batch and not completed, the dependent operation
                // may fail or produce incorrect results. In a truly stateless system, we should
                // either wait for the dependency or auto-queue it. For now, we allow it to proceed
                // and rely on the manager's internal checks (e.g., DataManager checking for styles).
            }
        });

        // Sort categories
        let sortedCategories: OperationCategory[];
        try {
            sortedCategories = toposort.array(categories, edges);
        } catch (error) {
            // Circular dependency detected - emit error event
            this.eventManager.emitGraphError(
                null,
                error instanceof Error ? error : new Error("Circular dependency detected"),
                "other",
                { categories, edges },
            );
            sortedCategories = categories; // Fallback to original order
        }

        // Flatten operations in sorted category order
        const sortedOperations: Operation[] = [];
        sortedCategories.forEach((category) => {
            const categoryOps = operationsByCategory.get(category) ?? [];
            sortedOperations.push(...categoryOps);
        });

        return sortedOperations;
    }

    /**
     * Execute a single operation
     * @param operation - The operation to execute
     * @param context - Execution context with abort signal and progress tracking
     */
    private async executeOperation(operation: Operation, context: OperationContext): Promise<void> {
        // Move from queued to running
        this.queuedOperations.delete(operation.id);
        this.runningOperations.set(operation.id, operation);
        this.entered.set(operation, this.enteredCount++);

        this.logger.debug("Operation started", {
            id: operation.id,
            category: operation.category,
            description: operation.metadata?.description,
        });

        this.eventManager.emit("operation-start", {
            id: operation.id,
            category: operation.category,
            description: operation.metadata?.description,
        });

        const startTime = performance.now();

        try {
            await operation.execute(context);

            // Mark as complete
            context.progress.setProgress(100);

            // Mark category as completed for cross-batch dependency resolution
            this.completedCategories.add(operation.category);

            const duration = performance.now() - startTime;

            this.logger.debug("Operation completed", {
                id: operation.id,
                category: operation.category,
                duration: duration.toFixed(2),
            });

            this.eventManager.emit("operation-complete", {
                id: operation.id,
                category: operation.category,
                duration,
            });

            // Resolve the operation's promise
            this.settleResolved(operation);

            // Trigger post-execution operations if not skipped
            if (!operation.metadata?.skipTriggers) {
                this.triggerPostExecutionOperations(operation);
            }
        } catch (error) {
            // WAS THIS OPERATION CANCELED, or did it fail? The question is answered by the
            // operation's own signal, not by the shape of the throw: a body that checks
            // `context.signal.aborted` and gives up throws whatever it likes, and a `fetch` deep
            // inside a body that ran to completion can raise an `AbortError` of its own that has
            // nothing to do with this queue. A canceled operation resolves and is not reported;
            // anything else is the caller's error and the graph's.
            const canceled = operation.abortController?.signal.aborted === true;

            if (canceled) {
                this.settleResolved(operation);
            } else {
                this.settleRejected(operation, error);
            }

            // The name of the error does not decide this either: an `AbortError` the body raised
            // itself, with the operation's signal untouched, is a failure like any other.
            if (!canceled) {
                this.handleOperationError(operation, error);
            }
        } finally {
            // Always remove from running operations
            this.runningOperations.delete(operation.id);
        }
    }

    /**
     * Answer whoever is awaiting this operation, and make sure nothing answers them twice.
     *
     * A CANCELED OPERATION RESOLVES. The element cancels an operation when a newer instruction
     * makes it redundant -- that is what the table in `src/constants/obsolescence-rules.ts` is --
     * so the work not happening is the element's own decision about the caller's own later
     * request, not a failure the caller has to handle. The graph's constructor depends on exactly
     * that: it queues the default `ngraph` layout expressly so that a consumer's own `layout`
     * can obsolete it, and a rejection there would print an error on the console of every page
     * that sets a layout, for the element doing precisely what it was built to do.
     *
     * The resolvers are dropped as they are called, so an operation that is canceled and then
     * finishes anyway, or is canceled twice, settles once.
     * @param operation - The operation nobody will hear from again.
     */
    private settleResolved(operation: Operation): void {
        const { resolve } = operation;

        operation.resolve = undefined;
        operation.reject = undefined;
        resolve?.();
    }

    /**
     * The failing half of {@link OperationQueueManager.settleResolved}: the operation ran and
     * threw, and the caller gets the error.
     * @param operation - The operation that failed.
     * @param error - What it threw.
     */
    private settleRejected(operation: Operation, error: unknown): void {
        const { reject } = operation;

        operation.resolve = undefined;
        operation.reject = undefined;
        reject?.(error);
    }

    /**
     * Settle every operation this manager still holds, for a queue that is being emptied or torn
     * down.
     *
     * `clear()` and `dispose()` abort the controllers and then drop the maps, and the resolvers
     * live in those maps -- so without this, tearing down a graph leaves every caller who awaited
     * an unfinished operation waiting for a graph that no longer exists.
     */
    private settleEveryOutstandingOperation(): void {
        for (const operation of this.pendingOperations.values()) {
            this.settleResolved(operation);
        }

        for (const operation of this.queuedOperations.values()) {
            this.settleResolved(operation);
        }

        for (const operation of this.runningOperations.values()) {
            this.settleResolved(operation);
        }
    }

    /**
     * Create progress context for an operation
     * @param id - Unique operation ID
     * @param category - Operation category
     * @returns Progress context for updating operation progress
     */
    private createProgressContext(id: string, category: OperationCategory): ProgressContext {
        return {
            setProgress: (percent: number) => {
                const progress = this.operationProgress.get(id);
                if (progress) {
                    progress.percent = percent;
                    progress.lastUpdate = Date.now();
                    this.emitProgressUpdate(id, category, progress);
                }
            },
            setMessage: (message: string) => {
                const progress = this.operationProgress.get(id);
                if (progress) {
                    progress.message = message;
                    progress.lastUpdate = Date.now();
                    this.emitProgressUpdate(id, category, progress);
                }
            },
            setPhase: (phase: string) => {
                const progress = this.operationProgress.get(id);
                if (progress) {
                    progress.phase = phase;
                    progress.lastUpdate = Date.now();
                    this.emitProgressUpdate(id, category, progress);
                }
            },
        };
    }

    /**
     * Emit progress update event
     * @param id - Operation ID
     * @param category - Operation category
     * @param progress - Current progress state
     */
    private emitProgressUpdate(id: string, category: OperationCategory, progress: OperationProgress): void {
        this.tellWatchers();
        this.eventManager.emit("operation-progress", {
            id,
            category,
            progress: progress.percent,
            message: progress.message,
            phase: progress.phase,
            duration: Date.now() - progress.startTime,
        });
    }

    /**
     * Handle operation errors
     * @param operation - The operation that failed
     * @param error - The error that occurred
     */
    private handleOperationError(operation: Operation, error: unknown): void {
        this.logger.error("Operation failed", error instanceof Error ? error : new Error(String(error)), {
            id: operation.id,
            category: operation.category,
            description: operation.metadata?.description,
        });

        this.eventManager.emitGraphError(null, error instanceof Error ? error : new Error(String(error)), "other", {
            operationId: operation.id,
            category: operation.category,
            description: operation.metadata?.description,
        });
    }

    private readonly tellWatchers = (): void => {
        this.workWatchers.forEach((watcher) => {
            watcher();
        });
    };

    /**
     * The work queued or running now, as the coded fact `onProgress` receives.
     * @returns How many operations are left, and the running one's category and percent.
     */
    pendingWork(): PendingWorkProgress {
        const [running] = this.runningOperations.values();
        return {
            code: "PENDING_WORK",
            params: {
                operations: this.currentBatch.size + this.queue.size + this.queue.pending,
                category: running?.category ?? null,
                percent: running === undefined ? null : (this.operationProgress.get(running.id)?.percent ?? 0),
            },
        };
    }

    /**
     * Report the pending work to `onProgress` now and on every operation start, finish and
     * progress update, until the returned function is called.
     * @param onProgress - Told each reading; a throw from it is logged, never passed to the queue.
     * @returns Stops the reports.
     */
    watchPendingWork(onProgress: (fact: PendingWorkProgress) => void): () => void {
        const watcher = (): void => {
            try {
                onProgress(this.pendingWork());
            } catch (error) {
                this.logger.warn("onProgress threw", { error: String(error) });
            }
        };
        this.workWatchers.add(watcher);
        watcher();
        return () => {
            this.workWatchers.delete(watcher);
        };
    }

    /**
     * Wait for all queued operations to complete
     */
    async waitForCompletion(): Promise<void> {
        // First, ensure any pending batch is queued
        if (this.currentBatch.size > 0) {
            this.executeBatch();
        }

        // Then wait for queue to be idle
        await this.queue.onIdle();
    }

    /**
     * Resolve once nothing is queued or running.
     *
     * The same wait as {@link OperationQueueManager.waitForCompletion}, under the name the
     * session's queue contract uses. Both exist so that this manager satisfies `RunQueue`
     * STRUCTURALLY, with no cast and no adapter: the session must be able to talk to the
     * renderer's queue without importing it, which is the whole reason that contract is shaped
     * the way it is.
     * @returns A promise that resolves when the queue is idle.
     */
    async settled(): Promise<void> {
        return this.waitForCompletion();
    }

    /**
     * Whether an operation is queued, about to be, or running: what
     * {@link OperationQueueManager.waitForCompletion} waits for, asked without waiting.
     *
     * Not an operation held by an open `batchOperations()` callback: it runs only when the batch
     * closes, so a settle wait made inside the batch that counted it would wait for ever, and
     * `waitForCompletion` does not wait for it either.
     * @returns True until the queue is idle.
     */
    get hasWork(): boolean {
        return this.currentBatch.size > 0 || this.queue.size > 0 || this.queue.pending > 0;
    }

    /**
     * Get queue statistics
     * @returns Current queue state including pending operations, size, and pause status
     */
    getStats(): {
        /** Operations running now. */
        pending: number;
        /** Operations waiting to start. */
        size: number;
        /** Whether the queue is paused and starts nothing new. */
        isPaused: boolean;
    } {
        return {
            pending: this.queue.pending,
            size: this.queue.size,
            isPaused: this.queue.isPaused,
        };
    }

    /**
     * Pause/resume queue execution
     */
    pause(): void {
        this.queue.pause();
    }

    /**
     * Resume queue execution after being paused
     */
    resume(): void {
        this.queue.start();
    }

    /**
     * Tell listeners an operation was aborted: `operation-canceled`, then the same event under its
     * deprecated British name `operation-canceled` (code `"canceled"`), sent until the next major.
     * @param id - The operation's id.
     * @param code - Why it was aborted.
     */
    private emitCanceled(id: string, code: OperationCanceledEvent["code"]): void {
        this.eventManager.emit("operation-canceled", {
            type: "operation-canceled",
            id,
            code,
        } satisfies OperationCanceledEvent);
    }

    /**
     * Clear all pending operations
     */
    clear(): void {
        // Cancel every operation that has not finished. A finished one keeps its controller until
        // its cleanup runs, and is not canceled: its work is done.
        this.activeControllers.forEach((controller, id) => {
            if (!controller.signal.aborted && this.rankOf(id) !== -1) {
                controller.abort();
                this.emitCanceled(id, "queue-cleared");
            }
        });

        // Before the maps are emptied; see `settleEveryOutstandingOperation`.
        this.settleEveryOutstandingOperation();

        this.queue.clear();
        this.pendingOperations.clear();
        this.currentBatch.clear();
        this.runningOperations.clear();
        this.byCategory.clear();
        this.queuedOperations.clear();
    }

    /**
     * Disable batching (execute operations immediately)
     */
    disableBatching(): void {
        this.batchingEnabled = false;
    }

    /**
     * Enable batching to group operations before execution
     */
    enableBatching(): void {
        this.batchingEnabled = true;
    }

    /**
     * Queue an operation and get a promise for its completion
     * @param category - Category of the operation
     * @param execute - Function to execute for this operation
     * @param options - Optional metadata for the operation
     * @returns Promise that resolves when the operation completes
     */
    queueOperationAsync(
        category: OperationCategory,
        execute: (context: OperationContext) => Promise<void> | void,
        options?: Partial<OperationMetadata>,
    ): Promise<void> {
        const id = this.queueOperation(category, execute, options);
        const operation =
            this.pendingOperations.get(id) ?? this.queuedOperations.get(id) ?? this.runningOperations.get(id);

        if (!operation) {
            // The operation was gone before the resolvers could be hung on it, which means it was
            // canceled. Attaching them to nothing and returning the promise anyway is what used
            // to leave the caller waiting for ever.
            return Promise.resolve();
        }

        // Create promise that resolves when this specific operation completes
        const promise = new Promise<void>((resolve, reject) => {
            // Store resolvers with the operation
            operation.resolve = resolve;
            operation.reject = reject;
        });

        this.executeBatch();
        return promise;
    }

    /**
     * Get the AbortController for a specific operation
     * @param operationId - ID of the operation
     * @returns The AbortController or undefined if not found
     */
    getOperationController(operationId: string): AbortController | undefined {
        return this.activeControllers.get(operationId);
    }

    /**
     * Cancel a specific operation
     * @param operationId - ID of the operation to cancel
     * @returns True if the operation was canceled, false otherwise
     */
    cancelOperation(operationId: string): boolean {
        const controller = this.activeControllers.get(operationId);
        // A finished operation keeps its controller until its cleanup runs; it is not canceled.
        if (controller && !controller.signal.aborted && this.rankOf(operationId) !== -1) {
            controller.abort();

            // One that has not started never reaches `executeOperation`, the only other place that
            // settles: drop it and answer whoever awaits it, as `obsolete` does, or they wait for ever.
            const waiting = this.pendingOperations.get(operationId) ?? this.queuedOperations.get(operationId);
            if (waiting !== undefined) {
                this.pendingOperations.delete(operationId);
                this.queuedOperations.delete(operationId);
                this.currentBatch.delete(operationId);
                this.settleResolved(waiting);
            }

            this.emitCanceled(operationId, "canceled");

            return true;
        }

        return false;
    }

    /**
     * Mark a category as completed (for satisfying cross-batch dependencies)
     * This is useful when a category's requirements are met through other means
     * (e.g., style-init is satisfied by constructor initialization)
     * @param category - The operation category to mark as completed
     */
    markCategoryCompleted(category: OperationCategory): void {
        this.completedCategories.add(category);
    }

    /**
     * Clear completed status for a category
     * This is useful when a category needs to be re-executed
     * (e.g., setStyleTemplate is called explicitly, overriding initial styles)
     * @param category - The operation category to clear
     */
    clearCategoryCompleted(category: OperationCategory): void {
        this.completedCategories.delete(category);
    }

    /**
     * Cancel all operations of a specific category: pending, queued and running.
     * @param category - The operation category to cancel
     * @returns Number of operations canceled
     */
    cancelByCategory(category: OperationCategory): number {
        let canceledCount = 0;

        // Running ones too: only looking at the pending ones left a running camera animation going
        // after the camera was placed elsewhere, and it then moved the camera off that placement.
        for (const operation of this.liveOf(new Set([category]), false)) {
            if (this.cancelOperation(operation.id)) {
                canceledCount++;
            }
        }

        return canceledCount;
    }

    /**
     * Get current progress for an operation
     * @param operationId - ID of the operation
     * @returns Progress information or undefined if not found
     */
    getOperationProgress(operationId: string): OperationProgress | undefined {
        return this.operationProgress.get(operationId);
    }

    /**
     * Get all active operation IDs
     * @returns Array of active operation IDs
     */
    getActiveOperations(): string[] {
        return Array.from(this.activeControllers.keys());
    }

    /**
     * Register a custom trigger for a specific operation category
     * @param category - Operation category to trigger on
     * @param trigger - Function that returns trigger configuration or null
     */
    registerTrigger(
        category: OperationCategory,
        trigger: (metadata?: OperationMetadata) => {
            category: OperationCategory;
            execute: (context: OperationContext) => Promise<void> | void;
            description?: string;
        } | null,
    ): void {
        if (!this.triggers.has(category)) {
            this.triggers.set(category, []);
        }

        const triggerArray = this.triggers.get(category);
        if (triggerArray) {
            triggerArray.push(trigger);
        }
    }

    /**
     * Trigger post-execution operations based on the completed operation
     * @param operation - The completed operation that may trigger other operations
     */
    private triggerPostExecutionOperations(operation: Operation): void {
        // Check for default triggers
        const defaultTriggers = OperationQueueManager.POST_EXECUTION_TRIGGERS[operation.category];

        // Check for custom triggers
        const customTriggers = this.triggers.get(operation.category) ?? [];

        // Process default triggers
        if (defaultTriggers) {
            for (const triggerCategory of defaultTriggers) {
                // Check prerequisites
                if (triggerCategory === "layout-update" && this.hasLayoutEngine && !this.hasLayoutEngine()) {
                    continue; // Skip if no layout engine
                }

                // Queue the triggered operation
                this.fireAndForget(this.queueTriggeredOperation(triggerCategory));
            }
        }

        // Process custom triggers
        for (const trigger of customTriggers) {
            const result = trigger(operation.metadata);
            if (result) {
                // Queue the custom triggered operation
                this.fireAndForget(this.queueTriggeredOperation(result.category, result.execute, result.description));
            }
        }
    }

    /**
     * Watch work nobody awaited, so a trigger that fails is reported rather than dropped.
     *
     * A trigger is the element's own follow-up work -- repaint the stack after a load, reposition
     * the nodes after a data change -- and no caller holds its promise. Discarding that promise
     * with `void` meant a repaint that threw reached nobody: not the host, not
     * `emitGraphError`, only the page's unhandled-rejection channel, where it reads as a stray
     * error with no graph attached to it. Being canceled is the ordinary end of such an
     * operation -- a second load arrives and the repaint queued behind the first is not wanted --
     * so an abort passes in silence and everything else is reported as the graph's own error.
     * @param work - The promise nobody is holding.
     */
    private fireAndForget(work: Promise<void>): void {
        void work.catch((error: unknown) => {
            if (error instanceof Error && error.name === "AbortError") {
                return;
            }

            this.eventManager.emitGraphError(null, error instanceof Error ? error : new Error(String(error)), "other", {
                component: "OperationQueueManager.trigger",
            });
        });
    }

    /**
     * Queue a triggered operation
     * @param category - Category of the triggered operation
     * @param execute - Optional execution function
     * @param description - Optional description of the operation
     */
    private async queueTriggeredOperation(
        category: OperationCategory,
        execute?: (context: OperationContext) => Promise<void> | void,
        description?: string,
    ): Promise<void> {
        // Default execute function for layout-update
        if (!execute && category === "layout-update") {
            execute = (context: OperationContext) => {
                // This will be implemented by the Graph/LayoutManager
                context.progress.setMessage("Updating layout positions");
            };
        }

        if (!execute) {
            return; // No execute function provided
        }

        // Queue the operation
        await this.queueOperationAsync(category, execute, {
            description: description ?? `Triggered ${category}`,
            source: "trigger",
            skipTriggers: true, // Prevent trigger loops
        });
    }
}
