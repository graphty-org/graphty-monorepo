/**
 * The graphty app's XR layer: what the reader can do from inside a headset, drawn by
 * graphty-element's in-headset menu (`xr.menu`) and answered from its `xr-menu-select` event.
 *
 * Analyze is the first part of it: the menu lists Analyze's headings, a heading lists the
 * algorithms under it that can run now with their default settings (those Run all runs), and pressing one runs it as
 * Analyze's Run does, its layers named for it. Back returns to the headings; More pages a long
 * heading. The element draws the cards and reports the press; every word and grouping is here.
 */

import type { Graphty as GraphtyElement, XRMenuItem } from "@graphty/graphty-element";
import type { GraphSession } from "@graphty/graphty-element/session";

import { runAllMethods, startAlgorithm } from "../analyze/run";
import { HEADINGS, wordsFor } from "../analyze/words";

/** Cards on one page of a heading before More: the stack stays within the reader's view. */
export const PAGE_SIZE = 6;

/** Which page of the menu is shown: the headings, or one heading from an entry on. */
type Page = { readonly heading: null } | { readonly heading: string; readonly from: number };

const TOP: Page = { heading: null };

/**
 * The algorithms a heading lists in the headset: those Run all would run, which can run now with
 * their default settings.
 * @param session - the element's session.
 * @param heading - the heading's id.
 * @returns them, in catalog order.
 */
function runnable(session: GraphSession, heading: string): ReturnType<GraphSession["catalog"]["algorithms"]> {
    const shapes = HEADINGS.find((h) => h.id === heading)?.shapes ?? [];
    return runAllMethods(
        session,
        session.catalog.algorithms().filter((d) => shapes.includes(d.shape)),
    );
}

/**
 * The menu's cards for a page.
 * @param session - the element's session.
 * @param page - the page.
 * @returns the items, top first.
 */
export function menuItems(session: GraphSession, page: Page = TOP): XRMenuItem[] {
    if (page.heading === null) {
        return HEADINGS.filter((h) => runnable(session, h.id).length > 0).map((h) => ({
            id: `heading:${h.id}`,
            label: h.title,
        }));
    }
    const all = runnable(session, page.heading);
    const shown = all.slice(page.from, page.from + PAGE_SIZE);
    const more = page.from + PAGE_SIZE < all.length;
    return [
        ...shown.map((d) => ({ id: `run:${d.key}`, label: wordsFor(d).name })),
        ...(more ? [{ id: `more:${page.heading}:${String(page.from + PAGE_SIZE)}`, label: "More" }] : []),
        { id: "back", label: "Back" },
    ];
}

/**
 * Give an element the app's in-headset menu, and answer its presses, until the returned function
 * is called. The menu is worked out again each time a session starts, so it lists what can run on
 * the graph shown then.
 * @param element - the graphty-element.
 * @param session - its session.
 * @returns take the menu down and stop listening.
 */
export function attachXrMenu(element: GraphtyElement, session: GraphSession): () => void {
    const show = (page: Page): void => {
        element.xr = { ...element.xr, menu: menuItems(session, page) };
    };
    const onStart = (): void => {
        show(TOP);
    };
    const onSelect = (event: CustomEvent<{ id: string }>): void => {
        // Only the first ":" ends the kind, so an algorithm key or heading id may hold one.
        const { id } = event.detail;
        const cut = id.indexOf(":");
        const kind = cut < 0 ? id : id.slice(0, cut);
        const key = cut < 0 ? "" : id.slice(cut + 1);
        if (kind === "heading") {
            show({ heading: key, from: 0 });
        } else if (kind === "more") {
            const last = key.lastIndexOf(":");
            show({ heading: key.slice(0, last), from: Number(key.slice(last + 1)) });
        } else if (kind === "run") {
            const descriptor = session.catalog.algorithms().find((d) => d.key === key);
            if (descriptor !== undefined) {
                startAlgorithm(session, descriptor, {});
            }
            show(TOP);
        } else {
            show(TOP);
        }
    };
    element.addEventListener("xr-session-started", onStart);
    element.addEventListener("xr-menu-select", onSelect);
    show(TOP);
    return () => {
        element.removeEventListener("xr-session-started", onStart);
        element.removeEventListener("xr-menu-select", onSelect);
        element.xr = { ...element.xr, menu: [] };
    };
}
