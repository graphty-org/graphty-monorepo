import { createContext } from "react";

/**
 * Where the condition cards or property lines below are drawn (a Which row's side and layer rows, a selection step,
 * a Style row's pop-over), so what each keeps in the workspace store is kept apart from another place's on the same
 * field.
 */
export const DraftScope = createContext("");

/**
 * Inside a Style row's settings pop-over: the scope of the row itself, so a line there that opens what the row's own
 * field draws (several layers' binding pop-over) keeps it where the row's field reads it. Undefined outside one.
 */
export const RowScope = createContext<string | undefined>(undefined);
