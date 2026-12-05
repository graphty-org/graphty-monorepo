/**
 * @file Giving the host its thread back between slices of work, and work kept for a turn when none is out.
 *
 * A pass that yields mid-way (a repaint, a filter, a search) gives that turn to input and drawing. Work
 * made ahead for later -- the copies a draft build keeps for the next one -- must not take it: it waits
 * until no pass has yielded a turn it has not had back, so it is never done in the middle of one, nor
 * counted as part of one.
 */

/** Turns handed to the host and not yet back. */
let away = 0;

/**
 * Hand the host the thread for one task, so input and drawing run between two slices.
 * @returns Settles on the next task.
 */
export function nextTask(): Promise<void> {
    away++;
    return new Promise<void>((resolve) => {
        setTimeout(() => {
            away--;
            resolve();
        }, 0);
    });
}

/**
 * Do some work once the current task is done and no pass is waiting on a turn it handed back; until
 * then it goes to the back of the queue again.
 * @param work - The work.
 */
export function whenIdle(work: () => void): void {
    const timer: unknown = setTimeout(() => {
        if (away > 0) {
            whenIdle(work);
            return;
        }
        work();
    }, 0);
    // In Node, the idle work keeps no process alive.
    (timer as { unref?: () => void }).unref?.();
}

/**
 * The longest {@link idleTime} waits for the browser to report idle time. A page that draws every
 * frame and fills each one (a large graph on a software renderer) reports none, and work made ahead
 * must still finish: past this wait it takes one turn, so it never takes more than one turn in this
 * long, where a chain of plain tasks took every turn between two frames.
 */
const IDLE_WAIT_MS = 100;

/**
 * Wait for the browser's idle time (`requestIdleCallback`): after a frame is drawn and before the
 * next one is due, so work made ahead does not run between an input and the frames that answer it.
 * Where there is none (Node), the next task.
 * @returns Settles in idle time, or after {@link IDLE_WAIT_MS} without any.
 */
export function idleTime(): Promise<void> {
    const { requestIdleCallback } = globalThis as {
        requestIdleCallback?: (callback: () => void, options: { timeout: number }) => number;
    };
    return new Promise<void>((resolve) => {
        if (requestIdleCallback === undefined) {
            setTimeout(resolve, 0);
            return;
        }
        requestIdleCallback(
            () => {
                resolve();
            },
            { timeout: IDLE_WAIT_MS },
        );
    });
}
