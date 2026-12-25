/**
 * Import a Newick or NEXUS tree: A phylogenetic tree file opens as a graph.
 * The app cannot do this yet (missing), so the one case is pending with the reason. When the
 * feature lands, replace the case with a walk through the UI from the start page and its checks.
 */
export default {
    id: "import-a-tree-file",
    name: "Import a Newick or NEXUS tree",
    cases: [
        {
            name: "Import a Newick or NEXUS tree",
            pending: [
                {
                    step: 1,
                    action: "A phylogenetic tree file opens as a graph.",
                    reason: "No Newick or NEXUS reader.",
                },
            ],
        },
    ],
};
