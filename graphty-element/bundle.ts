/**
 * @file The entry of the self-contained bundle (`@graphty/graphty-element/bundle`), for a page
 * with a script tag and no build step.
 *
 * It is the root entry plus `GraphtyLogger`, `listAutosaves` and `removeAutosave`. A page with a bundler imports the logger from
 * `@graphty/graphty-element/logging`; a page loading this one file has no second address to
 * import from, and without the logger it could define a log destination and never switch
 * logging on, and without the autosave lookups it could not offer saved work before it shows a graph.
 *
 * It also re-exports the Babylon.js it carries as `BABYLON`: the page has no other address to import
 * Babylon.js from, and a second copy from a CDN would not be the one the element draws with.
 */

export * from "./index";
export { GraphtyLogger } from "./logging";
export { listAutosaves, removeAutosave } from "./src/autosave/elementAutosave";
export * as BABYLON from "@babylonjs/core";
