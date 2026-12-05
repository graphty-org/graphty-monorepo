/**
 * @file `styles.counts()` answers for the graph as it is now, not as of the last freeze (issue
 * #11498). Counts were kept under a key whose data part was the input tick, which only a freeze
 * advances, so a read made between two chunks of an import was served again after the next
 * chunk's edges were written, until some other reader froze a snapshot. On 50,000 nodes the
 * Everything row's last reading of an import then said it matched no edges.
 *
 * The harness writes rows straight into the store, as an import's chunk does, so nothing freezes
 * between the two reads but the reads themselves.
 */

import { assert, describe, it } from "vitest";

import { makeSession } from "../helpers";

describe("styles.counts() after a write nothing has frozen yet", () => {
    it("counts the edges written after the last read", async () => {
        const { session, store, add } = makeSession();
        await session.config.set({ startingRows: true, editableBase: true });
        add([{ id: "a" }, { id: "b" }, { id: "c" }]);
        await session.styles.settled();
        // As the paint pass between two chunks does: the nodes are frozen before the read.
        store.getSnapshot();
        const layer = session.styles.list().find((each) => each.name === "Everything" && each.target === "edge");
        assert.isDefined(layer, "the Everything row paints edges");
        const id = layer?.id ?? "";
        // Read twice, as a panel does on every render: the second read is the one kept.
        assert.strictEqual(session.styles.counts(id).matched, 0, "no edges before the write");
        assert.strictEqual(session.styles.counts(id).matched, 0, "still none");

        add(
            [],
            [
                { src: "a", dst: "b" },
                { src: "b", dst: "c" },
            ],
        );
        assert.isTrue(store.stale, "nothing froze the write");

        assert.strictEqual(session.styles.counts(id).matched, 2, "both new edges are counted");
    });
});
