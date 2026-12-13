/**
 * @file Open an IndexedDB database so the open always settles.
 *
 * An open queued behind another connection's delete or upgrade gets no event at all until that
 * connection lets go, and one that upgrades gets only `blocked`. Either way a caller would wait
 * forever, so this rejects with a code once the open has waited {@link OPEN_STALL_MS}.
 */

import { GraphtyError } from "../errors/GraphtyError";

/**
 * How long an open may wait for the database before it is given up on. No event says an open is
 * queued, so this is time; a free database opens in milliseconds.
 */
export const OPEN_STALL_MS = 10_000;

/**
 * Open a database, creating what it needs the first time.
 * @param factory - The host's `indexedDB`.
 * @param name - The database.
 * @param version - Its version.
 * @param upgrade - Creates its stores, on the first open.
 * @returns The connection, which closes itself when another connection deletes or upgrades the
 *     database.
 * @throws A `GraphtyError` (as a rejection) with `E_UNSUPPORTED`, `details: { reason:
 *     "storage-blocked", database, afterMs }`, when another connection holds the database: the open
 *     was blocked, or did not answer within {@link OPEN_STALL_MS}. Rejects with the DOM error when
 *     the open fails.
 */
export function openIndexedDb(
    factory: IDBFactory,
    name: string,
    version: number,
    upgrade: (db: IDBDatabase) => void,
): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        let settled = false;
        const blocked = (): void => {
            settled = true;
            clearTimeout(timer);
            reject(
                new GraphtyError({
                    code: "E_UNSUPPORTED",
                    message: `IndexedDB database ${name} is held by another connection.`,
                    source: "data",
                    details: { reason: "storage-blocked", database: name, afterMs: OPEN_STALL_MS },
                }),
            );
        };
        const request = factory.open(name, version);
        const timer = setTimeout(blocked, OPEN_STALL_MS);
        request.onupgradeneeded = () => {
            upgrade(request.result);
        };
        request.onblocked = blocked;
        request.onsuccess = () => {
            const db = request.result;
            if (settled) {
                // Opened after it was given up on: nothing will use it.
                db.close();
                return;
            }

            settled = true;
            clearTimeout(timer);
            // Let another connection delete or upgrade the database rather than wait on this one.
            db.onversionchange = () => {
                db.close();
            };
            resolve(db);
        };
        request.onerror = () => {
            settled = true;
            clearTimeout(timer);
            reject(request.error ?? new DOMException(`IndexedDB open of ${name} failed`, "UnknownError"));
        };
    });
}
