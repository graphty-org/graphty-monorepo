/**
 * @file The one record of work that will still change the picture (issue #3546).
 *
 * "The picture is final" used to be a hand-kept AND of checks in UpdateManager, copied into the
 * timeout message, and every new kind of asynchronous work (a basemap import, a tile, a node's
 * picture) escaped it until someone added it by hand. Here every source of such work is entered
 * once, in one of two ways:
 *
 * - a token: `begin()` when the work starts, the returned release when it ends (`track()` does
 *   both around a promise). For work with a start and an end: a module import, a download, a decode.
 * - a watch: a live question asked every time completion is asked. For state that is already
 *   kept somewhere (a running layout, a queued repaint, a texture cache's loading flag).
 *
 * And one picture counter, the epoch: every change to the picture, and every token released (its
 * work has landed), moves it on. A frame is final only when nothing here is pending AND it was
 * drawn at the current epoch; UpdateManager asks both live, when a frame is drawn and when a wait
 * asks, never from a flag cached at the end of a pass.
 *
 * Asynchronous entry points in graphty-element's source are inventoried by
 * test/managers/pending-work-inventory.test.ts, which fails on one that is neither entered here nor
 * said to change nothing on the canvas.
 */

/**
 * What a piece of work holds back. `picture`: the frame on screen is not final while it runs (a
 * tile, a repaint, a layout). `wait`: the frame on screen is final about the graph it shows, but
 * a wait for the final picture still waits for it, because it is going to change the graph (a
 * queued operation).
 */
export type PendingScope = "picture" | "wait";

/** One thing the picture still waits for: what kind of work, and why, in a consumer's words. */
export interface PendingItem {
    /** The kind of work, e.g. `"layout"`, `"basemap"`, `"shader"`. */
    readonly kind: string;
    /** One phrase naming what is unfinished, for the message a timed-out wait carries. */
    readonly reason: string;
    /** What it holds back; see {@link PendingScope}. */
    readonly scope: PendingScope;
}

/** The record of the graph drawing into each scene; see {@link pendingWorkOf}. */
const RECORDS = new WeakMap<object, PendingWork>();

/**
 * The record of pending work of the graph drawing into a scene, for code that knows only its
 * scene (a mesh drawing, a render pass). Set by that graph's UpdateManager.
 * @param scene - The scene.
 * @returns The record, or undefined when no graph draws into the scene.
 */
export function pendingWorkOf(scene: object): PendingWork | undefined {
    return RECORDS.get(scene);
}

/**
 * Make a record the one {@link pendingWorkOf} finds for a scene.
 * @param scene - The scene.
 * @param work - The record of the graph drawing into it.
 */
export function attachPendingWork(scene: object, work: PendingWork): void {
    RECORDS.set(scene, work);
}

/**
 * Hold a token on a scene's record while a promise runs; the promise alone when no graph draws
 * into the scene.
 * @param scene - The scene the work draws into.
 * @param kind - The kind of work.
 * @param reason - What is unfinished while it runs.
 * @param work - The work.
 * @returns The same promise's result.
 */
export function trackOnScene<T>(scene: object, kind: string, reason: string, work: Promise<T>): Promise<T> {
    return pendingWorkOf(scene)?.track(kind, reason, work) ?? work;
}

/** A watch: state kept elsewhere, asked live. */
interface Watch extends PendingItem {
    readonly pending: () => boolean;
    /** How to wait for it without a frame, when it can be; see {@link PendingWork.settled}. */
    readonly settled?: () => Promise<unknown>;
}

/** The record of pending picture work; see the file comment. */
export class PendingWork {
    #epoch = 0;
    #content = 0;
    #released = 0;
    #nextToken = 0;
    readonly #open = new Map<number, PendingItem>();
    /** In the order they were entered: the first pending one names the reason. */
    readonly #watches = new Set<Watch>();
    readonly #listeners = new Set<() => void>();
    /**
     * Whether the camera turned by itself on the last pass (`camera.autoRotate`): it never comes to
     * rest, so nothing waits for work that only a rest ends.
     */
    cameraTurnsByItself = false;

    /**
     * The picture counter: moved on by every change to the picture and every token released.
     * @returns The current epoch.
     */
    get epoch(): number {
        return this.#epoch;
    }

    /**
     * How many tokens have been released: moved on only when a piece of work lands, never by a
     * pass saying the picture is still changing, as the epoch is.
     * @returns The count; it only grows.
     */
    get released(): number {
        return this.#released;
    }

    /**
     * The content counter: moved on as the epoch is, except by {@link PendingWork.viewChanged}. While it stands
     * still, the scene draws what it drew before from another place, so an answer about its meshes -- whether
     * every one has its shader -- still holds.
     * @returns The current count.
     */
    get contentEpoch(): number {
        return this.#content;
    }

    /** Say that the picture changed, so a frame drawn before now is no longer the final one. */
    changed(): void {
        this.#content++;
        this.viewChanged();
    }

    /**
     * Say that only the view changed -- the camera moved, or node sizes followed it -- so a frame drawn before now
     * is no longer the final one, but the meshes, materials and effects drawn are the ones drawn before.
     */
    viewChanged(): void {
        this.#epoch++;
        for (const listener of this.#listeners) {
            listener();
        }
    }

    /**
     * Start a piece of work that will change the picture.
     * @param kind - The kind of work.
     * @param reason - What is unfinished while it runs.
     * @param scope - What it holds back; the picture by default.
     * @returns The release: call it once the work has landed (or failed); later calls do nothing.
     */
    begin(kind: string, reason: string, scope: PendingScope = "picture"): () => void {
        const token = this.#nextToken++;
        this.#open.set(token, { kind, reason, scope });
        return () => {
            // The work landed: the frame before it does not show it, whatever else holds.
            if (this.#open.delete(token)) {
                this.#released++;
                this.changed();
            }
        };
    }

    /**
     * Hold a token while a promise runs.
     * @param kind - The kind of work.
     * @param reason - What is unfinished while it runs.
     * @param work - The work.
     * @param scope - What it holds back; the picture by default.
     * @returns The same promise's result.
     */
    async track<T>(kind: string, reason: string, work: Promise<T>, scope: PendingScope = "picture"): Promise<T> {
        const release = this.begin(kind, reason, scope);
        try {
            return await work;
        } finally {
            release();
        }
    }

    /**
     * Enter state kept elsewhere that says whether work is still on its way.
     * @param kind - The kind of work.
     * @param reason - What is unfinished while it says so; a function is asked each time the reason is read, so the
     *     message of a wait that gave up names what was unfinished then.
     * @param pending - Asked live, every time completion is asked; must be cheap and must not throw.
     * @param scope - What it holds back; the picture by default.
     * @param settled - For `wait` work that ends without a frame (a queue draining, a style pass):
     *     settles once the work pending when it was called has ended, so {@link PendingWork.settled}
     *     can wait for it. Absent, only a pass or a drawn frame asks again.
     * @returns Removes the watch.
     */
    watch(
        kind: string,
        reason: string | (() => string),
        pending: () => boolean,
        scope: PendingScope = "picture",
        settled?: () => Promise<unknown>,
    ): () => void {
        const entry: Watch = {
            kind,
            get reason() {
                return typeof reason === "string" ? reason : reason();
            },
            pending,
            scope,
            settled,
        };
        this.#watches.add(entry);
        return () => {
            if (this.#watches.delete(entry)) {
                this.changed();
            }
        };
    }

    /**
     * The first thing still pending: an open token first, then the watches in the order they were
     * entered.
     * @param scope - `picture` asks only what holds the frame; `wait` asks everything.
     * @returns The item, or null when nothing is pending.
     */
    firstPending(scope: PendingScope = "picture"): PendingItem | null {
        const counts = (item: PendingItem): boolean => scope === "wait" || item.scope === "picture";
        for (const item of this.#open.values()) {
            if (counts(item)) {
                return item;
            }
        }

        for (const entry of this.#watches) {
            if (counts(entry) && entry.pending()) {
                return entry;
            }
        }

        return null;
    }

    /**
     * Whether work of one kind is still on its way: an open token of that kind, or a watch of it
     * that says so.
     * @param kind - The kind of work, e.g. `"shader"`.
     * @returns True while such work is pending.
     */
    isPending(kind: string): boolean {
        for (const item of this.#open.values()) {
            if (item.kind === kind) {
                return true;
            }
        }

        for (const entry of this.#watches) {
            if (entry.kind === kind && entry.pending()) {
                return true;
            }
        }

        return false;
    }

    /**
     * Wait until no `wait` work that ends without a frame is pending: an open `wait` token until it
     * is released, and a `wait` entry given a `settled` promise until it says nothing is pending.
     * Asked again after each, so work one of them starts is waited for too. Work only a drawn frame
     * ends (the picture, the label counts) is the frame's: `waitForSettled()` waits for this alone,
     * `waitForStableFrame()` for this and then for the frame.
     * @returns Settles once nothing of the kind is pending.
     */
    async settled(): Promise<void> {
        for (;;) {
            if ([...this.#open.values()].some((item) => item.scope === "wait")) {
                // A release moves the counter and tells the listeners: ask again then.
                await new Promise<void>((resolve) => {
                    const stop = this.onChange(() => {
                        stop();
                        resolve();
                    });
                });
                continue;
            }

            const entry = [...this.#watches].find(
                (each) => each.scope === "wait" && each.settled !== undefined && each.pending(),
            );
            if (entry?.settled === undefined) {
                return;
            }

            await entry.settled();
        }
    }

    /**
     * Whether everything that holds the frame and is still pending is of one of these kinds.
     * @param kinds - The kinds of work allowed to be pending.
     * @returns True when no open token or pending watch of another kind holds the frame.
     */
    pendingOnly(kinds: ReadonlySet<string>): boolean {
        for (const item of this.#open.values()) {
            if (item.scope === "picture" && !kinds.has(item.kind)) {
                return false;
            }
        }

        for (const entry of this.#watches) {
            if (entry.scope === "picture" && !kinds.has(entry.kind) && entry.pending()) {
                return false;
            }
        }

        return true;
    }

    /**
     * Whether nothing that holds the frame is pending.
     * @returns True when no such token is open and no such watch says work is on its way.
     */
    get idle(): boolean {
        return this.firstPending("picture") === null;
    }

    /**
     * Call back on every change to the picture and every release, so a waiter asks again.
     * @param listener - Called synchronously; must not throw.
     * @returns Stops listening.
     */
    onChange(listener: () => void): () => void {
        this.#listeners.add(listener);
        return () => {
            this.#listeners.delete(listener);
        };
    }
}
