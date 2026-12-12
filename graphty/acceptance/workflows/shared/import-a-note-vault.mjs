// Pending until the app can do it: Logseq, TheBrain, Zotero or Markdown vault notes import.
// When the feature lands, replace the pending case with a walk from the start page and its checks
// (design/user-research/app-coverage/acceptance/common.json, "import-a-note-vault").
export default {
    id: "import-a-note-vault",
    name: "Import a note vault",
    cases: [
        {
            name: "import a note vault",
            pending: [{ step: 1, action: "Import a note vault", reason: "the app cannot do this yet: Missing" }],
        },
    ],
};
