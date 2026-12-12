/**
 * A stand-in SPARQL endpoint for the workflow tests that load from a triple store: Playwright's
 * page.route() answers the endpoint's POSTed queries with N-Triples from a file of triples held in
 * memory, so no store runs. Used only in a test's prepare, never in a walk.
 *
 * It answers the queries graphty-element's sparql source sends (graph-io/src/sources/sparql):
 *  - a user CONSTRUCT, paged with a trailing `LIMIT n [OFFSET m]`: answered by the test's own
 *    `queries` entry for that query text (a filter over the triples), else every triple;
 *  - an expansion (`CONSTRUCT { ?s ?p ?o } WHERE { { VALUES ?s { <iri> ... } ?s ?p ?o . ... } UNION
 *    { VALUES ?o { ... } ... } }`): the triples from or to the seeds, along the predicates its
 *    STRSTARTS filters name (literals always come along on the outgoing side), paged likewise.
 * Answers are sorted by subject, predicate and object, as the source's ORDER BY asks.
 */

/**
 * Read an N-Triples file into triples.
 * @param text the file
 * @returns the triples: each its subject, predicate, object and line
 */
export function readTriples(text) {
    return text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.startsWith("#"))
        .map((line) => {
            const m = /^(<[^>]*>)\s+(<[^>]*>)\s+(.*?)\s*\.$/.exec(line);
            if (m === null) throw new Error(`not an N-Triples line: ${line}`);
            return { s: m[1], p: m[2], o: m[3], line };
        });
}

const order = (a, b) => {
    const x = a.s + a.p + a.o;
    const y = b.s + b.p + b.o;
    if (x === y) return 0;
    return x < y ? -1 : 1;
};

/**
 * Start answering a SPARQL endpoint.
 * @param page the Playwright page
 * @param options the store
 * @param options.endpoint the endpoint's address
 * @param options.triples the store's triples (readTriples)
 * @param options.queries { "<the user query, as typed>": (triple) => boolean }
 * @returns an object whose queries are the queries answered so far
 */
export async function serveSparql(page, { endpoint, triples, queries = {} }) {
    const asked = [];
    await page.route(endpoint, async (route) => {
        const query = new URLSearchParams(route.request().postData() ?? "").get("query") ?? "";
        asked.push(query);
        const paged = /\nLIMIT (\d+)(?: OFFSET (\d+))?\s*$/.exec(query);
        const body = paged === null ? query : query.slice(0, paged.index);
        let picked;
        const values = (v) =>
            [...(new RegExp(String.raw`VALUES \?${v} \{([^}]*)\}`).exec(body)?.[1] ?? "").matchAll(/<[^>]*>/g)].map(
                (m) => m[0],
            );
        if (/VALUES \?[so] \{/.test(body)) {
            const out = values("s");
            const into = values("o");
            const along = [...body.matchAll(/STRSTARTS\(STR\(\?p\), "([^"]*)"\)/g)].map((m) => m[1]);
            const follows = (t) => along.length === 0 || along.some((prefix) => t.p.slice(1, -1).startsWith(prefix));
            picked = triples.filter(
                (t) => (out.includes(t.s) && (t.o.startsWith('"') || follows(t))) || (into.includes(t.o) && follows(t)),
            );
        } else {
            const filter = queries[body.replace(/\nORDER BY [^\n]*$/, "").trim()];
            picked = filter === undefined ? triples : triples.filter((t) => filter(t));
        }
        picked = [...new Set(picked)].sort(order);
        if (paged !== null) picked = picked.slice(Number(paged[2] ?? 0), Number(paged[2] ?? 0) + Number(paged[1]));
        await route.fulfill({
            status: 200,
            contentType: "application/n-triples",
            body: picked.map((t) => t.line).join("\n") + "\n",
        });
    });
    return { queries: asked };
}
