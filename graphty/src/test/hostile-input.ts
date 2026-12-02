/**
 * Every kind of data a reader may hand the app by mistake (owner, 2026-11-23: "robust input
 * handling for any kind of unexpected input (truncated files, wrong type of data, etc.)").
 */
export const HOSTILE = [
    ["a truncated CSV", "source,target,weight\nann,bob,1\nbob,c"],
    ["truncated JSON", '{"nodes":[{"id":"a"},{"id":"b"}],"edges":[{"source":"a","tar'],
    ["an HTML error page", "<!doctype html><html><body><h1>404 Not Found</h1></body></html>"],
    ["a JSON number", "42"],
    ["binary noise", "\u0000\u0001\u0002PK\u0003\u0004\uFFFD\uFFFD"],
    ["a CSV with no ids", ",,,\n,,,\n"],
    ["a CSV with duplicate ids", "id,name\na,Ann\na,Ann again\nb,Bo\n"],
    ["an edge list naming missing nodes", "source,target\n,b\na,\n"],
    ["only a header", "source,target,weight\n"],
] as const;
