/** The style-row, value-label and hover methods whose work `mutation-scaling.test.ts` counts (see `test/cost-coverage/counted-work.ts`). */
import type { CountedWork } from "../cost-coverage/counted-work";

export default {
    file: "test/session/mutation-scaling.test.ts",
    methods: [
        "SelectionApi.peek",
        "SelectionApi.previewHover",
        "SessionDataApi.setValueLabel",
        "StylesApi.addFolder",
        "StylesApi.addRow",
        "StylesApi.deleteRow",
        "StylesApi.duplicateRow",
        "StylesApi.hideRow",
        "StylesApi.lockRow",
        "StylesApi.moveListItems",
        "StylesApi.moveRow",
        "StylesApi.pinRow",
        "StylesApi.removeSavedPalette",
        "StylesApi.renameRow",
        "StylesApi.replaceColor",
        "StylesApi.savePalette",
        "StylesApi.setFoldBelow",
        "StylesApi.setValueEntries",
        "StylesApi.setValueEntry",
        "StylesApi.updateMany",
        "StylesApi.writeRow",
    ],
} satisfies CountedWork;
