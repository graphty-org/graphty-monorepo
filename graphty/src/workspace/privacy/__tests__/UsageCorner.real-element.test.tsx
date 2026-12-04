/**
 * The usage data answer line, on the REAL graphty-element, never covers the Data page's Cancel and
 * Load: they stay where the pointer reaches them while the line is up (issue #11258).
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { act } from "react";
import { afterEach, assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { openSampleFromStart } from "../../../test/open";
import { screen, waitFor } from "../../../test/test-utils";
import { openDataPage } from "../../data-page/request";
import { forgetUsageAnswer } from "../usageData";

const GML = `graph [
  node [ id 0 label "a" ]
  node [ id 1 label "b" ]
  edge [ source 0 target 1 ]
]`;

/**
 * Whether the pointer at the middle of this element reaches it, not something drawn over it.
 * @param element - the element.
 * @returns true when the element (or a child) is on top at its center.
 */
function onTop(element: HTMLElement): boolean {
    const box = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
}

// A desktop window: at the default phone width the Data page's footer runs past the window's edge.
beforeAll(async () => {
    await page.viewport(1280, 800);
});

beforeEach(() => {
    forgetUsageAnswer();
});

afterEach(() => {
    forgetUsageAnswer();
});

describe("the usage data answer line on the Data page", () => {
    it("leaves the Data page's Cancel and Load reachable, and Load loads", async () => {
        const { store } = await openSampleFromStart("Florentine families");
        const card = screen.getByRole("complementary", { name: "Usage data" });
        await userEvent.click(page.elementLocator(card).getByRole("button", { name: "No thanks", exact: true }));
        const line = document.querySelector<HTMLElement>(".ws-usage-notice");
        assert.isNotNull(line, "the answer line is up");

        act(() => {
            openDataPage(store, { intent: "new" });
        });
        const dataPage = await screen.findByRole("region", { name: "Data page" });
        // A file dropped as the browser does: a page cannot start a drag of a file from the system.
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([GML], "pair.gml"));
        for (const type of ["dragenter", "dragover", "drop"]) {
            dataPage.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
        }
        const load = await screen.findByRole("button", { name: "Load" });
        await waitFor(() => {
            assert.isNull(load.getAttribute("aria-disabled"));
        });

        assert.isTrue(line.isConnected, "the answer line is still up");
        assert.isTrue(onTop(screen.getByRole("button", { name: "Cancel" })), "Cancel is not covered");
        assert.isTrue(onTop(load), "Load is not covered");
        await userEvent.click(page.getByRole("button", { name: "Load", exact: true }));
        await waitFor(() => {
            assert.equal(store.get().page, "panels");
        });
    });
});
