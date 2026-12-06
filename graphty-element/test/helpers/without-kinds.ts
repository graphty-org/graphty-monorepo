/**
 * @file A style document with each layer's `kind` left out, for comparing a saved session's layers
 * with the ones a reopen gives: a version 1 file opens through its migration to version 2, which
 * has no layer kind (no special layers), so the kind is the one intended difference.
 */

import type { StyleDocument } from "../../src/catalog/types";

/**
 * A style document without its layers' kinds.
 * @param document - The document.
 * @returns The document without kinds.
 */
export function withoutKinds(document: StyleDocument): StyleDocument {
    return { ...document, layers: document.layers.map(({ kind: _kind, ...layer }) => layer) };
}
