/**
 * Prepared-state helpers several workflow tests share (README.md, "Prepared state"), beside the
 * loading, filtering and run helpers in prepare-data.mjs and prepare-analysis.mjs: the edge weight's
 * meaning and a time field. Each sets up its shared step the way
 * common.json's prepared equivalent says, through graphty-element's public API (p.session), never
 * through the UI. Walks never call these.
 */

/**
 * set-edge-weight-meaning: what a bigger weight means, as the Fields control sets it (Farther is
 * "distance", Closer is "strength").
 * @param p the prepared-state helpers
 * @param meaning "distance", "strength" or "capacity"
 * @returns when the setting is written
 */
export function weightMeaning(p, meaning) {
    return p.session(async (s, m) => {
        await s.config.set({ data: { knownFields: { edgeWeightMeaning: m } } });
    }, meaning);
}

/**
 * declare-a-field-role, Time: node columns read as dates, as the Fields Time role sets them
 * (graphty/src/workspace/time/timeActions.ts).
 * @param p the prepared-state helpers
 * @param start the start column
 * @param [end] the end column
 * @returns when the field is set
 */
export function timeField(p, start, end) {
    return p.session(
        async (s, o) => {
            await s.time.setField(
                { nodes: { start: `data.${o.start}`, ...(o.end ? { end: `data.${o.end}` } : {}) } },
                { asDates: true },
            );
        },
        { start, end },
    );
}

/**
 * For checks: the nodes of the latest shortest path, in order along the route.
 * @param g the readers
 * @returns the node ids, first to last
 */
export function routeOf(g) {
    return g.session((s) => {
        const run = s.runs.list().findLast((r) => r.algorithm === "shortest-path");
        const result = s.results.get(run.id);
        return s.data
            .nodes({ scope: "graph" })
            .filter((n) => result.node(n.id)?.onPath === true)
            .sort((a, b) => result.node(a.id).order - result.node(b.id).order)
            .map((n) => n.id);
    });
}

/**
 * For checks: the notes whose targets name one node.
 * @param g the readers
 * @param id the node's id
 * @returns each such note's text
 */
export async function notesOn(g, id) {
    const notes = await g.session((s) =>
        s.notes.list().map((n) => ({ text: n.text, targets: JSON.stringify(n.targets) })),
    );
    return notes.filter((n) => n.targets.includes(`"${id}"`)).map((n) => n.text);
}
