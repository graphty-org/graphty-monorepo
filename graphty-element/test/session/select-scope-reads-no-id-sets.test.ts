/**
 * Selecting a scope ("largest-component", a kept set) resolved it to sets of ids, one per node and
 * edge, and then looked every id up again to get back the row it started from. Selecting the
 * largest component of a 100,000-node graph from the Inspector spent most of its click there
 * (issue #10801). Counted, never timed: the id sets built while the selection is made.
 */

import { assert, describe, it } from "vitest";

import { resolveCounters } from "../../src/session/sets/resolve";
import { makeSession } from "./helpers";

describe("selecting a scope", () => {
    it("selects the largest component from the scope's bitmaps, with no id set built", async () => {
        const harness = makeSession();
        // A path of five nodes and a separate pair: the path is the largest component.
        harness.add(
            ["a", "b", "c", "d", "e", "x", "y"].map((id) => ({ id })),
            [
                { src: "a", dst: "b" },
                { src: "b", dst: "c" },
                { src: "c", dst: "d" },
                { src: "d", dst: "e" },
                { src: "x", dst: "y" },
            ],
        );
        const { session } = harness;

        const before = resolveCounters.idSetBuilds;
        await session.selection.apply({ scope: "largest-component" }, "replace", { cause: "user" });

        assert.strictEqual(resolveCounters.idSetBuilds - before, 0, "id sets built");
        assert.sameMembers([...session.selection.nodes], ["a", "b", "c", "d", "e"]);
    });
});
