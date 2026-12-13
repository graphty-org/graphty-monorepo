/**
 * Autosave on the page, without a browser: the key an element resolves, and the persistent-storage
 * request `persist: true` makes. The page is an {@link AutosaveEnvironment} the test owns (event
 * targets for the window and the document, a storage manager that counts its calls, a clock and
 * locks); the session, the writer and the store are real.
 */

import { assert, describe, it } from "vitest";

import {
    type AutosaveEnvironment,
    ElementAutosave,
    listAutosaves,
    type PageLocks,
    resolveAutosaveKey,
} from "../../src/autosave/elementAutosave";
import { memoryAutosaveStore } from "../../src/autosave/memoryStore";
import type { AutosaveStore } from "../../src/autosave/types";
import { type GraphtyError, isGraphtyError } from "../../src/errors/GraphtyError";
import type { GraphSession } from "../../src/session/types";
import { disposedAfterEach } from "../helpers/disposed-after-each";
import { baseSession, sessionWithRuns } from "../helpers/project-session";
import { FakeClock, FakeLocks } from "./fakes";

const owned = disposedAfterEach();

describe("the autosave key", () => {
    const base = { attribute: "", id: "", location: "/page?x=1#top", bareWithoutId: 1 };

    it("autosaveOptions.key wins over the attribute", () => {
        assert.strictEqual(
            resolveAutosaveKey({ ...base, optionKey: "acme.option", attribute: "acme.attr" }),
            "acme.option",
        );
    });

    it("the attribute's value is the key when no option names one", () => {
        assert.strictEqual(resolveAutosaveKey({ ...base, optionKey: undefined, attribute: "acme.attr" }), "acme.attr");
        assert.strictEqual(resolveAutosaveKey({ ...base, optionKey: "", attribute: "acme.attr" }), "acme.attr");
    });

    it("a bare attribute keys by the page's address and the element's id", () => {
        assert.strictEqual(resolveAutosaveKey({ ...base, optionKey: undefined, id: "graph" }), "/page?x=1#top#graph");
        assert.strictEqual(resolveAutosaveKey({ ...base, optionKey: undefined }), "/page?x=1#top#");
    });

    it("a bare attribute on several elements without an id is ambiguous, never keyed by position", () => {
        assert.deepStrictEqual(resolveAutosaveKey({ ...base, optionKey: undefined, bareWithoutId: 2 }), {
            code: "E_AUTOSAVE_KEY_AMBIGUOUS",
            params: { elements: 2 },
        });
        assert.strictEqual(
            resolveAutosaveKey({ ...base, optionKey: undefined, id: "mine", bareWithoutId: 2 }),
            "/page?x=1#top#mine",
        );
    });
});

/** A page the test owns, and what its storage manager was asked. */
function page(): { env: AutosaveEnvironment; persistCalls: () => number } {
    let persistCalls = 0;
    let persisted = false;
    const locks: PageLocks = Object.assign(new FakeLocks(), { wait: () => Promise.resolve() });
    const env: AutosaveEnvironment = {
        window: new EventTarget(),
        document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
        storage: {
            persist: () => {
                persistCalls += 1;
                persisted = true;
                return Promise.resolve(true);
            },
            persisted: () => Promise.resolve(persisted),
            estimate: () => Promise.resolve({ usage: 1000, quota: 2 ** 40 }),
        },
        sessionStorage: () => undefined,
        locks,
        clock: new FakeClock(),
        userActivated: () => false,
        thirdParty: () => false,
        defaultStore: () => undefined,
    };
    return { env, persistCalls: () => persistCalls };
}

/**
 * Autosave started on a page, over a session holding a small graph.
 * @param env - The page.
 * @param store - The store.
 * @returns The element's autosave and its session.
 */
async function started(
    env: AutosaveEnvironment,
    store: AutosaveStore,
): Promise<{ autosave: ElementAutosave; session: Awaited<ReturnType<typeof baseSession>> }> {
    const session = owned(await baseSession());
    const autosave = new ElementAutosave(() => undefined, env);
    await autosave.start({
        session,
        key: "test.persist",
        options: { persist: true, store },
        restore: "auto",
        pageConfig: {},
        reloadPage: () => Promise.resolve(),
    });
    return { autosave, session };
}

describe("persist: true", () => {
    it("asks for persistent storage once, after the first write that follows a user gesture", async () => {
        const { env, persistCalls } = page();
        const { autosave, session } = await started(env, memoryAutosaveStore());

        await session.config.set({ name: "Before any gesture" });
        await autosave.api.flush();
        assert.strictEqual(autosave.api.status.state, "saved");
        assert.strictEqual(persistCalls(), 0, "no gesture yet: nothing asked");

        env.window.dispatchEvent(new Event("pointerdown"));
        assert.strictEqual(persistCalls(), 0, "a gesture alone asks nothing: the write after it does");

        await session.config.set({ name: "After a gesture" });
        await autosave.api.flush();
        await autosave.api.ready;
        // The request runs after the commit's status change; let it settle.
        await Promise.resolve();
        assert.strictEqual(persistCalls(), 1);

        await session.config.set({ name: "Later" });
        await autosave.api.flush();
        await Promise.resolve();
        assert.strictEqual(persistCalls(), 1, "once per page load");
        autosave.depart();
    });

    it("is not asked for when the option is off, whatever the reader does", async () => {
        const { env, persistCalls } = page();
        const session = owned(await baseSession());
        const autosave = new ElementAutosave(() => undefined, env);
        await autosave.start({
            session,
            key: "test.persist-off",
            options: { store: memoryAutosaveStore() },
            restore: "auto",
            pageConfig: {},
            reloadPage: () => Promise.resolve(),
        });
        env.window.dispatchEvent(new Event("keydown"));
        await session.config.set({ name: "Edited" });
        await autosave.api.flush();
        await Promise.resolve();
        assert.strictEqual(persistCalls(), 0);
        autosave.depart();
    });
});

describe("autosave off", () => {
    it("restore and remove refuse with a coded error, and the rest answer as empty", async () => {
        const { env } = page();
        const control = new ElementAutosave(() => undefined, env);
        control.off();
        assert.isNull(await control.api.ready);
        assert.strictEqual(control.api.status.state, "off");
        assert.deepStrictEqual(await control.api.list(), []);
        for (const call of [() => control.api.restore("any"), () => control.api.remove("any")]) {
            let refused: unknown = null;
            try {
                await call();
            } catch (error) {
                refused = error;
            }

            assert.isTrue(isGraphtyError(refused), "a GraphtyError");
            assert.strictEqual((refused as GraphtyError).code, "E_UNSUPPORTED");
            assert.deepStrictEqual((refused as GraphtyError).details, { reason: "autosave-off" });
        }
    });
});

describe("the ephemeral fact", () => {
    /**
     * The ephemeral fact autosave reports once started on a page.
     * @param change - What to change on the test's page.
     * @returns The fact.
     */
    async function ephemeral(change: (env: AutosaveEnvironment) => AutosaveEnvironment): Promise<string> {
        const { autosave } = await started(change(page().env), memoryAutosaveStore());
        const fact = autosave.api.status.ephemeral;
        autosave.depart();
        return fact;
    }

    it("is unknown on a normal profile whose quota is small, as on a small disk", async () => {
        const fact = await ephemeral((env) => ({
            ...env,
            storage: {
                ...env.storage,
                estimate: () => Promise.resolve({ usage: 1000, quota: 50 * 2 ** 20 }),
                getDirectory: () => Promise.resolve({} as FileSystemDirectoryHandle),
            },
        }));
        assert.strictEqual(fact, "unknown");
    });

    it("is likely where the origin private file system is refused (Safari's, Firefox's private windows)", async () => {
        const fact = await ephemeral((env) => ({
            ...env,
            storage: {
                ...env.storage,
                getDirectory: () => Promise.reject(new DOMException("denied", "SecurityError")),
            },
        }));
        assert.strictEqual(fact, "likely");
    });

    it("is likely in another site's frame", async () => {
        assert.strictEqual(await ephemeral((env) => ({ ...env, thirdParty: () => true })), "likely");
    });
});

describe("while the page is hidden", () => {
    it("writes a change made during a write right after it, with no timer (issue #3485)", async () => {
        const { env } = page();
        const clock = env.clock as FakeClock;
        const inner = memoryAutosaveStore();
        let held = false;
        let release: (() => void) | null = null;
        const store: AutosaveStore = {
            ...inner,
            commit: async (writes, options) => {
                if (held) {
                    held = false;
                    await new Promise<void>((resolve) => {
                        release = resolve;
                    });
                }

                return inner.commit(writes, options);
            },
        };
        let onSaved: (() => void) | null = null;
        const session = owned(await baseSession());
        const autosave = new ElementAutosave((type, detail) => {
            if (type === "graphty-autosave-status" && (detail as { state: string }).state === "saved") {
                onSaved?.();
            }
        }, env);
        await autosave.start({
            session,
            key: "test.hidden",
            options: { store },
            restore: "auto",
            pageConfig: {},
            reloadPage: () => Promise.resolve(),
        });
        await session.config.set({ name: "Before hiding" });
        await autosave.api.flush();
        (env.document as { visibilityState: string }).visibilityState = "hidden";
        env.document.dispatchEvent(new Event("visibilitychange"));
        await autosave.api.flush();

        held = true;
        const firstWrite = new Promise<void>((resolve) => {
            const look = (): void => {
                if (release === null) {
                    queueMicrotask(look);
                } else {
                    resolve();
                }
            };
            look();
        });
        await session.config.set({ name: "While hidden" });
        await firstWrite;
        // A change that leaves the status as it was ("pending", the write in flight).
        autosave.api.stash("test.note", 1);
        // The write takes longer than the debounce, as on a loaded machine.
        const { fired } = clock;
        clock.advance(2000);
        assert.strictEqual(clock.fired, fired, "no debounce or maximum-wait timer was armed while hidden");
        const saved = new Promise<void>((resolve) => {
            onSaved = resolve;
        });
        (release as unknown as () => void)();
        await saved;
        assert.strictEqual(autosave.api.status.state, "saved");
        assert.deepStrictEqual(autosave.api.stashed("test.note"), 1);
        autosave.depart();
    });
});

describe("a remount", () => {
    it("finds an edit made while the page's own load was still running (issues #5038, #5039)", async () => {
        const { env } = page();
        const inner = memoryAutosaveStore();
        // Commits wait until the test opens them, as an IndexedDB commit is still running when an
        // element added again in the same task lists the key's entries.
        let open = (): void => undefined;
        const opened = new Promise<void>((resolve) => {
            open = resolve;
        });
        const store: AutosaveStore = {
            ...inner,
            commit: async (writes, options) => {
                await opened;
                return inner.commit(writes, options);
            },
        };
        const key = "test.remount-during-load";
        const startOn = async (session: GraphSession): Promise<ElementAutosave> => {
            const autosave = new ElementAutosave(() => undefined, env);
            await autosave.start({
                session,
                key,
                options: { store },
                restore: "auto",
                pageConfig: {},
                reloadPage: () => Promise.resolve(),
            });
            return autosave;
        };

        const firstSession = owned(await baseSession());
        const first = await startOn(firstSession);
        // The page's rows arrive as a load that has not settled when the reader edits: a large or a
        // busy page settles its load long after its rows are in, so the edit is held until then.
        let settle = (): void => undefined;
        void first.admit(
            { kind: "rows", nodes: [{ id: "a" }] },
            () =>
                new Promise<void>((resolve) => {
                    settle = resolve;
                }),
        );
        await firstSession.config.set({ name: "Edited while the load ran" });
        first.depart();
        settle();

        // The remounted element is fresh: a graph it already held would keep the restore out (#3313).
        const secondSession = owned(sessionWithRuns());
        const second = startOn(secondSession);
        open();
        const restored = await (await second).api.ready;
        assert.isNotNull(restored, "the remount waited for the departed element's final write");
        assert.strictEqual(secondSession.project.name, "Edited while the load ran");
        (await second).depart();
    });
});

describe("a reload while this tab's work is being reopened", () => {
    it("still names the work as this tab's own, until the reopening page writes (issue #6484)", async () => {
        const items = new Map<string, string>();
        const storage = {
            getItem: (name: string) => items.get(name) ?? null,
            setItem: (name: string, value: string) => items.set(name, value),
            removeItem: (name: string) => items.delete(name),
        };
        const tab = { name: "" };
        const pageWithSession = (): AutosaveEnvironment => ({ ...page().env, sessionStorage: () => storage, tab });
        const key = "test.reload-while-reopening";
        const store = memoryAutosaveStore();
        // Starts autosave on a page; `setUp` is the page's own setup, made while autosave starts.
        const startOn = async (
            env: AutosaveEnvironment,
            session: GraphSession,
            setUp?: () => Promise<unknown>,
        ): Promise<ElementAutosave> => {
            const autosave = new ElementAutosave(() => undefined, env);
            const starting = autosave.start({
                session,
                key,
                options: { store },
                restore: "manual",
                pageConfig: {},
                reloadPage: () => Promise.resolve(),
            });
            await setUp?.();
            await starting;
            return autosave;
        };

        // The reader's work, written.
        const firstSession = owned(await baseSession());
        const first = await startOn(pageWithSession(), firstSession);
        await firstSession.config.set({ name: "The reader's work" });
        await first.api.flush();
        const { entry } = first.api.status;
        assert.isNotNull(entry);
        first.depart();

        // The reload: the page that reopens it sets itself up before it restores the work, which
        // starts an entry of the page's own, written first.
        const reopenSession = owned(sessionWithRuns());
        // Setup holds nothing a file lacks: the page saves it here, as a page whose history is not
        // recording yet leaves it.
        const reopening = await startOn(pageWithSession(), reopenSession, async () => {
            await reopenSession.config.set({ runPlacement: "top" });
            await reopenSession.project.save();
        });
        await reopening.api.flush();
        const { entry: setup } = reopening.api.status;
        assert.isNotNull(setup);
        assert.notStrictEqual(setup, entry);
        assert.isFalse(reopening.api.status.unexported, "the page's setup is not the reader's work");
        assert.strictEqual(items.get(`graphty-autosave:own:${key}`), setup);
        // The tab's record keeps the work newest too, so a tab that lost session storage finds it.
        assert.strictEqual(tab.name.split(",").at(-1)?.replace("graphty-autosave:", ""), entry);

        // A second reload here still finds the reader's work as this tab's own.
        const listed = await listAutosaves(key, { store });
        assert.deepEqual(
            listed.filter((each) => each.own === true).map((each) => each.id),
            [entry],
        );

        // Once the work is reopened, the tab names it alone.
        await reopening.api.restore(entry, { discard: true });
        await reopening.api.flush();
        assert.strictEqual(items.get(`graphty-autosave:own:${key}`), entry);
        assert.isFalse(items.has(`graphty-autosave:own-before:${key}`));
        assert.strictEqual(reopenSession.project.name, "The reader's work");
        // The page's setup entry is gone, not kept as replaced work: loading the page sets it up
        // again (issue #9978).
        assert.deepEqual(
            (await store.list(key)).map((meta) => meta.id),
            [entry],
        );
        reopening.depart();
    });
});

describe("a graph opened while autosave starts", () => {
    it("is the reader's work, kept when the project is replaced (issue #9978)", async () => {
        const key = "test.graph-while-starting";
        const store = memoryAutosaveStore();
        const session = owned(sessionWithRuns());
        const autosave = new ElementAutosave(() => undefined, page().env);
        const starting = autosave.start({
            session,
            key,
            options: { store },
            restore: "manual",
            pageConfig: {},
            reloadPage: () => Promise.resolve(),
        });
        // The reader picks a graph before the start has listed the store.
        await session.data.addNodes([{ id: "a" }, { id: "b" }]);
        await starting;
        await autosave.api.flush();
        const { entry } = autosave.api.status;
        assert.isNotNull(entry);

        await session.data.clear();
        await autosave.api.flush();
        const kept = (await store.list(key)).find((meta) => meta.id === entry);
        assert.strictEqual(kept?.ended, "replaced", "the opened graph is kept as replaced work");
        autosave.depart();
    });
});

describe("a write made while autosave starts", () => {
    it("is told by a status event, as the status getter already reports it (issue #11230)", async () => {
        const key = "test.write-while-starting";
        const store = memoryAutosaveStore();
        // The start waits on the storage facts, as it waits behind an element of this tab that is
        // still leaving: a flush the page asks for meanwhile writes all the same.
        let open = (): void => undefined;
        const opened = new Promise<void>((resolve) => {
            open = resolve;
        });
        const base = page().env;
        const env: AutosaveEnvironment = {
            ...base,
            storage: {
                ...base.storage,
                estimate: async () => {
                    await opened;
                    return { usage: 1000, quota: 2 ** 40 };
                },
            },
        };
        const told: (string | null)[] = [];
        const session = owned(sessionWithRuns());
        const autosave = new ElementAutosave((type, detail) => {
            if (type === "graphty-autosave-status") {
                told.push((detail as { entry: string | null }).entry);
            }
        }, env);
        const starting = autosave.start({
            session,
            key,
            options: { store },
            restore: "manual",
            pageConfig: {},
            reloadPage: () => Promise.resolve(),
        });
        await session.data.addNodes([{ id: "a" }, { id: "b" }]);
        await autosave.api.flush();
        const { entry } = autosave.api.status;
        assert.isNotNull(entry, "the flush wrote while the start waited");
        assert.include(told, entry, "the write that gave the status its entry was told");
        open();
        await starting;
        autosave.depart();
    });
});

describe("a write made while the start's restore runs", () => {
    it("is told by a status event, since the entry is the page's own, not a restored one (issue #11245)", async () => {
        const key = "test.write-while-restoring";
        const store = memoryAutosaveStore();
        // The restore asks which entries other tabs hold once it has listed them; that answer is held
        // back, as a loaded machine holds it, while the page writes.
        let listed = false;
        let answer = (): void => undefined;
        const answered = new Promise<void>((resolve) => {
            answer = resolve;
        });
        const listing: AutosaveStore = {
            ...store,
            list: (of) => {
                listed = true;
                return store.list(of);
            },
        };
        const base = page().env;
        const held = base.locks.held.bind(base.locks);
        const env: AutosaveEnvironment = {
            ...base,
            locks: Object.assign(base.locks, {
                held: async () => {
                    if (listed) {
                        await answered;
                    }
                    return held();
                },
            }),
        };
        const told: (string | null)[] = [];
        const session = owned(sessionWithRuns());
        const autosave = new ElementAutosave((type, detail) => {
            if (type === "graphty-autosave-status") {
                told.push((detail as { entry: string | null }).entry);
            }
        }, env);
        const starting = autosave.start({
            session,
            key,
            options: { store: listing },
            restore: "auto",
            pageConfig: {},
            reloadPage: () => Promise.resolve(),
        });
        await session.data.addNodes([{ id: "a" }, { id: "b" }]);
        await autosave.api.flush();
        const { entry } = autosave.api.status;
        assert.isTrue(listed, "the restore had listed the entries when the page wrote");
        assert.isNotNull(entry, "the flush wrote while the restore waited");
        assert.include(told, entry, "the write that gave the status its entry was told");
        answer();
        await starting;
        autosave.depart();
    });
});
