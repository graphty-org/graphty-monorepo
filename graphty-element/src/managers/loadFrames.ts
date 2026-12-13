/**
 * Frames between the chunks of a load: the first chunk's nodes are drawn before the rest are read
 * in, and a long load keeps drawing (and answering input) while it runs.
 */

/** How long a load reads chunks before it lets a frame be drawn. */
const LOAD_SLICE_MS = 50;

/**
 * Whether a frame is coming: a render loop runs in a window that shows.
 * @param rendering - Whether the scene's render loop runs.
 * @returns True when a frame will be drawn.
 */
function framesComing(rendering: boolean): boolean {
    return (
        rendering &&
        typeof requestAnimationFrame === "function" &&
        typeof document !== "undefined" &&
        document.visibilityState !== "hidden"
    );
}

/**
 * Settles once the frame after this one has been drawn and painted, so the work after it does not
 * hold that paint back; undefined where no frame is coming (no render loop, no window, a hidden
 * page), so a load there runs straight through.
 * @param rendering - Whether the scene's render loop runs.
 * @returns The wait, or undefined.
 */
export function afterNextFrame(rendering: boolean): Promise<void> | undefined {
    if (!framesComing(rendering)) {
        return undefined;
    }

    return new Promise((resolve) => {
        let done = false;
        const resume = (): void => {
            if (!done) {
                done = true;
                document.removeEventListener("visibilitychange", resume);
                resolve();
            }
        };
        // A page hidden meanwhile draws no frame until it shows again: the load carries on unseen.
        document.addEventListener("visibilitychange", resume);
        // The render loop's own callback was queued a frame earlier, so this one runs after the
        // scene is drawn; the message lets the browser paint before the next chunk is read.
        requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = (): void => {
                channel.port1.close();
                resume();
            };
            channel.port2.postMessage(null);
        });
    });
}

/**
 * How many times longer than the last pause a load reads before it pauses again. A pause over a large graph costs
 * the graph as well as the rows just read (the freeze its paint reads, a frame over every mesh), so a pause for each
 * slice as long as itself spent a third of a 1,000,000-edge load on that fixed cost (issue #11665).
 */
const READ_PER_PAUSE = 2;

/**
 * The longest a load reads on {@link READ_PER_PAUSE}'s account: a pause also costs the rows read before it, so a slice
 * twice as long as a long pause makes the next pause longer still, and the reader waits seconds between updates.
 */
const MOST_READ_MS = 2500;

/** The most frames a pause waits for the paint of the rows just read to reach the canvas. */
const MOST_FRAMES = 30;

/** What a load's pause waits on besides the frame. */
export interface LoadPauseHost {
    /** Whether the scene's render loop runs. */
    readonly rendering: boolean;
    /** Settles once the pass that paints the rows just read has run. */
    painted?(): Promise<void>;
    /** Whether a frame drawn now is held back, the paint of those rows not yet applied. */
    held?(): boolean;
}

/**
 * The pause a load takes after a chunk: until a frame shows what is in after its first chunk, so
 * the first nodes show at once, and then again whenever it has read for {@link LOAD_SLICE_MS}, or
 * for {@link READ_PER_PAUSE} times as long as the last pause took if that was longer (up to
 * {@link MOST_READ_MS}, and never less than the pause itself): a frame of a large graph can take
 * seconds (a software-rendered GPU), a load never spends longer drawing than reading (#10741), and
 * one whose pauses are short spends a third of its time on them at most (#11665).
 * No frame is drawn while a row waits for its paint, and a frame applies only so much paint, so
 * the pause waits for the pass that paints the rows and then frame by frame until one is drawn.
 * @returns The pause to take after each chunk, told how many chunks are in.
 */
export function loadSlicer(): (chunks: number, host: LoadPauseHost) => Promise<void> | undefined {
    let resumed = 0;
    let lastPause = 0;
    return (chunks, host) => {
        const slice = Math.max(LOAD_SLICE_MS, lastPause, Math.min(READ_PER_PAUSE * lastPause, MOST_READ_MS));
        if ((chunks > 1 && performance.now() - resumed < slice) || !framesComing(host.rendering)) {
            return undefined;
        }

        const drawn = async (): Promise<void> => {
            const pausedAt = performance.now();
            // A turn first, so the pass the chunk's writes start is the one waited for.
            await Promise.resolve();
            await host.painted?.();
            // ponytail: at most MOST_FRAMES frames, so a paint that never lands cannot stall the load.
            for (let frames = 0; frames < MOST_FRAMES; frames++) {
                const frame = afterNextFrame(host.rendering);
                if (frame === undefined) {
                    break;
                }
                await frame;
                if (host.held?.() !== true) {
                    break;
                }
            }
            resumed = performance.now();
            lastPause = resumed - pausedAt;
        };
        return drawn();
    };
}
