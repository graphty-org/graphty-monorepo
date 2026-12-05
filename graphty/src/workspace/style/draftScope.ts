import { createContext } from "react";

/**
 * Where the condition cards below are drawn (a Which row's side and layer rows, a selection step),
 * so the text typed in each is kept apart from another place's card on the same field.
 */
export const DraftScope = createContext("");
