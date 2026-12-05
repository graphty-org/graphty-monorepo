# Input rules

The owner's rules for every input in the graphty app: every panel, pop-over, dialog and menu a reader types,
picks or chooses in. The owner adds to and updates these rules over time; where anything else in the repository
disagrees with them, the rule wins.

The Style panel follows the same rules plus a few of its own; its copy, with how the Style panel applies them, is
`design/ui/style-panel-v2/design.md`, section "Input rules (owner, 2026-11-23)".

## The owner's rules (verbatim)

Rules for all inputs (2026-11-23):

- If a pop-over is more than 6 components tall (not total of 6 components, since there may be multiple on the
  same line, but 6 components from top to bottom), it is probably too complex and should move the less commonly
  used features or optional features to an advanced dialog
- Pop-outs must never be nested more than two layers deep
- You must use the right component for each type of input
    - Picking a single color must use the color picker component
    - Picking a gradient must use the gradient picker component
    - Picking from a list of options must use a drop-down
    - Picking files must use the file picker component
    - Picking from a range of inputs must use a slider component
    - Selecting between fewer than six options should use grouped buttons
    - Picking angles must use the angle picker component
    - Picking fonts must use the font picker component
    - Picking images must use the image picker component
- Every input must be self describing, either through an attached icon that will have common knowledge for users,
  a tooltip that appears on-hover for a button, through an obvious affordance like a color picker, or through the
  component's small text label above the input
- Inputs may be two per line where they make sense together: e.g. x and y values for a point
- If an input has a default value, it must show the default value in the input when nothing has been set

Added 2026-11-24:

- The 'advanced' button is always a '...' icon
- The 'advanced' button opens a new pop-over, it doesn't replace the current pop-over
- do not use in-place pop-overs
- "when I said no more than two levels of pop-overs, I wasn't thinking of dedicated components. the things you just
  named are fine as third-level pop-overs." (The things named: color pickers, drop-down lists, the picture picker,
  the shape, pattern and arrow lists with their section drop-down, the data field picker, the link dialog with its
  color table's swatch picker and "Set properties", and a link dialog opened from a line inside the Advanced
  pop-over.)
- "Labels for an input must never go to the left of the input. Always use the built-in label that adds a small label
  above the component" (approved 2026-11-24)
- There should only be one path to any control
- No button group should open menus

Added 2026-11-24 (one-of choices are tabs; any-of groups are a menu):

- When a pop-over's settings depend on choosing one of several alternatives (only one can be in effect at a
  time, such as a fill that is Solid or Gradient, or two ways of setting the same value, such as Custom or
  Palettes in a color picker), show the alternatives as a strip of tabs at the top of the pop-over. Picking a
  tab is picking the value. The strip is all icons when every choice has a common-knowledge icon (each with a
  tooltip), otherwise all words. At most five tabs; six or more alternatives use a drop-down. The strip counts
  as one of the pop-over's six rows. Tabs are not in-place pop-overs: every tab stays visible and nothing opens
  on top of another view.
- Use tabs only when each choice shows different settings; a one-of whose settings are the same for every
  choice is a grouped-buttons line.
- A pop-over has at most one tab strip, for its defining choice. A nested one-of that changes settings is
  merged into that strip when every combination fits five tabs; otherwise it is a line, and its settings
  appear under it when they apply.
- When a thing has independent groups of settings that can all be in effect at once (a label's Position,
  Wrap and Badge), its "..." opens a menu listing the groups, marking each one that is set, and choosing a
  group opens that group's own pop-over beside the current one. A thing with only one group opens it directly
  from "...". Only one group pop-over is open at a time. Every group pop-over is at most six rows; a group that
  would be taller is split into two menu entries, never given a "..." of its own.
- A "..." menu has at most 16 entries, grouped under headings of at most 6 entries each.
- A group of one line is not a menu entry: it joins the main pop-over.
- A list of copies of the same thing (pie slices, gradient stops, strands) is neither tabs nor a menu: it stays
  a list with "+". "+" adds copies to a list; it is never used to reveal a group of settings.

Added 2026-11-27:

- "options that are only available in 3D should be hidden while in 2D; options that are only available in 2D should
  be hidden while in 3D."

Added 2026-11-28:

- "in the advanced icons for strips are two buttons that I can't read because they are text and the button size is
  very small. add a rule that buttons must use icons."
- "we MUST show items on different lines where the inheritance configured separately for each option -- e.g. color
  and opacity must be on separate lines with separate `-` so that they can be modified or removed separately"

How these two apply everywhere:

- **Buttons are icons.** A grouped button, a toggle button and an action button show an icon, named by a tooltip on
  hover and to a screen reader, never words. A tab strip keeps the tab rule above (all icons when each tab has a
  common-knowledge icon, else all words); a dialog's commit buttons (Done, OK, Cancel) and the entries of a drop-down
  or a menu keep their words.
- **One inheritance a line.** Where a value is inherited (a style layer over the layers beneath it), a line holds one
  setting: what it sets, links and removes as one. Two inputs share a line only when they are set and removed
  together (an X | Y point whose one input writes both); two values set apart are two lines, each with its own
  remove button. A color and its opacity are two lines.

Added 2026-11-27 (asked as "none of the button groups have tool tips, do we have a style input rule that says
buttons must have tooltips?"):

- Every icon button and every option of a button group shows a hover tooltip naming it (and its key, when it
  has one), as "Buttons are icons" above requires. compact-mantine's `SegmentedControl` tips every option: a word option shows its word, and an icon
  option passes its words as the option's `tooltip`, which its types require of an option that is not plain
  words. A button whose face is its words, and the x that closes a pop-over or removes a value, need none.
  `graphty/eslint-rules/icon-button-tooltip.js` reports an `ActionIcon` in no tooltip and with no `title`.

Added 2026-11-27 (owner: "figma is using selection and on-hover to make its controls look simpler when they aren't
the focus. for example the "eye" icon or "four dots" icon are hidden unless a row is hovered or selected."):

- A row's controls (a layer's lock and eye, a drag grip) are hidden at rest and shown on the hovered, focused or
  selected row, and while they are on (a hidden layer's eye, a locked layer's lock).

Added 2026-11-07 (owner: "text in pills like "assistant result" is not minimalistic or polished. it should also
be included only if absolutely necessary."):

- No text pills. A fact about a thing is a glyph with a tooltip (`graphty/src/workspace/GlyphMark.tsx`) or plain
  words; a pill stays only where it is the thing itself (a note's tag, a removable value, a status dot, a name that
  opens what it names), and says so in an eslint-disable comment where it is drawn. `graphty/eslint.config.js`
  reports Mantine's `Badge` and `Pill` and any element classed as a chip, badge, pill or tag. compact-mantine's
  `EntityChip` holds a count or a name, never words: "52 matched" is the chip "52" and the word "matched".

Added 2026-09-05 (owner: "the UX is becoming intimidatingly text-heavy. consider moving some of the newbie text to
information circles ("i" inside a circle) where on-hover or on-click would display it"):

- An explanation is never a sentence under a field or a list row. A field's explanation sits behind a circled "i"
  beside it (`graphty/src/workspace/Explained.tsx`, compact-mantine's `InfoCircle`, which opens on hover, focus or
  tap); a list row's (a layout's) is its hover tooltip. A field's description keeps only a short fact about its
  state ("From Florentine families."). `graphty/eslint.config.js` reports a `description` of six words or more.
- The same holds for a section's intro and a dialog's explanation: the start page's library sections, a
  generator's description, a large dataset's opening time and Recent projects' notes each sit behind a circled "i"
  beside the heading or fact they explain. A fact stays visible (a size, a count, where data comes from), and so
  does a sample card's line, which is the library's content. `ExplanationsInInfoCircles.test.tsx` sweeps those
  surfaces for any visible sentence of six words or more.

## Where they apply

- Every input surface of the graphty app: the start page, project and file dialogs, data import and its server
  form, the Data place, Join and the table, Analyze, Layout, Timeline and options pop-overs, selection, Settings,
  the assistant, notes, privacy, export, views and the toolbar, the inspector.
- The Style panel's own rules (the minus is the right-most icon, every input has a value, link and settings
  buttons after their control and shown on hover, only compact-mantine components) apply only where a surface
  edits a style value.
- Every surface uses the app's shared components -- compact-mantine and the app's own wrappers around it --
  rather than raw Mantine wherever compact-mantine has the component. A Mantine component that compact-mantine's
  theme styles counts as compact-mantine's (owner, 2026-11-24). Where compact-mantine has no component for an
  input, the surface uses the closest existing one and the gap is recorded below; the app never builds a bespoke
  control instead.

## How they are measured

`graphty/src/test/input-rules.ts` measures an open surface from the DOM: rows (controls by distinct vertical
position, two on one line counting once), the depth of open pop-overs (dedicated pickers not counted), labels
left of their input, icon buttons with no name, empty fields showing only a placeholder, and unthemed Mantine
inputs. `untippedButtons` rests the pointer on every icon button and button-group option of an open surface and
lists those that open no tooltip; every surface's input-rules test runs it. Compliance is judged by these measurements, never by an image model.

## Decisions

- **Counting depth.** The page, sidebar or dialog a surface sits on is level 0. Its pop-over is level 1, and a
  pop-over its "..." opens is level 2. A dedicated picker (a drop-down's list, a color picker, a file chooser, a
  field picker, a menu) is not a level and may open third.
- **Advanced pop-over beside a form.** Until compact-mantine has a header "..." slot and a `beside` placement
  (they exist only on the Style panel's branch), a form's "..." is the Popout header's `actions` with an
  `AdvancedButton`, and its pop-over is a `Popout.Panel` with `placement="right"` anchored to the form.
- **Page size.** The data server form's page size (1 to 100000) stays a number field, not a slider: a slider
  over that range cannot pick a value. A reversible exception to the slider rule.
- **Code and query text.** A query or a mapping stays a multi-line text field (Mantine `Textarea` as
  compact-mantine themes it): there is no code editor component.
- **Tabs.** A page-level or modal-body tab strip (the Data page's Nodes | Edges, the Data place's Sources |
  Calculated, Export video's Tour | Still, the Join bar's acts) uses Mantine `Tabs` as compact-mantine themes
  them, since compact-mantine's tab strip exists only inside a Popout header. A Popout tab header takes two to
  four tabs on master, so a five-way choice there is a drop-down until compact-mantine allows five.
- **The "..." menu of groups.** It is composed from `ActionIcon`, `Menu` and `Popout`, as the Style panel does,
  and lives in one shared place (`graphty/src/workspace/options/`) used by every surface, never a second copy.
- **SettingsPopout depth.** The app's `SettingsPopout` allows one level-2 pop-over opened from its "...".

## Gaps waiting on the owner or on graphty-element

compact-mantine (locked to Figma; each needs the owner's approval):

- No tile button: sample cards, the source chooser's cards, model and shader tiles stay `UnstyledButton`.
- No toggle chip (icon and word with a pressed state): the start page's chips and the Samples dialog's filters.
- No Popout anchored beside a Mantine `Modal`: the generator, Save as and Open dialogs cannot open a "..." beside.
- No standalone tab strip (only inside a Popout header), and the Popout header takes at most four tabs.
- No multi-line text field, tags input, or password field of its own: the composer, notes, feedback, Notes > Tags
  and the API key keep Mantine `Textarea`, `TagsInput` and `PasswordInput` as compact-mantine themes them.
- No vertical one-of group for choices that are sentences (question and survey cards).
- No multi-select drop-down of check items with a count face (Export's data columns, report sections).
- No `AnglePicker`, `FontPicker` or `ImagePicker` on master (only on the Style panel's branch).
- `SegmentedControl` cannot wrap or abbreviate, so a five-choice line needs words short enough for one line.
- `MultiSelect` cannot hold presets (one pick setting several values).
- `PanelField kind="select"` draws no per-option glyph or dimmed detail; `PanelField` draws its label inside the
  field, not above it (use `FieldRow` or `ControlGroup` for a name above).
- `FileSource`'s "Choose file" and "Choose folder" icon buttons show no hover tooltip.

graphty-element (additive API changes):

- A source parameter descriptor cannot say when it applies (for which start or format): an optional
  `appliesWhen: { param, values }`, so the server form stops guessing from a parameter's type and name.
- Option descriptors carry no view fact (`drawnWhen` or `views`), so 3D-only and 2D-only layout options and the
  Z position role cannot be hidden in the other view without the app deciding it.
- Writer option descriptors lack a default for some options, so the export dialog cannot show it.
- No fact for whether auto-rotate turns the drawing in the current view (issue #8850).
