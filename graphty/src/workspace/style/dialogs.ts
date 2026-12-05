/**
 * The Main menu's two dialogs, loaded on demand as one chunk: each reaches the other (and the Style panel's rows)
 * through its static imports, so one dynamic entry for both keeps the start page's chunks as they are.
 */
export { CustomModelDialog } from "./CustomModelDialog";
export { ShaderEditorDialog } from "./ShaderEditorDialog";
