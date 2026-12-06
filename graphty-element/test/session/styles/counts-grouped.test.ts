/**
 * @file `styles.counts()` walks the stack once per group of elements that are counted alike
 * (issues #7966, #10597): with no binding reading data, the elements the same layers apply to;
 * with bindings that read data, those the same layers apply to and that each binding paints or
 * leaves to the layers below. Either way it answers exactly what a walk of every element answers.
 *
 * The oracle is the same session counted with grouping off (`countGrouping`), which walks every
 * element.
 */

import { assert, describe, it } from "vitest";

import { createGraphSession, type GraphSession } from "../../../session";
import type { StyleCounts } from "../../../src/session/styles";
import { countCounters, countGrouping } from "../../../src/session/styles/explain";

const NODES = 60;

/**
 * A session with the starting rows, a time window ghosting part of the graph, a selection, two
 * category layers and a shader-free edge layer: several looks among the nodes and the edges.
 * @returns The session.
 */
async function looks(): Promise<GraphSession> {
    const session = createGraphSession();
    await session.config.set({ startingRows: true, editableBase: true });
    const nodes = Array.from({ length: NODES }, (_unused, i) => ({
        id: `n${String(i)}`,
        kind: `k${String(i % 4)}`,
        t: i,
        w: i % 7,
    }));
    const edges = Array.from({ length: NODES * 2 }, (_unused, i) => ({
        source: `n${String(i % NODES)}`,
        target: `n${String((i * 7 + 3) % NODES)}`,
        arrowHeadText: i % 3 === 0 ? "x" : undefined,
    }));
    await session.data.import({ type: "json", config: { data: JSON.stringify({ directed: true, nodes, edges }) } });
    await session.time.setField({ nodes: { start: "t", unit: "ordinal" } });
    await session.time.setSettings({ outside: "ghost" });
    await session.time.window({ from: 10, to: 40 });
    await session.styles.add({
        name: "Kind one",
        target: "node",
        selector: { match: "rule", where: { kind: "categories", attribute: "data.kind", values: ["k1"] } },
        set: { "node.color": "#d55e00", "node.size": 2 },
    });
    await session.styles.add({
        name: "Kind one and two",
        target: "node",
        selector: { match: "rule", where: { kind: "categories", attribute: "data.kind", values: ["k1", "k2"] } },
        set: { "node.color": "#0072b2" },
    });
    await session.styles.add({
        name: "Edges",
        target: "edge",
        selector: { match: "everything" },
        set: { "edge.color": "#009e73", "edge.arrowHeadText": "x" },
    });
    await session.selection.apply({ ids: ["n12", "n13", "n20"] });
    await session.styles.settled();
    return session;
}

/**
 * Every layer's counts, without the revision a new layer moves.
 * @param session - The session.
 * @param ids - The layers.
 * @returns The counts by layer.
 */
function countsOf(session: GraphSession, ids: readonly string[]): Record<string, Omit<StyleCounts, "revision">> {
    return Object.fromEntries(
        ids.map((id) => {
            const { revision: _revision, ...rest } = session.styles.counts(id);
            return [id, rest];
        }),
    );
}

/**
 * Every layer's counts, read once with grouping on and once, on a session built the same way, with
 * it off, and the walks each took.
 * @param build - Builds the session.
 * @returns Both readings, keyed by layer name, and their walks.
 */
async function groupedAndWalked(build: () => Promise<GraphSession>): Promise<{
    grouped: Record<string, Omit<StyleCounts, "revision">>;
    walked: Record<string, Omit<StyleCounts, "revision">>;
    groupedWalks: number;
    everyWalk: number;
}> {
    const read = async (): Promise<{ counts: Record<string, Omit<StyleCounts, "revision">>; walks: number }> => {
        const session = await build();
        const layers = session.styles.list();
        // Ids differ between sessions; names, with the kind, do not.
        const nameOf = new Map(layers.map((layer) => [layer.id, `${layer.target} ${layer.name}`]));
        const start = countCounters.walks;
        const byId = countsOf(
            session,
            layers.map((layer) => layer.id),
        );
        const walks = countCounters.walks - start;
        session.dispose();
        // Every layer id, wherever a count names one, as its name.
        const counts = JSON.parse(
            JSON.stringify(
                Object.fromEntries(Object.entries(byId).map(([id, each]) => [nameOf.get(id) ?? id, each])),
                (_key, value: unknown) => (typeof value === "string" ? (nameOf.get(value) ?? value) : value),
            ),
        ) as Record<string, Omit<StyleCounts, "revision">>;
        return { counts, walks };
    };

    const grouped = await read();
    countGrouping.enabled = false;
    try {
        const walked = await read();
        return { grouped: grouped.counts, walked: walked.counts, groupedWalks: grouped.walks, everyWalk: walked.walks };
    } finally {
        countGrouping.enabled = true;
    }
}

describe("styles.counts grouped by look", () => {
    it("answers what a walk of every element answers, in fewer walks", async () => {
        const { grouped, walked, groupedWalks, everyWalk } = await groupedAndWalked(looks);

        assert.deepEqual(grouped, walked);
        assert.isAbove(
            Object.values(grouped).reduce((sum, each) => sum + each.matched, 0),
            0,
            "something matched",
        );
        assert.isBelow(groupedWalks, everyWalk / 4, "grouped elements walk once per look");
    });

    it("groups alike elements under layers that read data, as a run's layer does", async () => {
        // Layers above Everything that read data: a size some nodes carry no value for, a color by
        // category with one category hidden, and a label read from data, which no count below
        // reads the value of.
        const withData = async (): Promise<GraphSession> => {
            const session = await looks();
            await session.styles.add({
                name: "Size by w",
                target: "node",
                selector: { match: "everything" },
                encode: { "node.size": { by: "data.w", scale: "linear", range: [1, 3] } },
            });
            await session.styles.add({
                name: "Color by kind",
                target: "node",
                selector: { match: "everything" },
                encode: { "node.color": { by: "data.kind", scale: "ordinal", hidden: ["k3"] } },
            });
            await session.styles.add({
                name: "Edge width by nothing",
                target: "edge",
                selector: { match: "everything" },
                encode: { "edge.width": { by: "data.absent", scale: "linear", range: [1, 3] } },
            });
            await session.styles.settled();
            return session;
        };
        const { grouped, walked, groupedWalks, everyWalk } = await groupedAndWalked(withData);

        assert.deepEqual(grouped, walked);
        const everything = grouped["node Everything"];
        assert.isDefined(everything);
        assert.isAbove(everything?.paintedBy.length ?? 0, 0, "the layers above take channels from Everything");
        assert.isBelow(groupedWalks, everyWalk / 4, "elements alike under the data layers walk once");
    });
});

describe("styles.counts kept between reads", () => {
    it("follows a filter and a selection, not a window slide, and is read once while nothing moves", async () => {
        const session = await looks();
        const everything = session.styles
            .list()
            .find((layer) => layer.name === "Everything" && layer.target === "node");
        assert.isDefined(everything);
        const id = everything?.id ?? "";
        const drawn = (): number => session.visibility.summary.visibleNodes;

        const first = session.styles.counts(id);
        const { walks } = countCounters;
        assert.strictEqual(session.styles.counts(id), first, "a second read while nothing moved is the kept answer");
        assert.strictEqual(countCounters.walks, walks, "and walks nothing");

        await session.time.window({ from: 11, to: 50 });
        // A timeline window hides by style: it changes nothing visible, so nothing the count reads.
        assert.strictEqual(drawn(), first.visible?.matched, "the slide changed nothing visible");
        assert.strictEqual(session.styles.counts(id).visible?.matched, drawn(), "nor the count");

        await session.visibility.set({ kind: "member", of: { nodes: ["n12", "n13", "n14"] } });
        assert.strictEqual(session.styles.counts(id).visible?.matched, drawn(), "a filter moves it");

        const selected = session.styles.list().find((layer) => layer.name === "Selected" && layer.target === "node");
        const before = session.styles.counts(selected?.id ?? "").matched;
        await session.selection.apply({ ids: ["n12"] });
        assert.notStrictEqual(session.styles.counts(selected?.id ?? "").matched, before, "a selection moves it");

        // A dragged window, outside hidden, still only changes the drawing.
        await session.visibility.set(null);
        await session.time.setSettings({ outside: "hide" });
        const hidden = session.styles.counts(id).visible?.matched;
        await session.time.seek(45, { commit: false });
        assert.strictEqual(drawn(), hidden, "the step changed nothing visible");
        assert.strictEqual(session.styles.counts(id).visible?.matched, drawn(), "nor the count");

        // A filter moves it.
        await session.visibility.set({ kind: "member", of: { nodes: ["n40", "n41"] } });
        assert.strictEqual(session.styles.counts(id).visible?.matched, drawn(), "a filter alone moves it");
        session.dispose();
    });
});

describe("styles.counts across a click or a hover", () => {
    it("recounts only the layers that follow the reader's state", async () => {
        const session = await looks();
        // Layers whose bindings read data, so each of their reads walks every element.
        for (const field of ["w", "t"]) {
            await session.styles.add({
                name: `Size by ${field}`,
                target: "node",
                selector: { match: "everything" },
                encode: { "node.size": { by: `data.${field}`, scale: "linear", range: [1, 3] } },
            });
        }
        await session.styles.settled();
        const layers = session.styles.list();
        const followers = layers.filter((layer) => layer.selector.match === "state").map((layer) => layer.id);
        const others = layers.map((layer) => layer.id).filter((id) => !followers.includes(id));
        const before = countsOf(session, others);

        await session.selection.apply({ ids: ["n30"] });
        session.selection.hover("n31");
        await session.styles.settled();
        const start = countCounters.walks;
        const after = countsOf(session, others);
        const walked = countCounters.walks - start;

        assert.deepEqual(after, before, "no layer that ignores the selection and the hover counts differently");
        // Before, both data layers walked every node again on each click and hover: 2 x 60 walks.
        assert.strictEqual(walked, 0, "and none of them walked the graph again");
        const selected = layers.find((layer) => layer.name === "Selected" && layer.target === "node");
        assert.strictEqual(session.styles.counts(selected?.id ?? "").matched, 1, "the Selected row recounted");
        session.dispose();
    });
});
