/**
 * A finished run redraws the panels that show it, not the whole workspace (#11868). At 100,000
 * nodes the app's own React work after Analyze > PageRank > Run was about 143 ms of the click,
 * much of it panels that show nothing of the run: the run's announcement was read by the
 * workspace itself, so writing it redrew every panel and dialog under it, and every command door
 * (the Places rail's Settings and Assistant, the toolbar's tools) re-rendered on each write to the
 * chrome state, whatever changed. Counted work, never timing: the rail marks its output with a
 * RenderCount, which this test counts.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { panelsCaughtUp, render, screen, waitFor } from "../../test/test-utils";
import { setRenderCounter } from "../renderCounter";
import { createWorkspaceStore } from "../state/store";
import { Workspace } from "../Workspace";

type GraphElement = HTMLElementTagNameMap["graphty-element"];

let counts: Record<string, number> = {};

beforeEach(() => {
    counts = {};
    setRenderCounter((id) => {
        counts[id] = (counts[id] ?? 0) + 1;
    });
});

afterEach(() => {
    setRenderCounter(null);
});

describe("a PageRank run landing in the workspace", () => {
    beforeAll(async () => {
        await page.viewport(1440, 900);
    });

    it("redraws no Places rail: the run changes nothing it shows", async () => {
        const store = createWorkspaceStore({ project: { name: "Ring", id: 1 } });
        render(<Workspace store={store} />);
        let found: GraphElement | null = null;
        await waitFor(() => {
            found = document.querySelector("graphty-element");
            assert.isDefined(found?.session);
        });
        if (found === null) {
            throw new Error("the element never came up");
        }
        const element: GraphElement = found;
        const { session } = element;
        const ids = Array.from({ length: 60 }, (_, i) => String(i));
        await session.data.addNodes(ids.map((id) => ({ id })));
        await session.data.addEdges(ids.map((id, i) => ({ source: id, target: ids[(i * 7 + 1) % ids.length] })));
        await element.waitForStableFrame();

        const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
        await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Analyze", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "PageRank", exact: true }));
        await screen.findByRole("button", { name: /^Run PageRank/ });
        await panelsCaughtUp(session);
        const announcedBefore = store.get().announced;
        const before = counts.rail ?? 0;

        await userEvent.click(page.getByRole("button", { name: /^Run PageRank/ }));
        await waitFor(() => {
            assert.isTrue(session.runs.list().some((r) => r.algorithm === "pagerank" && r.status === "succeeded"));
        });
        await element.waitForSettled();
        await panelsCaughtUp(session);

        // The run was announced on the status line (a write the workspace used to redraw everything for).
        assert.isAbove(store.get().announced, announcedBefore);
        await waitFor(() => {
            assert.isTrue(screen.getAllByRole("status").some((line) => /PageRank/.test(line.textContent)));
        });
        assert.equal((counts.rail ?? 0) - before, 0, "the rail shows nothing the run changed");
    });
});
