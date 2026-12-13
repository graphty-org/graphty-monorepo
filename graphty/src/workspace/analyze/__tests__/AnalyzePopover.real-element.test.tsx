/**
 * Run in Analyze on the REAL graphty-element, with real clicks: the new run's row is inspected, so
 * a sighted reader sees the run (its Running state, then its result) without finding its row.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { assert, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { openSampleFromStart } from "../../../test/open";
import { screen, waitFor } from "../../../test/test-utils";
import { INSPECTOR_TITLE_ID } from "../../frame/focus";

withFeatures([]);

describe("Run in Analyze", () => {
    it("inspects the new run, so the reader sees it run without opening its row", async () => {
        await page.viewport(1440, 900);
        const { store, session } = await openSampleFromStart("Florentine families");

        const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
        await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Analyze", exact: true }));
        await userEvent.click(page.getByRole("option", { name: "Degree", exact: true }));
        await userEvent.click(page.getByRole("button", { name: "Run Degree", exact: true }));

        const run = session.runs.list().find((r) => r.algorithm === "degree");
        assert.isDefined(run);
        assert.equal(store.get().inspected?.id, run?.id);
        await waitFor(() => {
            assert.equal(document.getElementById(INSPECTOR_TITLE_ID)?.textContent, "Degree");
        });
    });
});
