/**
 * Open a graph file: a file in a self-describing graph format opens from the start page's "Open a
 * file" as a new project, with the file's node and edge counts, an attribute the file names readable
 * on the records, and no data issue the file does not hold (design/user-research/app-coverage/
 * acceptance/common-functionality.md, "Open a graph file").
 *
 * The crew files in fixtures/ hold one five-person crew (Ana, Ben, Cara, Dev, Eli; six shared
 * shifts; a team per person) in each format.
 */
import assert from "node:assert/strict";

import { openFile } from "../steps.mjs";

/**
 * Runs in the page: every node's value of one attribute, sorted.
 * @param s the session
 * @param column the attribute
 * @returns the values
 */
function valuesOf(s, column) {
    return s.data
        .nodes()
        .map((n) => n[column])
        .sort((a, b) => String(a).localeCompare(String(b)));
}

/**
 * One file: "Open a file" and the file chosen, then its counts, one of its attributes and its
 * issues.
 * @param name the case's name
 * @param file the file in fixtures/ or the design studio's files
 * @param counts the file's nodes and edges
 * @param column a node attribute the file names
 * @param values that attribute's values on the nodes, sorted
 * @returns the case
 */
const graphFile = (name, file, counts, column, values) => ({
    name,
    async walk(u) {
        await u.step(`Open a file, then ${file}`, () => openFile(u, file));
    },
    checks: {
        [`the graph holds the file's ${counts.nodes} nodes and ${counts.edges} edges`]: async (g) =>
            assert.deepEqual(
                await g.session((s) => ({ nodes: s.data.nodes().length, edges: s.data.edges().length })),
                counts,
            ),
        [`the file's ${column} attribute is on the nodes`]: async (g) =>
            assert.deepEqual(await g.session(valuesOf, column), values),
        "the file raised no data issue": async (g) =>
            assert.deepEqual(await g.session((s) => s.data.issues().map((i) => i.code)), []),
    },
});

/**
 * A case whose file stores where each node is drawn, with the check that the graph opens there.
 * @param kase the file's case
 * @returns the case with that check
 */
const withPositions = (kase) => ({
    ...kase,
    checks: {
        ...kase.checks,
        "the graph opens on the file's positions: Ana at (0, 100), Ben at (95, 31)": async (g) =>
            assert.deepEqual(
                await g.session((s) => {
                    const at = (id) => {
                        const p = s.positions.get(id);
                        return [p.x, p.y];
                    };
                    return { ana: at("ana"), ben: at("ben") };
                }),
                { ana: [0, 100], ben: [95, 31] },
            ),
    },
});

// The 15 families of florentine.gml, by name.
const FAMILIES = [
    "Acciaiuoli",
    "Albizzi",
    "Barbadori",
    "Bischeri",
    "Castellani",
    "Ginori",
    "Guadagni",
    "Lamberteschi",
    "Medici",
    "Pazzi",
    "Peruzzi",
    "Ridolfi",
    "Salviati",
    "Strozzi",
    "Tornabuoni",
];
const CREW = { nodes: 5, edges: 6 };
const TEAMS = ["blue", "blue", "green", "red", "red"];
const NAMES = ["Ana", "Ben", "Cara", "Dev", "Eli"];

export default {
    id: "open-a-graph-file",
    name: "Open a graph file",
    cases: [
        graphFile("GraphML", "volunteers.graphml", { nodes: 24, edges: 63 }, "role", [
            ...Array.from({ length: 3 }, () => "board"),
            ...Array.from({ length: 5 }, () => "staff"),
            ...Array.from({ length: 16 }, () => "volunteer"),
        ]),
        graphFile("GML", "florentine.gml", { nodes: 15, edges: 20 }, "name", FAMILIES),
        withPositions(graphFile("GEXF with positions", "crew.gexf", CREW, "team", TEAMS)),
        graphFile("Pajek", "crew.net", CREW, "label", NAMES),
        graphFile("XGMML", "crew.xgmml", CREW, "team", TEAMS),
        graphFile("CX2", "crew.cx2", CREW, "team", TEAMS),
        graphFile("SIF", "crew.sif", CREW, "id", NAMES),
        graphFile("DOT", "crew.dot", CREW, "team", TEAMS),
        graphFile("JSON graph (node-link)", "crew.json", CREW, "team", TEAMS),
        graphFile("OBO", "vehicles.obo", { nodes: 4, edges: 3 }, "name", ["car", "road vehicle", "vehicle", "wheel"]),
    ],
};
