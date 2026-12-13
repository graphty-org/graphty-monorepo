/**
 * The default force layout runs on a page whose Content-Security-Policy refuses `new Function`
 * (no 'unsafe-eval'), and draws exactly what ngraph.forcelayout's own simulator draws.
 *
 * Issue #11468: ngraph.forcelayout compiles its physics from source text with `new Function`, so
 * under a strict CSP the default layout threw and the app could not open a graph. The engine now
 * hands ngraph a simulator built on the same code written out ahead of time
 * (scripts/generate-ngraph-physics.mjs).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import createLayout from "ngraph.forcelayout";
import createGraph from "ngraph.graph";
import { afterEach, assert, describe, it, vi } from "vitest";
import { z } from "zod";

import { ngraphPhysicsSource } from "../../scripts/generate-ngraph-physics.mjs";
import { layoutEngineInternals } from "../../src/layout/LayoutEngine";
import { NGraphEngine } from "../../src/layout/NGraphLayoutEngine";
import { createPhysicsSimulator } from "../../src/layout/ngraphPhysics";
import { fakeEdge, fakeNode } from "../helpers/layout-fakes";

const PACKAGE = resolve(import.meta.dirname, "../..");

/** A ring of 40 nodes with chords, from a fixed generator. */
function pairs(): [number, number][] {
    let state = 7;
    const next = (): number => (state = (state * 16807) % 2147483647) / 2147483647;
    const out: [number, number][] = [];
    for (let i = 0; i < 40; i++) {
        out.push([i, (i + 1) % 40], [i, Math.floor(next() * 40)]);
    }
    return out;
}

afterEach(() => {
    vi.unstubAllGlobals();
    z.config({ jitless: false });
});

describe("the default force layout under a strict Content-Security-Policy", () => {
    it("runs the physics code ngraph.forcelayout would generate, written out ahead of time", () => {
        const committed = readFileSync(resolve(PACKAGE, "src/layout/ngraphPhysicsCode.generated.js"), "utf8");
        assert.strictEqual(
            committed,
            ngraphPhysicsSource(PACKAGE),
            "stale: run node scripts/generate-ngraph-physics.mjs",
        );
    });

    for (const dim of [2, 3] as const) {
        it(`lays out a graph in ${dim}D when the page refuses new Function`, () => {
            // What zod does by itself on such a page, where its one probe of `new Function` fails;
            // here that probe already ran, unrefused, before the stub.
            z.config({ jitless: true });
            vi.stubGlobal("Function", function refused(): never {
                throw new EvalError("refused by the Content-Security-Policy");
            });
            const nodes = Array.from({ length: 40 }, (_, i) => fakeNode(`n${i}`, { index: i }));
            const engine = new NGraphEngine({ seed: 1, dim });
            layoutEngineInternals.addNodes(engine, nodes);
            layoutEngineInternals.addEdges(
                engine,
                pairs().map(([a, b]) => fakeEdge(nodes[a], nodes[b])),
            );
            for (let i = 0; i < 50; i++) {
                engine.step();
            }
            for (const node of nodes) {
                const p = engine.ngraphLayout.getNodePosition(node.id);
                assert.isTrue(Number.isFinite(p.x) && Number.isFinite(p.y), `${node.id} has a position`);
            }
        });

        it(`moves every body exactly as ngraph's own simulator does in ${dim}D`, () => {
            const run = (own: boolean): number[] => {
                const graph = createGraph();
                for (const [a, b] of pairs()) {
                    graph.addLink(a, b);
                }
                const settings = own
                    ? { dimensions: dim }
                    : { dimensions: dim, createSimulator: createPhysicsSimulator };
                const layout = createLayout(graph, settings);
                const moves: number[] = [];
                for (let i = 0; i < 100; i++) {
                    moves.push(Number(layout.step()));
                }
                graph.forEachNode((n) => {
                    const p = layout.getNodePosition(n.id);
                    moves.push(p.x, p.y, p.z ?? 0);
                });
                return moves;
            };
            assert.deepStrictEqual(run(false), run(true));
        });
    }
});
