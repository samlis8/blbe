# Interview controls, aligned bilingual answers, and local history

User-approved scope: make the current interview easier to control, keep bilingual
answers aligned, and let users explicitly save interview text on this device.
Keep the existing B-style panel, optional speech translation, answer-language
switches, typed questions without translation, and click-through behavior.

## Delivery and ownership

1. Main-process controls and persistence: main.js, preload.js, IPC policy,
   feature-queue normalization, settings defaults, and a small session store.
   Main owns answer IDs and saved snapshots. Stopping/priority replacement must
   abort active output, discard queued obsolete questions, and block late events.
2. Panel and settings: recent speech preview; edit-and-answer, stop, answer-latest;
   answer revision controls; local history with save/search/view/restore/export/delete;
   simple/natural English preference. Keep forms stable during timer/token updates.
3. Output pipeline: when both answer languages are enabled, stream Chinese first
   and derive English from that completed answer. Question translation remains
   independent. English-only answers stay direct. Failed Chinese generation does
   not start an unrelated English answer. Support shorter/example/term explanation.
4. Integration: focused behavior tests, actual Electron rendering and interaction,
   complete unit suite, independent review, scoped commit.

## Contracts

- All interview control requests carry the current sessionId. Main-generated
  numeric answer `id` accompanies all llm events; consumers target that exact
  item and ignore unknown/stopped items rather than comparing IDs globally.
- `ask` retains mode/text/source and accepts boolean `priority`.
- `stopAnswer(sessionId)` aborts the active generation and clears pending work;
  `llm:stopped {id, reason}` preserves partial content and ends busy state while
  discarding the renderer auto-answer queue (never draining obsolete questions).
  reason is user, superseded, or session-reset.
- `reviseAnswer({id, kind, term?}, sessionId)` uses the main-owned answer text.
  kind is shorter, example, or explain. Revisions are new answer entries.
- `llm:start` includes `waitingOutputs` for dependent English;
  `llm:output-start` marks that output as generating after Chinese completes.
- `saveSession({title}, sessionId)`, `listSessions({query})`, `getSession(id)`,
  `restoreSession(id, sessionId)`, `exportSession(id)`, `deleteSession(id)` are panel-only.
  Saved records contain version/id/title/savedAt, transcript, and answer items.
  No API keys, profile settings, or raw audio are persisted in these records.
- Restore reads and validates a record first, starts a new paused session, then
  restores main's prompt context and archive mirror, then sends `session:restored`
  with recordId/title/items/transcript. It does not auto-resume
  listening or replace current provider/profile settings. UI warns before
  replacing unsaved current content. Saved history is not automatically rewritten.
- Files remain under a fixed userData subdirectory with generated IDs, private
  permissions and atomic writes. Export uses a native save dialog. Corrupt files
  remain untouched and produce a readable error. No automatic saving/uploading.
  The archive is separate from the 200-turn prompt ring; bounded file/text sizes
  must produce a clear limit error instead of silently dropping older history.
- `englishStyle` is simple (default) or natural. Dependency/rewriting instructions
  constrain the model but are not a guarantee of semantic accuracy.

## Acceptance evidence

- Stop/replace/reset drop late tokens and completion events; new questions still
  run and successful/partial prior content remains visible.
- Speech preview and correction work independently of automatic triggering;
  editing text during incoming speech does not overwrite the user's draft.
- Chinese and English-only switches, translation failure, dependency failure,
  cancellation and output timeouts have regression coverage.
- History persists across store instances, rejects invalid IDs/path traversal,
  does not write before explicit save, safely displays text, supports search,
  export and restore without auto-starting capture or exposing private settings.
- Electron covers hover input anchoring, narrow/minimum-size panels, stable
  editor/history interactions, bilingual waiting states and no translation for
  typed questions. Provider tests use mocks, not paid calls.

AI debrief/scoring, mock interviews, multi-job profiles, virtual microphones and
cross-device sync are outside this increment. Source execution needs a restart;
distributed installers need rebuilding. Docker is not involved.

## Verified delivery

- Full unit/integration suite: 426 passing tests.
- Isolated native Electron panel: 23 passing check groups, including correction
  drafts during incoming speech, stop/late-event isolation, bilingual waiting,
  revision controls, history save/search/view/export/confirmed restore/delete,
  minimum-size scrolling, and skipped-request lock recovery. Renderer errors: 0.
- Reviewed actual wide and narrow screenshots. The existing B-style answer panel,
  0.92 background, input anchor and notice sizing remain covered by regression checks.
- Independent release review found no blocking correctness or security issues.
- These checks use simulated provider/audio events. No paid provider requests,
  real-device audio validation, installer build, app restart, or push was performed.
