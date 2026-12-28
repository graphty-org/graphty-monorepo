/**
 * How a selection step relative to a reference reads, over a real headless session: each hops and
 * touching form's name, each reference's words, and the reasons a step waits; and how one of
 * something and a summary of numbered values read.
 */
import { createGraphSession, type GraphSession, type RuleTree } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import { countWords, reasonWords, stepWords, summaryValues } from "../words";

const sessions: GraphSession[] = [];

afterEach(() => {
    for (const session of sessions.splice(0)) {
        session.dispose();
    }
});

/**
 * A headless session over three nodes, with Ava selected.
 * @returns the session.
 */
async function sessionWithNodes(): Promise<GraphSession> {
    const session = createGraphSession();
    sessions.push(session);
    await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
    await session.selection.apply({ nodes: ["a"] }, "replace");
    return session;
}

/**
 * A step's row words for a rule.
 * @param session - the session.
 * @param rule - the rule.
 * @param ends - an edge step's ends.
 * @returns the value and the test.
 */
const said = (session: GraphSession, rule: RuleTree, ends?: "either"): { value: string; test: string } =>
    stepWords(session, { op: "add", rule, ...(ends === undefined ? {} : { ends }) }, "node");

describe("a relative step's words over a session", () => {
    it("names each hops form", async () => {
        const session = await sessionWithNodes();
        assert.strictEqual(said(session, { kind: "hops", direction: "out", max: 1 }).value, "Downstream of");
        assert.strictEqual(said(session, { kind: "hops", direction: "in", max: 1 }).value, "Upstream of");
        assert.strictEqual(said(session, { kind: "hops" }).value, "Connected to");
        assert.strictEqual(said(session, { kind: "hops", max: 0 }).value, "Is in");
        assert.strictEqual(said(session, { kind: "hops", max: 1 }).value, "Within 1 hop of");
        assert.strictEqual(said(session, { kind: "hops", max: 3 }).value, "Within 3 hops of");
    });

    it("names each touching form and a shared value", async () => {
        const session = await sessionWithNodes();
        assert.strictEqual(said(session, { kind: "touching", ends: "either" }).value, "Edges touching");
        assert.strictEqual(said(session, { kind: "touching", ends: "both" }).value, "Edges within");
        assert.strictEqual(said(session, { kind: "touching", ends: "one" }).value, "Edges leaving");
        assert.strictEqual(said(session, { kind: "same-value", path: "data.name" }).value, "Shares a value with");
    });

    it("says each reference, and when either end is enough", async () => {
        const session = await sessionWithNodes();
        const test = (of: Extract<RuleTree, { kind: "hops" }>["of"]): string =>
            said(session, { kind: "hops", max: 1, ...(of === undefined ? {} : { of }) }).test;
        assert.strictEqual(test(undefined), "");
        assert.strictEqual(test("hovered-or-selected"), "Hovered or selected");
        assert.strictEqual(test("so-far"), "So far");
        assert.strictEqual(test("selection"), "Selected (1)");
        assert.strictEqual(test({ set: "gone" }), "A set");
        assert.strictEqual(test({ nodes: ["b"] }), session.data.nodeName("b").name);
        assert.strictEqual(test({ nodes: ["a", "b"] }), "2 nodes");
        assert.strictEqual(test("graph"), "A scope");
        assert.strictEqual(said(session, { kind: "hops", max: 1, of: "so-far" }, "either").test, "So far either end");
    });
});

describe("a step's reasons, counts and summaries", () => {
    it("says no reason as nothing, and which earlier step a step waits for", () => {
        assert.deepEqual(reasonWords(null), { short: "", long: "" });
        const waits = { code: "waits-for", params: { step: "s2" } } as const;
        assert.deepEqual(reasonWords(waits, ["s1", "s2"]), {
            short: "Waits for step 2",
            long: "Waits for step 2",
        });
        assert.deepEqual(reasonWords(waits, ["s1"]), { short: "Waits", long: "Waits for an earlier step" });
        assert.deepEqual(reasonWords({ code: "waits-for", params: {} }), {
            short: "Waits",
            long: "Waits for an earlier step",
        });
    });

    it("says one of something in the singular", () => {
        assert.strictEqual(countWords(1, 1, "node"), "1 of 1 node");
        assert.strictEqual(countWords(1, 2, "edge"), "1 of 2 edges");
    });

    it("summarizes numbered values by their numbers, and many values with how many more", () => {
        assert.strictEqual(summaryValues(["Group 1", "Group 4"]), "1, 4");
        assert.strictEqual(summaryValues(["Group 1", "Team 2"]), "Group 1, Team 2");
        assert.strictEqual(
            summaryValues(["Group 1", "Group 2", "Group 3", "Group 4", "Group 5", "Group 6", "Group 7", "Group 8"]),
            "1, 2, 3, 4, 5 +3",
        );
    });
});
