/**
 * @file A pause of the whole process during a shader's test frame does not refuse the shader.
 *
 * The test frame times each square size by the wall clock, so a CPU quota running out or a busy GPU
 * process lands in one size's time as milliseconds the shader never spent. Before the fix, one such
 * pause on the largest square read as a runaway and refused a cheap shader with `shader.over-budget`
 * (issue #5442, seen under a restricted CPU). The pause here is a jump of the page's clock across one
 * pixel read, so the test spends no real time and does not depend on how fast the machine is.
 *
 * The growth rule judges a size against the one before it, and the middle square draws in about the
 * browser clock's resolution (0 or about 0.1 ms). Before that fix, a 256 px draw of 4-10 ms on a slow
 * software GPU read as more than 32x growth and refused a cheap shader with `ms: 0` (issue #12043).
 * Those tests set each square's time, and a refusal names the rule that refused.
 */

import "../../../src/graphty-element";

import { afterEach, assert, describe, it } from "vitest";

import type { Graphty } from "../../../index.js";
import type { ShaderProblem } from "../../../src/catalog/shaders";
import { operationQueueOf } from "../../../src/Graph";
import { ShaderRuntime } from "../../../src/shaders/runtime/ShaderRuntime";

/** A node surface that compiles and costs next to nothing. */
const SHADER = `/* graphty-shader 1
{ "id": "user/half", "name": "Half" }
*/
vec4 shade(NodeInput n) {
    return vec4(n.color.rgb * 0.5, n.color.a);
}
`;

/** Large enough that, read as shader cost on the largest square, it is over every limit. */
const PAUSE_MS = 5000;

/** The test frame's per-size timer, as the runtime's prototype holds it. */
interface Timed {
    timeSize: (effect: unknown, shader: unknown, size: number) => Promise<number>;
}

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

/**
 * A mounted element with one node drawn.
 * @returns The element.
 */
async function mounted(): Promise<Graphty> {
    const element = document.createElement("graphty-element");
    element.style.display = "block";
    element.style.width = "200px";
    element.style.height = "150px";
    document.body.appendChild(element);
    cleanups.push(() => {
        element.remove();
        element.graph.dispose();
    });
    await element.updateComplete;
    await operationQueueOf(element.graph).waitForCompletion();
    await element.session.data.addNodes([{ id: "a", position: { x: 0, y: 0, z: 0 } }]);
    await element.graph.setLayout("fixed", { dim: 3 });
    await operationQueueOf(element.graph).waitForCompletion();
    await element.waitForStableFrame();
    return element;
}

/**
 * Make the given pixel read of the engine look as if the process was paused for {@link PAUSE_MS}.
 * @param element - The element.
 * @param which - Which read, counted from 1.
 */
function pauseOnRead(element: Graphty, which: number): void {
    const { engine } = element.graph;
    const realNow = performance.now.bind(performance);
    const realRead = engine.readPixels;
    let offset = 0;
    let reads = 0;
    performance.now = () => realNow() + offset;
    engine.readPixels = (...args: Parameters<typeof engine.readPixels>) => {
        reads++;
        if (reads === which) {
            offset += PAUSE_MS;
        }

        return realRead.apply(engine, args);
    };
    cleanups.unshift(() => {
        performance.now = realNow;
        engine.readPixels = realRead;
    });
}

/**
 * Make every test frame measure the given time for each square size.
 * @param times - Milliseconds by square side.
 */
function timesBySize(times: Record<number, number>): void {
    const proto = ShaderRuntime.prototype as unknown as Timed;
    const real = proto.timeSize;
    proto.timeSize = (_effect, _shader, size) => Promise.resolve(times[size] ?? 0);
    cleanups.unshift(() => {
        proto.timeSize = real;
    });
}

/**
 * Add the shader with each square size timed as given, and expect it refused.
 * @param times - Milliseconds by square side.
 * @returns The `shader.over-budget` problem.
 */
async function refusedWith(times: Record<number, number>): Promise<ShaderProblem> {
    const element = await mounted();
    timesBySize(times);
    const added = await element.session.shaders.add(SHADER);
    assert.isFalse(added.ok);
    const [problem] = added.problems;
    assert.strictEqual(problem.code, "shader.over-budget");
    return problem;
}

describe("a shader's test frame", () => {
    it("accepts a cheap shader when the process pauses while it draws the largest square", async () => {
        const element = await mounted();
        // The test frame reads one pixel after each of its three square sizes; the third is the largest.
        pauseOnRead(element, 3);
        const added = await element.session.shaders.add(SHADER);
        assert.isTrue(added.ok, JSON.stringify(added));
        assert.strictEqual(element.session.shaders.status("user/half").state, "ready");
    });

    it("accepts a cheap shader when the process pauses while it draws the middle square", async () => {
        const element = await mounted();
        pauseOnRead(element, 2);
        const added = await element.session.shaders.add(SHADER);
        assert.isTrue(added.ok, JSON.stringify(added));
    });

    it("accepts a cheap shader whose middle square times below the clock's resolution", async () => {
        const element = await mounted();
        timesBySize({ 4: 0, 64: 0.1, 256: 6 });
        const added = await element.session.shaders.add(SHADER);
        assert.isTrue(added.ok, JSON.stringify(added));
    });

    it("refuses runaway growth and says it was the growth rule, with the measured ratio", async () => {
        const { params } = await refusedWith({ 4: 0.1, 64: 5, 256: 500 });
        assert.deepInclude(params, { reason: "growth", ratio: 100, allowed: 32 });
    });

    it("refuses a shader over the frame limit and reports the estimated frame time", async () => {
        // 6000 ms over 9 draws of 256 x 256 is about 305 ms over the 200 x 150 canvas.
        const { params } = await refusedWith({ 4: 1, 64: 200, 256: 6000 });
        assert.deepInclude(params, { reason: "frame-limit", ms: 305, limit: 250 });
    });
});
