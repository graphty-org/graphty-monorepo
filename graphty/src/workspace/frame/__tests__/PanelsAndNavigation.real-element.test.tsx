/**
 * The frame's panels and the canvas's navigation, on the REAL graphty-element, by real input:
 * - one button (and its key) hides and shows both side panels together, nothing else in the app
 *   hides a panel, and every way to a place brings them back (owner, 2026-09-14);
 * - the canvas shows a navigation button for every key graphty-element's camera answers in the
 *   drawing's view, 3D and 2D, and each press moves the camera (owner, 2026-09-04).
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { CANVAS_KEY_DESCRIPTORS } from "@graphty/graphty-element/catalog";
import type { GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { render, screen, waitFor, within } from "../../../test/test-utils";
import { createWorkspaceStore } from "../../state/store";
import { Workspace } from "../../Workspace";

const IDS = ["a", "b", "c", "d", "e"];
const EDGES = IDS.flatMap((src, i) => IDS.slice(i + 1).map((dst) => ({ src, dst })));

/**
 * The workspace on a small graph, its element up.
 * @returns the element and its session.
 */
async function open(): Promise<{ element: HTMLElementTagNameMap["graphty-element"]; session: GraphSession }> {
    render(<Workspace store={createWorkspaceStore({ project: { name: "Panels", id: 1 } })} />);
    const element = await waitFor(() => {
        const found = document.querySelector("graphty-element");
        assert.isNotNull(found);
        assert.isDefined(found?.session);
        if (found === null) {
            throw new Error("no element");
        }
        return found;
    });
    const { session } = element;
    await session.data.addNodes(IDS.map((id) => ({ id })));
    await session.data.addEdges(EDGES);
    await element.waitForStableFrame();
    return { element, session };
}

/**
 * Whether a side panel is drawn: in the page, not hidden, with width.
 * @param name - the panel's name.
 * @returns true when it shows.
 */
function shows(name: "Left panel" | "Inspector"): boolean {
    const panel = document.querySelector<HTMLElement>(`aside[aria-label="${name}"]`);
    return panel !== null && !panel.hidden && panel.getBoundingClientRect().width > 0;
}

describe("panels and navigation", () => {
    afterEach(async () => {
        await page.viewport(1280, 800);
    });

    it("hides and shows both side panels with one button and its key, and a place brings them back", async () => {
        const { element } = await open();
        const canvas = screen.getByTestId("canvas");
        const wide = canvas.getBoundingClientRect().width;
        assert.isTrue(shows("Left panel") && shows("Inspector"), "both panels show at the start");

        // One control in the whole app hides panels: no lock, no per-panel button.
        const hiders = (): HTMLElement[] =>
            [...document.querySelectorAll<HTMLElement>("button, [role=button]")].filter((control) =>
                /\b(hide|show|collapse|expand|close|open|lock|pin)\b.*\bpanels?\b/i.test(
                    control.getAttribute("aria-label") ?? "",
                ),
            );
        assert.lengthOf(hiders(), 1, "one button hides and shows the panels");

        await userEvent.click(page.getByRole("button", { name: "Hide panels", exact: true }));
        await waitFor(() => {
            assert.isFalse(shows("Left panel"), "the left panel is hidden");
            assert.isFalse(shows("Inspector"), "the inspector is hidden");
        });
        assert.isAbove(canvas.getBoundingClientRect().width, wide, "the canvas takes their room");
        assert.lengthOf(hiders(), 1, "still one button, now Show panels");

        await userEvent.click(page.getByRole("button", { name: "Show panels", exact: true }));
        await waitFor(() => {
            assert.isTrue(shows("Left panel") && shows("Inspector"), "both come back together");
        });

        // The key shown on the button does the same, pressed on the drawing.
        const key = screen.getByRole("button", { name: "Hide panels" }).getAttribute("aria-keyshortcuts");
        assert.match(key ?? "", /\+\\$/, "the button names its key");
        element.focus();
        await userEvent.keyboard(navigator.userAgent.includes("Mac") ? "{Meta>}\\{/Meta}" : "{Control>}\\{/Control}");
        await waitFor(() => {
            assert.isFalse(shows("Left panel") || shows("Inspector"), "the key hides both");
        });

        // Going to a place shows the panel it is drawn in, and the inspector with it.
        await userEvent.click(
            page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name: "Data", exact: true }),
        );
        await waitFor(() => {
            assert.isTrue(shows("Left panel") && shows("Inspector"), "a place brings both back");
        });
    });

    it("brings both panels back from every place's rail button", async () => {
        await open();
        const hide = async (): Promise<void> => {
            await userEvent.click(page.getByRole("button", { name: "Hide panels", exact: true }));
            await waitFor(() => {
                assert.isFalse(shows("Left panel") || shows("Inspector"));
            });
        };
        // Every button on the rail that goes to a place, read from the rail, so a new place is swept too.
        const rail = screen.getByRole("toolbar", { name: "Places" });
        const names = within(rail)
            .getAllByRole("button")
            .map((button) => button.getAttribute("aria-label") ?? "")
            .filter((name) => !/settings|help|account/i.test(name));
        assert.isAtLeast(names.length, 4, `the rail's places: ${names.join(", ")}`);
        for (const name of names) {
            await hide();
            await userEvent.click(
                page.getByRole("toolbar", { name: "Places" }).getByRole("button", { name, exact: true }),
            );
            await waitFor(() => {
                assert.isTrue(shows("Left panel") && shows("Inspector"), `${name} brings both back`);
            });
        }
    });

    it("has a navigation button for every camera key of the view, 3D and 2D, and each press moves the camera", async () => {
        const { element, session } = await open();
        // A phone-wide window has no room for the canvas beside both panels: the reader hides them.
        await userEvent.click(page.getByRole("button", { name: "Hide panels", exact: true }));
        for (const view of ["3d", "2d"] as const) {
            if (session.layout.dimension !== view) {
                await session.layout.setDimension(view);
                await element.waitForStableFrame();
            }
            const pad = await screen.findByRole("group", { name: "Navigation" });
            const wanted = CANVAS_KEY_DESCRIPTORS.filter((entry) => entry.view === view);
            assert.lengthOf(within(pad).getAllByRole("button"), wanted.length, `${view}: one button per key action`);
            for (const entry of wanted) {
                const button = within(pad).getByRole("button", { name: entry.plainName });
                assert.strictEqual(button.getAttribute("aria-keyshortcuts"), entry.keys.join(" "), entry.plainName);
                const start = JSON.stringify(element.getCameraState());
                await userEvent.click(
                    page.elementLocator(pad).getByRole("button", { name: entry.plainName, exact: true }),
                );
                await waitFor(() => {
                    assert.notStrictEqual(
                        JSON.stringify(element.getCameraState()),
                        start,
                        `${view}: ${entry.plainName} moves the camera`,
                    );
                });
            }
        }
    });
});
