/**
 * Settings > General > Default style, on the real graphty-element: Use this project's style keeps
 * the open project's style in this browser, and every new graph the reader opens afterwards starts
 * with it -- a sample, a data file, a blank project -- while a saved project opens with its own
 * style unless Also on saved projects is on. Clear stops it. Real clicks and keys throughout; the style tree is read through
 * graphty-element's `session.styles`.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import { openBy } from "../../../test/open";
import { pickSample } from "../../../test/samples-dialog";
import { cleanup, render, screen, waitFor, within } from "../../../test/test-utils";
import { clearRecent } from "../../project/recent";
import { createWorkspaceStore, type WorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";
import { DEFAULT_STYLE_KEY, readDefaultStyle } from "../defaultStyle";

const LAYER = "Kept red";

/**
 * Shows the start screen in a fresh workspace, as a page load does.
 * @returns the store.
 */
function mount(): WorkspaceStore {
    cleanup();
    const store = createWorkspaceStore();
    render(<Workspace store={store} />);
    return store;
}

/**
 * Opens Settings with its key and returns the dialog.
 * @returns the dialog.
 */
async function openSettings(): Promise<HTMLElement> {
    await userEvent.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await within(dialog).findByText("Default style");
    return dialog;
}

/**
 * Clicks a button in Settings, waits for the field to say what it now holds, then clicks Done.
 * @param name - the button's words.
 * @param says - what the Default style field says once the click is taken.
 */
async function clickInSettings(name: string, says: RegExp): Promise<void> {
    const dialog = await openSettings();
    await userEvent.click(page.elementLocator(dialog).getByRole("button", { name, exact: true }));
    await within(dialog).findByText(says);
    await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Done", exact: true }));
    await waitFor(() => {
        assert.isNull(screen.queryByRole("dialog", { name: "Settings" }));
    });
}

/**
 * How many layers of a name the project holds, per target.
 * @param session - the project's session.
 * @param name - the layer name.
 * @returns the count.
 */
function layersNamed(session: GraphSession, name: string): number {
    return session.styles.list().filter((layer) => layer.name === name).length;
}

/**
 * Every layer the project holds, as "name/target", so a style added twice shows.
 * @param session - the project's session.
 * @returns the names, sorted.
 */
function tree(session: GraphSession): string[] {
    return session.styles
        .list()
        .map((layer) => `${layer.name}/${layer.target}`)
        .sort();
}

/**
 * Opens a sample, gives it the kept red layer, and keeps its style as the default style through
 * Settings.
 */
async function keepRedStyle(): Promise<void> {
    const store = mount();
    const session = await openBy(store, () => pickSample("Florentine families"));
    await session.styles.add({
        name: LAYER,
        target: "node",
        selector: { match: "everything" },
        set: { "node.color": "#c62828" },
    });
    await clickInSettings("Use this project's style", /^From Florentine families\./);
    assert.strictEqual(readDefaultStyle()?.name, store.get().project?.name);
}

beforeEach(async () => {
    localStorage.removeItem(DEFAULT_STYLE_KEY);
    sessionStorage.clear();
    await clearRecent();
});

afterEach(() => {
    vi.unstubAllGlobals();
});

beforeAll(async () => {
    await page.viewport(1366, 768);
});

describe("Default style", () => {
    it("starts every new sample with the kept style, once", async () => {
        const plain = await openBy(mount(), () => pickSample("Marvel films"));
        const without = tree(plain);
        await keepRedStyle();

        const session = await openBy(mount(), () => pickSample("Marvel films"));
        assert.strictEqual(layersNamed(session, LAYER), 1);
        // Nothing else the kept style holds is added twice: the starting rows stay one each.
        assert.deepEqual(tree(session), [...without, `${LAYER}/node`].sort());
    });

    it("starts a data file opened from the start screen with the kept style", async () => {
        await keepRedStyle();
        const store = mount();
        vi.stubGlobal("showOpenFilePicker", undefined);
        await commands.chooseNextFile("friends.csv", "text/csv", "source,target\nann,bob\nbob,cy\n");
        const session = await openBy(store, () => userEvent.keyboard("{Control>}o{/Control}"));
        await waitFor(() => {
            assert.isAbove(session.data.sources().length, 0);
        });
        assert.strictEqual(layersNamed(session, LAYER), 1);
    });

    it("leaves a saved project's own style as it was saved", async () => {
        const store = mount();
        const first = await openBy(store, () => pickSample("Marvel films"));
        const saved = await first.project.save();
        await keepRedStyle();

        const next = mount();
        vi.stubGlobal("showOpenFilePicker", undefined);
        await commands.chooseNextFile("marvel.graphty.json", "application/json", saved.text);
        const session = await openBy(next, () => userEvent.keyboard("{Control>}o{/Control}"));
        await waitFor(() => {
            assert.isAbove(session.data.sources().length, 0);
        });
        assert.strictEqual(layersNamed(session, LAYER), 0);
    });

    it("replaces a saved project's style with the kept style once Also on saved projects is on", async () => {
        const store = mount();
        const first = await openBy(store, () => pickSample("Marvel films"));
        const without = tree(first);
        const saved = await first.project.save();
        await keepRedStyle();
        const dialog = await openSettings();
        await userEvent.click(page.elementLocator(dialog).getByRole("switch", { name: "Also on saved projects" }));
        await waitFor(() => {
            assert.isTrue(readDefaultStyle()?.saved);
        });
        await userEvent.click(page.elementLocator(dialog).getByRole("button", { name: "Done", exact: true }));

        const next = mount();
        vi.stubGlobal("showOpenFilePicker", undefined);
        await commands.chooseNextFile("marvel.graphty.json", "application/json", saved.text);
        const session = await openBy(next, () => userEvent.keyboard("{Control>}o{/Control}"));
        await waitFor(() => {
            assert.isAbove(session.data.sources().length, 0);
        });
        // The open settles once the kept style is in, and it replaced the saved one: the starting rows stay one each.
        assert.deepEqual(tree(session), [...without, `${LAYER}/node`].sort());
    });

    it("adds nothing once Clear is clicked", async () => {
        await keepRedStyle();
        await clickInSettings("Clear", /^Added to every new graph/);
        assert.isNull(readDefaultStyle());

        const session = await openBy(mount(), () => pickSample("Marvel films"));
        assert.strictEqual(layersNamed(session, LAYER), 0);
    });
});
