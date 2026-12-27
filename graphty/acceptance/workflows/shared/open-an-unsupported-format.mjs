/**
 * Open a format the app has no reader for: one case per family of formats the workflows ask for
 * (design/user-research/app-coverage/acceptance/common-functionality.md,
 * "Open a format the app has no reader for"). Every case is pending until a reader exists; a case turns on
 * by giving it a walk (Open a file, then the file) and checks on the opened graph's counts.
 */

const reason =
    "no reader for this format: graphty-element/src/catalog/formats.ts lists only csv, cx, cx2, cys, dot, " +
    "gephi, gexf, gml, graphml, graphty, json, neo4j, obo, pajek, sif, xgmml and xlsx";

/**
 * A pending case for one family of formats.
 * @param formats the family, as a reader would name it
 * @returns the case
 */
const unsupported = (formats) => ({
    name: formats,
    pending: [{ step: 1, action: `Open a file, then choose a ${formats} file`, reason }],
});

export default {
    id: "open-an-unsupported-format",
    name: "Open a format the app has no reader for",
    cases: [
        unsupported("GFA or FASTG assembly graph"),
        unsupported("Parquet, Arrow or Feather table"),
        unsupported("GeoJSON, shapefile, KMZ or OSM map"),
        unsupported("FollowTheMoney or Maltego investigation"),
    ],
};
