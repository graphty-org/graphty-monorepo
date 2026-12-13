/**
 * The canvas's progress card for graphty-element's long work, on a generated graph large enough
 * that the element reports a 2D/3D switch as long work (50,000 nodes and edges together), on the
 * REAL graphty-element, driven by real clicks: the card and its bar are on the page while the
 * switch runs, and gone once the switched graph is drawn.
 */

import type { ProgressChange } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { screen, waitFor } from "../../../test/test-utils";
import { openGenerated } from "./large-graph";

/** About 55,000 nodes and edges together: over the 50,000 from which graphty-element reports a switch. */
const NODES = 25_000;

// Every experiment stays off here.
withFeatures([]);

describe("long work on a large graph", () => {
    it("a 2D/3D switch shows a progress bar until the switched graph is drawn", async () => {
        const session = await openGenerated(NODES);
        const { nodeCount, edgeCount } = session.data.statistics();
        assert.isAtLeast(nodeCount + edgeCount, 50_000, "the graph is large enough to be long work");
        assert.strictEqual(session.layout.dimension, "3d");

        const element = document.querySelector("graphty-element");
        assert.isNotNull(element);
        const reports: string[] = [];
        // The first frame the page presents after the element reports the switch: whether the card
        // was in it, and which view the canvas still drew. The element waits out that frame before the
        // switch holds the main thread, so the reader sees the card while the old view stands.
        let frameAfterStart: string | undefined;
        session.on("progress:changed", (change: ProgressChange) => {
            if (change.task !== "dimension") {
                return;
            }
            if (reports.length === 0) {
                requestAnimationFrame(() => {
                    const card = document.querySelector(".ws-long-work") !== null;
                    frameAfterStart = `card:${card}|view:${element.getCameraState().mode ?? "none"}`;
                });
            }
            reports.push(change.phase === "end" ? `end:${change.outcome}` : change.phase);
        });
        // What the reader sees on each change of the page: the card's title and its bar.
        const seen: string[] = [];
        const observer = new MutationObserver(() => {
            const card = document.querySelector(".ws-long-work");
            const said =
                card === null
                    ? "none"
                    : `${card.textContent}|bar:${card.querySelector('[role="progressbar"]') !== null}`;
            if (seen.at(-1) !== said) {
                seen.push(said);
            }
        });
        observer.observe(document.body, { subtree: true, childList: true, characterData: true });

        const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
        await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: /^Mode, / }));
        const picker = await screen.findByRole("dialog", { name: /^Mode/ });
        await userEvent.click(page.elementLocator(picker).getByText("2D", { exact: true }));

        await waitFor(() => {
            assert.isTrue(reports.some((report) => report.startsWith("end")));
        });
        assert.deepEqual(reports, ["progress", "end:succeeded"], JSON.stringify(reports));
        await waitFor(() => {
            assert.isNull(document.querySelector(".ws-long-work"));
        });
        observer.disconnect();

        assert.strictEqual(session.layout.dimension, "2d");
        assert.strictEqual(frameAfterStart, "card:true|view:3d", "a frame showed the card before the switch ran");
        assert.include(seen, "Switching to 2D|bar:true", "the card and its bar were on the page");
        assert.strictEqual(seen.at(-1), "none", "the card left once the switch was drawn");
    });
});
