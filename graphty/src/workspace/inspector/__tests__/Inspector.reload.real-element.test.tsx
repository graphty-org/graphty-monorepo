/**
 * A reload of this tab puts back the inspector as the reader left it (issue #10850): the tab they
 * picked on a path result, which opens on Values, and a result's settings they changed and have not yet
 * run again. Safari ends a background tab and loads it again, often with its session storage
 * emptied, so each case runs with that storage kept and with it emptied. Real element, real
 * autosave, real input.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { afterEach, assert, beforeAll, beforeEach, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { forgetAutosave, openAutosaved, reload } from "../../../test/reload";
import { act, screen, waitFor, type Within, within } from "../../../test/test-utils";

/** Starts with nothing kept: no autosaved work, nothing in this tab's session storage. */
async function forget(): Promise<void> {
    await forgetAutosave();
    sessionStorage.clear();
}

/** The inspector region. */
const inspector = (): Within => within(screen.getByRole("complementary", { name: "Inspector" }));

/** PageRank's Damping factor in the open result's Made with. */
const DAMPING = { name: /^Damping factor(,|$)/ };

/** The inspector, as a locator for real input. */
const inspectorLocator = (): ReturnType<typeof page.getByRole> =>
    page.getByRole("complementary", { name: "Inspector" });

/**
 * Whether the inspector shows a tab.
 * @param name - the tab's name.
 * @returns whether it is the selected one.
 */
const showing = (name: string): boolean =>
    inspector().getByRole("tab", { name }).getAttribute("aria-selected") === "true";

/**
 * Runs an analysis on the open graph and opens its result from the Data place's Calculated tab.
 * @param algorithm - the analysis.
 * @param params - its settings, from the graph's nodes.
 */
async function openResult(
    algorithm: string,
    params: (nodes: readonly { id: string | number }[]) => Record<string, unknown> = () => ({}),
): Promise<void> {
    const element = await waitFor(() => {
        const found = document.querySelector<HTMLElementTagNameMap["graphty-element"]>(
            "graphty-element:not([data-start-page])",
        );
        assert.isDefined(found?.session);
        return found;
    });
    const { session } = element;
    const run = session.runs.start(algorithm, params(session.data.nodes()));
    await act(async () => {
        await run;
        await session.styles.settled();
    });
    await userEvent.click(page.getByRole("button", { name: "Data", exact: true }));
    await userEvent.click(page.getByRole("tab", { name: "Calculated", exact: true }));
    const list = await screen.findByRole("list", { name: "Results" });
    await waitFor(() => {
        assert.isNotNull(list.querySelector(`[data-run="${run.id}"]`));
    });
    // The result's row opens it; its More menu is the row's second button.
    await userEvent.click(page.elementLocator(list).getByRole("button").first());
    await inspector().findByRole("tab", { name: "Values" });
}

describe.each([{ lostSession: false }, { lostSession: true }])(
    "the inspector across a reload (session storage emptied: $lostSession)",
    ({ lostSession }) => {
        beforeAll(async () => {
            await page.viewport(1440, 900);
        });
        beforeEach(forget);
        afterEach(forget);

        it("keeps the Style tab the reader picked on a path, which opens on Values", async () => {
            const before = await openAutosaved("Les Miserables");
            await openResult("shortest-path", ([from, , to]) => ({ source: from.id, target: to.id }));
            assert.isTrue(showing("Values"));
            await userEvent.click(inspectorLocator().getByRole("tab", { name: "Style", exact: true }));
            await waitFor(() => {
                assert.isTrue(showing("Style"));
            });

            const after = await reload(before, { lostSession });
            await waitFor(() => {
                assert.isTrue(showing("Style"));
            });
            after.view.unmount();
        });

        it("keeps a result's changed setting, which Rerun still runs with", async () => {
            const before = await openAutosaved("Les Miserables");
            await openResult("pagerank");
            await userEvent.click(inspectorLocator().getByRole("tab", { name: "Values", exact: true }));
            const field = inspectorLocator().getByRole("spinbutton", DAMPING);
            await userEvent.clear(field);
            await userEvent.type(field, "0.5{Enter}");
            await inspector().findByText("Settings changed since the run");

            const after = await reload(before, { lostSession });
            await inspector().findByText("Settings changed since the run");
            assert.strictEqual(inspector().getByRole("spinbutton", DAMPING).getAttribute("value"), "0.5");
            await userEvent.click(inspectorLocator().getByRole("button", { name: "Rerun", exact: true }));
            const element = document.querySelector<HTMLElementTagNameMap["graphty-element"]>(
                "graphty-element:not([data-start-page])",
            );
            await waitFor(() => {
                const runs = element?.session.runs.list().filter((run) => run.algorithm === "pagerank") ?? [];
                assert.lengthOf(runs, 1);
                assert.strictEqual(runs[0].status, "succeeded");
                assert.include(Object.values(runs[0].params), 0.5);
            });
            after.view.unmount();
        });
    },
);
