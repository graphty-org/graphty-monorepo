import type { GraphSession } from "@graphty/graphty-element/session";
import {
    act,
    type BoundFunctions,
    type queries,
    render,
    RenderOptions,
    screen,
    type waitForOptions,
} from "@testing-library/react";
import { ReactElement } from "react";

import { AllProviders } from "./test-providers";

function customRender(ui: ReactElement, options?: Omit<RenderOptions, "wrapper">): ReturnType<typeof render> {
    return render(ui, { wrapper: AllProviders, ...options });
}

// Re-export everything
/**
 * The value picker open now (the vary list, a label's source): the group its "Find an attribute"
 * search sits in, named by the title of the pop-out it opened in.
 * @param options - how long to wait for it.
 * @returns the picker.
 */
export async function findValuePicker(options?: waitForOptions): Promise<HTMLElement> {
    const search = await screen.findByRole("combobox", { name: "Find an attribute" }, options);
    const picker = search.closest<HTMLElement>(".cm-quick-actions");
    if (picker === null) {
        throw new Error("the search is not in a value picker");
    }
    return picker;
}

/**
 * The value picker, if one is open.
 * @returns the picker, or null.
 */
export function queryValuePicker(): HTMLElement | null {
    return (
        screen.queryByRole("combobox", { name: "Find an attribute" })?.closest<HTMLElement>(".cm-quick-actions") ?? null
    );
}

/**
 * Settles once the app's panels have drawn every change the session has told so far. They redraw
 * after the frame that shows a change (`afterFrame: true` listeners), so a panel read, clicked or
 * typed into before then still shows the graph as it was. Wait for what the reader sees (a
 * control's value, its aria state) where the change shows; this is for a change that leaves the
 * panel looking the same, such as a line just added becoming a set one.
 * @param session - the element's session.
 * @returns once those listeners have heard it and React has committed what they drew.
 */
export async function panelsCaughtUp(session: GraphSession): Promise<void> {
    await act(async () => {
        await session.afterFrame();
    });
}

/**
 * What `within(element)` returns with the default queries. `ReturnType<typeof within>` resolves
 * `within`'s generic to its constraint, whose queries are all `any`.
 */
export type Within = BoundFunctions<typeof queries>;

export * from "@testing-library/react";
export { customRender as render };
