/**
 * @file The edge vertex shader calls each curve sampler from as few places as it can (issue #11190).
 *
 * A GLSL compiler inlines every call, and every sampler a call reaches with it: six `pulledCurvePoint` calls of five
 * `pulledCurveSample` calls each put thirty copies of every curve kind into the plain line program, and SwiftShader,
 * the GL of a machine without a GPU, took a second to compile it on the first frame after a graph loaded (the load-time
 * benchmark's connected-to-settled row, 1.2 to 1.3 times the reference build). Counted here as call sites in the source,
 * declarations left out, so a new call site is a decision and not an accident.
 */

import { assert, it } from "vitest";

import { EDGE_JOIN_VERTEX_SHADER } from "../../src/meshes/edgeJoinShader";
import { curvePointGlsl } from "../../src/meshes/pulledCurve";

/**
 * The calls of a GLSL function in a source, its declaration left out.
 * @param source - The GLSL.
 * @param name - The function.
 * @returns How many places call it.
 */
function callSites(source: string, name: string): number {
    const all = source.match(new RegExp(String.raw`\b${name}\(`, "g"))?.length ?? 0;
    const declared = source.match(new RegExp(String.raw`\b(vec3|void)\s+${name}\(`, "g"))?.length ?? 0;
    return all - declared;
}

it("works out a path point from two sampler calls, and a piece's six points from one point call", () => {
    for (const routes of [false, true]) {
        const glsl = curvePointGlsl(routes);
        assert.strictEqual(callSites(glsl, "pulledCurveSample"), 2, "pulledCurvePoint's calls of the sampler");
        assert.strictEqual(callSites(glsl, "pulledCurvePoint"), 1, "pulledCurvePoints' calls of the point");
    }
});

it("draws a curve run's and a pulled curve's piece from one pulledCurvePoints call each", () => {
    // the curve run (`EDGE_CURVE_RUN`) and the pulled curve batch (`EDGE_PULLED_CURVE`) each declare the GLSL once
    assert.strictEqual(callSites(EDGE_JOIN_VERTEX_SHADER, "pulledCurvePoints"), 2);
    assert.strictEqual(callSites(EDGE_JOIN_VERTEX_SHADER, "pulledCurvePoint"), 2);
});
