/**
 * A reload of this tab puts back what the reader typed or chose in a form that reopens, with this tab's session
 * storage kept (the cases: formDraftsReload.tsx).
 */

// Registers the real <graphty-element>, as main.tsx does.
import "@graphty/graphty-element";

import { describeFormDraftsReload } from "./formDraftsReload";

describeFormDraftsReload({ lostSession: false });
