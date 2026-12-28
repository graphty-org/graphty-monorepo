import { BUILT_IN_ALGORITHMS, RESULT_SHAPES } from "@graphty/graphty-element/catalog";
import type { CostEstimate, GraphSession, Run } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";

import { runName } from "../../runWords";
import {
    ALGORITHM_DESCRIPTIONS,
    costLine,
    groupAlgorithms,
    HEADINGS,
    highlightEntry,
    isSlow,
    matches,
    meaningGloss,
    optionWords,
    pathWords,
    ranOptionWords,
    runRefusalWords,
    weightName,
    weightRead,
    wordsFor,
} from "../words";

describe("the Analyze popover's words", () => {
    /**
     * A finished path run from Depot to Stadium, 4 hops long, 14 by its cost.
     * @param weight - what the run read as its weight, or null when it read none.
     * @returns the run.
     */
    function pathRun(weight: Run["caveats"]["weight"]): Run {
        return {
            shape: "path",
            params: { source: "Depot", target: "Stadium" },
            caveats: { weight },
            result: { graph: { length: 5, hops: 4, cost: 14 } },
        } as unknown as Run;
    }
    const names = {
        data: { nodeName: (id: string | number) => ({ id, name: String(id), labeled: false }) },
    } as unknown as GraphSession;

    it("words a weighted path by its total in the weight column, and an unweighted one by its hops", () => {
        const weighted = pathRun({ attribute: "minutes", meaning: "distance" });
        assert.deepEqual(pathWords(names, weighted), { from: "Depot", to: "Stadium", length: "minutes 14" });
        assert.deepEqual(pathWords(names, pathRun(null)), { from: "Depot", to: "Stadium", length: "4 hops" });
    });

    it("words a one-hop path, a path with no hop count, and ends that are not ids", () => {
        const oneHop = {
            shape: "path",
            params: { source: 1, target: 2 },
            caveats: { weight: null },
            result: { graph: { length: 2, hops: 1 } },
        } as unknown as Run;
        assert.deepEqual(pathWords(names, oneHop), { from: "1", to: "2", length: "1 hop" });
        const bare = {
            shape: "path",
            params: { source: "Depot" },
            caveats: {},
            result: { graph: { length: 3 } },
        } as unknown as Run;
        assert.deepEqual(pathWords(names, bare), { from: "Depot", to: "", length: "0 hops" });
    });

    it("words each coded refusal, and one it has no words for", () => {
        const refused = (refusal?: { code: string; params: Record<string, unknown> }): string =>
            runRefusalWords({ available: false, ...(refusal === undefined ? {} : { refusal }) } as CostEstimate);
        assert.equal(refused({ code: "algorithm.needs-connected", params: {} }), "Needs a connected graph");
        assert.equal(
            refused({ code: "estimate.scope-unresolved", params: {} }),
            "The nodes to run on could not be found",
        );
        assert.equal(refused({ code: "algorithm.something-new", params: {} }), "Cannot run on this graph");
        assert.equal(refused(), "Cannot run on this graph");
    });

    it("puts every result shape the element declares under exactly one heading", () => {
        for (const shape of RESULT_SHAPES) {
            assert.lengthOf(
                HEADINGS.filter((heading) => heading.shapes.includes(shape)),
                1,
                shape,
            );
        }
    });

    it("has a name and a line for every algorithm the element ships", () => {
        for (const descriptor of BUILT_IN_ALGORITHMS) {
            const words = wordsFor(descriptor);
            assert.notEqual(words.answers, "", descriptor.key);
        }
    });

    it("names a registered algorithm the app has no words for by its technical name", () => {
        const words = wordsFor({ ...BUILT_IN_ALGORITHMS[0], key: "plugin-x", technicalName: "Plugin X" });
        assert.equal(words.name, "Plugin X");
    });

    it("hides a heading with no entries: Measure the graph, with the element's own algorithms", () => {
        const titles = groupAlgorithms(BUILT_IN_ALGORITHMS).map((group) => group.heading.title);
        assert.deepEqual(titles, ["Rank nodes and edges", "Find groups", "Find paths and edge sets"]);
    });

    it("finds Betweenness when the reader types brokers, and drops the headings left empty", () => {
        const betweenness = BUILT_IN_ALGORITHMS.find((d) => d.key === "betweenness");
        assert.isDefined(betweenness);
        if (betweenness !== undefined) {
            assert.isTrue(matches(betweenness, "Brokers"));
        }
        const groups = groupAlgorithms(BUILT_IN_ALGORITHMS, "brokers");
        assert.deepEqual(
            groups.map((g) => g.entries.map((d) => d.key)),
            [["betweenness"]],
        );
    });

    it("finds Shortest path for the words readers use for how two nodes are connected", () => {
        for (const word of ["linked", "between", "fewest", "chain", "in between", "Linked"]) {
            const keys = groupAlgorithms(BUILT_IN_ALGORITHMS, word).flatMap((g) => g.entries.map((d) => d.key));
            assert.include(keys, "shortest-path", word);
        }
    });

    it("puts a name or alias match first, with its heading, and keeps description-only matches after", () => {
        for (const word of ["path", "shortest path", "linked"]) {
            const keys = groupAlgorithms(BUILT_IN_ALGORITHMS, word).flatMap((g) => g.entries.map((d) => d.key));
            assert.equal(keys[0], "shortest-path", word);
        }
        // "path" also finds Betweenness by its line ("shortest paths"): still listed, after.
        const keys = groupAlgorithms(BUILT_IN_ALGORITHMS, "path").flatMap((g) => g.entries.map((d) => d.key));
        assert.include(keys, "betweenness");
        assert.deepEqual(
            groupAlgorithms(BUILT_IN_ALGORITHMS, "brokers").flatMap((g) => g.entries.map((d) => d.key)),
            ["betweenness"],
        );
    });

    it("treats a blank filter as no filter", () => {
        assert.deepEqual(
            groupAlgorithms(BUILT_IN_ALGORITHMS, "  ").map((g) => g.entries.map((d) => d.key)),
            groupAlgorithms(BUILT_IN_ALGORITHMS).map((g) => g.entries.map((d) => d.key)),
        );
    });

    it("never shows a raw option key or choice value as a label", () => {
        for (const descriptor of BUILT_IN_ALGORITHMS) {
            for (const option of descriptor.options.filter((o) => o.internal !== true)) {
                const words = optionWords(descriptor.key, option);
                const where = `${descriptor.key}.${option.name}`;
                assert.notEqual(words.label, option.name, where);
                for (const { value } of option.values ?? []) {
                    assert.notEqual(words.choice(value), value, `${where}=${value}`);
                }
            }
        }
    });

    it("reads an option it has no words for under the element's plain name and choice labels", () => {
        const words = optionWords("plugin-x", {
            name: "linkage",
            plainName: "Linkage",
            type: "enum",
            values: [{ value: "avg", label: "Average" }],
        });
        assert.equal(words.label, "Linkage");
        assert.equal(words.choice("avg"), "Average");
        // A value the element offers no label for reads as itself.
        assert.equal(words.choice("max"), "max");
        const bare = optionWords("plugin-x", { name: "zeta", plainName: "Zeta", type: "number" });
        assert.equal(bare.label, "Zeta");
        assert.equal(bare.choice("3"), "3");
        assert.isUndefined(bare.empty);
    });

    it("says a sample size left empty means every node, never a number the run would not use", () => {
        for (const key of ["closeness", "betweenness", "edge-betweenness"]) {
            const descriptor = BUILT_IN_ALGORITHMS.find((d) => d.key === key);
            const k = descriptor?.options.find((o) => o.name === "k");
            assert.isNull(k?.default, key);
            assert.equal(k === undefined ? undefined : optionWords(key, k).empty, "Every node", key);
        }
    });

    it("says which method a finished path used when the reader left it unset, spelled Bellman-Ford", () => {
        const method = BUILT_IN_ALGORITHMS.find((d) => d.key === "shortest-path")?.options.find(
            (o) => o.name === "method",
        );
        assert.isDefined(method);
        if (method === undefined) {
            return;
        }
        const ran = (used: string): string | undefined =>
            ranOptionWords({ algorithm: "shortest-path", status: "succeeded", caveats: { method: used } }, method)
                .empty;
        assert.equal(ran("dijkstra"), "Dijkstra, chosen automatically");
        assert.equal(ran("bellman-ford"), "Bellman-Ford, chosen automatically");
        assert.equal(optionWords("shortest-path", method).empty, "Chosen automatically");
        assert.equal(optionWords("shortest-path", method).choice("bellman-ford"), "Bellman-Ford");
    });

    it("calls an estimate slow at ten seconds or more, or when it cannot be bounded", () => {
        assert.isFalse(isSlow(9.9));
        assert.isTrue(isSlow(10));
        assert.isTrue(isSlow(Number.POSITIVE_INFINITY));
    });

    it("words the element's estimate as a cost line", () => {
        assert.equal(costLine(0.2), "Under a second");
        assert.equal(costLine(1), "About 1 second");
        assert.equal(costLine(12.4), "About 12 seconds");
        assert.equal(costLine(600), "About 10 minutes");
        assert.equal(costLine(7200), "About 2 hours");
        assert.equal(costLine(Number.POSITIVE_INFINITY), "Time cannot be estimated");
    });

    it("names a run by its method in the app's words, and an unknown one by its key", () => {
        const session = { catalog: { algorithms: () => BUILT_IN_ALGORITHMS } } as unknown as GraphSession;
        const facts = {
            params: {},
            distinguishedBy: null,
            siblingsDifferBy: null,
            scope: { spec: "visible" as const },
        };
        assert.equal(runName(session, { algorithm: "pagerank", ...facts }), "PageRank");
        assert.equal(runName(session, { algorithm: "plugin-x", ...facts }), "plugin-x");
    });

    it("finds Shortest path by chain, quickest, link and between, and says it goes by weight", () => {
        for (const word of ["chain", "quickest", "link", "between"]) {
            const names = groupAlgorithms(BUILT_IN_ALGORITHMS, word).flatMap((group) =>
                group.entries.map((d) => wordsFor(d).name),
            );
            assert.include(names, "Shortest path", word);
        }
        const path = BUILT_IN_ALGORITHMS.find((d) => d.key === "shortest-path");
        assert.isDefined(path);
        if (path !== undefined) {
            assert.equal(
                wordsFor(path).answers,
                "The fewest steps, or the shortest path by weight, between two nodes.",
            );
        }
    });

    it("words the weight a run read, the one it skipped, and none, never as a strength", () => {
        // A short value for the row; any explanation is a sentence of its own for a line under it.
        assert.deepEqual(weightRead({ weight: { attribute: "km", meaning: "distance" } }), {
            value: "km (farther)",
            note: null,
        });
        assert.deepEqual(weightRead({ weight: null }), { value: "None", note: "Each edge counts as 1." });
        const skipped = weightRead({
            weight: null,
            weightSkipped: {
                code: "weight.meaning-mismatch",
                params: { attribute: "emails", meaning: "strength", reads: "distance" },
            },
        });
        assert.deepEqual(skipped, {
            value: "None",
            note: 'Each edge counts as 1. A path needs a distance, and "emails" means closer.',
        });
        const unset = weightRead({
            weight: null,
            weightSkipped: {
                code: "weight.meaning-mismatch",
                params: { attribute: "w", meaning: null, reads: "distance" },
            },
        });
        assert.equal(unset.note, 'Each edge counts as 1; "w" has no meaning set.');
        // An analysis reading a kind the app has no words for yet.
        const other = weightRead({
            weight: null,
            weightSkipped: {
                code: "weight.meaning-mismatch",
                params: { attribute: "km", meaning: "distance", reads: "something-new" },
            },
        });
        assert.equal(other.note, 'Each edge counts as 1. This analysis reads another kind, and "km" means farther.');
        // A meaning nobody set: the value says how it was read, the note that it was assumed,
        // never "meaning not set" and "closer" in one value.
        const assumed = weightRead({ weight: { attribute: "w", meaning: "strength", assumed: true } });
        assert.equal(assumed.value, "w (read as closer)");
        assert.equal(assumed.note, "Its meaning was not set, so this run assumed a higher weight means closer.");
        for (const read of [assumed, unset, skipped]) {
            assert.notMatch(read.value, /not set|--|\)./, "the value is a short fact");
        }
        assert.equal(weightName("weight", "distance", "loaded"), "weight (farther, loaded)");
        // A whole sentence in every state, never a fragment such as "smaller = closer".
        for (const meaning of ["strength", "distance", "capacity", null] as const) {
            assert.match(meaningGloss(meaning), /^A higher weight .*\.$|^Choose what a higher weight means\..*\.$/);
        }
        for (const text of [skipped, unset, weightName("x", "capacity"), meaningGloss(null)]) {
            assert.notMatch(text, /strength|stronger/i);
        }
    });

    it("names what a highlight marks in its own words, never the element's layer name", () => {
        assert.equal(highlightEntry("path"), "On the path");
        for (const shape of RESULT_SHAPES) {
            assert.notMatch(highlightEntry(shape), /route|\(/i);
        }
    });
});

describe("the Find list's line under each algorithm", () => {
    it("is the app's own, keyed by descriptionId, and reads as the element's catalog did", () => {
        for (const descriptor of BUILT_IN_ALGORITHMS) {
            assert.strictEqual(
                ALGORITHM_DESCRIPTIONS[descriptor.descriptionId ?? ""],
                descriptor.description,
                descriptor.key,
            );
        }
    });
});
