/**
 * Why Analyze cannot run a method on this graph, in the reader's words, on the REAL graphty-element
 * with real clicks. The built-in methods only ever ask for an undirected graph, so these register
 * third-party methods through graphty-element's public extension point (`Algorithm.register` with a
 * descriptor that declares what it needs), as a plugin author would, and read the reason on each
 * method's row in the Analyze list.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { BUILT_IN_ALGORITHMS } from "@graphty/graphty-element/catalog";
import {
    Algorithm,
    type AlgorithmDescriptor,
    type AlgorithmOutput,
    DeclaredAlgorithm,
} from "@graphty/graphty-element/extend";
import { afterAll, assert, beforeAll, describe, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { withFeatures } from "../../../test/features";
import { openSampleFromStart } from "../../../test/open";
import { screen } from "../../../test/test-utils";
import { ACCELERATION } from "../../settings/preferences";

withFeatures([]);

/** What each method needs, its name and the reason its row should give on Florentine families. */
const NEEDS: readonly { key: string; requires: AlgorithmDescriptor["requires"]; reason: string }[] = [
    { key: "test-needs-directed", requires: { directed: true }, reason: "Needs a graph whose edges point one way" },
    { key: "test-needs-weighted", requires: { weighted: true }, reason: "Needs edge weights" },
    {
        key: "test-needs-connected",
        requires: { connected: true },
        reason: "Needs a connected graph; this one is in 2 pieces",
    },
    {
        key: "test-needs-accelerator",
        requires: { accelerator: true },
        reason: "Needs a graphics card this browser does not offer",
    },
];

/**
 * Registers a node-ranking method that needs what `requires` says, and never runs.
 * @param key - its key and name.
 * @param requires - what it needs of the graph.
 */
function registerNeeding(key: string, requires: AlgorithmDescriptor["requires"]): void {
    const degree = BUILT_IN_ALGORITHMS.find((each) => each.key === "degree");
    if (degree === undefined) {
        throw new Error("no Degree in the catalog");
    }
    const { scopeInput, ...rest } = degree;
    const descriptor: AlgorithmDescriptor = {
        ...rest,
        key,
        plainName: key,
        technicalName: key,
        category: "custom",
        requires,
    };
    /** A method the graph never meets the needs of. */
    class Needing extends DeclaredAlgorithm {
        static override readonly namespace = key;
        static override readonly type = key;
        static override readonly descriptor = descriptor;
        static readonly scopeInput = scopeInput;

        /**
         * Never reached: the element refuses the run first.
         * @returns nothing.
         */
        override compute(): Promise<AlgorithmOutput | null> {
            return Promise.resolve(null);
        }
    }
    Algorithm.register(Needing);
}

describe("why Analyze cannot run a method", () => {
    beforeAll(() => {
        for (const { key, requires } of NEEDS) {
            registerNeeding(key, requires);
        }
    });

    afterAll(() => {
        localStorage.removeItem(ACCELERATION.key);
    });

    it("says on each row what the graph lacks: one-way edges, weights, one connected piece, an accelerator", async () => {
        await page.viewport(1440, 900);
        // The reader switched acceleration off (Settings > Performance), so no accelerator is
        // attached whatever the machine's graphics card.
        localStorage.setItem(ACCELERATION.key, "off");
        const { session } = await openSampleFromStart("Florentine families");
        // A node joined to nothing: the graph is in two pieces.
        await session.data.addNodes([{ id: "Alone" }]);

        const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
        await userEvent.click(page.elementLocator(toolbar).getByRole("button", { name: "Analyze", exact: true }));
        for (const { key, reason } of NEEDS) {
            const row = await screen.findByRole("option", { name: key });
            assert.equal(row.getAttribute("aria-disabled"), "true", key);
            assert.equal(row.getAttribute("aria-description"), reason, key);
        }
    });
});
