/**
 * The Video output of the Export dialog on the REAL graphty-element, past what
 * TourVideoOutput.real-element.test.tsx reads: on a canvas larger than full HD at 60 fps the
 * element expects dropped frames, which the Frames value says in the warning color, as its tooltip
 * and its description.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { render, screen, waitFor, within } from "../../../test/test-utils";
import { Workspace } from "../../Workspace";

/**
 * Mounts a new project with a small ring, a saved camera and one tour.
 * @param hold - how long the tour's one stop is held, in ms.
 * @returns the session.
 */
async function openWithTour(hold: number): Promise<GraphSession> {
    render(<Workspace initialState={{ project: { name: "Untitled", id: 1 } }} />);
    const session = await waitFor(() => {
        const found = document.querySelector("graphty-element")?.session;
        assert.isDefined(found);
        return found;
    });
    const ids = ["a", "b", "c", "d"];
    await session.data.addNodes(ids.map((id) => ({ id })));
    await session.data.addEdges(ids.map((id, i) => ({ source: id, target: ids[(i + 1) % ids.length] })));
    await session.views.save([{ name: "Overview" }]);
    await session.tours.save([{ name: "Walk", tour: { stops: [{ view: "Overview", hold }] } }]);
    return session;
}

/**
 * Opens the tour's Export video... from its row menu in the Views place.
 * @returns the dialog.
 */
async function exportVideo(): Promise<HTMLElement> {
    await userEvent.click(
        page.getByRole("toolbar", { name: "Places", exact: true }).getByRole("button", { name: "Views", exact: true }),
    );
    const place = await screen.findByRole("region", { name: "Views place" });
    await userEvent.click(page.elementLocator(place).getByRole("button", { name: "More for Walk", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: /^Export video/ }));
    return screen.findByRole("dialog", { name: "Export video" });
}

describe("Export video's dropped-frames warning", () => {
    it("warns that a canvas larger than full HD may drop frames at 60 fps, and recommends 30", async () => {
        await page.viewport(2800, 1800);
        await openWithTour(1000);
        const dialog = await exportVideo();
        const frames = within(dialog).getByTestId("video-frames");
        await waitFor(() => {
            assert.match(frames.textContent ?? "", /^\d+ frames$/);
        });
        assert.isNull(frames.getAttribute("aria-describedby"), "30 fps: no warning");

        await userEvent.click(page.elementLocator(dialog).getByText("60 fps", { exact: true }));
        await waitFor(() => {
            const warned = within(dialog).getByTestId("video-frames");
            const description = document.getElementById(warned.getAttribute("aria-describedby") ?? "");
            assert.strictEqual(
                description?.textContent,
                "This browser may drop frames at this rate. 30 fps is recommended.",
            );
            assert.strictEqual(warned.tabIndex, 0, "the warning can be reached by the keyboard");
        });
    });
});
