/**
 * Import an adjacency matrix: A square matrix file loads as weighted edges.
 * The app cannot do this yet (missing), so the one case is pending with the reason. When the
 * feature lands, replace the case with a walk through the UI from the start page and its checks.
 */
export default {
    id: "import-an-adjacency-matrix",
    name: "Import an adjacency matrix",
    cases: [
        {
            name: "Import an adjacency matrix",
            pending: [
                {
                    step: 1,
                    action: "A square matrix file loads as weighted edges.",
                    reason: "No matrix reader (a Pajek *Matrix section works; a bare CSV matrix is not read).",
                },
            ],
        },
    ],
};
