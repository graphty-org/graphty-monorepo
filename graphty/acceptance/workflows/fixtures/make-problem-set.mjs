#!/usr/bin/env node
/**
 * Writes problem-set.csv beside this file, the graph of a NetworkX problem set (W235): a seeded
 * random graph of 300 nodes and 900 undirected weighted edges. 289 nodes form one large component
 * (a random spanning tree, then random edges); three small components of three nodes each are
 * triangles, and one pair of nodes is joined only to each other. It prints the density and the
 * transitivity of the largest component as NetworkX computes them (nx.density, nx.transitivity),
 * which flows/W235.mjs asserts.
 *
 *   node graphty/acceptance/workflows/fixtures/make-problem-set.mjs
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * A seeded random number generator (mulberry32).
 * @param seed the seed
 * @returns a function giving numbers in [0, 1)
 */
function random(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const r = random(235);
const id = (n) => `n${String(n).padStart(3, "0")}`;
const edges = new Map();
const add = (a, b) => {
    const key = a < b ? `${a} ${b}` : `${b} ${a}`;
    if (a === b || edges.has(key)) return false;
    edges.set(key, [a, b, 1 + Math.floor(r() * 10)]);
    return true;
};
const MAIN = 289;
// a random spanning tree keeps the large component connected
for (let n = 1; n < MAIN; n++) add(id(n), id(Math.floor(r() * n)));
// three triangles and one pair
for (let t = 0; t < 3; t++) {
    const [a, b, c] = [MAIN + t * 3, MAIN + t * 3 + 1, MAIN + t * 3 + 2].map((n) => id(n));
    add(a, b);
    add(b, c);
    add(a, c);
}
add(id(298), id(299));
while (edges.size < 900) add(id(Math.floor(r() * MAIN)), id(Math.floor(r() * MAIN)));

const rows = [...edges.values()];
writeFileSync(
    join(here, "problem-set.csv"),
    ["source,target,weight", ...rows.map((e) => e.join(","))].join("\n") + "\n",
);

// the largest component's density and transitivity, as NetworkX defines them
const main = rows.filter(([a]) => Number(a.slice(1)) < MAIN);
const neighbors = new Map();
for (const [a, b] of main) {
    if (!neighbors.has(a)) neighbors.set(a, new Set());
    if (!neighbors.has(b)) neighbors.set(b, new Set());
    neighbors.get(a).add(b);
    neighbors.get(b).add(a);
}
let triangles = 0;
let triads = 0;
for (const [v, around] of neighbors) {
    const k = around.size;
    triads += (k * (k - 1)) / 2;
    for (const u of around) for (const w of around) if (u < w && neighbors.get(u).has(w)) triangles += v < u ? 1 : 0;
}
// each triangle was counted once, from its smallest corner; transitivity is 3 * triangles / triads
console.log(
    JSON.stringify({
        nodes: neighbors.size,
        edges: main.length,
        density: (2 * main.length) / (neighbors.size * (neighbors.size - 1)),
        transitivity: triads === 0 ? 0 : (3 * triangles) / triads,
    }),
);
