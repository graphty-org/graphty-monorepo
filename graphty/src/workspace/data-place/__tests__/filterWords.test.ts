import { assert, describe, it } from "vitest";

import { chipName, chipWords, filterChangeWords, type Namer, ruleWords, statusWords } from "../filterWords";

const NAMES: Namer = { attribute: (path) => path.replace("data.", ""), node: (id) => String(id) };
const SHOWING = { visibleNodes: 9, totalNodes: 22, visibleEdges: 14, totalEdges: 30 };

describe("the Filters words", () => {
    it("reads each step as one sentence", () => {
        assert.equal(ruleWords({ kind: "range", attribute: "data.weight", min: 4 }, NAMES), "weight is at least 4");
        assert.equal(ruleWords({ kind: "range", attribute: "data.weight", max: 2.5 }, NAMES), "weight is at most 2.5");
        // A tier 4 degree leaf reads as its step's row does, never "a rule".
        assert.equal(ruleWords({ kind: "degree", min: 4 }, NAMES), "Degree min 4");
        assert.equal(ruleWords({ kind: "degree", min: 3, max: 7, direction: "in" }, NAMES), "In degree 3 to 7");
        assert.equal(ruleWords({ kind: "isolated" }, NAMES), "Isolated");
        assert.equal(
            ruleWords({ kind: "range", attribute: "data.age", min: 20, max: 30, nodes: "ends" }, NAMES),
            "age is between 20 and 30",
        );
        assert.equal(
            ruleWords({ kind: "categories", attribute: "data.team", values: ["red", "blue"] }, NAMES),
            "team is red or blue",
        );
        assert.equal(ruleWords({ kind: "member", of: "largest-component" }, NAMES), "in the largest component");
        // A neighborhood leads with its hop count, so a cut row still tells two steps apart.
        assert.equal(ruleWords({ kind: "neighborhood", seeds: ["Ava"], depth: 1 }, NAMES), "within 1 hop of Ava");
        assert.equal(
            ruleWords({ kind: "neighborhood", seeds: ["Ava", "Ben"], depth: 1 }, NAMES),
            "within 1 hop of 2 nodes",
        );
        assert.equal(ruleWords({ kind: "neighborhood", seeds: ["Ava"], depth: 2 }, NAMES), "within 2 hops of Ava");
        assert.equal(
            ruleWords({ kind: "neighborhood", seeds: ["Ava"], depth: 1, direction: "out" }, NAMES),
            "within 1 hop out from Ava",
        );
        assert.equal(
            ruleWords({ kind: "neighborhood", seeds: ["Ava"], depth: 1, direction: "in" }, NAMES),
            "within 1 hop into Ava",
        );
    });

    it("reads every rule a condition card makes as a sentence", () => {
        const text = (mode: "substring" | "starts-with" | "ends-with" | "exact") =>
            ruleWords({ kind: "text", reads: "data.name", mode, text: "Mme" }, NAMES);
        assert.equal(text("substring"), "name contains Mme");
        assert.equal(text("starts-with"), "name starts with Mme");
        assert.equal(text("ends-with"), "name ends with Mme");
        assert.equal(text("exact"), "name is Mme");
        const has = { kind: "text", reads: "data.email", mode: "regex", text: "" } as const;
        assert.equal(ruleWords(has, NAMES), "email has a value");
        assert.equal(ruleWords({ kind: "not", of: has }, NAMES), "email has no value");
        assert.equal(
            ruleWords(
                {
                    kind: "any",
                    of: [
                        { kind: "categories", attribute: "data.role", values: ["board"] },
                        { kind: "not", of: { ...has, reads: "data.role" } },
                    ],
                },
                NAMES,
            ),
            "role is board or role has no value",
        );
        assert.equal(
            ruleWords({ kind: "threshold", path: "data.donations", top: 5, ties: "all" }, NAMES),
            "donations is among the highest 5",
        );
    });

    it("names the chip and the status line, the edges too when a card hides by an edge value", () => {
        assert.equal(chipWords(SHOWING), "9 of 22 nodes");
        assert.equal(chipWords(SHOWING, true), "9 of 22 nodes, 14 of 30 edges");
        assert.equal(statusWords(true, SHOWING), "Filter on: 9 of 22 nodes, 14 edges");
        assert.equal(statusWords(false, SHOWING), "Filter off");
    });

    it("names the card an Undo or Redo took back, for a condition's codes and a step's", () => {
        assert.equal(
            filterChangeWords("visibility.condition-off", "weight is at least 4"),
            'turning off the filter "weight is at least 4"',
        );
        assert.equal(
            filterChangeWords("visibility.condition-add", "weight is at least 4"),
            'adding the filter "weight is at least 4"',
        );
        assert.equal(filterChangeWords("visibility.step-edit", "x"), 'editing the filter "x"');
        assert.isNull(filterChangeWords("visibility.filter", "x"));
    });

    it("names the cards that are on in the chip's name and tooltip", () => {
        assert.equal(
            chipName("9 of 22 nodes", ["weight is at least 4"]),
            'Filter: 9 of 22 nodes, filtered by "weight is at least 4"',
        );
        assert.equal(
            chipName("9 of 22 nodes", ["weight is at least 4", "in the largest component"]),
            'Filter: 9 of 22 nodes, filtered by "weight is at least 4", "in the largest component"',
        );
    });

    it("reads every other kind of rule, and a union of steps by its groups", () => {
        const named: Namer = {
            ...NAMES,
            value: (path, value) => (value === "true" ? "Yes" : value),
            source: (key) => `load ${key}`,
        };
        assert.equal(ruleWords({ kind: "range", attribute: "data.weight" }, NAMES), "weight has a value");
        assert.equal(
            ruleWords({ kind: "text", reads: "data.name", mode: "regex", text: "^M" }, NAMES),
            "name matches ^M",
        );
        assert.equal(ruleWords({ kind: "text", reads: "data.ok", mode: "exact", text: "true" }, named), "ok is Yes");
        assert.equal(
            ruleWords({ kind: "categories", attribute: "data.ok", values: ["true", "false"] }, named),
            "ok is Yes or false",
        );
        assert.equal(ruleWords({ kind: "threshold", path: "data.age", above: 40 }, NAMES), "age is above 40");
        assert.equal(
            ruleWords({ kind: "not", of: { kind: "member", of: "largest-component" } }, NAMES),
            "not: in the largest component",
        );
        assert.equal(
            ruleWords({ kind: "all", of: [{ kind: "isolated" }, { kind: "self-loop" }] }, NAMES),
            "Isolated and Self-loops",
        );
        assert.equal(ruleWords({ kind: "repeated-edge" }, NAMES), "Repeated edges");
        assert.equal(ruleWords({ kind: "component", id: 3 }, NAMES), "in component 3");
        assert.equal(ruleWords({ kind: "source", sources: ["a", "b"] }, named), "from load a or load b");
        assert.equal(ruleWords({ kind: "source", sources: ["a"] }, NAMES), "from a");
        assert.equal(ruleWords({ kind: "degree" }, NAMES), "Degree");
        assert.equal(ruleWords({ kind: "degree", max: 2, direction: "out" }, NAMES), "Out degree max 2");
        const isolated = { kind: "isolated" } as const;
        const loops = { kind: "self-loop" } as const;
        assert.equal(
            ruleWords(
                {
                    kind: "union",
                    side: "nodes",
                    within: "graph",
                    branches: [
                        {
                            start: "none",
                            steps: [
                                { op: "add", rule: isolated },
                                { op: "except", rule: loops },
                            ],
                        },
                        { start: "all", steps: [{ op: "keep", rule: loops }] },
                        { start: "none", steps: [] },
                    ],
                },
                NAMES,
            ),
            "Isolated, except Self-loops or keep Self-loops",
        );
        assert.equal(ruleWords({ kind: "union", side: "nodes", within: "graph", branches: [] }, NAMES), "a selection");
    });
});
