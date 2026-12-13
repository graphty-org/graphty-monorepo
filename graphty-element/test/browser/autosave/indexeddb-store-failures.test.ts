/**
 * The IndexedDB autosave store when the database does not cooperate: a database another page
 * upgraded past this store's version, a shared large value gone from under an entry, a commit
 * that runs out of quota, and a commit whose signal was aborted before it began. Each uses its own
 * database on a real IndexedDB.
 */

import { assert, describe, it } from "vitest";

import { indexedDbAutosaveStore } from "../../../src/autosave/indexedDbStore";
import { largeText, write } from "../../autosave/store-contract";

function databaseName(): string {
    return `graphty-autosave-failures-${crypto.randomUUID()}`;
}

function settle(req: IDBRequest | IDBOpenDBRequest): Promise<void> {
    return new Promise((resolve, reject) => {
        req.onsuccess = (): void => {
            resolve();
        };
        req.onerror = (): void => {
            reject(req.error ?? new Error("request failed"));
        };
    });
}

function deleteDatabase(name: string): Promise<void> {
    return settle(indexedDB.deleteDatabase(name));
}

/** Opens a database at a version, creating nothing in it. */
async function openAt(name: string, version?: number): Promise<IDBDatabase> {
    const req = indexedDB.open(name, version);
    await settle(req);
    return req.result;
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
    try {
        await promise;
    } catch (error) {
        return error as Error;
    }
    throw new Error("expected the promise to reject");
}

describe("IndexedDB autosave store when the database does not cooperate", () => {
    it("rejects with VersionError while another page holds a newer version, and opens once it is gone", async () => {
        const name = databaseName();
        (await openAt(name, 2)).close();
        const store = indexedDbAutosaveStore({ name });

        assert.strictEqual((await rejection(store.list("k"))).name, "VersionError");
        // A failed open is not kept: the next call tries again.
        await deleteDatabase(name);
        assert.deepEqual(await store.list("k"), []);
        await store.close();
        await deleteDatabase(name);
    });

    it("closes at once after an open that failed", async () => {
        const name = databaseName();
        (await openAt(name, 2)).close();
        const store = indexedDbAutosaveStore({ name });
        const listing = rejection(store.list("k"));
        await store.close();

        assert.strictEqual((await listing).name, "VersionError");
        await deleteDatabase(name);
    });

    it("refuses to read an entry whose large value is gone, rather than hand it back without that part", async () => {
        const name = databaseName();
        const store = indexedDbAutosaveStore({ name });
        await store.commit([write("a", "k", 0, { data: largeText("data "), rest: "r" })]);

        const db = await openAt(name);
        const tx = db.transaction("blobs", "readwrite");
        tx.objectStore("blobs").clear();
        await new Promise<void>((resolve) => {
            tx.oncomplete = (): void => {
                resolve();
            };
        });
        db.close();

        assert.strictEqual((await rejection(store.read("a"))).name, "NotFoundError");
        await store.close();
        await deleteDatabase(name);
    });

    it("rejects a commit that runs out of quota with QuotaExceededError, writes nothing, and commits next on a fresh connection", async () => {
        const name = databaseName();
        let opens = 0;
        let full = true;
        // An engine that reports quota on the request: the first readwrite transaction refuses its writes.
        const factory = {
            open(dbName: string, version?: number): IDBOpenDBRequest {
                opens += 1;
                const req = indexedDB.open(dbName, version);
                req.addEventListener("success", () => {
                    const db = req.result;
                    const make = db.transaction.bind(db);
                    db.transaction = ((...args: Parameters<IDBDatabase["transaction"]>) => {
                        const tx = make(...args);
                        if (args[1] === "readwrite" && full) {
                            full = false;
                            const objectStore = tx.objectStore.bind(tx);
                            tx.objectStore = (storeName: string): IDBObjectStore => {
                                const opened = objectStore(storeName);
                                opened.put = (): IDBRequest<IDBValidKey> => {
                                    throw new DOMException("the origin is out of space", "QuotaExceededError");
                                };
                                return opened;
                            };
                        }
                        return tx;
                    }) as IDBDatabase["transaction"];
                });
                return req;
            },
        } as unknown as IDBFactory;
        const store = indexedDbAutosaveStore({ name, factory });

        const error = await rejection(store.commit([write("a", "k", 0, { rest: "r" })]));
        assert.strictEqual(error.name, "QuotaExceededError");
        assert.strictEqual(opens, 1);

        assert.isUndefined(await store.read("a"), "the refused commit wrote nothing");
        assert.strictEqual(opens, 2, "the connection the quota error left was replaced");
        await store.commit([write("a", "k", 0, { rest: "r" })]);
        assert.strictEqual((await store.read("a"))?.parts.rest, "r");
        await store.close();
        await deleteDatabase(name);
    });

    it("rejects a commit whose signal was aborted before it began, and opens nothing for it", async () => {
        let opens = 0;
        const factory = {
            open(dbName: string, version?: number): IDBOpenDBRequest {
                opens += 1;
                return indexedDB.open(dbName, version);
            },
        } as unknown as IDBFactory;
        const store = indexedDbAutosaveStore({ name: databaseName(), factory });
        const controller = new AbortController();
        controller.abort();

        const error = await rejection(store.commit([write("a", "k", 0, { rest: "r" })], { signal: controller.signal }));
        assert.strictEqual(error.name, "AbortError");
        assert.strictEqual(opens, 0);
        await store.close();
    });
});
