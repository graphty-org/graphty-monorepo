/**
 * How the Assistant reads what graphty-element threw: a refusal from a real headless session keeps
 * its own code; a `GraphtyError` keeps only its text and number facts; an `AiConfigError` keeps its
 * code and params; anything else takes the stage's code with no facts.
 */
import { AiConfigError } from "@graphty/graphty-element/ai";
import { createGraphSession, GraphtyError } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";

import { failureOf } from "../connection";

describe("failureOf", () => {
    it("keeps the code of a real session's refusal", async () => {
        const session = createGraphSession();
        let thrown: unknown;
        try {
            // A standalone session has no algorithm executor, so the element refuses the run.
            await session.runs.start("degree");
        } catch (error) {
            thrown = error;
        } finally {
            session.dispose();
        }
        assert.strictEqual(failureOf(thrown, "AI_FAILED").code, "E_UNSUPPORTED");
    });

    it("keeps a GraphtyError's text and number facts and drops the rest", () => {
        const error = new GraphtyError({
            code: "E_MISSING_PACKAGE",
            message: "English for people debugging",
            source: "config",
            details: { package: "@mlc-ai/web-llm", count: 2, nested: { a: 1 }, flag: true },
        });
        assert.deepEqual(failureOf(error, "AI_FAILED"), {
            code: "E_MISSING_PACKAGE",
            params: { package: "@mlc-ai/web-llm", count: 2 },
        });
    });

    it("keeps an AiConfigError's code and params", () => {
        const params = { agent: "helper", field: "model", reason: "missing" };
        assert.deepEqual(failureOf(new AiConfigError(params), "AI_FAILED"), { code: "AI_CONFIG_INVALID", params });
    });

    it("takes the stage's code for anything else", () => {
        assert.deepEqual(failureOf(new Error("network"), "AI_NOT_ENABLED"), { code: "AI_NOT_ENABLED", params: {} });
        assert.deepEqual(failureOf("a string", "AI_FAILED"), { code: "AI_FAILED", params: {} });
    });
});
