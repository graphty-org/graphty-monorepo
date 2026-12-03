/**
 * An export resolves each node's and edge's drawn color, size, shape and width only for a writer that writes them
 * (issue #10804): CSV, and most other writers, never write those columns, and resolving them was half of a CSV
 * export at 100k nodes. The loss notes such a writer gave for them are still given.
 */
import { GraphBuilder, type GraphSnapshot } from "@graphty/graph-format";
import {
    csvExporter,
    cx2Exporter,
    cxExporter,
    cysExporter,
    dotExporter,
    gexfExporter,
    gmlExporter,
    graphmlExporter,
    jsonExporter,
    neo4jExporter,
    pajekExporter,
    xgmmlExporter,
} from "@graphty/graph-io";
import { assert, describe, it } from "vitest";

import { createGraphSession } from "../../session";
import { exportSession } from "../../src/data/export";

/** Each built-in format the element writes, with the exporter graph-io writes it with. */
const WRITERS = [
    ["json", {}, jsonExporter],
    ["csv", {}, csvExporter],
    ["csv", { table: "nodes" }, csvExporter],
    ["csv", { variant: "neo4j" }, neo4jExporter],
    ["graphml", {}, graphmlExporter],
    ["gexf", {}, gexfExporter],
    ["gml", {}, gmlExporter],
    ["dot", {}, dotExporter],
    ["pajek", {}, pajekExporter],
    ["xgmml", {}, xgmmlExporter],
    ["cx2", {}, cx2Exporter],
    ["cx", {}, cxExporter],
    ["cys", {}, cysExporter],
] as const;

type Exporter = (typeof WRITERS)[number][2];

/** The drawn-look columns of nodes and of edges. */
const NODE_LOOKS = ["style.color", "style.size", "style.shape"];
const EDGE_LOOKS = ["style.color", "style.thickness"];

/**
 * Two nodes and an edge, with or without the drawn-look columns.
 * @param looks - Whether to add them.
 * @returns The snapshot.
 */
function probe(looks: boolean): GraphSnapshot {
    const builder = new GraphBuilder({ directed: true });
    builder.addNodeRecord("1", {});
    builder.addNodeRecord("2", {});
    builder.addEdgeRecord("1", "2", {});
    if (looks) {
        const color = builder.declareNodeColumn({
            name: "style.color",
            dtype: "f32",
            components: 4,
            role: "color",
            nullable: true,
        });
        const size = builder.declareNodeColumn({ name: "style.size", dtype: "f64", role: "size", nullable: true });
        const shape = builder.declareNodeColumn({
            name: "style.shape",
            dtype: "string",
            role: "shape",
            nullable: true,
        });
        const edgeColor = builder.declareEdgeColumn({
            name: "style.color",
            dtype: "f32",
            components: 4,
            role: "color",
            nullable: true,
        });
        const width = builder.declareEdgeColumn({
            name: "style.thickness",
            dtype: "f64",
            role: "thickness",
            nullable: true,
        });
        for (const row of [0, 1]) {
            builder.setNodeValue(color, row, [1, 0, 0, 1]);
            builder.setNodeValue(size, row, 7);
            builder.setNodeValue(shape, row, "box");
        }
        builder.setEdgeValue(edgeColor, 0, [0, 0, 1, 1]);
        builder.setEdgeValue(width, 0, 3);
    }
    return builder.freeze();
}

/**
 * Whether a writer leaves the drawn-look columns out of its file: the file is the same with them and without them.
 * @param exporter - The writer.
 * @returns True when it drops them.
 */
async function dropsLooks(exporter: Exporter): Promise<boolean> {
    // CX and CX2 ids are integers: every writer is asked to rewrite ids it cannot hold. Bytes, for the zipped ones.
    const file = async (looks: boolean): Promise<string> => {
        const parts: number[] = [];
        for await (const chunk of exporter.export(probe(looks), { sanitizeIds: "mangle" })) {
            parts.push(...chunk);
        }
        return parts.join(",");
    };
    return (await file(true)) === (await file(false));
}

/**
 * A session of three nodes and two edges, and a view that counts every look it resolves.
 * @returns The session, the view and the count.
 */
async function drawnGraph(): Promise<{
    session: ReturnType<typeof createGraphSession>;
    view: Parameters<typeof exportSession>[3];
    resolved: () => number;
}> {
    const session = createGraphSession();
    await session.data.import({
        type: "json",
        config: {
            data: JSON.stringify({
                nodes: [{ id: "1" }, { id: "2" }, { id: "3" }],
                edges: [
                    { source: "1", target: "2" },
                    { source: "2", target: "3" },
                ],
            }),
        },
    });
    let resolved = 0;
    const view = {
        nodeStyle: () => {
            resolved++;
            return { color: { r: 1, g: 0, b: 0, a: 1 }, size: 7, shape: "box" };
        },
        edgeStyle: () => {
            resolved++;
            return { color: { r: 0, g: 0, b: 1, a: 1 }, width: 3 };
        },
    };
    return { session, view, resolved: () => resolved };
}

describe("drawn looks in an export", () => {
    it("resolves no drawn look for a writer that drops them, and every one for a writer that writes them", async () => {
        const { session, view, resolved } = await drawnGraph();
        for (const [format, options, exporter] of WRITERS) {
            const before = resolved();
            let bytes = 0;
            for await (const chunk of exportSession(session, format, options, view).bytes) {
                bytes += chunk.length;
            }
            assert.isAbove(bytes, 0, `${format} wrote a file`);
            const label = `${format} ${JSON.stringify(options)}`;
            assert.strictEqual(resolved() - before, (await dropsLooks(exporter)) ? 0 : 5, label);
        }
        session.dispose();
    });

    it("still reports each drawn-look column a writer drops, as graph-io reports it, counting every node and edge", async () => {
        const { session, view } = await drawnGraph();
        for (const [format, options, exporter] of WRITERS) {
            if (!(await dropsLooks(exporter)) || "table" in options) {
                continue;
            }
            const fromGraphIo = exporter
                .check(probe(true), { sanitizeIds: "mangle" })
                .filter((note) => note.code === "W_VIZ_DROPPED")
                .map((note) => note.column);
            assert.deepEqual(fromGraphIo, [...NODE_LOOKS, ...EDGE_LOOKS], format);
            const losses = exportSession(session, format, options, view).losses.filter(
                (loss) => loss.code === "W_VIZ_DROPPED",
            );
            assert.deepEqual(
                losses.map((loss) => ({ columns: loss.params.columns, count: loss.params.count })),
                [
                    ...NODE_LOOKS.map((name) => ({ columns: [name], count: 3 })),
                    ...EDGE_LOOKS.map((name) => ({ columns: [name], count: 2 })),
                ],
                format,
            );
        }
        session.dispose();
    });
});
