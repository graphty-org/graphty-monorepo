#!/usr/bin/env node
/**
 * Writes the data files of the text, qualitative coding, 3D and VR, causal and herbal-medicine
 * workflow tests (flows/W403.mjs to flows/W432.mjs) beside this file: the CSV tables, GraphML, GEXF
 * and GML files exactly as their test plans describe them
 * (design/user-research/app-coverage/acceptance/workflow-plans/batch-14.json, "fixtures"). The
 * projects built from these tables are made by build-research-network-projects.mjs.
 *
 *   node graphty/acceptance/workflows/fixtures/make-research-network-files.mjs
 *
 * Two names the plans give were already taken by other tests' files, so these are written as
 * note-vault-nodes.csv and note-vault-links.csv (the plan's notes-nodes.csv and notes-links.csv).
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const write = (name, text) => writeFileSync(join(here, name), text.endsWith("\n") ? text : `${text}\n`);
const csv = (head, rows) => [head.join(","), ...rows.map((r) => r.join(","))].join("\n");
const xml = (s) => String(s).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

/**
 * A GraphML file: string keys on nodes and edges, unless a key is given as [name, attr.type].
 * @param o the graph
 * @param o.directed whether edges are directed
 * @param o.nodeKeys node attribute names, or [name, attr.type]
 * @param o.edgeKeys edge attribute names, or [name, attr.type]
 * @param o.nodes [id, { key: value }]
 * @param o.edges [source, target, { key: value }]
 * @returns the file's text
 */
function graphml({ directed, nodeKeys, edgeKeys, nodes, edges }) {
    const key = (target) => (k) => {
        const [name, type] = Array.isArray(k) ? k : [k, "string"];
        return `  <key id="${name}" for="${target}" attr.name="${name}" attr.type="${type}"/>`;
    };
    const keys = [...nodeKeys.map(key("node")), ...edgeKeys.map(key("edge"))];
    const data = (o) =>
        Object.entries(o)
            .map(([k, v]) => `<data key="${k}">${xml(v)}</data>`)
            .join("");
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<graphml xmlns="http://graphml.graphdrawing.org/xmlns">',
        ...keys,
        `  <graph id="G" edgedefault="${directed ? "directed" : "undirected"}">`,
        ...nodes.map(([id, o]) => `    <node id="${xml(id)}">${data(o)}</node>`),
        ...edges.map(
            ([s, t, o], i) => `    <edge id="e${i + 1}" source="${xml(s)}" target="${xml(t)}">${data(o)}</edge>`,
        ),
        "  </graph>",
        "</graphml>",
    ].join("\n");
}

/**
 * A GEXF 1.3 file with viz:position on every node.
 * @param o the graph
 * @param o.directed whether edges are directed
 * @param o.nodeAttrs [[name, type]] node attributes
 * @param o.edgeAttrs [[name, type]] edge attributes
 * @param o.nodes [id, { attr: value }, [x, y, z]]
 * @param o.edges [source, target, { attr: value }]
 * @returns the file's text
 */
function gexf({ directed, nodeAttrs, edgeAttrs, nodes, edges }) {
    const attrs = (cls, list) =>
        list.length === 0
            ? []
            : [
                  `    <attributes class="${cls}" mode="static">`,
                  ...list.map(([n, t]) => `      <attribute id="${n}" title="${n}" type="${t}"/>`),
                  "    </attributes>",
              ];
    const values = (o) =>
        `<attvalues>${Object.entries(o)
            .map(([k, v]) => `<attvalue for="${k}" value="${xml(v)}"/>`)
            .join("")}</attvalues>`;
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gexf xmlns="http://gexf.net/1.3" xmlns:viz="http://gexf.net/1.3/viz" version="1.3">',
        `  <graph defaultedgetype="${directed ? "directed" : "undirected"}" mode="static">`,
        ...attrs("node", nodeAttrs),
        ...attrs("edge", edgeAttrs),
        "    <nodes>",
        ...nodes.map(
            ([id, o, [x, y, z]]) =>
                `      <node id="${id}" label="${id}">${values(o)}<viz:position x="${x}" y="${y}" z="${z}"/></node>`,
        ),
        "    </nodes>",
        "    <edges>",
        ...edges.map(([s, t, o], i) => `      <edge id="e${i + 1}" source="${s}" target="${t}">${values(o)}</edge>`),
        "    </edges>",
        "  </graph>",
        "</gexf>",
    ].join("\n");
}

// ---------------------------------------------------------------- text-words

const TOPICS = [
    ["health", 2019, ["patient", "doctor", "hospital", "nurse", "care", "treatment"]],
    ["economy", 2020, ["market", "price", "trade", "bank", "money", "growth"]],
    ["climate", 2021, ["weather", "rain", "storm", "heat", "ocean", "carbon"]],
];
const wordRow = (word, frequency, topic, year, side) => [
    word,
    frequency,
    topic,
    year,
    `${year}-06-01`,
    frequency / 1000,
    side,
    `the ${word} in context`,
];
write(
    "text-words-nodes.csv",
    csv(
        ["word", "frequency", "topic", "year", "date", "share", "side", "concordance"],
        [
            ...TOPICS.flatMap(([topic, year, words], t) =>
                words.map((w, i) => wordRow(w, 100 - 5 * i - t, topic, year, i % 2 === 0 ? "left" : "right")),
            ),
            wordRow("policy", 120, "bridge", 2020, "left"),
            wordRow("data", 110, "bridge", 2020, "left"),
        ],
    ),
);
const round3 = (x) => Math.round(x * 1000) / 1000;
write(
    "text-words-edges.csv",
    csv(
        ["word_a", "word_b", "jaccard"],
        [
            ...TOPICS.flatMap(([, , words], t) =>
                words.flatMap((a, i) =>
                    words.slice(i + 1).map((b, k) => [a, b, round3(0.9 - 0.05 * i - 0.01 * (i + 1 + k) - 0.002 * t)]),
                ),
            ),
            ["policy", "doctor", 0.18],
            ["policy", "market", 0.17],
            ["policy", "carbon", 0.16],
            ["data", "hospital", 0.15],
            ["data", "price", 0.14],
            ["policy", "care", 0.13],
            ["policy", "bank", 0.12],
            ["policy", "heat", 0.11],
            ["data", "weather", 0.1],
        ],
    ),
);

// ---------------------------------------------------------------- codes

write(
    "codes-nodes.csv",
    csv(
        ["code", "family", "segments"],
        [
            ["trust", "supports", 30],
            ["family", "supports", 26],
            ["work", "supports", 14],
            ["health", "supports", 20],
            ["risk", "barriers", 24],
            ["cost", "barriers", 18],
            ["access", "barriers", 22],
            ["stigma", "barriers", 10],
        ],
    ),
);
const CODE_PAIRS = [
    ["trust", "family", 12, 4],
    ["trust", "health", 9, 3],
    ["family", "work", 7, 6],
    ["health", "access", 5, 10],
    ["risk", "cost", 3, 11],
    ["cost", "access", 4, 9],
    ["risk", "stigma", 2, 8],
    ["stigma", "access", 1, 6],
    ["trust", "risk", 6, 2],
    ["work", "cost", 8, 5],
];
write(
    "codes-edges.csv",
    csv(
        ["code_a", "code_b", "group", "count", "larger"],
        CODE_PAIRS.flatMap(([a, b, ca, cb]) => [
            [a, b, "A", ca, "A"],
            [a, b, "B", cb, "B"],
            [a, b, "A minus B", Math.abs(ca - cb), ca > cb ? "A" : "B"],
        ]),
    ),
);

// ---------------------------------------------------------------- qda-concepts

write(
    "qda-concepts.graphml",
    graphml({
        directed: true,
        nodeKeys: ["label", "type"],
        edgeKeys: ["relation"],
        nodes: [
            ["Trust", { label: "Trust", type: "code" }],
            ["Risk", { label: "Risk", type: "code" }],
            ["Safety", { label: "Safety", type: "code" }],
            ["Q1", { label: "I never trusted them", type: "quotation" }],
            ["Q2", { label: "It felt risky", type: "quotation" }],
            ["M1", { label: "Why trust falls", type: "memo" }],
        ],
        edges: [
            ["Q1", "Trust", { relation: "is evidence for" }],
            ["Q2", "Risk", { relation: "is evidence for" }],
            ["Trust", "Risk", { relation: "contradicts" }],
            ["Safety", "Trust", { relation: "is part of" }],
            ["M1", "Risk", { relation: "explains" }],
        ],
    }),
);

// ---------------------------------------------------------------- yeast gene lists

write(
    "yeast-gene-lists.csv",
    csv(
        ["name", "list"],
        [
            ["GAL4", "seed"],
            ["GAL80", "seed"],
            ["GAL3", "seed"],
            ["GAL1", "candidate"],
            ["GAL7", "candidate"],
            ["GAL10", "candidate"],
            ["NOTAGENE", "candidate"],
        ],
    ),
);

// ---------------------------------------------------------------- multilayer

write(
    "multilayer.graphml",
    graphml({
        directed: false,
        nodeKeys: ["label", "layer"],
        edgeKeys: ["kind"],
        nodes: [
            ["D1", { label: "Metformin", layer: "drug" }],
            ["D2", { label: "Aspirin", layer: "drug" }],
            ["P1", { label: "AMPK", layer: "protein" }],
            ["P2", { label: "COX2", layer: "protein" }],
            ["P3", { label: "mTOR", layer: "protein" }],
            ["P4", { label: "TNF", layer: "protein" }],
            ["Z1", { label: "Diabetes", layer: "disease" }],
            ["Z2", { label: "Inflammation", layer: "disease" }],
            ["Z3", { label: "Cancer", layer: "disease" }],
        ],
        edges: [
            ["D1", "P1", { kind: "inter" }],
            ["D2", "P2", { kind: "inter" }],
            ["P1", "P3", { kind: "intra" }],
            ["P2", "P4", { kind: "intra" }],
            ["P3", "P4", { kind: "intra" }],
            ["P1", "Z1", { kind: "inter" }],
            ["P4", "Z2", { kind: "inter" }],
            ["P3", "Z3", { kind: "inter" }],
            ["Z1", "Z3", { kind: "intra" }],
        ],
    }),
);

// ---------------------------------------------------------------- connectome

const REGIONS = [
    ["frontal", [-40, 40, 20]],
    ["parietal", [-35, -40, 45]],
    ["temporal", [-50, -10, -15]],
    ["occipital", [-20, -85, 5]],
    ["insula", [-35, 5, 0]],
];
const CONNECTIONS = [
    ["L-frontal", "R-frontal", 0.62, 0.4],
    ["L-parietal", "R-parietal", 0.55, 0.48],
    ["L-temporal", "R-temporal", 0.5, 0.21],
    ["L-occipital", "R-occipital", 0.71, 0.66],
    ["L-frontal", "L-parietal", 0.35, -0.15],
    ["R-frontal", "R-parietal", 0.3, 0.05],
    ["L-insula", "R-insula", -0.25, -0.32],
    ["L-temporal", "L-insula", 0.08, 0.44],
];
const corrEdge = (a, b, group, corr) => [
    a,
    b,
    { group, corr, abs_corr: Math.abs(corr), sign: corr < 0 ? "negative" : "positive" },
];
write(
    "connectome.gexf",
    gexf({
        directed: false,
        nodeAttrs: [
            ["hemisphere", "string"],
            ["lobe", "string"],
        ],
        edgeAttrs: [
            ["group", "string"],
            ["corr", "double"],
            ["abs_corr", "double"],
            ["sign", "string"],
        ],
        nodes: [
            ...REGIONS.map(([lobe, at]) => [`L-${lobe}`, { hemisphere: "left", lobe }, at]),
            ...REGIONS.map(([lobe, [x, y, z]]) => [`R-${lobe}`, { hemisphere: "right", lobe }, [-x, y, z]]),
        ],
        edges: CONNECTIONS.flatMap(([a, b, g1, g2]) => [corrEdge(a, b, "G1", g1), corrEdge(a, b, "G2", g2)]),
    }),
);

// ---------------------------------------------------------------- hosts

write(
    "hosts.gexf",
    gexf({
        directed: true,
        nodeAttrs: [
            ["type", "string"],
            ["out_bytes", "integer"],
        ],
        edgeAttrs: [
            ["sessions", "integer"],
            ["bytes", "integer"],
        ],
        nodes: [
            ["X1", { type: "external", out_bytes: 900 }, [-20, 0, 0]],
            ["X2", { type: "external", out_bytes: 300 }, [-20, 8, 0]],
            ["W1", { type: "workstation", out_bytes: 700 }, [-5, -6, 0]],
            ["W2", { type: "workstation", out_bytes: 500 }, [-5, 0, 0]],
            ["W3", { type: "workstation", out_bytes: 100 }, [-5, 6, 0]],
            ["W4", { type: "workstation", out_bytes: 50 }, [-5, 12, 0]],
            ["S1", { type: "server", out_bytes: 20 }, [10, 6, 5]],
            ["S2", { type: "server", out_bytes: 400 }, [10, 0, 5]],
            ["S3", { type: "server", out_bytes: 10 }, [20, 0, 5]],
        ],
        edges: [
            ["X1", "W1", { sessions: 40, bytes: 8000 }],
            ["X1", "W2", { sessions: 12, bytes: 2400 }],
            ["X2", "W3", { sessions: 5, bytes: 900 }],
            ["W1", "W2", { sessions: 8, bytes: 1500 }],
            ["W1", "S1", { sessions: 20, bytes: 5000 }],
            ["W2", "S2", { sessions: 15, bytes: 4200 }],
            ["S2", "S3", { sessions: 6, bytes: 3000 }],
            ["W3", "S1", { sessions: 3, bytes: 400 }],
            ["W4", "S1", { sessions: 2, bytes: 100 }],
        ],
    }),
);

// ---------------------------------------------------------------- cells

const CLUSTERS = [
    ["erythroid", [0, 0, 0]],
    ["myeloid", [10, 0, 0]],
    ["lymphoid", [0, 10, 0]],
];
write(
    "cells.gexf",
    gexf({
        directed: false,
        nodeAttrs: [
            ["cluster", "string"],
            ["GATA1", "double"],
        ],
        edgeAttrs: [],
        nodes: CLUSTERS.flatMap(([cluster, [cx, cy, cz]], c) =>
            Array.from({ length: 8 }, (_, k) => [
                `c${String(c * 8 + k + 1).padStart(2, "0")}`,
                { cluster, GATA1: cluster === "erythroid" ? round3(5 + 0.1 * k) : 0.2 },
                [cx + (k % 2), cy + (Math.floor(k / 2) % 2), cz + Math.floor(k / 4)],
            ]),
        ),
        edges: [],
    }),
);

// ---------------------------------------------------------------- investigation

write(
    "entities.csv",
    csv(
        ["id", "name", "type", "phone"],
        [
            ["P1", "Ann", "person", "555-0101"],
            ["P2", "Bo", "person", "555-0101"],
            ["P3", "Cy", "person", "555-0202"],
            ["P4", "Di", "person", "555-0202"],
            ["P5", "Ed", "person", "555-0303"],
            ["A1", "A1", "account", ""],
            ["A2", "A2", "account", ""],
            ["A3", "A3", "account", ""],
            ["A4", "A4", "account", ""],
        ],
    ),
);
write(
    "relations.csv",
    csv(
        ["from", "to", "kind", "amount", "date"],
        [
            ["P1", "A1", "owns", "", "2023-12-01"],
            ["P2", "A2", "owns", "", "2023-12-01"],
            ["P3", "A3", "owns", "", "2023-12-01"],
            ["P4", "A4", "owns", "", "2023-12-01"],
            ["A1", "A2", "transfer", 900, "2024-01-05"],
            ["A2", "A3", "transfer", 850, "2024-01-20"],
            ["A3", "A4", "transfer", 800, "2024-02-10"],
            ["A4", "A1", "transfer", 780, "2024-03-01"],
            ["A1", "A3", "transfer", 50, "2024-06-15"],
        ],
    ),
);

// ---------------------------------------------------------------- kg

write(
    "kg.graphml",
    graphml({
        directed: true,
        nodeKeys: ["label", "type"],
        edgeKeys: ["predicate"],
        nodes: [
            ["Aspirin", { label: "Aspirin", type: "drug" }],
            ["Headache", { label: "Headache", type: "condition" }],
            ["Fever", { label: "Fever", type: "condition" }],
            ["COX1", { label: "COX1", type: "protein" }],
            ["COX2", { label: "COX2", type: "protein" }],
            ...Array.from({ length: 30 }, (_, i) => {
                const id = `Drug${String(i + 1).padStart(2, "0")}`;
                return [id, { label: id, type: "drug" }];
            }),
        ],
        edges: [
            ["Aspirin", "Headache", { predicate: "treats" }],
            ["Aspirin", "Fever", { predicate: "treats" }],
            ["Aspirin", "COX1", { predicate: "inhibits" }],
            ["Aspirin", "COX2", { predicate: "inhibits" }],
            ...Array.from({ length: 30 }, (_, i) => [
                "Aspirin",
                `Drug${String(i + 1).padStart(2, "0")}`,
                { predicate: "similar_to" },
            ]),
        ],
    }),
);

// ---------------------------------------------------------------- callgraph

write(
    "callgraph.graphml",
    graphml({
        directed: true,
        nodeKeys: ["label", "kind", "package"],
        // count is a number, so a call's width can follow it
        edgeKeys: ["kind", ["count", "int"]],
        nodes: [
            ["pkg.ui", { label: "pkg.ui", kind: "package", package: "ui" }],
            ["pkg.core", { label: "pkg.core", kind: "package", package: "core" }],
            ["pkg.db", { label: "pkg.db", kind: "package", package: "db" }],
            ["ui.View", { label: "ui.View", kind: "class", package: "ui" }],
            ["ui.Controller", { label: "ui.Controller", kind: "class", package: "ui" }],
            ["core.Service", { label: "core.Service", kind: "class", package: "core" }],
            ["core.Cache", { label: "core.Cache", kind: "class", package: "core" }],
            ["db.Repo", { label: "db.Repo", kind: "class", package: "db" }],
            ["db.Pool", { label: "db.Pool", kind: "class", package: "db" }],
        ],
        edges: [
            ["pkg.ui", "ui.View", { kind: "contains" }],
            ["pkg.ui", "ui.Controller", { kind: "contains" }],
            ["pkg.core", "core.Service", { kind: "contains" }],
            ["pkg.core", "core.Cache", { kind: "contains" }],
            ["pkg.db", "db.Repo", { kind: "contains" }],
            ["pkg.db", "db.Pool", { kind: "contains" }],
            ["ui.View", "ui.Controller", { kind: "calls", count: 120 }],
            ["ui.Controller", "core.Service", { kind: "calls", count: 80 }],
            ["core.Service", "core.Cache", { kind: "calls", count: 200 }],
            ["core.Service", "db.Repo", { kind: "calls", count: 60 }],
            ["db.Repo", "db.Pool", { kind: "calls", count: 60 }],
        ],
    }),
);

// ---------------------------------------------------------------- notes (a note vault)

write(
    "note-vault-nodes.csv",
    csv(
        ["note", "folder", "tag"],
        [
            ["Index", "root", "hub"],
            ["Graphs", "cs", "topic"],
            ["Layouts", "cs", "topic"],
            ["Recipes", "home", "topic"],
            ["Bread", "home", "recipe"],
            ["Soup", "home", "recipe"],
            ["Garden", "home", "topic"],
            ["Tomatoes", "home", "plant"],
        ],
    ),
);
write(
    "note-vault-links.csv",
    csv(
        ["from", "to"],
        [
            ["Index", "Graphs"],
            ["Index", "Recipes"],
            ["Index", "Garden"],
            ["Graphs", "Layouts"],
            ["Recipes", "Bread"],
            ["Recipes", "Soup"],
            ["Garden", "Tomatoes"],
            ["Soup", "Tomatoes"],
        ],
    ),
);

// ---------------------------------------------------------------- causal-dag (GML, ids kept as names)

const DAG_NODES = [
    ["Genotype", "unobserved", 0, "chance"],
    ["Age", "adjusted", 0, "chance"],
    ["SES", "other", 0, "chance"],
    ["Smoking", "exposure", 1, "decision"],
    ["Diet", "other", 1, "chance"],
    ["Tar", "other", 2, "chance"],
    ["Cancer", "outcome", 3, "chance"],
    ["Cost", "other", 4, "utility"],
];
const DAG_EDGES = [
    ["Genotype", "Smoking", false],
    ["Genotype", "Cancer", false],
    ["Age", "Smoking", false],
    ["Age", "Cancer", false],
    ["SES", "Smoking", false],
    ["SES", "Diet", true],
    ["Diet", "Cancer", false],
    ["Smoking", "Tar", true],
    ["Tar", "Cancer", false],
    ["Cancer", "Cost", false],
];
write(
    "causal-dag.gml",
    [
        "graph [",
        "  directed 1",
        ...DAG_NODES.flatMap(([name, role, time, kind], i) => [
            "  node [",
            `    id ${i}`,
            `    graphty_originalId "${name}"`,
            `    name "${name}"`,
            `    role "${role}"`,
            `    time ${time}`,
            `    kind "${kind}"`,
            "  ]",
        ]),
        ...DAG_EDGES.flatMap(([s, t, reversible]) => [
            "  edge [",
            `    source ${DAG_NODES.findIndex((n) => n[0] === s)}`,
            `    target ${DAG_NODES.findIndex((n) => n[0] === t)}`,
            `    reversible "${reversible}"`,
            "  ]",
        ]),
        "]",
    ].join("\n"),
);

// ---------------------------------------------------------------- causal-arcs

write(
    "causal-tiers.csv",
    csv(
        ["node", "tier"],
        [
            ["Age", 0],
            ["SES", 0],
            ["Smoking", 1],
            ["Diet", 1],
            ["Tar", 2],
            ["Cancer", 3],
        ],
    ),
);
write(
    "causal-arcs.csv",
    csv(
        ["from", "to", "strength", "direction"],
        [
            ["Age", "Smoking", 0.95, 0.9],
            ["SES", "Smoking", 0.8, 0.55],
            ["Smoking", "Tar", 0.99, 0.97],
            ["Tar", "Cancer", 0.92, 0.88],
            ["Diet", "Cancer", 0.45, 0.6],
            ["SES", "Diet", 0.7, 0.4],
            ["Age", "Cancer", 0.6, 0.52],
        ],
    ),
);

// ---------------------------------------------------------------- sem

write(
    "sem-nodes.csv",
    csv(
        ["node", "type"],
        [
            ["Stress", "latent"],
            ["Health", "latent"],
            ["s1", "observed"],
            ["s2", "observed"],
            ["s3", "observed"],
            ["h1", "observed"],
            ["h2", "observed"],
        ],
    ),
);
write(
    "sem-paths.csv",
    csv(
        ["from", "to", "op", "estimate", "p", "sig"],
        [
            ["Stress", "s1", "=~", 0.81, "0.000", "yes"],
            ["Stress", "s2", "=~", 0.74, "0.000", "yes"],
            ["Stress", "s3", "=~", 0.66, "0.000", "yes"],
            ["Health", "h1", "=~", 0.88, "0.000", "yes"],
            ["Health", "h2", "=~", 0.71, "0.000", "yes"],
            ["Stress", "Health", "~", -0.42, "0.001", "yes"],
            ["s1", "s2", "~~", 0.12, "0.200", "no"],
        ],
    ),
);

// ---------------------------------------------------------------- lagged

write(
    "lagged-vars.csv",
    csv(
        ["var", "autodep"],
        [
            ["X", 0.6],
            ["Y", 0.3],
            ["Z", 0.8],
        ],
    ),
);
write(
    "lagged-links.csv",
    csv(
        ["from", "to", "lags", "value", "p", "regime"],
        [
            ["X", "Y", '"1,3"', 0.45, 0.001, "r1"],
            ["Y", "Z", "2", 0.3, 0.004, "r1"],
            ["Z", "X", "1", -0.25, 0.008, "r1"],
            ["X", "Z", "4", 0.12, 0.03, "r1"],
            ["X", "Y", "1", 0.2, 0.002, "r2"],
            ["Z", "Y", "2", 0.35, 0.001, "r2"],
            ["Y", "X", "3", 0.15, 0.05, "r2"],
        ],
    ),
);

// ---------------------------------------------------------------- services

write(
    "services-nodes.csv",
    csv(
        ["service", "attribution"],
        [
            ["db", 0.71],
            ["payments", 0.12],
            ["inventory", 0.08],
            ["orders", 0.05],
            ["auth", 0.03],
            ["gateway", 0.01],
        ],
    ),
);
write(
    "services-causes.csv",
    csv(
        ["cause", "effect"],
        [
            ["auth", "gateway"],
            ["orders", "gateway"],
            ["payments", "orders"],
            ["inventory", "orders"],
            ["db", "payments"],
        ],
    ),
);

// ---------------------------------------------------------------- herb

const COMPOUNDS = [
    ["C1", "quercetin", 46.4, 0.28, 4, "Q"],
    ["C2", "kaempferol", 41.9, 0.24, 2, "K"],
    ["C3", "tanshinone IIA", 49.9, 0.4, 2, "T"],
    ["C4", "formononetin", 69.7, 0.21, 2, "F"],
    ["C5", "sitosterol", 36.9, 0.75, 2, "S"],
    ["C6", "lowob", 12, 0.1, 1, "L"],
    ["C7", "orphan", 40, 0.3, 0, "O"],
];
const TARGETS = [
    ["AKT1", "yes"],
    ["TNF", "yes"],
    ["IL6", "yes"],
    ["PTGS2", "no"],
    ["ESR1", "no"],
    ["VEGFA", "yes"],
    ["CASP3", "no"],
];
/**
 * The herb node table.
 * @param disease the disease_gene flag per target (null leaves the column out)
 * @returns the table's text
 */
function herbNodes(disease) {
    const head = ["id", "name", "type", "ob", "dl", "targets", ...(disease ? ["disease_gene"] : []), "short"];
    // [id, name, type, ob, dl, targets], then the disease flag and the short code
    const row = (cells, flag, short) => [...cells, ...(disease ? [flag] : []), short];
    return csv(head, [
        row(["H1", "Huangqi", "herb", "", "", ""], "", ""),
        row(["H2", "Danshen", "herb", "", "", ""], "", ""),
        ...COMPOUNDS.map(([id, name, ob, dl, targets, short]) =>
            row([id, name, "compound", ob, dl, targets], "", short),
        ),
        ...TARGETS.map(([id, flag]) => row([id, id, "target", "", "", ""], disease?.[id] ?? flag, "")),
        row(["P1", "PI3K-Akt", "pathway", "", "", ""], "", ""),
        row(["P2", "TNF signaling", "pathway", "", "", ""], "", ""),
    ]);
}
write("herb-nodes.csv", herbNodes({}));
write("herb-nodes-v2.csv", herbNodes({ CASP3: "yes" }));
write("herb-base-nodes.csv", herbNodes(null));
write(
    "herb-edges.csv",
    csv(
        ["source", "target", "relation", "score"],
        [
            ...["C1", "C2", "C4", "C6"].map((c) => ["H1", c, "herb-compound", ""]),
            ...["C3", "C5", "C1", "C7"].map((c) => ["H2", c, "herb-compound", ""]),
            ...[
                ["C1", "AKT1"],
                ["C1", "TNF"],
                ["C1", "IL6"],
                ["C1", "PTGS2"],
                ["C2", "AKT1"],
                ["C2", "PTGS2"],
                ["C3", "TNF"],
                ["C3", "VEGFA"],
                ["C4", "ESR1"],
                ["C4", "AKT1"],
                ["C5", "CASP3"],
                ["C5", "IL6"],
                ["C6", "CASP3"],
            ].map(([c, t]) => [c, t, "compound-target", ""]),
            ["AKT1", "TNF", "ppi", 0.95],
            ["AKT1", "IL6", "ppi", 0.92],
            ["TNF", "IL6", "ppi", 0.99],
            ["AKT1", "VEGFA", "ppi", 0.88],
            ["IL6", "VEGFA", "ppi", 0.75],
            ["PTGS2", "TNF", "ppi", 0.62],
            ["ESR1", "AKT1", "ppi", 0.45],
            ["CASP3", "AKT1", "ppi", 0.71],
            ...[
                ["AKT1", "P1"],
                ["VEGFA", "P1"],
                ["IL6", "P1"],
                ["TNF", "P2"],
                ["IL6", "P2"],
                ["CASP3", "P2"],
            ].map(([t, p]) => [t, p, "target-pathway", ""]),
        ],
    ),
);

// ---------------------------------------------------------------- herb-measured

write(
    "lcms-detected.csv",
    csv(
        ["compound", "detected"],
        COMPOUNDS.map(([id]) => [id, ["C1", "C2", "C4"].includes(id) ? "yes" : "no"]),
    ),
);
const FOLD = { AKT1: 1.8, TNF: 2.4, IL6: 2.1, PTGS2: 0.4, ESR1: -0.6, VEGFA: 1.2, CASP3: -1.1 };
write(
    "fold-change.csv",
    csv(
        ["gene", "fold_change"],
        Object.entries(FOLD).map(([g, v]) => [g, v]),
    ),
);
write(
    "fold-change-v2.csv",
    csv(
        ["gene", "fold_change"],
        Object.entries({ ...FOLD, ESR1: -1.4 }).map(([g, v]) => [g, v]),
    ),
);

console.log(`wrote the text, coding, 3D, causal and herbal network files in ${here}`);
