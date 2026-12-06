import { createContext } from "react";

/**
 * Where the condition cards or property lines below are drawn (a Which row's side and layer rows, a selection step,
 * a Style row's pop-over), so what each keeps in the workspace store is kept apart from another place's on the same
 * field.
 */
export const DraftScope = createContext("");
