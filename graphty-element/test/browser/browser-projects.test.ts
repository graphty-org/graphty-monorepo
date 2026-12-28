/**
 * @file Projects kept in the browser's IndexedDB: saved from one renderer, listed, opened in
 * another with their data, styles and results, and removed; a failed write leaves the project
 * dirty; a host with no IndexedDB, or a database another tab holds, is refused with a code.
 */

import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";

import { browserProjects } from "../../session";
import { isGraphtyError } from "../../src/errors";
import { setDefaultFeatures } from "../../src/features/resolve";
import { Graph, operationQueueOf } from "../../src/Graph";
import { OPEN_STALL_MS } from "../../src/session/openIndexedDb";
import { sphereGlb } from "../fixtures/models/fixtures";
import { withoutKinds } from "../helpers/without-kinds";

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

beforeEach(async () => {
    for (const stored of await browserProjects.list()) {
        await browserProjects.remove(stored.id);
    }
});

/**
 * A real, empty `Graph`.
 * @returns The graph.
 */
async function emptyGraph(): Promise<Graph> {
    const container = document.createElement("div");
    container.style.width = "400px";
    container.style.height = "300px";
    document.body.appendChild(container);
    const graph = new Graph(container);
    await graph.init();
    cleanups.push(() => {
        graph.dispose();
        container.remove();
    });
    return graph;
}

/**
 * A graph of three nodes in a row, with a degree run and its suggested styles.
 * @returns The graph.
 */
async function threeInARow(): Promise<Graph> {
    const graph = await emptyGraph();
    await graph.addNodes([{ id: "n1" }, { id: "n2" }, { id: "n3" }]);
    await graph.addEdges([
        { src: "n1", dst: "n2" },
        { src: "n2", dst: "n3" },
    ]);
    const session = graph.getSession();
    await session.run({ op: "algo.run", algorithm: "degree", as: "links", applySuggestedStyles: true });
    await operationQueueOf(graph).waitForCompletion();
    await session.styles.settled();
    await session.project.rename("Three in a row");
    return graph;
}

/**
 * Replace a property of an object until the test ends.
 * @param target - The object.
 * @param key - The property.
 * @param value - The value it has meanwhile.
 */
function override(target: object, key: string, value: unknown): void {
    // The window holds some globals (indexedDB) as its own properties, so put the original back
    // rather than deleting the override.
    const original = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
    cleanups.push(() => {
        if (original === undefined) {
            Reflect.deleteProperty(target, key);
        } else {
            Object.defineProperty(target, key, original);
        }
    });
}

describe("browserProjects", () => {
    it("saves a session, lists it, opens it again with its data, styles and results, and removes it", async () => {
        const from = (await threeInARow()).getSession();
        assert.isTrue(from.project.dirty);

        const stored = await browserProjects.save(from);
        assert.isFalse(from.project.dirty, "a committed write marks the project saved");
        assert.deepInclude(stored, { name: "Three in a row", nodes: 3, edges: 2 });

        const listed = await browserProjects.list();
        assert.deepStrictEqual(listed, [stored]);

        const file = await browserProjects.get(stored.id);
        assert.instanceOf(file, File);
        assert.strictEqual(file?.name, "Three in a row.graphty.json");
        assert.strictEqual(file?.type, "application/vnd.graphty+json");

        const target = await emptyGraph();
        const to = target.getSession();
        const report = await to.project.open(file);
        await operationQueueOf(target).waitForCompletion();
        await to.styles.settled();
        assert.deepStrictEqual(report.problems, []);
        assert.strictEqual(to.project.name, "Three in a row");
        assert.strictEqual(to.status.counts.nodes, 3);
        assert.strictEqual(to.status.counts.edges, 2);
        assert.deepStrictEqual(
            to.runs.list().map((run) => run.id),
            ["links"],
        );
        assert.strictEqual(to.results.get("links")?.node("n2")?.value, 2);
        assert.deepStrictEqual(withoutKinds(to.styles.toDocument()), withoutKinds(from.styles.toDocument()));

        const again = await browserProjects.save(from, { id: stored.id });
        assert.strictEqual(again.id, stored.id);
        assert.lengthOf(await browserProjects.list(), 1, "saving with an id replaces that entry");

        await browserProjects.remove(stored.id);
        assert.deepStrictEqual(await browserProjects.list(), []);
        assert.isUndefined(await browserProjects.get(stored.id));
    });

    it("keeps a model by its address when asked, and returns the save's report", async () => {
        const url = "https://models.example.com/ball.glb";
        const bytes = sphereGlb(8, 4);
        vi.stubGlobal("fetch", () =>
            Promise.resolve({
                ok: true,
                status: 200,
                headers: { get: () => null },
                body: null,
                arrayBuffer: () => Promise.resolve(bytes.slice().buffer),
            }),
        );
        cleanups.push(() => vi.unstubAllGlobals());
        const session = (await threeInARow()).getSession();
        await session.styles.add({
            name: "ball",
            target: "node",
            selector: { match: "everything" },
            set: { "node.model": url },
        });
        assert.strictEqual((await session.assets.ready(url)).state, "accepted");

        const stored = await browserProjects.save(session, { assets: { [url]: "url" } });
        assert.include(stored.report?.written ?? [], "graphty-assets");
        const file = await browserProjects.get(stored.id);
        const document = JSON.parse((await file?.text()) ?? "{}") as {
            members: { kind: string; assets?: { source?: string; stored?: string; files?: unknown[] }[] }[];
        };
        const [entry] = document.members.find((member) => member.kind === "graphty-assets")?.assets ?? [];
        assert.deepInclude(entry, { source: url, stored: "url" });
        assert.isUndefined(entry.files);
        assert.deepStrictEqual(await browserProjects.list(), [stored], "the listing carries the report too");
    });

    it("stores a version 2 file when asked, and a subset of sections as a copy that leaves the project dirty", async () => {
        setDefaultFeatures(["save-files-v2"]);
        cleanups.push(() => {
            setDefaultFeatures([]);
        });
        const from = (await threeInARow()).getSession();
        const copy = await browserProjects.save(from, { format: 2, sections: ["style"] });
        assert.isTrue(from.project.dirty, "a copy never marks the project saved");
        assert.deepStrictEqual(copy.report?.written, ["style"]);

        const stored = await browserProjects.save(from, { format: 2 });
        assert.isFalse(from.project.dirty);
        const file = await browserProjects.get(stored.id);
        const text = (await file?.text()) ?? "";
        assert.strictEqual((JSON.parse(text) as { version?: unknown }).version, 2);
        const to = (await emptyGraph()).getSession();
        const report = await to.project.open(text);
        assert.strictEqual(report.opened, "project");
        assert.strictEqual(to.status.counts.nodes, 3);
    });

    it("lists the newest first", async () => {
        const session = (await threeInARow()).getSession();
        // A save is stamped with Date.now(): the second one is stamped a millisecond after the first.
        let now = Date.now();
        override(Date, "now", () => now);
        const first = await browserProjects.save(session);
        now += 1;
        const second = await browserProjects.save(session);
        assert.deepStrictEqual(
            (await browserProjects.list()).map((stored) => stored.id),
            [second.id, first.id],
        );
    });

    it("leaves the project dirty and rejects with a GraphtyError when the write fails", async () => {
        const session = (await threeInARow()).getSession();
        override(IDBObjectStore.prototype, "put", () => {
            throw new DOMException("full", "QuotaExceededError");
        });

        const error: unknown = await browserProjects.save(session).catch((caught: unknown) => caught);
        assert.isTrue(isGraphtyError(error));
        assert.strictEqual((error as { code: string }).code, "E_TOO_LARGE");
        assert.isTrue(session.project.dirty);
        assert.deepStrictEqual(await browserProjects.list(), []);
    });

    it("saves where IndexedDB refuses Blobs, as WebKit does, and still opens a project stored as a Blob", async () => {
        const session = (await threeInARow()).getSession();
        // WebKit (Safari) cannot store a Blob in IndexedDB; this is the error it reports.
        const original = IDBObjectStore.prototype.put;
        override(IDBObjectStore.prototype, "put", function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
            if (Object.values(value as object).some((each) => each instanceof Blob)) {
                throw new DOMException("Error preparing Blob/File data to be stored in object store", "UnknownError");
            }
            return original.call(this, value, key);
        });

        const stored = await browserProjects.save(session);
        assert.isFalse(session.project.dirty);
        const file = await browserProjects.get(stored.id);
        assert.deepInclude(JSON.parse((await file?.text()) ?? "null") as object, { name: "Three in a row" });

        // A project kept by an earlier release holds its file as a Blob, and still opens.
        const text = await file?.text();
        const db = await new Promise<IDBDatabase>((resolve) => {
            const request = indexedDB.open("graphty-projects", 1);
            request.onsuccess = () => {
                resolve(request.result);
            };
        });
        await new Promise((resolve) => {
            const transaction = db.transaction("projects", "readwrite");
            original.call(transaction.objectStore("projects"), {
                id: "older",
                name: "Older",
                savedAt: 1,
                nodes: 3,
                edges: 2,
                file: new Blob([text ?? ""]),
            });
            transaction.oncomplete = resolve;
        });
        db.close();
        assert.strictEqual(await (await browserProjects.get("older"))?.text(), text);
    });

    it("refuses every storage method with E_UNSUPPORTED when there is no IndexedDB", async () => {
        override(globalThis, "indexedDB", undefined);
        const session = { project: {}, status: {} } as never;
        for (const call of [
            () => browserProjects.list(),
            () => browserProjects.save(session),
            () => browserProjects.get("x"),
            () => browserProjects.remove("x"),
        ]) {
            const error: unknown = await call().then(
                () => null,
                (caught: unknown) => caught,
            );
            assert.isTrue(isGraphtyError(error));
            assert.strictEqual((error as { code: string }).code, "E_UNSUPPORTED");
        }

        assert.isBoolean(await browserProjects.persisted());
    });

    it("rejects a save with E_UNSUPPORTED storage-blocked while another tab holds the database, and saves once it lets go", async () => {
        const session = (await threeInARow()).getSession();
        // Another tab: a connection that ignores versionchange, and a delete it blocks. Every
        // later open of the database queues behind that delete, and the browser tells it nothing.
        const holder = await new Promise<IDBDatabase>((resolve) => {
            const request = indexedDB.open("graphty-projects", 1);
            request.onsuccess = () => {
                resolve(request.result);
            };
        });
        holder.onversionchange = null;
        const blocked = new Promise((resolve) => {
            const request = indexedDB.deleteDatabase("graphty-projects");
            request.onblocked = resolve;
        });
        const deleted = new Promise((resolve) => {
            indexedDB.deleteDatabase("graphty-projects").onsuccess = resolve;
        });
        await blocked;

        // The open waits OPEN_STALL_MS for an answer the browser never gives: step it on a fake clock.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        cleanups.push(() => vi.useRealTimers());
        const saving = browserProjects.save(session).catch((caught: unknown) => caught);
        await vi.advanceTimersByTimeAsync(OPEN_STALL_MS);
        const error: unknown = await saving;
        vi.useRealTimers();
        assert.isTrue(isGraphtyError(error));
        assert.strictEqual((error as { code: string }).code, "E_UNSUPPORTED");
        assert.deepInclude((error as { details: object }).details, {
            reason: "storage-blocked",
            database: "graphty-projects",
        });
        assert.isTrue(session.project.dirty);

        holder.close();
        await deleted;
        const stored = await browserProjects.save(session);
        assert.isFalse(session.project.dirty);
        assert.deepStrictEqual(await browserProjects.list(), [stored]);
    });

    it("says whether storage is kept, and false when the browser cannot say", async () => {
        assert.isBoolean(await browserProjects.persisted());
        override(navigator, "storage", undefined);
        assert.isFalse(await browserProjects.persisted());
    });
});
