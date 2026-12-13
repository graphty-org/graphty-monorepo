/**
 * The app words a run's name from the facts graphty-element publishes (`algorithm`,
 * `distinguishedBy`, `siblingsDifferBy`), with the algorithm's catalog name in the app's own words
 * (#866). A real headless session, so the facts are the element's own.
 */
import { createGraphSession, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import { ranOverWords, runName } from "../runWords";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/**
 * A headless session over a small graph.
 * @returns the session.
 */
async function sessionWithGraph(): Promise<GraphSession> {
    const session = createGraphSession();
    sessions.push(session);
    await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]);
    await session.data.addEdges([
        { source: "a", target: "b" },
        { source: "b", target: "c" },
        { source: "c", target: "a" },
        { source: "c", target: "d" },
    ]);
    return session;
}

/**
 * Every listed run's app name.
 * @param session - the session.
 * @returns the names, in the order the runs were started.
 */
function names(session: GraphSession): string[] {
    return session.runs.list().map((run) => runName(session, run));
}

describe("ranOverWords", () => {
    it("counts what was showing, and words any other scope as a run's name does", async () => {
        const session = await sessionWithGraph();
        const team = session.sets.create({ kind: "fixed", nodes: ["a", "b"], reading: "induced" }, { name: "Team" });

        assert.strictEqual(ranOverWords(session, "visible", 4), "4 showing");
        assert.strictEqual(ranOverWords(session, "graph", 4), "whole graph");
        assert.strictEqual(ranOverWords(session, { set: team }, 2), "Team");
        assert.strictEqual(ranOverWords(session, { set: "gone" }, 2), "set gone");
    });
});

describe("runName", () => {
    it("names a run by its algorithm, and by the setting its result was named after", async () => {
        const session = await sessionWithGraph();
        session.runs.start("degree", {}, { style: false });
        session.runs.start("louvain", { resolution: 1.5 }, { style: false });
        session.runs.start("pagerank", { dampingFactor: 0.9 }, { style: false });
        session.runs.start("eigenvector", { mode: "out" }, { style: false });

        const named = names(session);
        assert.include(named, "PageRank (damping 0.9)");
        assert.include(named, "Louvain (resolution 1.5)");
    });

    it("names siblings told apart only by scope by each scope", async () => {
        const session = await sessionWithGraph();
        await session.selection.apply({ nodes: ["a", "b"] });
        session.runs.start("degree", {}, { scope: "graph", style: false });
        session.runs.start("degree", {}, { scope: "visible", style: false });
        session.runs.start("degree", {}, { scope: "selection", style: false });
        session.runs.start("degree", {}, { scope: { nodes: ["a", "c"] }, style: false });
        session.runs.start("degree", {}, { scope: { where: "id == 'a'" }, style: false });
        session.runs.start(
            "degree",
            {},
            { scope: { define: { kind: "fixed", nodes: ["b"], reading: "induced" } }, style: false },
        );

        const named = names(session);
        for (const words of ["whole graph", "visible", "selection", "2 nodes", "id == 'a'", "fixed set"]) {
            assert.isTrue(
                named.some((name) => name.endsWith(`(${words})`)),
                `${words} in ${named.join(" | ")}`,
            );
        }
    });

    it("adds the options that tell siblings apart, or the scope when only the scope does", async () => {
        const session = await sessionWithGraph();
        session.runs.start("pagerank", { maxIterations: 50 }, { as: "p1", style: false });
        session.runs.start("pagerank", { maxIterations: 60, useDelta: false }, { as: "p2", style: false });
        session.runs.start("degree", {}, { style: false });
        session.runs.start("degree", {}, { scope: "largest-component", style: false });

        const named = names(session);
        assert.include(named, "PageRank (maxIterations 60, useDelta off)");
        assert.isTrue(named.some((name) => name.endsWith("(largest component)")));
    });

    it("names a sibling over a kept set by the set's name", async () => {
        const session = await sessionWithGraph();
        const team = session.sets.create({ kind: "fixed", nodes: ["a", "b"], reading: "induced" }, { name: "Team" });
        session.runs.start("degree", {}, { style: false });
        session.runs.start("degree", {}, { scope: { set: team }, style: false });

        assert.isTrue(names(session).some((name) => name.endsWith("(Team)")));
    });

    it("names a batch by the label it was given", async () => {
        const session = await sessionWithGraph();
        const named = session.runs.batch([{ algorithm: "degree" }], { label: "Rankings" });
        const unnamed = session.runs.batch([{ algorithm: "degree" }]);

        assert.strictEqual(runName(session, named), "Rankings");
        assert.strictEqual(runName(session, unnamed), "Batch");
        await Promise.allSettled([named, unnamed]);
    });
});
