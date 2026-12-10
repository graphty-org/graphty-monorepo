/**
 * The IndexedDB autosave store where there is no IndexedDB, as in Node or a locked-down browser
 * context: every call rejects with NotSupportedError, keeps rejecting (nothing broken is kept),
 * and close still settles.
 */
import { assert, describe, it } from "vitest";

import { indexedDbAutosaveStore } from "../../src/autosave/indexedDbStore";
import { write } from "./store-contract";

async function rejection(promise: Promise<unknown>): Promise<Error> {
    try {
        await promise;
    } catch (error) {
        return error as Error;
    }
    throw new Error("expected the promise to reject");
}

describe("IndexedDB autosave store with no IndexedDB", () => {
    it("rejects every call with NotSupportedError and still closes", async () => {
        assert.isUndefined(globalThis.indexedDB, "this project runs with no IndexedDB");
        const store = indexedDbAutosaveStore();

        const errors = [
            await rejection(store.list("k")),
            await rejection(store.read("a")),
            await rejection(store.commit([write("a", "k", 0, { rest: "r" })])),
            await rejection(store.remove("a")),
        ];
        assert.deepEqual(
            errors.map((error) => error.name),
            ["NotSupportedError", "NotSupportedError", "NotSupportedError", "NotSupportedError"],
        );
        await store.close();
    });
});
