import { assert } from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import type { WorkspaceStore } from "../workspace/state/store";
import { openBy } from "./open";
import { screen, waitFor } from "./test-utils";

/**
 * Every kind of data a reader may hand the app by mistake (owner, 2026-11-23: "robust input
 * handling for any kind of unexpected input (truncated files, wrong type of data, etc.)").
 */
export const HOSTILE = [
    ["a truncated CSV", "source,target,weight\nann,bob,1\nbob,c"],
    ["truncated JSON", '{"nodes":[{"id":"a"},{"id":"b"}],"edges":[{"source":"a","tar'],
    ["an HTML error page", "<!doctype html><html><body><h1>404 Not Found</h1></body></html>"],
    ["a JSON number", "42"],
    ["binary noise", "\u0000\u0001\u0002PK\u0003\u0004\uFFFD\uFFFD"],
    ["a CSV with no ids", ",,,\n,,,\n"],
    ["a CSV with duplicate ids", "id,name\na,Ann\na,Ann again\nb,Bo\n"],
    ["an edge list naming missing nodes", "source,target\n,b\na,\n"],
    ["only a header", "source,target,weight\n"],
] as const;

/** A small edge list: the good file opened before, or after, the bad input. */
export const FRIENDS_CSV = "source,target,weight\nann,bob,1\nbob,cy,2\n";

/**
 * Waits for the app to answer what it was handed (a notice, the join screen or an opened
 * project), then checks it still answers input: the Main menu opens and closes, or, when the
 * input was refused from the empty app, the start page is back and opens a good file.
 * @param store - the workspace store.
 * @param fromEmpty - the app was empty, so an opened project also answers it.
 */
export async function assertAnsweredAndResponsive(store: WorkspaceStore, fromEmpty = false): Promise<void> {
    if (fromEmpty) {
        // The open settles first: a project shows while the file is read, and goes if it is refused.
        await waitFor(() => {
            assert.isNotNull(store.get().opened, "the open started");
        });
        await store.get().opened?.catch(() => undefined);
    }
    await waitFor(() => {
        const { notice, joining, project } = store.get();
        assert.isTrue(notice !== null || joining !== null || (fromEmpty && project !== null), "the input was answered");
    });
    if (store.get().project === null) {
        // Refused from the empty app: back on the start page, which still opens a good file.
        await commands.chooseNextFile("friends.csv", "text/csv", FRIENDS_CSV);
        const session = await openBy(store, () => userEvent.click(page.getByRole("button", { name: /^Open a file/ })));
        assert.isAtLeast(session.data.statistics().nodeCount, 3, "a good file opens after the refusal");
        return;
    }
    await userEvent.click(page.getByRole("button", { name: "Main menu", exact: true }));
    await screen.findByRole("menu");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => {
        assert.isNull(screen.queryByRole("menu"));
    });
}
