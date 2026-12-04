/**
 * A graph with more nodes than the threshold is drawn on renderPath "batched" (issue #10557: at 50,000 nodes the
 * objects path costs 200-300 ms a frame). The frame sets the threshold on the element, which switches, one way.
 * The test hands in a threshold of 2. With the Cosmograph experiment on (the features-on run) the frame
 * draws batched from the start, so a small graph starts batched there and the threshold must not undo it.
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import type { GraphSession } from "@graphty/graphty-element/session";
import { useCallback, useState } from "react";
import { assert, describe, it } from "vitest";

import { render, waitFor } from "../../../test/test-utils";
import { createRegistry } from "../../commands/registry";
import { cosmographOn } from "../../features";
import { createWorkspaceStore } from "../../state/store";
import { makeWorkspaceValue, WorkspaceContext } from "../../state/WorkspaceContext";
import { BATCHED_ABOVE_NODES, ElementHost } from "../ElementHost";

const hosted: { element: HTMLElementTagNameMap["graphty-element"] | null; session: GraphSession | null } = {
    element: null,
    session: null,
};

/**
 * The frame's element host with a threshold of 2 nodes.
 * @returns The host
 */
function Host(): React.JSX.Element {
    const [workspace] = useState(() => makeWorkspaceValue(createWorkspaceStore(), createRegistry([]), null, null));
    const onReady = useCallback(
        (element: HTMLElementTagNameMap["graphty-element"] | null, session: GraphSession | null) => {
            hosted.element = element;
            hosted.session = session;
        },
        [],
    );
    return (
        <WorkspaceContext.Provider value={workspace}>
            <ElementHost onReady={onReady} batchedAboveNodes={2} />
        </WorkspaceContext.Provider>
    );
}

describe("batched render path above the node threshold", () => {
    it("is 10,000 nodes", () => {
        assert.strictEqual(BATCHED_ABOVE_NODES, 10_000);
    });

    it('draws "batched" above the threshold and stays batched below it', async () => {
        render(<Host />);
        await waitFor(() => assert.isNotNull(hosted.session));
        const { element, session } = hosted;
        assert.isNotNull(element);
        assert.isNotNull(session);
        const start = cosmographOn(session) ? "batched" : "objects";
        assert.strictEqual(element.renderPath, start, "a small graph keeps the frame's starting path");

        await session.data.addNodes([{ id: "a" }, { id: "b" }]);
        assert.strictEqual(element.renderPath, start, "at the threshold nothing changes");

        await session.data.addNodes([{ id: "c" }]);
        await waitFor(() => assert.strictEqual(element.renderPath, "batched"));

        await session.data.removeNodes(["c"]);
        await waitFor(() => assert.strictEqual(session.status.counts.nodes, 2));
        assert.strictEqual(element.renderPath, "batched");
    });
});
