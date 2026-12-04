/**
 * @file The caveat and partial-cause codes and their parameters (#866). The element writes no
 * sentences for them: an application words each code.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../../session";
import { declaredCaveats } from "../../../src/algorithms/results/types";
import { createRunResult } from "../../../src/session/results";
import type { RunExecutionContext, RunOutcome } from "../../../src/session/runs";
import { caveat, noted } from "../../../src/session/runs/caveatFacts";

describe("a caveat fact", () => {
    it("is frozen with its parameters, and survives structuredClone", () => {
        const fact = caveat("route.found", { source: "A", target: 7 });

        assert.isTrue(Object.isFrozen(fact));
        assert.isTrue(Object.isFrozen(fact.params));
        assert.deepStrictEqual(structuredClone(fact), { code: "route.found", params: { source: "A", target: 7 } });
    });

    it("hands back the facts in one order, and no notes", () => {
        const { facts, notes } = noted([caveat("weights.unread"), caveat("community.resolution", { resolution: 1.5 })]);

        assert.deepStrictEqual(
            facts.map((fact) => fact.code),
            ["weights.unread", "community.resolution"],
        );
        assert.deepStrictEqual(notes, []);
    });
});

describe("declaredCaveats", () => {
    it("keeps the facts as codes, and only an extension's own sentences as notes", () => {
        const caveats = declaredCaveats({
            method: "mine",
            direction: "undirected",
            facts: [caveat("weights.unread")],
            notes: ["My own sentence."],
        });

        assert.deepStrictEqual(
            caveats.facts.map((fact) => fact.code),
            ["weights.unread"],
        );
        assert.deepStrictEqual(caveats.notes, ["My own sentence."]);
    });

    it("gives a run that states no facts an empty list", () => {
        const caveats = declaredCaveats({ method: "mine", direction: "undirected" });

        assert.deepStrictEqual(caveats.facts, []);
        assert.deepStrictEqual(caveats.notes, []);
    });

    it("keeps the partial cause as a code", () => {
        const caveats = declaredCaveats({
            method: "mine",
            direction: "undirected",
            partialCause: { code: "partial.iteration-cap", params: {} },
        });

        assert.deepStrictEqual(caveats.partialCause, { code: "partial.iteration-cap", params: {} });
    });
});

/**
 * A stand-in algorithm that reports caveats of its own, none of them about scope.
 * @param context - The run.
 * @returns An empty node metric.
 */
async function execute(context: RunExecutionContext): Promise<RunOutcome> {
    await Promise.resolve();
    return {
        result: createRunResult({
            runId: context.runId,
            shape: "node-metric",
            fields: [],
            measured: { nodes: context.scope.nodeCount, edges: context.scope.edgeCount },
            nodes: [],
            edges: [],
            caveats: { exact: true, direction: "as-loaded", precision: "f64", method: "test", facts: [], notes: [] },
            durationMs: 1,
        }),
    };
}

describe("an algorithm run's scope caveats", () => {
    const DAY = 86_400_000;
    const T0 = Date.UTC(2026, 0, 1);
    const CSV = "source,target,sent\nA,B,2026-01-01\nB,C,2026-01-02\nC,D,2026-01-03\n";

    /**
     * A session holding a small timed edge list.
     * @returns The session.
     */
    async function loaded(): Promise<GraphSession> {
        const session = createGraphSession({ runs: { execute } });
        await session.data.import({ type: "csv", config: { data: CSV } });
        await session.time.setField({ edges: { start: "sent" } });
        return session;
    }

    it("says neither a filter nor a window narrowed a run over the whole visible graph", async () => {
        const session = await loaded();
        const run = session.runs.start("degree", undefined, { style: false });
        await run;

        assert.isFalse(run.caveats.filterScope);
        assert.isFalse(run.caveats.windowScope);
        session.dispose();
    });

    it("says a keep condition and a time window narrowed it", async () => {
        const session = await loaded();
        await session.time.window({ from: T0, to: T0 + DAY, step: "day" });
        await session.visibility.addCondition({
            effect: "keep",
            rule: { kind: "categories", attribute: "id", values: ["A", "B"] },
        });
        const run = session.runs.start("degree", undefined, { style: false });
        await run;

        assert.isTrue(run.caveats.filterScope);
        assert.isTrue(run.caveats.windowScope);
        session.dispose();
    });

    it("says a condition that is off narrowed nothing", async () => {
        const session = await loaded();
        await session.visibility.addCondition({
            effect: "keep",
            on: false,
            rule: { kind: "categories", attribute: "id", values: ["A"] },
        });
        const run = session.runs.start("degree", undefined, { style: false });
        await run;

        assert.isFalse(run.caveats.filterScope);
        session.dispose();
    });

    it("leaves both out for a run over the whole graph, which nothing narrows", async () => {
        const session = await loaded();
        await session.time.window({ from: T0, to: T0 + DAY, step: "day" });
        const run = session.runs.start("degree", {}, { scope: "graph", style: false });
        await run;

        assert.isUndefined(run.caveats.filterScope);
        assert.isUndefined(run.caveats.windowScope);
        session.dispose();
    });
});
