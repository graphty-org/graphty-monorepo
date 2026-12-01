/**
 * @file `session.graphs`: several graphs in one session, one shown at a time. The graph shown is the
 * session itself; every other graph is held as the project file `project.save` wrote for it, and a
 * switch saves the one shown and opens the other, so each graph keeps its data, results, styles,
 * sets, views and notes. A version 2 project file holds every graph (spec 2.2 rule 4).
 */

import type { ScopeInput } from "../../catalog/types";
import { GraphtyError } from "../../errors";
import type { FileGraphs } from "../document2/framing";
import type { JsonObject } from "../document2/types";
import { onProjectBoundary } from "../project/boundary";
import type { ProjectApi } from "../projectFile";
import type { ScopeApi } from "../scope/ScopeApi";
import { mintUlid } from "../sources/steps/project";
import type { SessionDataApi, SessionHistory } from "../types";

/** One graph of a session. Frozen. */
export interface SessionGraph {
    /** The graph's id, unique in the session: `graph-1` for the one a session starts with. */
    readonly id: string;
    /** The name the consumer gave it, or null. */
    readonly name: string | null;
    /** Whether it is the graph the session shows now. */
    readonly current: boolean;
}

/** What `graphs.create` makes the new graph from. */
export interface SessionGraphCreateOptions {
    /**
     * The nodes to copy, with the edges between them: a selection (`"selection"`), a kept set
     * (`{ set: id }`), a rule (`{ where }`) or any other scope. Default `"graph"`, a copy of the whole graph.
     */
    readonly from?: ScopeInput;
    /** The new graph's name. Default null. */
    readonly name?: string | null;
}

/**
 * Several graphs in one session. The session starts with one graph; `create` copies the graph shown,
 * or part of it, into a new graph and shows it, and `switch` shows another. Every graph keeps its own
 * attributes, results, styles, sets, views and notes. The graph shown is the session: every other
 * member of the session reads and writes it.
 *
 * A switch starts the shown graph's undo history afresh. A version 2 project file
 * (`project.save({ format: 2 })`) holds every graph, the one shown first, and opening it shows
 * that one and holds the rest; a version 1 file holds only the graph shown.
 * @example
 * ```typescript
 * const session = createGraphSession();
 * await session.data.addNodes([{ id: "a" }, { id: "b" }, { id: "c" }]);
 * await session.data.addEdges([{ src: "a", dst: "b" }, { src: "b", dst: "c" }]);
 * await session.selection.apply({ ids: ["a", "b"] });
 *
 * // Copy the selected nodes, and the edges between them, into a new graph and show it.
 * const copy = await session.graphs.create({ from: "selection", name: "Picked" });
 * session.data.nodes().length; // 2
 *
 * // Back to the whole graph, and to the copy again.
 * await session.graphs.switch("graph-1");
 * await session.graphs.switch(copy.id);
 * session.graphs.list(); // [{ id: "graph-1", ... }, { id: "graph-2", name: "Picked", current: true }]
 * ```
 */
export interface SessionGraphs {
    /** The id of the graph shown now. */
    readonly currentId: string;
    /**
     * Every graph, in the order they were made.
     * @returns The graphs.
     */
    list(): readonly SessionGraph[];
    /**
     * Copy the graph shown, or the nodes `from` covers and the edges between them, into a new graph
     * with its attributes, results, styles and sets, and show it. Its undo history starts at the copy.
     * @param options - What to copy, and the new graph's name.
     * @returns The new graph.
     */
    create(options?: SessionGraphCreateOptions): Promise<SessionGraph>;
    /**
     * Show another graph. The graph shown until now is kept as it is, and comes back as it was.
     * Switching to the graph shown does nothing.
     * @param id - The graph's id.
     * @throws A `GraphtyError` (as a rejection) with `E_BAD_COMMAND` for an id no graph has;
     *     nothing changes then.
     */
    switch(id: string): Promise<void>;
}

/** The session members `session.graphs` works through. */
export interface GraphsHost {
    readonly project: Pick<ProjectApi, "save" | "open">;
    readonly scope: Pick<ScopeApi, "resolve">;
    readonly data: Pick<SessionDataApi, "nodes" | "removeNodes">;
    readonly history: Pick<SessionHistory, "clear">;
}

/**
 * A graph as the session holds it: for one not shown, the version 2 file saved for it, or, until it
 * is first shown, its `graphs` entry as a file opened it; both null for the one shown.
 */
interface HeldGraph {
    readonly name: string | null;
    text: string | null;
    /** Its `graphs` entry as read: unknown members are written back. */
    entry?: JsonObject;
    /** Its entry as read and the file it opens as, until it is first shown. */
    read?: { readonly entry: JsonObject; readonly file: JsonObject };
}

/** What a version 2 save and open ask of `session.graphs`. */
export interface GraphsFile {
    /**
     * The file's `graphs` list: the graph shown first, with no sections (its sections are the
     * file's top level), then every other graph with its own sections.
     * @returns The list, or undefined for a session of one graph and for the session's own saves.
     */
    entries(): JsonObject[] | undefined;
    /**
     * A version 2 project opened: hold the file's later graphs.
     * @param graphs - The file's graphs, if it holds several that read.
     * @param file - A later graph as a file of one graph.
     * @returns Whether the session took the file's `graphs`.
     */
    opened(graphs: FileGraphs | undefined, file: (graph: FileGraphs["later"][number]) => JsonObject): boolean;
}

const files = new WeakMap<object, GraphsFile>();

/**
 * What a session's version 2 save and open ask of its graphs.
 * @param session - The session.
 * @returns Its graphs' file hooks, if it has graphs.
 */
export const graphsFileOf = (session: object): GraphsFile | undefined => files.get(session);

/**
 * Build a session's `graphs`.
 * @param host - The session.
 * @returns The graphs, starting with the one the session holds.
 */
export function graphsOf(host: GraphsHost): SessionGraphs {
    let graphs = new Map<string, HeldGraph>([["graph-1", { name: null, text: null }]]);
    let current = "graph-1";
    let made = 1;
    // The file id of each graph a save wrote, so a re-save keeps it.
    const fileIds = new Map<string, string>();
    // While a switch or create saves and opens a graph, the file is that graph alone.
    let own = false;
    // One switch or create at a time, so a graph is never saved over another half-opened.
    let queue: Promise<unknown> = Promise.resolve();
    const serial = <T>(work: () => Promise<T>): Promise<T> => {
        const next = queue.then(work);
        queue = next.catch(() => undefined);
        return next;
    };
    const describe = (id: string): SessionGraph =>
        Object.freeze({ id, name: graphs.get(id)?.name ?? null, current: id === current });

    /**
     * Put the graph shown away as its file, and show `text` as `id`.
     * @param id - The graph to show.
     * @param text - Its file.
     */
    const show = async (id: string, text: string): Promise<void> => {
        const shown = await saveShown();
        await alone(() => host.project.open(text, { discard: true, ownWork: true }));
        const held = graphs.get(current);
        if (held !== undefined) {
            held.text = shown;
        }

        current = id;
    };
    const alone = async <T>(work: () => Promise<T>): Promise<T> => {
        own = true;
        try {
            return await work();
        } finally {
            own = false;
        }
    };
    const saveShown = async (): Promise<string> =>
        (await alone(() => host.project.save({ format: 2, results: true, markSaved: false }))).text;
    const fileIdOf = (id: string): string => {
        const known = fileIds.get(id) ?? `graph_${mintUlid()}`;
        fileIds.set(id, known);
        return known;
    };
    const entryOf = (id: string, held: HeldGraph, sections?: JsonObject): JsonObject => ({
        ...held.entry,
        id: fileIdOf(id),
        name: held.name ?? "",
        ...(sections === undefined ? {} : { sections }),
    });

    // A project file opened over the session replaces every graph; `opened` then holds the file's.
    onProjectBoundary(host, (reason) => {
        if (reason === "open" && !own) {
            graphs = new Map([["graph-1", { name: null, text: null }]]);
            fileIds.clear();
            current = "graph-1";
            made = 1;
        }
    });
    files.set(host, {
        entries() {
            if (own || graphs.size < 2) {
                return undefined;
            }

            const later = [...graphs].flatMap(([id, held]): JsonObject[] => {
                if (id === current) {
                    return [];
                }

                if (held.read !== undefined) {
                    return [held.read.entry];
                }

                const { sections } = JSON.parse(held.text ?? "{}") as { sections?: JsonObject };
                return [entryOf(id, held, sections ?? {})];
            });
            return [entryOf(current, graphs.get(current) ?? { name: null, text: null }), ...later];
        },
        opened(read, file) {
            if (own || read === undefined) {
                return false;
            }

            graphs = new Map([["graph-1", { name: read.first.name || null, text: null, entry: read.first.entry }]]);
            fileIds.set("graph-1", read.first.id);
            for (const graph of read.later) {
                const id = `graph-${String(++made)}`;
                fileIds.set(id, graph.id);
                const { sections: _sections, ...entry } = graph.entry;
                graphs.set(id, {
                    name: graph.name || null,
                    text: null,
                    entry,
                    read: { entry: graph.entry, file: file(graph) },
                });
            }

            return true;
        },
    });

    return Object.freeze({
        get currentId() {
            return current;
        },
        list: () => [...graphs.keys()].map((id) => describe(id)),
        create: (options: SessionGraphCreateOptions = {}) =>
            serial(async () => {
                const keep =
                    options.from === undefined || options.from === "graph"
                        ? null
                        : (await host.scope.resolve(options.from)).nodes;
                const id = `graph-${String(++made)}`;
                graphs.set(id, { name: options.name ?? null, text: null });
                // The copy starts as the whole graph shown, then loses what the scope leaves out.
                await show(id, await saveShown());
                if (keep !== null) {
                    const drop = host.data
                        .nodes({ scope: "graph" })
                        .filter((node) => !keep.has(node.id))
                        .map((node) => node.id);
                    await host.data.removeNodes(drop);
                    host.history.clear({ pending: "keep" });
                }

                return describe(id);
            }),
        switch: (id: string) =>
            serial(async () => {
                const target = graphs.get(id);
                if (target === undefined) {
                    throw new GraphtyError({
                        code: "E_BAD_COMMAND",
                        message: `No graph has the id "${id}".`,
                        source: "data",
                        details: { id, available: [...graphs.keys()] },
                    });
                }

                const text = target.text ?? (target.read === undefined ? null : JSON.stringify(target.read.file));
                if (id === current || text === null) {
                    return;
                }

                await show(id, text);
                target.text = null;
                target.read = undefined;
            }),
    });
}
