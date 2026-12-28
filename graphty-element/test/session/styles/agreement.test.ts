import { assert, describe, it } from "vitest";

import type { Channel, LayerSpec, NodeId, Scope } from "../../../src/catalog/types";
import { isGraphtyError } from "../../../src/errors";
import type { ResolvedScope } from "../../../src/session/runs";
import { prepareBinding, type PreparedBinding } from "../../../src/session/styles/encoding";
import { agreementCounters } from "../../../src/session/styles/explain";
import {
    type ChannelAgreement,
    type ChannelShare,
    type CompiledLayer,
    createStylesApi,
    type SessionStylesApi,
} from "../../../src/session/styles/index";
import { createScaleRegistry } from "../../../src/session/styles/scales";
import { edgeBetween, makeSession } from "../helpers";

const SCALES = createScaleRegistry();

/**
 * The bindings one layer paints from: every layer here writes fixed values only.
 * @param entry - The compiled layer.
 * @returns Its prepared bindings.
 */
function prepared(entry: CompiledLayer): readonly PreparedBinding[] {
    return Object.entries(entry.layer.set ?? {}).map(([name, value]) =>
        prepareBinding({ channel: name as Channel, binding: { value }, scales: SCALES }),
    );
}

/**
 * A stack over `count` nodes `n0..`, whose scopes are a node-id list or the whole graph.
 * @param count - How many nodes the graph holds.
 * @param extra - Further sources; `onResolve` is told each time a scope is resolved.
 * @returns The stack.
 */
function stylesOver(
    count: number,
    extra: Partial<Parameters<typeof createStylesApi>[0]> & { readonly onResolve?: () => void } = {},
): SessionStylesApi {
    const { onResolve, ...more } = extra;
    const all = Array.from({ length: count }, (_, index) => `n${String(index)}`);
    const resolved = (nodes: readonly NodeId[]): ResolvedScope => ({
        nodes: new Set(nodes),
        edges: new Set(),
        nodeCount: nodes.length,
        edgeCount: 0,
        digest: "",
        spec: "graph",
        resolvedAt: "",
    });

    return createStylesApi({
        elements: {
            nodeValue: () => undefined,
            edgeValue: () => undefined,
            nodeIdOf: (index) => `n${String(index)}`,
            edgeIdOf: (index) => `e${String(index)}`,
        },
        encoding: prepared,
        nodeIndex: (id) => {
            const at = Number(String(id).slice(1));

            return Number.isInteger(at) && at >= 0 && at < count ? at : undefined;
        },
        ...more,
        resolveScope: (spec: Scope) => {
            onResolve?.();
            if (typeof spec === "object" && "nodes" in spec) {
                return resolved(spec.nodes);
            }

            return resolved(spec === "graph" ? all : []);
        },
    });
}

/**
 * A layer painting fixed values on some nodes.
 * @param name - Its name.
 * @param nodes - The nodes it paints.
 * @param set - What it paints them.
 * @returns The specification.
 */
function on(name: string, nodes: readonly NodeId[], set: LayerSpec["set"]): LayerSpec {
    return { name, target: "node", selector: { match: "ids", nodes }, set };
}

/**
 * One channel's entry.
 * @param entries - The agreement's channels.
 * @param channel - The channel.
 * @returns Its entry, or undefined when nothing painted it.
 */
function find(entries: readonly ChannelAgreement[], channel: Channel): ChannelAgreement | undefined {
    return entries.find((entry) => entry.channel === channel);
}

describe("styles.agreement, how several elements look in one read", () => {
    it("agrees where one layer decides every element, and splits where two layers overlap", async () => {
        const styles = stylesOver(4);
        const red = await styles.add(on("Red", ["n0", "n1", "n2"], { "node.color": "#ff0000" }));
        const blue = await styles.add(on("Blue", ["n2", "n3"], { "node.color": "#0000ff" }));

        const agreed = find(styles.agreement({ nodes: ["n0", "n1"] }).channels, "node.color");
        assert.deepInclude(agreed, { state: "agree", layerId: red.id, unpainted: 0 });

        const mixed = find(styles.agreement({ nodes: ["n0", "n1", "n2", "n3"] }).channels, "node.color");
        assert.strictEqual(mixed?.state, "mixed");
        assert.deepStrictEqual(
            mixed?.state === "mixed" ? mixed.breakdown.map((share) => [share.layerId, share.count]) : [],
            [
                [red.id, 2],
                [blue.id, 2],
            ],
        );
    });

    it("calls one value from two layers mixed, because the deciding layer differs", async () => {
        const styles = stylesOver(2);
        const below = await styles.add(on("Below", ["n0", "n1"], { "node.size": 3 }));
        const above = await styles.add(on("Above", ["n1"], { "node.size": 3 }));

        const size = find(styles.agreement({ nodes: ["n0", "n1"] }).channels, "node.size");

        assert.strictEqual(size?.state, "mixed");
        assert.sameDeepMembers(size?.state === "mixed" ? [...size.breakdown] : [], [
            { value: 3, layerId: below.id, count: 1 },
            { value: 3, layerId: above.id, count: 1 },
        ]);
    });

    it("counts an element no layer painted as unpainted, outside the comparison", async () => {
        const styles = stylesOver(3);
        const red = await styles.add(on("Red", ["n0"], { "node.color": "#ff0000" }));

        const colour = find(styles.agreement({ nodes: ["n0", "n1", "n2"] }).channels, "node.color");

        assert.deepInclude(colour, { state: "agree", layerId: red.id, unpainted: 2 });
    });

    it("answers only the channel asked about, and refuses one that does not exist", async () => {
        const styles = stylesOver(2);
        await styles.add(on("Both", ["n0", "n1"], { "node.color": "#ff0000", "node.size": 4 }));

        const only = styles.agreement({ nodes: ["n0", "n1"] }, "node.size").channels;
        assert.deepStrictEqual(
            only.map((entry) => entry.channel),
            ["node.size"],
        );

        try {
            styles.agreement("graph", "node.nonesuch" as Channel);
            assert.fail("an unknown channel was accepted");
        } catch (error) {
            assert.strictEqual(isGraphtyError(error) ? error.code : null, "E_UNKNOWN_CHANNEL");
        }
    });

    it("has nothing to say about an empty scope", async () => {
        const styles = stylesOver(2);
        await styles.add(on("Red", ["n0", "n1"], { "node.color": "#ff0000" }));

        assert.deepStrictEqual(styles.agreement({ nodes: [] }).channels, []);
    });

    it("says about every element what explain says about it, on a random stack", async () => {
        // A seeded generator, so a failure reproduces.
        let seed = 810;
        const random = (): number => {
            seed = (seed * 1103515245 + 12345) % 2147483648;

            return seed / 2147483648;
        };
        const count = 300;
        const styles = stylesOver(count);
        const ids = Array.from({ length: count }, (_, index) => `n${String(index)}`);
        const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)];

        for (let layer = 0; layer < 6; layer++) {
            const set: Record<string, unknown> = {};
            if (random() < 0.7) {
                set["node.color"] = pick(["#ff0000", "#00ff00", "#0000ff"]);
            }
            if (random() < 0.7 || Object.keys(set).length === 0) {
                set["node.size"] = pick([1, 2]);
            }
            const nodes = ids.filter(() => random() < 0.3);
            await styles.add(on(`Layer ${String(layer)}`, nodes, set));
        }

        const scope = ids.filter(() => random() < 0.5);
        const expected = new Map<Channel, { shares: ChannelShare[]; unpainted: number }>();
        for (const id of scope) {
            const why = styles.explain({ node: id });
            for (const channel of ["node.color", "node.size"] as const) {
                const tally = expected.get(channel) ?? { shares: [], unpainted: 0 };
                expected.set(channel, tally);
                const won = why.channels.find((entry) => entry.channel === channel);
                if (won === undefined) {
                    tally.unpainted++;
                    continue;
                }
                const value = why.merged[channel];
                const index = tally.shares.findIndex(
                    (share) => share.layerId === won.layerId && JSON.stringify(share.value) === JSON.stringify(value),
                );
                const existing = tally.shares[index];
                tally.shares[index === -1 ? tally.shares.length : index] = {
                    value,
                    layerId: won.layerId,
                    count: (existing?.count ?? 0) + 1,
                };
            }
        }

        const actual = styles.agreement({ nodes: scope }).channels;
        for (const [channel, { shares, unpainted }] of expected) {
            const entry = find(actual, channel);
            assert.strictEqual(entry?.unpainted, unpainted, channel);
            const got: ChannelShare[] =
                entry?.state === "mixed"
                    ? [...entry.breakdown]
                    : [{ value: entry?.value, layerId: entry?.layerId ?? "", count: scope.length - unpainted }];
            assert.sameDeepMembers(got, shares, channel);
            assert.strictEqual(entry?.state, shares.length === 1 ? "agree" : "mixed", channel);
        }
    });

    it("keeps its answer over the graph until the stack, the data or an element state moves", async () => {
        let walks = 0;
        let state = 0;
        let input = 0;
        const styles = stylesOver(4, {
            onResolve: () => walks++,
            stateRevision: () => state,
            inputRevision: () => input,
        });
        const red = await styles.add(on("Red", ["n0", "n1", "n2", "n3"], { "node.color": "#ff0000" }));

        const first = styles.agreement("graph");
        const walked = walks;
        assert.strictEqual(styles.agreement("graph"), first, "a second read over an unchanged stack");
        assert.strictEqual(walks, walked, "no second walk");
        assert.notStrictEqual(styles.agreement("graph", "node.color"), first, "another question is its own");

        state++;
        styles.agreement("graph");
        assert.strictEqual(walks, walked + 2, "an element state moved");
        input++;
        styles.agreement("graph");
        assert.strictEqual(walks, walked + 3, "the data moved");

        const blue = await styles.add(on("Blue", ["n3"], { "node.color": "#0000ff" }));
        const colour = find(styles.agreement("graph").channels, "node.color");
        assert.deepStrictEqual(
            colour?.state === "mixed" ? colour.breakdown.map((share) => [share.layerId, share.count]) : [],
            [
                [red.id, 3],
                [blue.id, 1],
            ],
        );
    });

    it("reads every time when the session cannot say when element states move", async () => {
        let walks = 0;
        const styles = stylesOver(2, { onResolve: () => walks++ });
        await styles.add(on("Red", ["n0"], { "node.color": "#ff0000" }));

        const before = walks;
        styles.agreement("graph");
        styles.agreement("graph");

        assert.strictEqual(walks, before + 2);
    });

    it("reads a scope through the session, edges included", async () => {
        const harness = makeSession({});
        harness.add(
            [{ id: "a" }, { id: "b" }, { id: "c" }],
            [
                { src: "a", dst: "b" },
                { src: "b", dst: "c" },
            ],
        );
        const { styles } = harness.session;
        const layer = await styles.add(on("Mine", ["a", "b"], { "node.size": 7 }));
        const ab = edgeBetween(harness, "a", "b");
        await styles.add({
            name: "Edge",
            target: "edge",
            selector: { match: "ids", edges: [ab] },
            set: {
                "edge.width": 5,
            },
        });

        const size = find(styles.agreement({ nodes: ["a", "b"] }, "node.size").channels, "node.size");
        assert.deepInclude(size, { state: "agree", value: 7, layerId: layer.id, unpainted: 0 });

        const width = find(styles.agreement("graph", "edge.width").channels, "edge.width");
        assert.strictEqual(width?.state, "mixed", "the base layer decides the other edge");
        assert.strictEqual(width?.unpainted, 0);
        harness.session.dispose();
    });

    it("walks a label read from data per element, and every other channel once per look (issue #11462)", async () => {
        const harness = makeSession({});
        const count = 40;
        harness.add(
            Array.from({ length: count }, (_, index) => ({
                id: `v${String(index)}`,
                name: `name ${String(index % 7)}`,
            })),
            [],
        );
        const { styles } = harness.session;
        const ids = Array.from({ length: count }, (_, index) => `v${String(index)}`);
        await styles.add(on("Big", ids.slice(0, 25), { "node.size": 3, "node.color": "#ff0000" }));
        await styles.add(on("Blue", ids.slice(10), { "node.color": "#0000ff" }));
        await styles.add({
            name: "Label",
            target: "node",
            selector: { match: "everything" },
            encode: { "node.label": { by: "data.name" } },
        });
        await styles.add(on("Fixed label", ids.slice(30), { "node.label": "fixed" }));

        const before = agreementCounters.walks;
        const actual = styles.agreement({ nodes: ids }).channels;
        assert.isAtMost(agreementCounters.walks - before, 8, "the stack is walked once per look, not per node");

        for (const channel of ["node.color", "node.size", "node.label"] as const) {
            const shares: ChannelShare[] = [];
            let unpainted = 0;
            for (const id of ids) {
                const why = styles.explain({ node: id });
                const won = why.channels.find((entry) => entry.channel === channel);
                if (won === undefined) {
                    unpainted++;
                    continue;
                }
                const value = why.merged[channel];
                const held = shares.find((share) => share.layerId === won.layerId && share.value === value);
                if (held === undefined) {
                    shares.push({ value, layerId: won.layerId, count: 1 });
                } else {
                    (held as { count: number }).count++;
                }
            }
            const entry = find(actual, channel);
            assert.strictEqual(entry?.unpainted, unpainted, channel);
            const got: ChannelShare[] =
                entry?.state === "mixed"
                    ? [...entry.breakdown]
                    : [{ value: entry?.value, layerId: entry?.layerId ?? "", count: ids.length - unpainted }];
            assert.sameDeepMembers(got, shares, channel);
        }
        const label = find(actual, "node.label");
        assert.strictEqual(label?.state === "mixed" ? label.breakdown.length : 0, 8, "seven names and one fixed label");
        harness.session.dispose();
    });

    it("compares layers alone without reading any node's own label (issue #11695)", async () => {
        const harness = makeSession({});
        const count = 2000;
        harness.add(
            Array.from({ length: count }, (_, index) => ({
                id: `v${String(index)}`,
                // Every tenth node has no name, so the label beneath it wins there.
                ...(index % 10 === 0 ? {} : { name: `name ${String(index)}` }),
            })),
            [],
        );
        const { styles } = harness.session;
        const ids = Array.from({ length: count }, (_, index) => `v${String(index)}`);
        const base = (await styles.add(on("Base", ids, { "node.label": "base", "node.color": "#ff0000" }))).id;
        const named = (
            await styles.add({
                name: "Label",
                target: "node",
                selector: { match: "everything" },
                encode: { "node.label": { by: "data.name" } },
            })
        ).id;
        const fixed = (await styles.add(on("Fixed label", ids.slice(0, 100), { "node.label": "fixed" }))).id;

        const { walks, valueWalks } = agreementCounters;
        const actual = styles.agreement("graph", undefined, { compare: "layer" }).channels;
        assert.strictEqual(agreementCounters.valueWalks - valueWalks, 0, "no node's own label is read");
        assert.isAtMost(agreementCounters.walks - walks, 8, "the stack is walked once per look and paint");

        const label = find(actual, "node.label");
        assert.strictEqual(label?.state, "mixed");
        const byLayer = Object.fromEntries(
            (label?.state === "mixed" ? label.breakdown : []).map((share) => [share.layerId, share.count]),
        );
        // Nodes 0-99 take the fixed label; of the rest, every tenth has no name and keeps the base.
        assert.deepEqual(byLayer, { [named]: 1710, [fixed]: 100, [base]: 190 });
        const color = find(actual, "node.color");
        assert.strictEqual(color?.state, "agree");
        assert.strictEqual(color?.state === "agree" ? color.layerId : undefined, base);

        const everyValue = find(styles.agreement("graph", "node.label").channels, "node.label");
        assert.strictEqual(
            everyValue?.state === "mixed" ? everyValue.breakdown.length : 0,
            1712,
            "by value by default",
        );
        harness.session.dispose();
    });

    it("folds a label read from every node's own name without spelling a key per node (issue #11695)", async () => {
        const keysAt = async (count: number): Promise<number> => {
            const harness = makeSession({});
            harness.add(
                Array.from({ length: count }, (_, index) => ({
                    id: `v${String(index)}`,
                    name: `name ${String(index)}`,
                })),
                [],
            );
            const { styles } = harness.session;
            await styles.add({
                name: "Label",
                target: "node",
                selector: { match: "everything" },
                encode: { "node.label": { by: "data.name" } },
            });
            const before = agreementCounters.keys;
            const label = find(styles.agreement("graph", "node.label").channels, "node.label");
            const keys = agreementCounters.keys - before;
            assert.strictEqual(label?.state, "mixed");
            const breakdown = label?.state === "mixed" ? label.breakdown : [];
            assert.strictEqual(breakdown.length, count, "one share per name");
            assert.isTrue(
                breakdown.every((share) => share.count === 1),
                "each name painted on one node",
            );
            assert.strictEqual(breakdown[0]?.value, "name 0", "shares of equal counts keep the order met");
            harness.session.dispose();
            return keys;
        };

        const small = await keysAt(1000);
        const large = await keysAt(4000);
        assert.strictEqual(large, small, "the keys spelled do not grow with the node count");
        assert.isAtMost(large, 1, "a plain value is its own key");
    });

    it("spells a label's binding once for every reading a panel takes, however many nodes it names (issue #11695)", async () => {
        const spelledAt = async (count: number): Promise<number> => {
            const harness = makeSession({});
            harness.add(
                Array.from({ length: count }, (_, index) => ({
                    id: `v${String(index)}`,
                    name: `name ${String(index)}`,
                })),
                [],
            );
            const { styles } = harness.session;
            const label = await styles.add({
                name: "Label",
                target: "node",
                selector: { match: "everything" },
                encode: { "node.label": { by: "data.name" } },
            });
            await styles.add(on("Fixed label", ["v0"], { "node.label": "fixed" }));
            const before = agreementCounters.bindingsSpelled;
            for (let round = 0; round < 3; round++) {
                styles.agreement("graph");
                styles.agreement("graph", "node.label");
                styles.agreement("graph", undefined, { over: label.id });
                styles.agreement("graph", undefined, { below: label.id, over: label.id });
                styles.counts(label.id);
            }
            const over = find(styles.agreement("graph", undefined, { over: label.id }).channels, "node.label");
            assert.strictEqual(over?.state, "mixed");
            assert.strictEqual(over?.overridden, 1, "the fixed label paints over one of the row's nodes");
            harness.session.dispose();
            return agreementCounters.bindingsSpelled - before;
        };

        const small = await spelledAt(100);
        const large = await spelledAt(2000);
        assert.strictEqual(large, small, "the spellings do not grow with the node count");
        assert.isAtMost(large, 1, "the one bound binding is spelled once, not once per reading");
    });

    it("keys a label's readings by a name for its binding, not by every name it holds (issue #11695)", async () => {
        const charsAt = async (count: number): Promise<number> => {
            const harness = makeSession({});
            harness.add(
                Array.from({ length: count }, (_, index) => ({
                    id: `v${String(index)}`,
                    name: `name ${String(index)}`,
                })),
                [],
            );
            const { styles } = harness.session;
            const label = await styles.add({
                name: "Label",
                target: "node",
                selector: { match: "everything" },
                encode: { "node.label": { by: "data.name" } },
            });
            styles.agreement("graph", undefined, { over: label.id });
            styles.counts(label.id);
            const before = agreementCounters.keyChars;
            styles.agreement("graph", undefined, { over: label.id });
            styles.counts(label.id);
            const chars = agreementCounters.keyChars - before;
            harness.session.dispose();
            return chars;
        };

        const small = await charsAt(100);
        const large = await charsAt(2000);
        assert.isAbove(small, 0, "the readings are kept under a key");
        assert.strictEqual(large, small, "the keys do not grow with the names the binding holds");
    });

    it("walks the stack once per set of layers that apply, not once per element", async () => {
        const styles = stylesOver(1000);
        const ids = Array.from({ length: 1000 }, (_, index) => `n${String(index)}`);
        const red = await styles.add(on("Red", ids.slice(0, 600), { "node.color": "#ff0000" }));
        const blue = await styles.add(on("Blue", ids.slice(400), { "node.color": "#0000ff" }));

        const before = agreementCounters.walks;
        const colour = find(styles.agreement({ nodes: ids }).channels, "node.color");

        // Red alone, both, Blue alone: three looks.
        assert.strictEqual(agreementCounters.walks - before, 3);
        assert.deepStrictEqual(
            colour?.state === "mixed" ? colour.breakdown.map((share) => [share.layerId, share.count]) : [],
            [
                [blue.id, 600],
                [red.id, 400],
            ],
        );
    });
});
