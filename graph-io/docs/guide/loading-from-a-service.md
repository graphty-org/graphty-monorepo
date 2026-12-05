# Loading from a service

::: warning Experimental
Network sources are experimental: names and shapes on this page may still change.
:::

`loadFromSource(source, params, options)` loads a graph from a network service instead of a file:
a repository of networks, a graph database, a REST API. It returns the same
`{ snapshot, format, report }` as the other load functions, with `format` set to `"source:<id>"`
(or the file format a source downloaded) and `report.source` saying what the load did:

| `report.source` | What it holds                                                    |
| --------------- | ---------------------------------------------------------------- |
| `id`, `version` | the source and its version                                       |
| `endpoint`      | the service's address, origin and path only                      |
| `requests`      | requests sent                                                    |
| `bytes`         | response bytes read                                              |
| `next`          | where to continue a capped load (pass it as `cursor`), else null |
| `total`         | `{ nodes, edges }` the service holds for the load, when it said  |

The built-in sources are `ndex` (NDEx, the repository of biological networks), `cypher` with its
`neo4j` and `neptune` presets, `rest` with its `openalex` preset, `sparql`, `gremlin`, and `url`;
`memgraphSource` (a Memgraph on your own computer) is imported and passed as the source: see
[NDEx](./sources/ndex.md), [Cypher](./sources/cypher.md), [REST](./sources/rest.md),
[SPARQL](./sources/sparql.md) and [Gremlin](./sources/gremlin.md). `url` reads one graph file at a web address, in any format
graph-io reads:

```ts
const { snapshot } = await loadFromSource("url", { url: "https://example.com/buildings.csv" });
```

Its `format` param names the format when the address does not show it (`"graphml"`); `delimiter`,
`header` (`"yes"`/`"no"`), `table`, `sourceColumn`, `targetColumn` and `idColumn` go to the CSV
importer when the file is CSV; `directed` (`"yes"`/`"no"`) says whether edges are directed when
the file does not. A `credential` goes only to the address's origin. All of
them are experimental. Graph files kept on a file host load through a source too: see
[GitHub](./sources/github.md), [Amazon S3](./sources/s3.md), [Zenodo](./sources/zenodo.md) and [Figshare](./sources/figshare.md), each of which lists the host's files and loads one by its format. `listSources()` lists them with their descriptors and examples. To read from your own service, see
[Writing a source](./writing-a-source.md).

## Options

| Option          | What it does                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------------- |
| `endpoint`      | the service's address; required unless the source has a default                                      |
| `credential`    | from `credentials.bearer`, `basic`, `apiKey`, `awsSigV4` or `custom`; sent only to the endpoint      |
| `limits`        | `maxNodes`, `maxEdges`, `maxBytes`, `maxRequests`, `timeoutMs` and `onLimit` (`"stop"` or `"error"`) |
| `cursor`        | the `report.source.next` of a capped load, to continue it                                            |
| `retry`         | `{ retries, baseDelayMs, maxDelayMs }` (3, 500, 30000), or `false`                                   |
| `idPrefix`      | prepended to every node id, to keep the ids of two loads apart                                       |
| `allowInsecure` | send a credential over plain `http:` to a host other than this machine                               |
| `signal`        | cancels the load; it rejects with the signal's reason                                                |
| `onProgress`    | `(done, total?, unit)`: bytes for a downloaded file, items otherwise                                 |
| `fetch`         | a `fetch` to use instead of the global one, such as `replayFetch(recordings)` in tests               |
| `userAgent`     | sent as `User-Agent` in Node (not browsers); default `graphty-graph-io (+https://graphty.app)`       |

Every cap is off unless you set it. Under `onLimit: "stop"` (the default) a load keeps what came
first, warns `W_SOURCE_LIMIT` and gives `report.source.next`; under `"error"` it fails with
`E_SOURCE_LIMIT`.

Requests that are safe to repeat are retried on 429, 502, 503, 504 and network failures, with a
random backoff that honors a readable `Retry-After`. A load that succeeded after retries warns
`W_SOURCE_RETRIED`.

## In a browser

A browser hides why it refused a request: a CORS refusal, a page on `https:` asking for `http:`,
a refused connection and a hidden 429 all look the same. graph-io checks what it can before
sending and, after a refusal, sends one bodyless request to the origin's root to tell them apart.
The error is `E_SOURCE_BLOCKED` with `params.cause`: `"cors"` (the service does not allow this page),
`"unreachable"`, `"local-network"` (a public page asking for a local address, which Chrome and
Firefox ask the reader about, while the browser does not say the reader allowed it) or `"unknown"`. An `https:` page cannot reach an `http:` service at all
(`E_SOURCE_RUNTIME`, `reason: "insecure-endpoint"`); the service needs TLS.

[Writing a source](./writing-a-source.md#errors) lists every error code.
