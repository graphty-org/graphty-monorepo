# Repeating a Run

Every finished algorithm run carries a record of how it was made: which algorithm, the versions
that computed it, the options, the seed, the scope and the data it read. That is what a methods
paragraph cites, and `record.repeat` is what computes the same result again.

```ts
import "@graphty/graphty-element";

const { session } = document.querySelector("graphty-element")!;

await session.runs.start("leiden", {}, { as: "communities" });
const { record } = session.runs.get("communities")!;

console.log(record.algorithm, record.engine.packages, record.params);
console.log(record.repeat.options.seed, record.scope.spec, record.scope.dataDigest);

const { algorithm, params, options } = record.repeat;
const again = await session.runs.start(algorithm, params, { ...options, as: "communities_again" });
```

`again` holds the same groups as the first run, over the same data.

## The seed

A randomized method given no seed draws one for every run; the record keeps the one it drew in
`record.repeat.options.seed`, so repeating it gives the same answer. Pass `seed` to `start()`
yourself to choose it. `record.seed` stays the seed you asked for, or null when you asked for none.
A run with nothing random records no seed.

## What else must match

- `record.scope.dataDigest` names the data the run read: a different one now means the data
  changed, and a repeat computes over the new data.
- `record.engine.packages` lists the package versions that computed it; another version may give
  other numbers for the same seed.
- A scope of `"visible"` or `"selection"` is repeated over what is visible or selected now;
  `record.scope.live` says what it stood for when the run ran.

## Earlier results

`run.rerun()` replaces a run's result. `session.runs.earlier(id)` lists the results it replaced,
oldest first, each with the record of the execution that made it. They are kept until the run is
removed with `session.runs.remove(id)`.

```ts
const run = session.runs.get("communities")!;
await run.rerun();
for (const { record, result } of session.runs.earlier("communities")) {
    console.log(record.repeat.options.seed, result.node("a")?.group);
}
```
