/**
 * The join workspace's words for what a step builds, what Done did, a refusal, and a reader's own
 * edits (issue #6673): each from the facts graphty-element reports.
 */
import {
    GraphtyError,
    type HistoryStep,
    type ReaderEditRow,
    type SourceStepCounts,
    type SourceStepRow,
} from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";

import {
    addStepWords,
    cellWords,
    committedWords,
    editKindWords,
    editValueWords,
    moreWords,
    refusedWords,
    repeatsWords,
    stepChangedWords,
    stepCountWords,
} from "../words";

/**
 * A step of an op, with what it built.
 * @param op - its op.
 * @param buckets - its counts, or null while it is not built.
 * @returns the step.
 */
function step(op: SourceStepRow["op"], buckets: Partial<SourceStepCounts> | null): SourceStepRow {
    return {
        op,
        buckets: buckets === null ? null : { newNodes: 0, newEdges: 0, matched: 0, groups: [], ...buckets },
    } as unknown as SourceStepRow;
}

/**
 * The commit's fact, with its counts.
 * @param params - the joins and sources it adds and takes out.
 * @returns the fact.
 */
const fact = (params: Record<string, unknown>): HistoryStep["fact"] =>
    ({ code: "data.steps-set", params }) as unknown as HistoryStep["fact"];

/**
 * A reader edit.
 * @param part - its op, column, value and pick.
 * @returns the edit.
 */
const edit = (part: Partial<ReaderEditRow>): ReaderEditRow => ({
    id: "e",
    op: "edit",
    target: { space: "person", key: "ada" },
    ...part,
});

describe("stepCountWords and addStepWords", () => {
    it("counts what each kind of step built, and nothing for one not built", () => {
        assert.equal(stepCountWords(step("join.add", { newNodes: 1 })), "1 node");
        assert.equal(stepCountWords(step("join.add", { newNodes: 3, newEdges: 1 })), "3 nodes, 1 edge");
        assert.equal(stepCountWords(step("join.merge", { groups: [2, 3] })), "2 merged");
        assert.equal(stepCountWords(step("join.edges", { newEdges: 4 })), "4 edges");
        assert.equal(stepCountWords(step("join.node-values", { matched: 7 })), "7 matched");
        assert.equal(stepCountWords(step("join.add", null)), "");
        assert.equal(addStepWords(step("join.add", { newNodes: 60, newEdges: 2 })), "60 nodes, 2 edges");
        assert.equal(addStepWords(step("join.add", null)), "");
    });

    it("lists a join whose counts change, an empty count reading as off", () => {
        assert.match(stepChangedWords("people + depts", "5 edges", ""), /^people \+ depts: 5 edges -> \S/);
        assert.match(stepChangedWords("people + depts", "", "1 edge"), /^people \+ depts: \S.* -> 1 edge$/);
    });
});

describe("committedWords", () => {
    it("says what Done did from the joins and sources it adds and takes out", () => {
        assert.equal(committedWords(fact({ joinsAdded: 1 })), "Joined");
        assert.equal(committedWords(fact({ joinsRemoved: 1 })), "Removed");
        assert.equal(committedWords(fact({ joinsAdded: 1, joinsRemoved: 1 })), "Changed");
        assert.equal(committedWords(fact({ sourcesAdded: 2 })), "Added");
        assert.equal(committedWords(fact({ sourcesRemoved: 1 })), "Removed");
        assert.equal(committedWords(fact({ sourcesAdded: 1, sourcesRemoved: 1 })), "Changed");
        assert.equal(committedWords(fact({ joinsAdded: "many" })), "Changed");
    });
});

describe("refusedWords", () => {
    it("words a refusal by its code, and any other failure as not changed", () => {
        const refusal = new GraphtyError({ code: "E_DRAFT_STALE", message: "stale", source: "data" });
        assert.equal(refusedWords(refusal), "Graph changed since the draft opened");
        const other = new GraphtyError({ code: "E_TOO_LARGE", message: "big", source: "data" });
        assert.equal(refusedWords(other), "Not changed");
        assert.equal(refusedWords(new Error("boom")), "Not changed");
    });
});

describe("the Key card's lines", () => {
    it("words repeated keys, a cell and the rows an Ignore switch would add", () => {
        assert.equal(repeatsWords({ keys: 0, rows: 0 }), "None");
        assert.equal(repeatsWords({ keys: 1, rows: 1 }), "1 key, 1 row");
        assert.equal(repeatsWords({ keys: 3, rows: 6 }), "3 keys, 6 rows");
        assert.equal(cellWords(null), "");
        assert.equal(cellWords(true), "true");
        assert.isNull(moreWords(null));
        assert.equal(moreWords(1), "(1 more)");
    });
});

describe("editKindWords and editValueWords", () => {
    it("names a reader's edit by its kind, a pick by the source it took", () => {
        assert.equal(editKindWords(edit({ op: "add" })), "Add");
        assert.equal(editKindWords(edit({ op: "add-edge" })), "Add edge");
        assert.equal(editKindWords(edit({ op: "remove" })), "Remove");
        assert.equal(editKindWords(edit({ op: "edit" })), "Value");
        assert.equal(editKindWords(edit({ op: "edit", picked: "hr" })), "Pick");
        assert.equal(editValueWords(edit({ column: "dept", value: "Research" })), "dept = Research");
        assert.equal(editValueWords(edit({ column: "dept" })), "dept = ");
        assert.equal(editValueWords(edit({})), "");
    });
});
