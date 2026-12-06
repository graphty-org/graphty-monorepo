/**
 * Append every item to an array, one at a time.
 *
 * `into.push(...items)` passes each item as an argument, and a call holds only so many: past about
 * 120,000 items (a 100k-node graph's edges, rows or cells) it throws `RangeError: Maximum call stack
 * size exceeded` (issue #11315). Use this wherever the items grow with the graph.
 * @param into - The array appended to.
 * @param items - The items, in order.
 */
export function pushAll<T>(into: T[], items: Iterable<T>): void {
    for (const item of items) {
        into.push(item);
    }
}
