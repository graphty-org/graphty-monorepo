/**
 * The canvas's bar for long work, on the REAL graphty-element, driven by real input (issue
 * #11309): turning labels on at 10,000 nodes draws for seconds, and the card says so with a bar
 * while graphty-element reports the repaint (`progress:changed`, `task: "paint"`), then goes away
 * once every label is drawn. Turning labels on for a few nodes is drawn at once and shows nothing.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withoutFeatures } from "../../../test/features";
import { findValuePicker, render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

// The Style panel as the app shows it with file styles off (see Labels.real-element.test.tsx).
withoutFeatures(["file-styles"]);

/**
 * Renders the workspace on the Everything row with `count` nodes loaded.
 * @param count - How many nodes.
 * @returns the element's session.
 */
async function openWith(count: number): Promise<GraphSession> {
    const store = createWorkspaceStore({ project: { name: "Grid", id: 1 }, inspected: { kind: "everything-row" } });
    render(<Workspace store={store} />);
    let session: GraphSession | undefined;
    await waitFor(() => {
        session = document.querySelector("graphty-element")?.session;
        assert.isDefined(session);
    });
    if (session === undefined) {
        throw new Error("the element never came up");
    }
    // The app draws batched, which draws 10,000 labels in well under the card's delay, so it rightly
    // shows no card there. The objects path, where they take seconds, is what a WebGL1 device draws.
    const element = document.querySelector("graphty-element");
    if (element === null) {
        throw new Error("no element");
    }
    element.renderPath = "objects";
    await session.data.addNodes(
        Array.from({ length: count }, (_unused, i) => ({ id: `n${String(i)}`, name: `N${String(i)}` })),
    );
    await screen.findByTestId("style-tab");
    return session;
}

/** Turns node labels on by name in the Style tab, as a reader does. */
async function labelsOn(): Promise<void> {
    const nodes = screen.getByTestId("style-tab").querySelector<HTMLElement>('[data-group="node"]');
    if (nodes === null) {
        throw new Error("the Style tab draws no Nodes group");
    }
    const text = within(nodes).getByRole("group", { name: "Text" });
    await userEvent.click(page.elementLocator(text).getByRole("button", { name: "Add to node text", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: /^Label(?! at )/ }));
    const list = await findValuePicker();
    await userEvent.click(page.elementLocator(list).getByRole("option", { name: /^name(,|$)/ }));
}

/**
 * Watches the canvas for the long work card.
 * @returns whether it has been seen, and a stop.
 */
function watchCard(): { seen: () => boolean; stop: () => void } {
    let seen = false;
    const look = (): void => {
        seen ||= screen.queryByRole("region", { name: "Drawing" }) !== null;
    };
    const observer = new MutationObserver(look);
    observer.observe(document.body, { childList: true, subtree: true });
    return { seen: () => seen, stop: () => observer.disconnect() };
}

beforeAll(async () => {
    await page.viewport(1366, 768);
});

describe("the canvas's bar for long work", () => {
    it("shows a bar while 10,000 labels are drawn, and takes it away when they are", async () => {
        const session = await openWith(10_000);
        const ended: number[] = [];
        const off = session.on("progress:changed", (change) => {
            if (change.task === "paint" && change.phase === "end") {
                ended.push(change.completed);
            }
        });
        try {
            await labelsOn();
            const card = await screen.findByRole("region", { name: "Drawing" });
            assert.isNotNull(within(card).getByRole("progressbar", { name: "Progress" }));
            await waitFor(() => {
                assert.isNull(
                    screen.queryByRole("region", { name: "Drawing" }),
                    "the card goes once the labels are drawn",
                );
            });
            assert.isAtLeast(ended.length, 1, "the element reported the repaint's end");
        } finally {
            off();
        }
    });

    it("shows nothing for labels drawn at once", async () => {
        const session = await openWith(4);
        const card = watchCard();
        try {
            await labelsOn();
            await waitFor(() => {
                assert.isDefined(session.styles.explain({ node: "n3" }).merged["node.label"]);
            });
            await session.styles.settled();
        } finally {
            card.stop();
        }
        assert.isFalse(card.seen(), "no card for work that ends at once");
    });
});
