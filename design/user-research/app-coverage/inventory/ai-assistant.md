# Inventory: AI assistant (graphty app)

Area: the Assistant panel and chat, the rail door that opens it, Settings > AI provider (keys,
models, effort), voice (Talk), and everything a reader can ask for in natural language.

Base: origin/master as of 2026-11-28, with every experiment on. The assistant itself is not
behind a flag: `assistant` is in `GRADUATED_FEATURES` (graphty-element/src/features/registry.ts:44-51),
and its rail door is always registered (graphty/src/workspace/registrations.ts:7,34). None of the open
feature pull requests listed in in-development.md changes this area for a user (PR 10427 adds one
internal name, `renameJoin`, to the assistant's exclusion list:
graphty-element/src/ai/tools/exclusions.ts, branch fix/join-workspace-feedback; no visible change).

How the app sets up graphty-element's assistant (graphty/src/workspace/assistant/connection.ts:159-195):
`toolset: "generated"`, key kept in localStorage or sessionStorage (obscured, not encrypted),
`history: { store: "browser", byProject: true }`, fixed host instructions (`MODEL_INSTRUCTIONS`,
graphty/src/workspace/assistant/words.ts:169-171), `questions: true`, `voice: { review: true, output:
"off" }`, `datasetBaseUrl` set. Not set, so graphty-element defaults apply: `approvals` "none" (only
the built-in gate limits hold a change), `gate` = DEFAULT_ASSISTANT_GATE_LIMITS (remove more than 50
nodes or 20 percent of them, more than 500 edges, more than 1000 changed values, an algorithm over
30 s; graphty-element/src/ai/tools/types.ts:224-230), no `agents`, no hosted `tools`, no
`allowImportUrl`, `toolProfile` auto (standard).

Test note: files named `*.real-element.test.tsx` run in a real Chromium page through Vitest browser
mode with the real graphty-element; they drive real clicks and keys. They use graphty-element's
test-only mock provider with scripted replies, so they prove the app's UI, not a real model.
No Playwright end-to-end test and no Storybook story in graphty/ drives the Assistant
(graphty/acceptance has no assistant route).

Abbreviations used below for paths:

- A = graphty/src/workspace/assistant/
- D = graphty/src/workspace/assistant-door/
- T = graphty/src/workspace/assistant/**tests**/
- DT = graphty/src/workspace/assistant-door/**tests**/
- F = graphty-element/src/ai/tools/families/

---

## 1. Door, panel and setup

### ai.door -- open and close the Assistant

- User can: open the Assistant panel on the left, with the cursor in the message box; close it and
  land back where they were (previous place and focused control).
- UI: rail button "Assistant" (sparkles icon, after Views, before Notes); key Mod+I (from anywhere,
  including a text field); Quick actions (Mod+K) "Assistant" under "Go to"; pressing the active rail
  button, the panel's "Close" (x) button, or Mod+I while in the message box closes it. Mod+I elsewhere
  in the open panel moves focus to the message box. F6 into the panel lands in the message box. Esc on
  the panel outside a field does not clear the selection (the selection is the next message's scope).
  A reload that left the Assistant open reopens it.
- Availability: master.
- Evidence: graphty/src/workspace/frame/Rail.tsx:68-70,110-127; D/commands.ts:16-27 (closeAssistant),
  43-55 (goToComposer), 64-76 (place.assistant, Mod+I); D/AssistantPlace.tsx:1-80 (lazy load, reload
  keeps place); A/AssistantPanel.tsx:331-343 (Close); graphty/src/workspace/keys/useCommandKeys.ts:113-140.
- Limits: the panel's code is downloaded only on first open.
- Tests: DT/AssistantOn.real-element.test.tsx (rail order, Quick actions, Keyboard shortcuts, Mod+I,
  focus return, x, F6, reload); DT/AssistantLoad.real-element.test.tsx (nothing loaded before open);
  T/AssistantTrust.real-element.test.tsx ("F6 entering the panel lands in the composer").

### ai.panel-size -- resize the Assistant panel

- User can: drag the panel's edge to make it wider or narrower; it keeps its own width, separate from
  the Graph panel's.
- UI: the left panel's resize handle while the Assistant is open.
- Availability: master.
- Evidence: D/leftPanel.ts:7-15 (280 px default, 1200/640 px breakpoints, canvas keeps 320 px),
  43-73 (useLeftPanel).
- Limits: default 280 px at 1200 px window width or more; below 1200 px it starts at the left panel's
  width; below 640 px it fills the area right of the rail and hides canvas and inspector. The width
  is kept for the tab only (graphty/src/workspace/state/store.ts:602).
- Tests: DT/AssistantOn.real-element.test.tsx ("is 280 wide...", "takes the left panel's width...",
  "fills the area right of the rail below 640 px").

### ai.first-run -- setup screen with no provider

- User can: see what the assistant does ("Ask about this graph or change it. It can be wrong.") and
  one button to set it up; no message box until a provider is saved.
- UI: Assistant panel > "AI provider..." button; note "Needs a key from an AI provider. Nothing is
  sent until you add one."
- Availability: master.
- Evidence: A/AssistantPanel.tsx:26-52 (NoProvider); A/words.ts:53-56.
- Tests: T/AssistantConversation.real-element.test.tsx ("shows the prompt and no composer with no
  provider, focus on its one door"; "drops a Talk press the setup screen has no Talk to take").

## 2. AI provider, model and keys (Settings > AI provider)

### ai.provider-model -- choose provider and model

- User can: pick Google, OpenAI or Anthropic, and one of that provider's tool-capable models.
- UI: Settings (rail foot, Mod+,) > "AI provider" section > "Provider" and "Model" selects. Also
  reached from Quick actions "AI provider...", the setup screen's "AI provider..." button, the message
  box's Options cog > "<model name>...", a failure's "AI provider..." button, and the status bar
  privacy chip "Sends to <provider>".
- Availability: master.
- Evidence: A/AiProviderSection.tsx:43 (providers offered: catalog minus test-only mock and WebLLM),
  45 (starts on Google), 52 (app picks GPT-5.4 mini for OpenAI, Claude Haiku 5.5 for Anthropic),
  68-72 (only models with `supportsTools`), 281-310; D/commands.ts:90-98 (settings.assistant);
  graphty/src/workspace/settings/SettingsDialog.tsx:48,392; graphty-element/src/catalog/ai.ts:123-282
  (model list: Gemini 3.8 Flash, 3.5 Flash-Lite, 3.1 Pro preview; GPT-4o, 4.1, 4.1 mini, 5.4 mini,
  5 mini, 5 nano; Claude Haiku/Sonnet/Opus 4.5 and 5.5).
- Limits: one provider at a time; no custom endpoint, base URL, proxy, local model or temperature.
  Changing provider clears the typed key and effort.
- Tests: T/AssistantConversation.real-element.test.tsx ("starts the section on Google and its default
  model, offering neither the mock nor WebLLM"; "lists AI provider... in Quick actions");
  T/KeyPage.real-element.test.tsx (OpenAI and Anthropic starting models).

### ai.effort -- how hard the model thinks

- User can: set Off / Minimal / Low / Medium / High where the model supports it; lower answers sooner.
- UI: Settings > AI provider > "Effort" select; or in the panel, message box Options cog > "Effort"
  radio group (takes effect at once, disabled while a message runs).
- Availability: master.
- Evidence: D/provider.ts:29 (budget steps 1x/4x/16x for Claude thinking), 37-77 (effortLevels,
  effortOf, effortConfig); A/AiProviderSection.tsx:311-326; A/Composer.tsx:129-174.
- Limits: hidden for a model with no reasoning setting; default is the model's lowest level.
- Tests: T/EffortChoice.real-element.test.tsx; T/ElementErrorCodes.real-element.test.tsx ("a refused
  effort change is a notice...").

### ai.key-entry -- enter and check an API key

- User can: paste a key, show or hide it, get told when it has the wrong shape (on leaving the field
  and on Save), and open step-by-step help on getting a key.
- UI: Settings > AI provider > "API key" field (eye toggle reachable by Tab), "(?)" button next to the
  label opens a pop-out with numbered steps and "Open the key page"; a link under the field opens the
  provider's key page; "Save" (or Settings' Done) saves and goes to the message box; Esc cancels.
  A saved key shows as asterisks in the placeholder.
- Availability: master.
- Evidence: A/AiProviderSection.tsx:84-143 (KeyHelp), 200-234 (shape check and save), 243-256
  (Done commits), 352-377; A/providerPages.ts:11-24 (key and billing pages per provider);
  graphty-element/src/catalog/ai.ts:602 (checkApiKeyShape).
- Limits: only the shape is checked before use; a rejected key shows on the first message
  (`AI_KEY_REJECTED` sends the reader to setup). No "test key" button.
- Tests: T/KeyPage.real-element.test.tsx; T/ProviderPages.real-element.test.tsx;
  T/AssistantConversation.real-element.test.tsx ("words a key of the wrong shape...", "sends the
  reader to setup when the provider refuses the key"); T/ElementErrorCodes.real-element.test.tsx.

### ai.key-remember -- keep the key on this device or for this tab

- User can: choose whether the key outlives the tab.
- UI: Settings > AI provider > "Remember on this device" checkbox ("Stored in this browser, not
  encrypted.").
- Availability: master.
- Evidence: A/AiProviderSection.tsx:378-385; D/provider.ts:87-158 (choice in localStorage or
  sessionStorage); A/connection.ts:173 (keyPersistence storage).
- Limits: key is obscured with a public built-in key, not encrypted; no passphrase option.
- Tests: T/AssistantConversation.real-element.test.tsx ("reconnects on a new project's fresh
  element, with the key from storage and no retyping"; "goes back to the prompt on Forget key, with
  the key gone from both stores").

### ai.key-forget -- forget the key

- User can: remove the saved key and provider; the panel goes back to the setup screen.
- UI: Settings > AI provider > "Forget key" (shown only with a key saved).
- Availability: master.
- Evidence: A/AiProviderSection.tsx:258-268,423-433.
- Tests: T/KeyPage.real-element.test.tsx ("shows Forget key only with a key saved");
  T/AssistantConversation.real-element.test.tsx ("goes back to the prompt on Forget key...").

### ai.delete-all-chats -- delete every saved chat

- User can: wipe all chat history in this browser, with a confirm.
- UI: Settings > AI provider > "Delete all chats" > "Delete all chats?" "Delete all" / "Keep them".
- Availability: master.
- Evidence: A/AiProviderSection.tsx:270-277,390-443.
- Limits: all projects at once; no per-project wipe.
- Tests: T/AssistantConversation.real-element.test.tsx ("Delete all reaches saved chats with no
  assistant up").

### ai.out-of-credit -- told the provider account is out of credit

- User can: see a warning that the provider refused for billing, with a link to add credit.
- UI: in the chat, the failed turn shows the warning glyph and "Add credit"; Settings > AI provider
  shows a yellow note with "Add credit" until the next run or a new key.
- Availability: master.
- Evidence: A/AiProviderSection.tsx:196-199,327-336; A/Conversation.tsx:305-316; A/providerPages.ts:11-24.
- Tests: T/ProviderPages.real-element.test.tsx ("warns a provider is out of credit with Add
  credit...").

### ai.privacy -- see where data goes

- User can: see that messages and what the assistant reads from the graph go to the provider and are
  billed to their key.
- UI: Settings > AI provider (disclosure lines, "Chats stay in this browser, not encrypted.");
  Settings > Privacy > "Where your data goes" > "Assistant: ..."; status bar privacy chip reads
  "Sends to <provider>" and opens AI provider; first Talk press says where speech goes.
- Availability: master.
- Evidence: D/provider.ts:189-191 (providerDisclosure); A/AiProviderSection.tsx:386-389;
  graphty/src/workspace/settings/SettingsDialog.tsx:216-221; graphty/src/workspace/privacy/PrivacyChip.tsx:23-45;
  graphty/src/workspace/frame/Frame.tsx:269; A/Talk.tsx:32-42,167.
- Tests: DT/AssistantOn.real-element.test.tsx ("names the saved provider in Settings' Privacy...",
  "keeps Settings' Privacy as it was with no provider saved"); T/AssistantConversation.real-element.test.tsx
  ("...the chip says where messages go").

### ai.auto-reconnect -- assistant comes back on its own

- User can: open another project, reload, or go Back to start and keep using the assistant without
  retyping the key.
- UI: none (automatic).
- Availability: master.
- Evidence: A/useAssistantView.ts:52-66 (links on each fresh element); A/connection.ts:159-232.
- Limits: the assistant is set up only once the Assistant panel or the AI provider section has been
  opened in this page.
- Tests: T/AssistantConversation.real-element.test.tsx ("reconnects on a new project's fresh element...").

## 3. Chatting

### ai.send -- send a message

- User can: type a question or instruction and send it.
- UI: message box "Message the assistant" (placeholder "Ask about this graph" or "Ask about this
  selection") at the panel foot; Enter sends, Shift+Enter adds a line; round "Send" button (dimmed
  when empty). Grows to 6 lines.
- Availability: master.
- Evidence: A/Composer.tsx:217-339; A/connection.ts:372-386.
- Limits: one message runs at a time; the box stays typable during a run.
- Tests: T/AssistantConversation.real-element.test.tsx ("sends on Enter, makes a line on
  Shift+Enter...", "dims Send while the box is empty..."); T/ComposerScope.real-element.test.tsx.

### ai.starters -- starter questions

- User can: click a suggested question to put it in the message box (it is not sent).
- UI: empty chat shows "Answers can be wrong." and three buttons: "Which nodes matter most?", "What
  groups does this graph have?", and either "What stands out in this graph?" or a question about the
  first categorical node column.
- Availability: master.
- Evidence: A/AssistantPanel.tsx:59-93; A/words.ts:57-59.
- Tests: T/AssistantConversation.real-element.test.tsx ("fills the composer from a starter and sends
  nothing...", "lines the starters up...", "asks the third starter about the graph's first category
  column").

### ai.reply -- streamed plain-text reply

- User can: read the answer as it streams; the reader's own message sits on a gray fill; text can
  be selected and copied.
- UI: the chat log ("Chat") in the panel; screen-reader headings "You", "You (spoken)", "Assistant".
- Availability: master.
- Evidence: A/Conversation.tsx:424-436 (proseOf), 445-458 (ReaderRows), 522-596 (ReplyRows);
  A/words.ts:169-171 (host asks the model for short plain text, no markdown, no colors or positions).
- Limits: no markdown, links, tables or images in replies; model is told to keep answers short.
- Tests: T/AssistantConversation.real-element.test.tsx ("streams a reply as it comes...", "draws
  what the model wrote as text, never as HTML", "sets the reader's message on a gray fill...", "lets
  the reader select what was said and its reply, by real clicks").

### ai.stop -- stop a running message

- User can: stop the assistant mid-run; the sent text comes back into the box.
- UI: Send turns into "Stop" (gray) while running; Esc in the message box; the turn shows a stop
  glyph.
- Availability: master.
- Evidence: A/Composer.tsx:292-300,315-339; A/Conversation.tsx:245-258; A/connection.ts:339-355.
- Tests: T/AssistantConversation.real-element.test.tsx ("Stop ends the run, says so and puts the sent
  text back", "Esc in the composer stops a run..."), T/AssistantTrust.real-element.test.tsx ("keeps
  Send's place and width while it is Stop...").

### ai.steps -- see what the assistant did, step by step

- User can: open a reply's steps ("N steps, M lookups") and each step's "Asked for" and "Result";
  watch steps appear while it runs, with working dots after a second.
- UI: chevron row above the reply; click or Enter to open; steps open by themselves while running or
  waiting.
- Availability: master.
- Evidence: A/Conversation.tsx:123-179 (StepRow), 197-225 (StepGroup), 359-382 (stepsOf), 579-593
  (working dots), 696-704 (each step announced); A/words.ts (stepLine, askedRows, resultRows).
- Tests: T/AssistantSteps.real-element.test.tsx; T/AssistantConversation.real-element.test.tsx ("says
  what each step did...", "opens a step's details by click and Enter...", "opens a running reply's
  steps above the working dots...").

### ai.scope -- ask about the whole graph or the selection

- User can: aim the next message at the current selection instead of the whole graph.
- UI: message box Options cog (gear) > "Ask about": "Whole graph" / "Selection" (with node and edge
  count chips; grayed out with nothing selected). A dot on the cog and the placeholder "Ask about this
  selection" mark the selection scope.
- Availability: master.
- Evidence: A/Composer.tsx:36-45 (useScope), 65-128 (Options); A/connection.ts:66-69;
  A/AssistantPanel.tsx:247-255 (new or other chat resets to whole graph);
  graphty/src/workspace/Workspace.tsx:416-421 (an emptied selection resets it).
- Limits: resets on every chat switch and when the selection empties; not kept across reload.
- Tests: T/ComposerScope.real-element.test.tsx; T/AssistantTrust.real-element.test.tsx ("asks about
  the whole graph with 42 selected until Selection is picked...", "offers Selection with its
  count...", "Send again goes with the selection...", "an emptied selection takes the scope back...").

### ai.result-chips -- check what an answer names

- User can: hover or focus a node or edge count chip in a reply to highlight those elements on the
  graph without changing the selection; click to select them. A result whose elements left the graph
  reads "Not in this graph". An empty result says what was searched.
- UI: "Results" chip row under a reply; one Tab stop, arrow keys inside.
- Availability: master.
- Evidence: A/Checks.tsx:26-51 (live count), 74-115 (Chip: peek, click selects), 138-232 (ChipRow),
  255-274 (ResultRow); A/Conversation.tsx:487-507.
- Tests: T/AssistantTrust.real-element.test.tsx ("hovering a chip peeks...", "a chip whose elements
  left the graph...", "words an empty result...", "makes each turn's chips one Tab stop...").

### ai.show-in-table -- list an answer's rows in the table

- User can: open the data table on exactly the nodes (or edges) a reply named, without selecting
  them.
- UI: table icon "Show in table" at the end of a result chip row; opens the dock's Nodes or Edges tab
  narrowed to those rows; the tab's x lists everything again.
- Availability: master.
- Evidence: A/Checks.tsx:188-226.
- Tests: T/ShowInTable.real-element.test.tsx; T/AssistantTrust.real-element.test.tsx ("Show in table
  opens the dock on them without selecting...").

### ai.change-lines -- see what a turn changed, and jump to it

- User can: read one line per change (style, layout, filter, run, data, view, selection), expand
  "and N more", and open the real editor for the layer or algorithm run the turn made.
- UI: change rows under a reply; "Open layer" and "Open run" icons (selects the row in the
  inspector).
- Availability: master.
- Evidence: A/Checks.tsx:277-447 (ChangeRows, openLinks); A/words.ts:771-799 (effect lines).
- Limits: shows the first layer and first run only; links vanish once the layer or run is gone.
- Tests: T/AssistantTrust.real-element.test.tsx ("Open layer shows the real editor...", "a run the
  turn took away reads Removed...", "Open run lands on Values...", "Open run keeps Style...", "Open
  layer says what opened..."); T/ChangeRows.test.tsx (component test).

### ai.undo -- undo what the assistant did

- User can: undo the newest assistant turn in one step; undone lines are struck through.
- UI: "Undo" icon on the newest change row (Mod+Z); Mod+Z in an empty message box also undoes; the
  app's normal Undo works too.
- Availability: master.
- Evidence: A/Checks.tsx:362-364,428-442; A/Composer.tsx (data-committed on the empty box).
- Limits: Undo button only on the newest step; earlier turns use the app's history.
- Tests: T/AssistantTrust.real-element.test.tsx ("shows Undo on the newest change only...", "Mod+Z in
  a composer with no edit of its own undoes the newest step").

### ai.approvals -- approve or decline big changes

- User can: be asked before the assistant does something big, and approve, decline, or decline and
  rephrase.
- UI: "Waiting for you" section pinned above the message box: title (for example "Remove 60 nodes?",
  "Replace this graph's ...?", "Run <algorithm>?", "Load <url>?"), a line ("Undo cannot bring this
  back.", "About 40 seconds.", "About $0.04 (Google)."), chips that peek at what it touches, and
  buttons: verb (Remove / Replace / Run / Load / Allow), "Change this" (declines and focuses the box),
  and a decline (Keep them / Keep this graph / Skip / Decline). "1 of N" when several wait.
  Shift+Tab from the box reaches it.
- Availability: master.
- Evidence: A/Waiting.tsx:21-80 (ApprovalCard), 161-188 (Waiting); A/words.ts:602-666
  (approvalWords: large, replaces, irreversible, slow, paid, network); A/connection.ts:396-405;
  graphty-element/src/ai/tools/types.ts:183-184 (gate kinds), 224-230 (limits).
- Limits: the app never sets an approval policy, so only the element's built-in gate asks; there is
  no setting to ask before every change or never to ask.
- Tests: T/AssistantTrust.real-element.test.tsx ("holds a large removal...: Keep them declines",
  "Remove applies a held removal...", "a held delete of the whole graph reads as a removal...", "Change
  this declines and focuses the composer...", "shows the reply beside a request while it waits...").

### ai.questions -- answer the assistant's clarifying question

- User can: answer a multiple-choice question the model asks when a request is ambiguous, by picking
  or by typing.
- UI: "Waiting for you" section: the question as a title, radio buttons (or checkboxes when several
  may go), "Answer"; the message box placeholder becomes "Or type an answer"; an answer that is not a
  choice says "That is not one of the choices." when the model insists.
- Availability: master.
- Evidence: A/Waiting.tsx:90-151 (QuestionCard); A/Composer.tsx:255-276; A/connection.ts:416-426,
  177 (questions: true).
- Tests: T/AssistantTrust.real-element.test.tsx ("a question answered by typing resolves it...",
  "answers a question with its radios and Answer", "keeps an answered question's sentence in the
  log"); T/QuestionCard.test.tsx (component test).

### ai.failures -- understand a failure and retry

- User can: read why a message failed in plain words (no key, key rejected, provider error, paused,
  out of credit, tool failed, canceled, approval stale, history unavailable...), whether anything
  changed, and retry.
- UI: failed turn row with warning glyph; "Send again" (arrow icon), "AI provider..." button, or both;
  "Nothing changed."; a failure before any chat shows as a notice.
- Availability: master.
- Evidence: A/Conversation.tsx:292-349 (EndRow); A/words.ts:332-415 (endWords by code);
  A/connection.ts:308-362.
- Tests: T/AssistantConversation.real-element.test.tsx ("words a provider failure from its code...",
  "leaves a failure behind on New chat...", "offers Send again and setup together...", "follows a
  failure and its Send again to the foot..."); T/ElementErrorCodes.real-element.test.tsx.

### ai.background-runs -- keep working with the panel closed

- User can: close the Assistant while a message runs; a request that needs them shows a dot on the
  rail button and a lasting notice with "Open"; a finished turn gives one notice listing its changes
  with "Undo" (or "Open" for an answer). Screen readers hear Working / Answer ready / Waiting.
- UI: rail "Assistant" dot ("Waiting for you"); bottom notice.
- Availability: master.
- Evidence: A/away.ts:26-97 (watchWaiting); A/connection.ts:270-297 (noticeAway), 317-323;
  graphty/src/workspace/frame/Rail.tsx:70,112.
- Tests: T/AssistantTrust.real-element.test.tsx ("closing the panel leaves a run running; its request
  shows the rail dot and a lasting notice", "a change landing with the panel closed gives one notice
  with Undo", "an answer landing with the panel closed gives a notice with Open", "says Working on a
  slow run...", "says a request waits on the reader once...", "brings a waiting request back after a
  reload").

### ai.log-follow -- long chats scroll sensibly

- User can: scroll up to read while it keeps writing; jump back down; scroll by keyboard.
- UI: "Jump to newest" button over the log when scrolled up; log is one Tab stop (arrows, Page keys).
- Availability: master.
- Evidence: A/Conversation.tsx:639-767.
- Tests: T/AssistantConversation.real-element.test.tsx ("offers Jump to newest...", "stays at the foot
  when a taller composer shortens the log", "follows failures sent again...").

### ai.copy-chat -- copy the chat as text

- User can: copy the whole open chat to the clipboard: a heading (title, graph, counts, provider,
  model, effort, scope, time), each turn with its steps, and a "For support:" section with every call
  as it ran.
- UI: "Copy chat" icon in the panel header (shown once the chat has messages); notice "Chat copied".
- Availability: master.
- Evidence: A/AssistantPanel.tsx:102-150; A/transcript.ts (chatText, "For support:" at line 179).
- Limits: clipboard only; no file download, no share link, no import.
- Tests: T/AssistantConversation.real-element.test.tsx ("...Copy chat copies the whole chat with
  them"); T/AssistantSteps.real-element.test.tsx ("copies each step as the panel says it...");
  T/transcript.test.ts (unit).

### ai.exports-saved -- files the assistant makes are downloaded

- User can: ask for an export, a picture or a short video, and get it as a download named
  `<project>_<format>.<ext>`, even with the panel closed.
- UI: browser download.
- Availability: master.
- Evidence: A/connection.ts:77-89 (ai-export-ready to saveBlob); F/data.ts:528 (export_graph);
  F/project.ts:382-497 (capture: screenshot, animation, cancel, stop).
- Tests: T/AssistantConversation.real-element.test.tsx ("saves what the assistant exports once, named
  from the project and the format").

## 4. Chat history

### ai.history -- chats saved per project

- User can: come back to a project (after a reload) and find its chat; a new project, even on the
  same sample, starts empty.
- UI: automatic.
- Availability: master.
- Evidence: A/connection.ts:175 (history browser, byProject).
- Limits: kept in this browser's IndexedDB, unencrypted; not saved in the project file, not synced.
- Tests: T/AssistantConversation.real-element.test.tsx ("reopens a saved conversation after a reload",
  "starts an empty chat when the same sample opens again after Back to start").

### ai.chat-list -- switch, rename and delete chats

- User can: list this project's chats (newest first, with dates), open one, rename one, delete one.
- UI: the header title button (chat title, or a history icon for a new chat; named "Chats" with a
  count) toggles the "Chats" list in place of the log; each row: open button (check on the open
  chat), date, "..." menu > "Rename" (F2) / "Delete" > "Delete this chat?" "Delete" / "Keep it"; Esc
  returns to the log. An empty rename returns the title to the chat's first words. Names up to 100
  characters.
- Availability: master.
- Evidence: A/AssistantPanel.tsx:256-298; A/ConversationList.tsx:50-167 (row), 189-302 (list); A/chats.ts:25-65.
- Limits: no search, no sort or filter, no pin, no move between projects.
- Tests: T/AssistantConversation.real-element.test.tsx ("lists chats newest first, opens one, deletes
  one on a confirm, and Esc returns", "shows only the open chat's title while closed...", "renames a
  chat by F2 and Enter...", "renames by the menu...", "confirms a delete with focus on Keep it...",
  title truncation tests); T/ElementErrorCodes.real-element.test.tsx (cannot open or delete).

### ai.new-chat -- start a new chat

- User can: start an empty chat; the draft, scope and last failure are cleared.
- UI: "New chat" (+) icon in the panel header.
- Availability: master.
- Evidence: A/AssistantPanel.tsx:306-330.
- Tests: T/AssistantConversation.real-element.test.tsx ("lists a new chat before its first message as
  a checked New chat row...", "leaves a failure behind on New chat...").

## 5. Voice

### ai.talk -- speak instead of typing

- User can: talk to the assistant; a short click latches and ends when they stop talking, a press
  held over 300 ms is push-to-talk; the words appear in the message box as heard.
- UI: microphone "Talk" button in the message box row (becomes "Stop talking"); Shift+Mod+Space from
  anywhere opens the panel and starts listening; Enter or Space on the button. Lines under the box:
  first use says where speech goes ("Speech goes to your browser's maker." or "Speech goes to
  <provider>."), "Heard nothing.", microphone errors ("Allow the microphone to talk.", "No microphone
  found.", "This browser cannot take speech here.", ...).
- Availability: master.
- Evidence: A/Talk.tsx:22 (300 ms), 67-268; D/commands.ts:77-89 (assistant.talk, Shift+Mod+Space);
  A/words.ts:890-925; A/connection.ts:178 (voice review on, output off);
  graphty-element/src/ai/AiManager.ts (AiVoiceOptions: input auto = browser recognition, else
  provider transcription).
- Limits: the button is hidden where the browser and provider cannot take speech; no spoken replies
  (output off); language is the page's; no microphone level meter; one press listens up to 60 s.
- Tests: T/AssistantTrust.real-element.test.tsx ("Shift+Mod+Space opens the panel from anywhere and
  starts listening", "holds Talk's place...", "a click on Talk latches...", "Stop talking goes back to
  Talk at once...", "a press ending while a later one listens...", "a press that heard nothing says
  so"); T/AssistantConversation.real-element.test.tsx ("drops a Talk press the setup screen has no
  Talk to take").

### ai.talk-send -- send spoken words automatically or review first

- User can: choose whether what Talk heard is sent when they stop talking (default) or waits in the
  box for editing; sent spoken messages show a microphone glyph.
- UI: Options cog > "Send when I stop talking" check item.
- Availability: master.
- Evidence: A/Composer.tsx:176-184,305-314; D/provider.ts (sendSpoken); A/Conversation.tsx:445-458.
- Tests: T/AssistantTrust.real-element.test.tsx ("with Send when I stop talking off...", "by default
  sends what Talk heard...", "Send when I stop talking in the options takes effect on the next
  press...", "counts a message sent by Talk as spoken").

### ai.talk-pointing -- point while you talk ("color this")

- User can: hover nodes while talking; the nodes pointed at (and the selection when talk started)
  go with the spoken message, so "this" means the node under the pointer.
- UI: hover the graph while Talk listens.
- Availability: master.
- Evidence: graphty-element/src/ai/voice/pointing.ts:1-50; A/Talk.tsx:113-130; A/Composer.tsx:243-256.
- Limits: up to the facts-block cap of nodes; nodes only, not edges.
- Tests: none in the app (element: graphty-element/test/ai/voice/pointing.test.ts, not the app UI).

### ai.xr-voice -- assistant in VR or AR

- User can: in an immersive session (toolbar Mode > VR or AR), hold B or Y (or a wrist orb with
  hands) to talk, press A or X to approve or deny a held change, point with the controller rays, and
  see approval, question and answer cards in the scene.
- UI: headset controllers; entered from the app's Enter VR / Enter AR.
- Availability: master (element-driven; works only after the Assistant was set up in this page).
- Evidence: graphty-element/src/ai/voice/xr.ts:1-40; graphty-element/src/config/XRConfig.ts:121-150;
  graphty/src/workspace/toolbar/commands.ts:64-93 (Enter VR/AR).
- Limits: spoken answers are off (app sets output "off"), so answers appear only as cards; the app
  sets no XR assistant options.
- Tests: none in the app.

## 6. What a reader can ask for in words

All of these run through the message box (or Talk). They are graphty-element's generated tools,
offered to the model; the app adds no tool of its own. Changes are one undoable step per message and
show as change lines (ai.change-lines). Core tools are always offered; the rest load when the
model's `catalog` search names them (graphty-element/src/ai/tools/toolset.ts:17-32,631-670).
App-level browser tests drive these only through the mock provider's scripted calls; real-model
behavior is tested in graphty-element/test/ai/llm-regression (not the app UI).

### ai.nl-query -- ask about the data

- "How many...", "which...", "what values...": overview, one node, neighbors, find, attributes,
  histogram, statistics, count. Answers come with result chips.
- Evidence: F/query.ts:107-380.
- Tests: T/AssistantConversation.real-element.test.tsx ("says what each step did: what it counted...
  what it searched for"); T/AssistantTrust.real-element.test.tsx (chips).

### ai.nl-catalog -- ask what graphty can do

- "What layouts are there?", "find community algorithms": searches and describes algorithms,
  layouts, formats, palettes, scales, style channels, camera views, settings and tools.
- Evidence: F/catalog.ts:254-364.
- Tests: none in the app.

### ai.nl-style -- style by words

- "Color the Medici red", "size nodes by degree", "highlight...", "hide the value X", "show a
  legend", "explain the style": add, update, get, remove, move, encode by data, apply an algorithm's
  suggestion, highlight, hide_value, clear its own layers, list, legend, explain. Results are ordinary
  style layers ("Open layer").
- Evidence: F/style.ts:714-1022.
- Tests: T/AssistantConversation.real-element.test.tsx ("...what it colored...");
  T/AssistantTrust.real-element.test.tsx (Open layer, Undo).

### ai.nl-layout -- arrange by words

- "Use a circular layout", "lay out just these", "pin this node": set (any catalog layout and engine),
  scope, pin, unpin, set_positions.
- Evidence: F/layout.ts:57-213.
- Tests: none specific in the app.

### ai.nl-algorithms -- run analyses by words

- "Find communities", "rank by PageRank": run any catalog algorithm with checked options; read,
  rerun, cancel or remove runs. Slow runs ask first (gate "slow").
- Evidence: F/algorithms.ts:264-396.
- Tests: T/AssistantTrust.real-element.test.tsx (Open run, removed run, run that painted nothing).

### ai.nl-filter -- filter by words

- "Show only edges over 0.5", "hide...", "keep neighbors of...", "clear the filter": show_only,
  hide, clear, range, keep_neighbors, context; plus hide and show elements, without deleting.
- Evidence: F/filter.ts:75-188; F/view.ts:348-369 (hidden).
- Tests: T/ShowInTable.real-element.test.tsx ("lists the reply's rows under a filter...").

### ai.nl-select -- select by words, sets and notes

- "Select the servers", "add their neighbors", "save this as a set", "note on X": select set, add,
  remove, clear, neighborhood, save_as_set; named sets (create, combine, path, rename, redefine,
  members, remove, restore, list); notes pinned to elements.
- Evidence: F/select.ts:71-143; F/sets.ts:69-374.
- Tests: T/AssistantTrust.real-element.test.tsx (selection lines).

### ai.nl-edit-data -- change the data by words

- Add, update, remove nodes and edges; expand; delete all (held for approval when large or
  irreversible). Columns: list, values, rename, set type or role, compute a new column, score,
  group table, collapse and expand groups, hide, label_value. Sources: list, remove, generate a
  graph, download a sample dataset, fetch from a network source (held). Data issues: list.
- Evidence: F/data.ts:127-305; F/columns.ts:52-470.
- Tests: T/AssistantTrust.real-element.test.tsx (held removal, whole-graph delete).

### ai.nl-import -- load data by words

- Import a document pasted into the message, or a URL the reader typed in the message; replacing a
  graph that has data, and fetching from the network, are held for approval.
- Evidence: F/data.ts:308-383 (only URLs in the reader's own text; the app sets no allowImportUrl).
- Tests: none specific in the app.

### ai.nl-export -- export, picture and video by words

- Export the graph in a catalog format, take a screenshot, record a short video or a saved tour;
  files download (ai.exports-saved).
- Evidence: F/data.ts:528; F/project.ts:382-497.
- Tests: T/AssistantConversation.real-element.test.tsx ("saves what the assistant exports once...").

### ai.nl-view -- camera and views by words

- 2D or 3D, move the camera, zoom to nodes, fit; save, restore, rename, remove and list saved views;
  list, save and play tours.
- Evidence: F/view.ts:63-330.
- Tests: none in the app.

### ai.nl-time -- timeline by words

- Time status, choose the time field, window, step, seek, play, pause; conditions list, add, update,
  remove, clear, reorder steps.
- Evidence: F/timeline.ts:39-304.
- Tests: none in the app.

### ai.nl-project -- project settings and background picture by words

- Change project settings and record reading settings (id, label, endpoint, weight columns,
  directed), rename the project or a run, project status; generate a background picture with the
  provider's image model (Google or OpenAI only), always asked first with its cost.
- Evidence: F/project.ts:124-313; graphty-element/src/catalog/ai.ts:299-323 (image models and costs);
  A/words.ts:602-609 (paid line).
- Limits: no pictures with Anthropic.
- Tests: none in the app.

### ai.nl-immersive -- enter VR or AR by words

- Enter or exit VR/AR, ask whether it is supported.
- Evidence: F/project.ts:498-530.
- Tests: none in the app.

### ai.nl-shaders -- shaders by words

- List, get, check, add, replace, remove project shaders; model-written shader text waits for the
  reader's approval before it runs.
- Evidence: F/shaders.ts:17-81.
- Tests: none in the app.

### ai.nl-undo -- undo and redo by words

- "Undo that", "redo", "what did you just do".
- Evidence: F/undo.ts:42-107.
- Tests: none in the app (button Undo is tested, see ai.undo).

---

## Feature count

52 features: 3 door and setup, 9 provider and keys, 18 chatting, 3 history, 4 voice, 15 natural
language capability groups.

## Near-misses

Things a user might expect here that the app does not offer:

- No way to see how many tokens a message used, or its cost (except the picture cost in an approval).
- No setting for when to be asked: no "ask before every change" and no "never ask"; only the
  element's built-in limits hold a change.
- No way to edit the assistant's instructions or give it standing context (system prompt is the fixed
  `MODEL_INSTRUCTIONS`).
- No spoken replies (text to speech), no choice of voice or speech language, no live speech-to-speech
  conversation, no microphone level meter.
- No hold-a-key-to-talk while the graph is focused (only Shift+Mod+Space and the button).
- No chat export to a file or import from one; Copy chat copies text only. Chats are not saved in
  the project file and do not follow the project to another browser or device.
- No search, filter or pin in the chat list; Delete all chats is all projects at once.
- No in-browser model (WebLLM) and no keyless option: an account with Google, OpenAI or Anthropic is
  required.
- No custom endpoint, proxy, self-hosted or other provider (Azure, OpenRouter, Ollama, Mistral...).
- No temperature control.
- No encrypted key storage (keys are obscured, not encrypted); no passphrase.
- No "test this key" before the first message.
- No message editing, branching or regenerating an earlier turn; Send again exists only on the newest
  turn.
- No markdown, tables, links or images in replies.
- No attachments (a file or image dropped into the chat); data must be pasted as text or a URL typed.
- No web search or reading a web page in answers.
- No per-turn "thumbs up or down" feedback.

Things graphty-element can do that the app does not expose:

- Approval policy: `approvals: "writes"`, per-tool `ask`, or a policy function
  (graphty-element/src/ai/AiManager.ts, AiManagerConfig.approvals); `gate` limits or `gate: false`.
- Helpers (`agents`, a `delegate` tool with roles, each on its own provider and model) and plans
  (graphty-element/src/ai/agents.ts, plans/delegate.ts).
- Hosted tools: web search, web fetch and in-page code execution (`tools`,
  graphty-element/src/catalog/ai.ts:330 AI_HOSTED_TOOL_IDS; tools/hosted.ts, tools/runCode.ts) and
  `getAiCapabilities()`.
- WebLLM in-browser models (Llama, Phi, Qwen, SmolLM, Hermes; graphty-element/src/catalog/ai.ts:228-272,
  providers/WebLlmProvider.ts); the app filters it out (A/AiProviderSection.tsx:43).
- `toolProfile: "small"` and the older hand-written `toolset: "commands"` (CommandRegistry, commands/).
- `temperature`, provider `baseUrl` and custom `fetch` (providers/types.ts:90-117), custom
  `providerInstance`.
- Voice: `output` text to speech (voice/SpeechOutput.ts), `mode: "live"` speech-to-speech
  (voice/LiveSession.ts, engine/tanstack/live.ts), `language`, `voiceName`, `holdKey`, `push:
"toggle"`, `maxPressSeconds`, `speechLevel`, `silenceSeconds`, a separate `transcription`
  provider, spoken approve and deny words (`replies`), `say` for outcomes, `stopAiSpeech()`,
  `endAiLive()`, the `ai-voice-level` event; XR assistant options (`XRAiConfig`: buttons, wrist orb,
  labels).
- Passphrase-encrypted key storage (`ApiKeyManager.enablePersistenceWithPassphrase`,
  keys/deriveKeyFromPassphrase.ts) and a custom `encryptionKey`.
- `exportAiConversation(id)` in the published `graphty-ai-conversation` v1 JSON format
  (conversation/formats/, graphty-ai-conversation.v1.schema.json), `listAiConversations` options,
  `clearAiHistory({ database })`, memory-only history.
- `retryLastAiCommand()`, token usage on results (`AiTokenUsage`), `allowImportUrl` to admit URLs the
  reader did not type, consumer commands offered as `app_<name>`, `apiKeys` for several providers at
  once.
