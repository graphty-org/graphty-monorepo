/**
 * How a join card reads its steps back: the lines naming a step's two ends, which side owns an id
 * space, the steps one card draws, and the options a step's card reopens with (issue #6673). Each step
 * is a row as `draft.steps()` returns it.
 */
import type { SourceJoinOutcome, SourceStepRow } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";

import {
    DEFAULT_RESULT,
    directionOf,
    keyOfSteps,
    linesNaming,
    linesOfJoin,
    linksItself,
    resultOf,
    sideOfSpace,
    sigOf,
    stepGroups,
} from "../joinCards";

let next = 0;

/**
 * A step row, as the element lists it.
 * @param part - what the step is: its op, source, spaces and act, link or extract.
 * @returns the row.
 */
function row(part: Partial<SourceStepRow>): SourceStepRow {
    next += 1;
    return {
        index: next,
        op: "join.edges",
        source: "people",
        reads: [],
        spaces: [],
        types: [],
        off: false,
        held: false,
        missing: [],
        buckets: null,
        valuesDiffer: [],
        except: null,
        act: null,
        link: null,
        holders: null,
        extract: null,
        ...part,
    };
}

/** The act of a connect from people.dept into the depts space. */
const connect = {
    act: "connect",
    from: { source: "people", field: "dept" },
    into: { space: "depts" },
    ignoreCase: false,
    ignoreSpaces: false,
    repeated: null,
    aggregate: null,
} as const satisfies SourceStepRow["act"];

/**
 * An outcome of a code, with what it makes.
 * @param code - its code.
 * @param more - its other parts.
 * @returns the outcome.
 */
const outcome = (code: string, more: Partial<SourceJoinOutcome> = {}): SourceJoinOutcome =>
    ({ code, ownNodes: false, acts: [], rows: [], onto: [], ...more }) as unknown as SourceJoinOutcome;

describe("sideOfSpace", () => {
    it("names a space by the one source that adds its nodes, else by the space itself", () => {
        const people = row({ op: "join.add", source: "people", spaces: ["person"] });
        const staff = row({ op: "join.add", source: "staff", spaces: ["person"] });
        const other = row({ op: "join.merge", source: "badges", spaces: ["person"] });
        assert.deepEqual(sideOfSpace([people, other], "person"), { source: "people" });
        assert.deepEqual(sideOfSpace([people, staff], "person"), { space: "person" });
        assert.deepEqual(sideOfSpace([], "person"), { space: "person" });
    });
});

describe("linesNaming", () => {
    it("names a connect by its field and the space it joins into", () => {
        const adds = row({ op: "join.add", source: "depts", spaces: ["depts"] });
        const step = row({ act: connect });
        assert.deepEqual(linesNaming([adds, step], step), [
            { a: { side: { source: "people" }, field: "dept" }, b: { side: { source: "depts" }, field: null } },
        ]);
    });

    it("names a connect into a source's field, and a second end matching nothing as a new node", () => {
        const step = row({
            act: {
                ...connect,
                into: { source: "depts", field: "id", space: "depts" },
                to: { field: "boss", into: { space: "person" }, unmatched: "add" },
            },
        });
        const [first, second] = linesNaming([step], step);
        assert.deepEqual(first.b, { side: { source: "depts" }, field: "id" });
        assert.deepEqual(second.a, { side: { source: "people" }, field: "boss" });
        assert.isTrue(second.b.isNew);
    });

    it("names a connect's second end by the space it joins into", () => {
        const step = row({ act: { ...connect, to: { field: "boss", into: { space: "person", field: "name" } } } });
        assert.deepEqual(linesNaming([step], step)[1].b, { side: { space: "person" }, field: "name" });
    });

    it("names a link by its field and its shared columns, on the side that holds the nodes", () => {
        const link = row({
            op: "join.edges",
            link: { source: "people", columns: ["team"], field: "dept", into: { space: "depts" } },
        });
        assert.deepEqual(linesNaming([link], link), [
            { a: { side: { source: "people" }, field: "dept" }, b: { side: { space: "depts" }, field: null } },
            { a: { side: { source: "people" }, field: "team" }, b: { side: { source: "people" }, field: "team" } },
        ]);
        const adds = row({ op: "join.add", source: "staff", spaces: ["person"] });
        const shared = row({ link: { source: "people", columns: ["team"], nodes: "person" } });
        assert.deepEqual(linesNaming([adds, shared], shared), [
            { a: { side: { source: "staff" }, field: "team" }, b: { side: { source: "staff" }, field: "team" } },
        ]);
    });

    it("names an extract by its column, or by nothing when it reads none", () => {
        const extract = row({ source: "people", extract: { column: "city" } });
        assert.deepEqual(linesNaming([extract], extract)[0].a, { side: { source: "people" }, field: "city" });
        const bare = row({ source: "people" });
        assert.deepEqual(linesNaming([bare], bare)[0].a, { side: { source: "people" }, field: "" });
    });
});

describe("stepGroups", () => {
    it("draws the steps written together in this opening as one card, and any other step alone", () => {
        const a = row({ act: connect });
        const b = row({ act: { ...connect, from: { source: "people", field: "boss" } } });
        const c = row({ extract: { column: "city" } });
        const together = [[sigOf(a), sigOf(b)]];
        assert.deepEqual(
            stepGroups([a, b, c], together).map((group) => group.map((each) => each.index)),
            [[a.index, b.index], [c.index]],
        );
        // A card written together whose second step is gone draws its first step alone.
        assert.deepEqual(
            stepGroups([a, c], together).map((group) => group.map((each) => each.index)),
            [[a.index], [c.index]],
        );
        assert.notEqual(keyOfSteps([a, b]), keyOfSteps([b, a]));
    });
});

describe("linesOfJoin", () => {
    it("reads a join's matches in the order given, with a missing field read from the side's key", () => {
        const join = {
            id: "j",
            matches: [
                { a: { source: "people", field: "dept" }, b: { space: "depts" } },
                { a: { source: "people" }, b: { new: true as const } },
            ],
        };
        assert.deepEqual(linesOfJoin(join), [
            { a: { side: { source: "people" }, field: "dept" }, b: { side: { space: "depts" }, field: null } },
            { a: { side: { source: "people" }, field: null }, b: { side: null, field: null, isNew: true } },
        ]);
        const keyed = linesOfJoin(join, (side) => (side.source === undefined ? "code" : "id"));
        assert.equal(keyed[0].b.field, "code");
        assert.equal(keyed[1].a.field, "id");
    });
});

describe("linksItself and directionOf", () => {
    it("runs a link of a side to its own rows from the row to the one it names, else into-from", () => {
        const self = { code: "link", rows: [{ source: "people" }], onto: [{ source: "people" }] } as const;
        const across = { code: "link", rows: [{ source: "people" }], onto: [{ space: "depts" }] } as const;
        const empty = { code: "link", rows: [], onto: [] } as const;
        assert.isTrue(linksItself(self));
        assert.isFalse(linksItself(across));
        assert.isFalse(linksItself(empty));
        assert.equal(directionOf(self, DEFAULT_RESULT), "from-into");
        assert.equal(directionOf(across, DEFAULT_RESULT), "into-from");
        assert.equal(directionOf(self, { ...DEFAULT_RESULT, direction: "into-from" }), "into-from");
    });
});

describe("resultOf", () => {
    it("reads a link step's shared value limits, and an extract's split and columns", () => {
        const link = row({ link: { source: "people", columns: ["team"], maxShared: 5, minShared: 2 } });
        const read = resultOf(link, outcome("link"));
        assert.equal(read.maxShared, 5);
        assert.equal(read.minShared, 2);
        const plain = resultOf(row({ link: { source: "people", columns: ["team"] } }), outcome("link"));
        assert.isFalse("maxShared" in plain);
        assert.isFalse("minShared" in plain);
        const extract = resultOf(row({ extract: { column: "tags", split: ";", columns: ["x"] } }), outcome("fields"));
        assert.equal(extract.split, ";");
        assert.deepEqual(extract.columns, ["x"]);
    });

    it("reads a step with no act, link or extract as the options a new step starts with", () => {
        assert.deepEqual(resultOf(row({}), outcome("edge")), DEFAULT_RESULT);
    });

    it("reads a connect's direction the other way round when the outcome made it from its other end", () => {
        const step = row({ act: { ...connect, direction: "from-into" } });
        const same = outcome("edge", {
            acts: [
                { act: "connect", options: { from: { source: "people", field: "dept" }, into: { space: "depts" } } },
            ],
        });
        const turned = outcome("edge", {
            acts: [{ act: "connect", options: { from: { source: "depts", field: "id" }, into: { space: "people" } } }],
        });
        assert.equal(resultOf(step, same).direction, "from-into");
        assert.equal(resultOf(step, turned).direction, "into-from");
        assert.equal(resultOf(row({ act: connect }), turned).direction, "from-into");
    });

    it("reads the type of the nodes a connect's second end makes", () => {
        const typed = row({
            act: { ...connect, to: { field: "boss", into: { space: "person" }, unmatched: "add", type: "Boss" } },
        });
        assert.equal(resultOf(typed, outcome("edge")).type, "Boss");
        const untyped = row({
            act: { ...connect, to: { field: "boss", into: { space: "person" }, unmatched: "add" } },
        });
        assert.equal(resultOf(untyped, outcome("edge")).type, "");
    });
});
