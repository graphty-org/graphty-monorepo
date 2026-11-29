/**
 * @file What hovering a node that a running force layout moves under a still pointer costs a frame, at 50,000 and
 * 100,000 nodes on both render paths (issue #10553).
 *
 * The pointer rests on the middle of the canvas while the layout runs, and the next frames are timed: the element's
 * re-pick under the still pointer (`UpdateManager.hoverUnderStillPointer`, absent before it existed), `Graph.update`
 * and the scene's draw, each per frame, and the re-pick also per frame that ran a check, with how many checks asked a
 * pick and how many times the hovered node changed though the pointer never moved.
 *
 * Numbers go to the console as `[still-pointer-hover]` lines; nothing about speed is asserted. It runs only with
 * `GRAPHTY_BROWSER_GPU` set, since software rendering at these sizes measures the rasterizer:
 *
 *     GRAPHTY_BROWSER_GPU=nvidia npx vitest run --project=browser-bench test/browser/still-pointer-hover.bench.test.ts
 */
import "../../src/graphty-element";

import { erdosRenyiGnmGraph } from "@graphty/graph-samples/generators";
import { afterEach, describe, it } from "vitest";

import type { Graphty } from "../../index.js";
import type { RenderPath } from "../../src/meshes/NodeBatch";
import * as nodeBehavior from "../../src/NodeBehavior";
import { hover, nextFrame } from "../helpers/real-input";

const GPU = ((import.meta.env as Record<string, string | undefined>).GRAPHTY_BROWSER_GPU ?? "") !== "";
const WARM_FRAMES = 20;
const TIMED_FRAMES = 150;
const CASES: { path: RenderPath; count: number }[] = [
    { path: "objects", count: 50_000 },
    { path: "objects", count: 100_000 },
    { path: "batched", count: 50_000 },
    { path: "batched", count: 100_000 },
];

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/** Per-frame times of one wrapped call, in ms, one entry per frame (0 for a frame it did not run in). */
interface Timed {
    frame: number;
    readonly perFrame: number[];
    calls: number;
}

/**
 * Wrap `owner[key]` so each call's time is added to the current frame's entry.
 * @param owner - The object.
 * @param key - The method.
 * @param into - Where the times go.
 * @returns False when there is no such method.
 */
function timeCalls(owner: Record<string, unknown>, key: string, into: Timed): boolean {
    const original = owner[key] as ((...args: unknown[]) => unknown) | undefined;
    if (typeof original !== "function") {
        return false;
    }

    owner[key] = function (this: unknown, ...args: unknown[]): unknown {
        const start = performance.now();
        try {
            return original.apply(this, args);
        } finally {
            into.perFrame[into.frame] = (into.perFrame[into.frame] ?? 0) + performance.now() - start;
            into.calls += 1;
        }
    };
    return true;
}

/**
 * The median and 95th percentile of some numbers.
 * @param values - The numbers.
 * @returns Both, formatted in ms.
 */
function spread(values: readonly number[]): string {
    const sorted = [...values].sort((a, b) => a - b);
    const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
    const mean = sorted.reduce((sum, v) => sum + v, 0) / Math.max(1, sorted.length);
    return `median ${at(0.5).toFixed(3)} p95 ${at(0.95).toFixed(3)} mean ${mean.toFixed(3)} ms`;
}

describe.skipIf(!GPU)("a still pointer over a running force layout", () => {
    for (const { path, count } of CASES) {
        it(`${path}, ${String(count)} nodes`, async () => {
            (globalThis as { __GRAPHTY_STRICT_STATE__?: boolean }).__GRAPHTY_STRICT_STATE__ = false;
            const element: Graphty = document.createElement("graphty-element");
            element.renderPath = path;
            element.limits = { renderCeiling: count };
            element.layout = "fixed";
            element.style.display = "block";
            element.style.width = "400px";
            element.style.height = "400px";
            document.body.appendChild(element);
            cleanups.push(() => {
                element.remove();
            });
            await element.updateComplete;
            const sample = erdosRenyiGnmGraph({ n: count, m: 2 * count, seed: 3 });
            await element.session.data.importColumns({ nodeCount: count, sources: sample.src, targets: sample.dst });
            await element.waitForStableFrame();
            const { graph } = element;
            await graph.setLayout("ngraph", { seed: 1 });
            const box = element.getBoundingClientRect();
            await hover(element, { x: box.width / 2, y: box.height / 2 });
            for (let i = 0; i < WARM_FRAMES; i++) {
                await nextFrame();
            }

            const internals = graph as unknown as Record<string, unknown>;
            const updates = internals.updateManager as Record<string, unknown>;
            const repick: Timed = { frame: 0, perFrame: [], calls: 0 };
            const update: Timed = { frame: 0, perFrame: [], calls: 0 };
            const draw: Timed = { frame: 0, perFrame: [], calls: 0 };
            const hooked = timeCalls(updates, "hoverUnderStillPointer", repick);
            timeCalls(internals, "update", update);
            timeCalls(graph.scene as unknown as Record<string, unknown>, "render", draw);
            // Read by name, so the file also runs on a build from before the check existed.
            const work = (nodeBehavior as Record<string, unknown>).stillHoverWork as
                { checks: number; picks: number } | undefined;
            const picks = (): number => work?.picks ?? 0;
            const picksFrom = picks();
            let hoverChanges = 0;
            let was = element.session.selection.hovered;
            // The frames in which a check walked the rows, whose cost is the check's.
            const checked: number[] = [];
            for (let i = 0; i < TIMED_FRAMES; i++) {
                repick.frame = update.frame = draw.frame = i;
                const checksBefore = work?.checks ?? 0;
                await nextFrame();
                if ((work?.checks ?? 0) !== checksBefore) {
                    checked.push(i);
                }

                const now = element.session.selection.hovered;
                if (now !== was) {
                    hoverChanges++;
                    was = now;
                }
            }

            const frames = (timed: Timed): number[] =>
                Array.from({ length: TIMED_FRAMES }, (_, i) => timed.perFrame[i] ?? 0);
            const { running } = graph.getLayoutManager();
            console.log(
                `[still-pointer-hover] ${path} ${String(count)}: layout running at end ${String(running)}; ` +
                    `re-pick per frame ${hooked ? spread(frames(repick)) : "absent"}, per check ` +
                    `${spread(checked.map((i) => repick.perFrame[i] ?? 0))} (${String(checked.length)} checks, ` +
                    `${String(picks() - picksFrom)} picks); update ${spread(frames(update))}; ` +
                    `render ${spread(frames(draw))}; hovered changed ${String(hoverChanges)} times under a still pointer`,
            );
        });
    }
});
