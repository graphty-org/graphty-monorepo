/**
 * @file A load that draws a file's styles names the layers they made in `session.data.lastImport()` right after the
 * write that drew them. The report once arrived only at the end of the load's step, after further awaited writes, so a
 * reader that re-read the legend when a frame showed the layers found them not yet called the file's, and the graphty
 * app opened its key over a file's own drawing (issue #10939).
 */
import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../session";
import { fileStylesOn } from "../helpers/file-styles-on";

fileStylesOn();

/** A Cytoscape.js document whose stylesheet colors every node. */
const STYLED = JSON.stringify({
    elements: {
        nodes: [{ data: { id: "a" } }, { data: { id: "b" } }],
        edges: [{ data: { id: "ab", source: "a", target: "b" } }],
    },
    style: [{ selector: "node", style: { "background-color": "#ff0000" } }],
});

describe("a load's report and the layers its file's styles made", () => {
    it("names the layers from the first write after the one that drew them", async () => {
        const session = createGraphSession();
        try {
            const before = new Set(session.styles.list().map((layer) => layer.id));
            // Each pass that prepares the graph after a write of the load's step, as a reader of the event hears it.
            const unnamed: string[][] = [];
            let drawn = 0;
            session.on("project:derived", () => {
                const added = session.styles
                    .list()
                    .map((layer) => layer.id)
                    .filter((id) => !before.has(id));
                const reported = new Set(session.data.lastImport()?.styles?.layers ?? []);
                if (added.length > 0) {
                    drawn += 1;
                }
                if (added.some((id) => !reported.has(id))) {
                    unnamed.push(added);
                }
            });
            await session.data.import({ type: "json", config: { data: STYLED } }, { styles: "file" });
            await session.styles.settled();

            assert.isAbove(drawn, 1, "the file's layers were drawn and the step wrote again after them");
            // Only the pass the layers' own write raised finds them unnamed: the report is written right after it.
            assert.isAtMost(unnamed.length, 1, "a later pass found layers the report did not name");
        } finally {
            session.dispose();
        }
    });
});
