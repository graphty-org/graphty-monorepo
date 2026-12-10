import { CHANNEL_DESCRIPTORS, type ChannelDescriptor } from "@graphty/graphty-element/catalog";
import { createGraphSession, type GraphSession } from "@graphty/graphty-element/session";
import { afterEach, assert, describe, it } from "vitest";

import { rowLayers as treeRowLayers } from "../../graph-place/rows";
import { CHANNEL_HOMES } from "../coverage";
import {
    addLabelLine,
    EVERYTHING_LAYER,
    hiddenByOf,
    labelRow,
    propose,
    sourceName,
    startingValue,
    textBinding,
    wholeGraphRow,
    writeLine,
} from "../row";

/**
 * Every channel a "+" can add: drawn, offered somewhere on the Style tab, and not a whole label
 * style or a channel that takes nothing.
 * @returns the descriptors.
 */
function addable(): ChannelDescriptor[] {
    return Object.values(CHANNEL_DESCRIPTORS).filter(
        (descriptor) =>
            descriptor.renderable &&
            "place" in CHANNEL_HOMES[descriptor.channel] &&
            descriptor.accepts !== "labelStyle" &&
            descriptor.accepts !== "nothing" &&
            // A shader is added from the gallery, never as a line at a starting value.
            descriptor.shaderTarget === undefined,
    );
}

describe("the value a line starts with", () => {
    let session: GraphSession | null = null;
    afterEach(() => {
        session?.dispose();
        session = null;
    });

    it("is the element's own value for every channel a line can add, but a pattern count", () => {
        for (const descriptor of addable()) {
            const value = startingValue(descriptor);
            // Unset, a pattern count follows the element's spacing rule edge by edge; its floor (2)
            // draws a mark at each end only, so the app starts it at 10 marks.
            const own =
                descriptor.channel === "edge.patternCount"
                    ? 10
                    : (descriptor.default ?? descriptor.off ?? descriptor.min ?? descriptor.values?.[0] ?? "");
            assert.deepEqual(value, own, descriptor.channel);
        }
    });

    it("starts an unset label background at what the element draws there: nothing", async () => {
        session = createGraphSession();
        await session.data.addNodes([{ id: "a" }]);
        for (const channel of ["node.labelBackground", "edge.labelBackground"] as const) {
            assert.equal(session.styles.defaultValue(channel), "none", channel);
            assert.equal(startingValue(CHANNEL_DESCRIPTORS[channel]), "none", channel);
            assert.equal(startingValue(CHANNEL_DESCRIPTORS[channel], session), "none", channel);
        }
    });

    it("adds every addable channel at its starting value, with and without a session", async () => {
        session = createGraphSession();
        await session.data.addNodes([{ id: "a" }, { id: "b" }]);
        await session.data.addEdges([{ src: "a", dst: "b" }]);
        for (const descriptor of addable()) {
            for (const value of [startingValue(descriptor), startingValue(descriptor, session)]) {
                const id = await writeLine(
                    session,
                    [],
                    descriptor.target,
                    descriptor.channel,
                    { value },
                    EVERYTHING_LAYER,
                );
                const layer = session.styles.list().find((each) => each.id === id);
                assert.deepEqual(layer?.set?.[descriptor.channel], value, descriptor.channel);
            }
        }
    });

    it("starts a glow and an outline in the color the element draws them", () => {
        assert.equal(startingValue(CHANNEL_DESCRIPTORS["node.glow"]), CHANNEL_DESCRIPTORS["node.glow"].default);
        assert.notEqual(startingValue(CHANNEL_DESCRIPTORS["node.outline"]), "#000000");
    });
});

describe("a label line the app adds", () => {
    let session: GraphSession | null = null;
    afterEach(() => {
        session?.dispose();
        session = null;
    });

    /**
     * A session with two named nodes.
     * @returns the session.
     */
    async function twoNodes(): Promise<GraphSession> {
        session = createGraphSession();
        await session.data.addNodes([
            { id: "a", name: "Ada" },
            { id: "b", name: "Bo" },
        ]);
        return session;
    }

    it("a label line bound from the Style tab writes only its words, in one step", async () => {
        const on = await twoNodes();
        const proposal = propose(on, { kind: "column", column: { kind: "node", name: "name" } }, "node.label");
        if (!proposal.ok) {
            throw new Error("the element refused to label by name");
        }
        const before = on.history.steps.length;
        const id = await writeLine(on, [], "node", "node.label", { binding: proposal.binding }, EVERYTHING_LAYER);
        const layer = on.styles.list().find((l) => l.id === id);
        assert.isDefined(layer?.encode?.["node.label"]);
        assert.isUndefined(layer?.set?.["node.labelStyle"]);
        assert.isUndefined(layer?.set?.["node.labelSize"]);
        assert.equal(on.history.steps.length, before + 1);
    });

    it('Add label line writes the line Text "+" writes on Everything, undone in one step', async () => {
        const column = { kind: "node", name: "name" } as const;
        const row = (on: GraphSession): unknown =>
            on.styles
                .list()
                .filter((l) => l.source.by === "user")
                .map(({ name, target, selector, set, encode }) => ({ name, target, selector, set, encode }));
        // Text "+" on Everything, the column picked from its source list.
        const plus = await twoNodes();
        const proposal = propose(plus, { kind: "column", column }, "node.label");
        if (!proposal.ok) {
            throw new Error("the element refused to label by name");
        }
        // A new project's default look is the tree row that paints the whole graph: its Text "+".
        const whole = wholeGraphRow(plus);
        assert.isDefined(whole, "the default look is a row of the tree");
        await writeLine(
            plus,
            treeRowLayers(plus, whole ?? ""),
            "node",
            "node.label",
            { binding: textBinding(plus, proposal.binding) },
            undefined,
        );
        const byPlus = row(plus);
        plus.dispose();
        // Add label line, nothing inspected.
        const quick = await twoNodes();
        const before = quick.history.steps.length;
        await addLabelLine(quick, labelRow(quick, null), column);
        assert.deepEqual(row(quick), byPlus);
        assert.notInclude(
            quick.styles.list().map((l) => l.name),
            "name",
            "no layer is named after the attribute",
        );
        assert.equal(quick.history.steps.length, before + 1);
    });

    it("Add label line writes on the inspected layer row, not a new one", async () => {
        const on = await twoNodes();
        const mine = await on.styles.add({
            name: "Mine",
            target: "node",
            selector: { match: "everything" },
            set: { "node.size": 2 },
        });
        const count = on.styles.list().length;
        const row = labelRow(on, { kind: "layer-row", id: mine.id });
        assert.deepEqual(row.inspected, { kind: "layer-row", id: mine.id });
        await addLabelLine(on, row, { kind: "node", name: "name" });
        assert.lengthOf(on.styles.list(), count);
        const written = on.styles.get(mine.id);
        assert.isDefined(written?.encode?.["node.label"]);
        assert.isUndefined(written?.set?.["node.labelStyle"]);
        assert.isUndefined(written?.set?.["node.labelSize"]);
    });
});

describe("the name a bound value goes by", () => {
    it("is graphty-element's name for a degree, never the path", async () => {
        const session = createGraphSession();
        await session.data.addNodes([{ id: "a" }, { id: "b" }]);
        await session.data.addEdges([{ source: "a", target: "b" }]);

        assert.equal(sourceName(session, { by: "graphty.degree" }), "Degree");
        assert.isNull(sourceName(session, { by: "data.nothing" }));
        session.dispose();
    });
});

describe("which of a row's fields its own shader hides", () => {
    // Issue #11868: every row read graphty-element's agreement over its elements to learn this, a
    // walk of every element the row matches (about 16 ms of the PageRank click at 100,000 nodes),
    // though most rows draw no shader; and its counts once per channel. Counted, never timed.
    it("reads no agreement for a row that draws no shader", async () => {
        const session = createGraphSession();
        await session.data.addNodes([{ id: "a" }, { id: "b" }]);
        const layer = await session.styles.add({
            name: "Boxes",
            target: "node",
            selector: { match: "everything" },
            set: { "node.shape": "box", "node.color": "#ff0000" },
        });
        await session.styles.settled();
        let agreements = 0;
        const real = session.styles.agreement.bind(session.styles);
        session.styles.agreement = (...args) => {
            agreements++;
            return real(...args);
        };
        let counts = 0;
        const count = session.styles.counts.bind(session.styles);
        session.styles.counts = (...args) => {
            counts++;
            return count(...args);
        };
        const hiddenBy = hiddenByOf(session, layer.row ?? layer.id, [layer.id]);
        for (const channel of ["node.shape", "node.color", "node.size"] as const) {
            assert.isUndefined(hiddenBy(channel), channel);
        }
        assert.strictEqual(agreements, 0, "agreements read");
        // A panel asks about every channel of a row on every render: its counts are read once.
        assert.strictEqual(counts, 1, "counts read");
        session.dispose();
    });
});
