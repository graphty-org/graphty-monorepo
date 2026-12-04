import { GraphBuilder, type GraphSnapshot } from "@graphty/graph-format";
import { describe, expect, it } from "vitest";

import { connectedComponents } from "../../../src/indexed/components.js";
import { leiden } from "../../../src/indexed/leiden.js";
import { modularity } from "../../../src/indexed/modularity.js";
import { legacyResult } from "../../helpers/golden.js";
import { Graph } from "../../helpers/legacy-graph.js";
import type { LeidenResult } from "../../helpers/legacy-types.js";
import { checksummedSnapshot } from "../../helpers/snapshot-differential.js";
import { gnm, undirectedFixtures } from "./port-fixtures.js";

/** Every community induces a connected subgraph: Leiden's guarantee over Louvain. */
function communitiesConnected(s: GraphSnapshot, groups: readonly Uint32Array[]): boolean {
    for (const group of groups) {
        const sub = s.inducedSubgraph(Uint32Array.from(group)).snapshot;
        if (connectedComponents(sub).count !== 1) {
            return false;
        }
    }
    return true;
}

/** graphty-element's cat network (test/helpers/cat-social-network-2.json): source, target, weight. */
const CAT_EDGES: readonly (readonly [string, string, number])[] = [
    ["Mr_Whiskers", "Mittens_The_Destroyer", 8],
    ["Princess_Fluffington", "Sir_Naps_A_Lot", 6],
    ["Garbage_Bandit", "Shadow_Ninja", 9],
    ["Chonky_Boy", "Mrs_Henderson", 10],
    ["Chonky_Boy", "The_Vet", 1],
    ["Mrs_Henderson", "Garbage_Bandit", 7],
    ["Zoom_Zoom", "Sir_Naps_A_Lot", 3],
    ["Princess_Fluffington", "Mr_Whiskers", 2],
    ["Shadow_Ninja", "Chonky_Boy", 5],
    ["Mittens_The_Destroyer", "The_Vet", 4],
    ["Professor_Pawsington", "Princess_Fluffington", 8],
    ["Tiny_Terror", "Old_Tom", 3],
    ["Bella_Ballerina", "Professor_Pawsington", 7],
    ["Midnight_Howler", "Mr_Whiskers", 6],
    ["Butterscotch", "Mrs_Henderson", 10],
    ["Ghost_Cat", "Old_Tom", 5],
    ["Therapy_Cat_Whisper", "The_Vet", 9],
    ["Neighbor_Dog_Rex", "Mr_Whiskers", 4],
    ["Window_Watcher_Wendy", "Zoom_Zoom", 6],
    ["Zoom_Zoom", "Tiny_Terror", 8],
    ["Garbage_Bandit", "Butterscotch", 3],
    ["Shadow_Ninja", "Ghost_Cat", 7],
    ["Sir_Naps_A_Lot", "Window_Watcher_Wendy", 5],
    ["Mittens_The_Destroyer", "Neighbor_Dog_Rex", 9],
    ["Old_Tom", "Mrs_Henderson", 4],
    ["Tiny_Terror", "Butterscotch", 6],
    ["Professor_Pawsington", "The_Vet", 2],
    ["Midnight_Howler", "Window_Watcher_Wendy", 5],
    ["Bella_Ballerina", "Therapy_Cat_Whisper", 4],
];

/**
 * The partition the reference Leiden, leidenalg 0.12.0 by the algorithm's authors, finds on the
 * weighted cat network with ModularityVertexPartition for every seed from 0 to 49 (modularity 0.5602).
 */
const CAT_REFERENCE_GROUPS = [
    ["Bella_Ballerina", "Princess_Fluffington", "Professor_Pawsington", "The_Vet", "Therapy_Cat_Whisper"],
    ["Butterscotch", "Chonky_Boy", "Garbage_Bandit", "Ghost_Cat", "Mrs_Henderson", "Old_Tom", "Shadow_Ninja"],
    ["Midnight_Howler", "Mittens_The_Destroyer", "Mr_Whiskers", "Neighbor_Dog_Rex"],
    ["Sir_Naps_A_Lot", "Tiny_Terror", "Window_Watcher_Wendy", "Zoom_Zoom"],
];

const SEEDS = [1, 7, 42, 99, 12345];
const MANY_SEEDS = Array.from({ length: 40 }, (_, i) => 7 * i + 1);

describe("indexed.leiden", () => {
    for (const { name, graph } of [
        ...undirectedFixtures(),
        { name: "random 300 nodes, 1200 weighted edges", graph: gnm(300, 1200, false, 31337, true) },
    ]) {
        it(`reaches at least the legacy leiden's modularity, at the default seed and on average, on ${name}`, () => {
            // Both are randomized heuristics with different random streams, so for one seed either
            // can come out ahead; the claim is the default seed and the mean over forty seeds.
            const s = checksummedSnapshot(graph);
            expect(leiden(s).modularity).toBeGreaterThanOrEqual((legacyResult() as LeidenResult).modularity - 1e-12);
            let ported = 0;
            let legacy = 0;
            for (const randomSeed of MANY_SEEDS) {
                const r = leiden(s, { randomSeed });
                ported += r.modularity;
                legacy += (legacyResult() as LeidenResult).modularity;
                // The reported modularity is the package's own formula applied to the partition.
                expect(r.modularity).toBeCloseTo(legacyResult() as number, 12);
                expect(communitiesConnected(s, r.groups())).toBe(true);
                s.validate({ checksum: true });
            }
            expect(ported).toBeGreaterThanOrEqual(legacy - 1e-9);
        });
    }

    it("finds the karate club's best-known modularity, 0.4197896, for some seed", () => {
        const graph = undirectedFixtures().find((f) => f.name === "Zachary's karate club")?.graph as Graph;
        const s = checksummedSnapshot(graph);
        const best = Math.max(...SEEDS.map((randomSeed) => leiden(s, { randomSeed }).modularity));
        expect(best).toBeCloseTo(0.4197896120973044, 9);
        s.validate({ checksum: true });
    });

    it("finds the reference leidenalg partition of the weighted cat network at every seed", () => {
        const b = new GraphBuilder({ directed: false });
        for (const [src, dst, w] of CAT_EDGES) {
            b.addEdge(src, dst, w);
        }
        const s = b.freeze({ checksum: true });
        for (const seed of [...SEEDS, ...MANY_SEEDS]) {
            const groups = leiden(s, { seed })
                .groups()
                .map((g) => [...g].map((i) => String(s.ids.idOf(i))).sort())
                .sort((x, y) => x[0].localeCompare(y[0]));
            expect(groups, `seed ${seed}`).toEqual(CAT_REFERENCE_GROUPS);
        }
        s.validate({ checksum: true });
    });

    it("draws four groups sized 7/5/4/4 on the cat network, and no single node move raises modularity", () => {
        // The 1.x picture drew ten groups (3/3/3/3/2/2/1/1/1/1). That was not a finished Leiden run:
        // Leiden's node optimality (Traag et al. 2019) says no node can raise modularity by moving
        // alone, yet each of its four one-node groups gains 0.0094 to 0.0269 by joining a neighbor.
        const b = new GraphBuilder({ directed: false });
        for (const [src, dst, w] of CAT_EDGES) {
            b.addEdge(src, dst, w);
        }
        const s = b.freeze({ checksum: true });
        const ix = (id: string): number => s.ids.indexOf(id);
        const gainsByMovingOne = (labels: Uint32Array<ArrayBuffer>): number => {
            const base = modularity(s, labels);
            let best = 0;
            for (let u = 0; u < s.nodeCount; u++) {
                const [start, end] = s.outArcs(u);
                for (let a = start; a < end; a++) {
                    const v = s.colIdx[a];
                    const moved = Uint32Array.from(labels);
                    moved[u] = labels[v];
                    best = Math.max(best, modularity(s, moved) - base);
                }
            }
            return best;
        };
        const oldGroups = [
            ["Bella_Ballerina", "Princess_Fluffington", "Professor_Pawsington"],
            ["Butterscotch", "Chonky_Boy", "Mrs_Henderson"],
            ["Garbage_Bandit", "Ghost_Cat", "Shadow_Ninja"],
            ["Mittens_The_Destroyer", "Mr_Whiskers", "Neighbor_Dog_Rex"],
            ["The_Vet", "Therapy_Cat_Whisper"],
            ["Tiny_Terror", "Zoom_Zoom"],
            ["Midnight_Howler"],
            ["Old_Tom"],
            ["Sir_Naps_A_Lot"],
            ["Window_Watcher_Wendy"],
        ];
        const old = new Uint32Array(s.nodeCount);
        oldGroups.forEach((g, c) => {
            for (const id of g) {
                old[ix(id)] = c;
            }
        });
        expect(modularity(s, old)).toBeCloseTo(0.4035, 4);
        expect(gainsByMovingOne(old)).toBeGreaterThan(0.02);
        for (const seed of SEEDS) {
            const r = leiden(s, { seed });
            const sizes = r
                .groups()
                .map((g) => g.length)
                .sort((x, y) => y - x);
            expect(sizes, `seed ${seed}`).toEqual([7, 5, 4, 4]);
            expect(r.modularity).toBeCloseTo(0.5602, 4);
            expect(gainsByMovingOne(r.labels)).toBeLessThanOrEqual(1e-12);
        }
        s.validate({ checksum: true });
    });

    it("is deterministic per seed", () => {
        const s = checksummedSnapshot(gnm(300, 1200, false, 31337));
        const a = leiden(s, { randomSeed: 5 });
        const b = leiden(s, { randomSeed: 5 });
        expect(b.labels).toEqual(a.labels);
        expect(b.modularity).toBe(a.modularity);
        expect(b.iterations).toBe(a.iterations);
        s.validate({ checksum: true });
    });

    it("splits two disconnected five-cliques and leaves an isolated node alone", () => {
        const g = new Graph({ directed: false });
        for (const p of ["a", "b"]) {
            for (let i = 0; i < 5; i++) {
                for (let j = i + 1; j < 5; j++) {
                    g.addEdge(`${p}${i}`, `${p}${j}`);
                }
            }
        }
        g.addNode("z");
        const s = checksummedSnapshot(g);
        const r = leiden(s);
        expect([...r.labels]).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2]);
        expect(r.count).toBe(3);
        expect(r.modularity).toBeCloseTo(0.5, 12);
        s.validate({ checksum: true });
    });

    it("keeps every node apart at a resolution that makes any merge a loss", () => {
        const g = new Graph({ directed: false });
        g.addEdge("a", "b");
        g.addEdge("b", "c");
        g.addEdge("c", "a");
        const s = checksummedSnapshot(g);
        expect(leiden(s, { resolution: 100 }).count).toBe(3);
        expect(leiden(s).count).toBe(1);
        s.validate({ checksum: true });
    });

    it("follows the exact f64 weights the snapshot keeps", () => {
        // A four-cycle whose weights alternate 1 and 1 + 1e-9: the heavier pair of edges wins by a
        // margin an f32 weight array would round away.
        const g = new Graph({ directed: false });
        g.addEdge("a", "b", 1 + 1e-9);
        g.addEdge("b", "c", 1);
        g.addEdge("c", "d", 1 + 1e-9);
        g.addEdge("d", "a", 1);
        const s = checksummedSnapshot(g);
        const r = leiden(s);
        expect([...r.labels]).toEqual([0, 0, 1, 1]);
        expect(r.modularity).toBeCloseTo(legacyResult() as number, 15);
        s.validate({ checksum: true });
    });

    it("counts a self-loop twice in a node's degree, as weightedDegree() does", () => {
        const b = new GraphBuilder({ directed: false });
        b.addEdge("a", "b");
        b.addEdge("b", "c");
        b.addEdge("c", "a");
        b.addEdge("a", "a");
        const s = b.freeze({ checksum: true });
        const r = leiden(s);
        // Degrees a = 4, b = c = 2, 2m = 8. The loop counted once would make {a} alone score below
        // the whole triangle; counted twice, {a} | {b, c} and the whole triangle both score 0.
        expect(r.modularity).toBeCloseTo(0, 15);
        expect(r.modularity).toBeCloseTo(modularity(s, r.labels), 15);
        s.validate({ checksum: true });
    });

    it("sums parallel edges as weight", () => {
        const b = new GraphBuilder({ directed: false });
        // Two triangles joined by one edge; the joining pair doubled three times still loses.
        for (const [u, v] of [
            ["a", "b"],
            ["b", "c"],
            ["c", "a"],
            ["d", "e"],
            ["e", "f"],
            ["f", "d"],
        ]) {
            b.addEdge(u, v);
        }
        b.addEdge("a", "d");
        const s = b.freeze({ checksum: true });
        expect([...leiden(s).labels]).toEqual([0, 0, 0, 1, 1, 1]);
        s.validate({ checksum: true });
    });

    it("merges a node in refinement only into a well-connected sub-community", () => {
        // A 10-node graph where merging into a poorly connected sub-community (one that is weakly
        // tied to the rest of its community) lands at modularity 0.1112 instead of 0.1304.
        const b = new GraphBuilder({ directed: false });
        for (let i = 0; i < 10; i++) {
            b.addNode(i);
        }
        const edges = [
            [0, 3],
            [0, 5],
            [0, 6],
            [0, 8],
            [0, 9],
            [1, 2],
            [1, 4],
            [1, 5],
            [1, 7],
            [1, 9],
            [2, 4],
            [2, 8],
            [2, 9],
            [3, 4],
            [3, 5],
            [3, 8],
            [3, 9],
            [4, 6],
            [5, 7],
            [5, 8],
            [5, 9],
            [6, 7],
            [6, 8],
            [7, 8],
            [8, 9],
        ];
        for (const [u, v] of edges) {
            b.addEdge(u, v);
        }
        const s = b.freeze({ checksum: true });
        const r = leiden(s);
        expect([...r.labels]).toEqual([0, 1, 1, 0, 1, 0, 2, 2, 0, 0]);
        expect(r.modularity).toBeCloseTo(0.1304, 4);
        expect(communitiesConnected(s, r.groups())).toBe(true);
        s.validate({ checksum: true });
    });

    it("answers an empty and an edgeless snapshot with singletons and modularity 0", () => {
        const empty = new GraphBuilder({ directed: false }).freeze({ checksum: true });
        expect(leiden(empty).count).toBe(0);
        empty.validate({ checksum: true });
        const b = new GraphBuilder({ directed: false });
        for (const id of ["a", "b", "c"]) {
            b.addNode(id);
        }
        const s = b.freeze({ checksum: true });
        const r = leiden(s);
        expect([...r.labels]).toEqual([0, 1, 2]);
        expect(r.modularity).toBe(0);
        expect(r.iterations).toBe(0);
        s.validate({ checksum: true });
    });

    it("rejects a directed snapshot, a fractional seed and a negative weight", () => {
        const directed = new GraphBuilder({ directed: true });
        directed.addEdge("a", "b");
        const d = directed.freeze({ checksum: true });
        expect(() => leiden(d)).toThrow("requires an undirected graph");
        d.validate({ checksum: true });
        const s = checksummedSnapshot(gnm(10, 20, false, 3));
        expect(() => leiden(s, { randomSeed: 0.5 })).toThrow(RangeError);
        const g = new Graph({ directed: false });
        g.addEdge("a", "b", -1);
        const negative = checksummedSnapshot(g);
        expect(() => leiden(negative)).toThrow(RangeError);
        negative.validate({ checksum: true });
        s.validate({ checksum: true });
    });
});
