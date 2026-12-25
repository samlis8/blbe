# Blbe architecture hardening

Baseline: `8b5a651`, clean worktree, 360 passing tests.

## Behavior to preserve

- Listening disables health checks; diagnostics never pause or resume listening automatically.
- Translation and reference answers remain independently configurable and default to Chinese.
- Provider/model defaults, OpenRouter fallback, Replicate canonical output, microphone retries,
  system-audio confirmation, session reset, and IPC window permissions remain intact.
- No migration of user settings, paid provider calls, or live app restart is needed for implementation.

## Implementation boundaries

1. Fix settings response ordering and separate saving from asynchronous capture reconfiguration.
   Verify overlapping language/provider edits and preserve synchronous close-time persistence.
2. Consolidate main-process provider metadata, add Groq STT UI parity, and narrow the LLM interface.
   Reuse OpenAI/Azure message and stream helpers without merging their authentication paths.
3. Make segmented transcription own fatal/temporary failure behavior and bounded audio scheduling.
   Preserve FIFO and existing two-channel/early-transcription semantics under normal load.
   Overload rejects new audio with a visible warning; it does not silently replace accepted work.
4. Extract capture transition ownership and health orchestration from main; extract the settings
   health section. Reuse one answer probe per diagnostic run for providers without a read-only
   authentication probe. Preserve history/live run isolation and stop/retry cancellation.
5. Bound pending answer requests and enforce a total output deadline alongside inactivity timeout.
   Preserve accepted FIFO requests; report capacity rejection explicitly.
6. Run focused regressions, full tests, isolated Electron interaction checks, and independent review.
   Commit only this scoped change. Report provider/device validation separately from local checks.

## Ownership

- Provider worker: provider config, LLM helpers/interface, store/IPC metadata, settings field metadata.
- Transcription worker: segmented transcriber, error classification, bounded scheduling and tests.
- Primary: main integration, capture controller, health controller/section, settings ordering,
  answer queue/deadline, integration tests and native Electron verification.
- Release reviewer: read-only final correctness, cancellation, security and scope review.

## Completion evidence

- Full suite: `npm test`, 387/387 passing (baseline 360); includes settings response ordering,
  independent output toggles, absolute generation deadline, queue limits, fatal/transient
  transcription errors, early-result fallback, cancellation, drain, and capture transitions.
- Native Electron, with actual settings HTML/modules, preload, IPC boundary and health controller:
  seven interaction checks passed with temporary user data and no renderer errors. Checks cover
  historical run 9 followed by start/stop without a provider refresh, listening/paused guards,
  delayed settings responses, Groq speech key field, independent output toggles, Ollama URL
  persistence, and immediately closing the window after a text edit.
- Compatibility correction: retain `apiKeys.ollama` as the existing local server URL field.
  Replicate helper, LLM and stored defaults now read the same provider configuration.
- `node --check` on changed executable modules and `git diff --check` passed.
- Electron tests use mocked providers; no paid provider requests, real microphone/system-audio
  E2E, installed app replacement or Windows runtime validation was performed.
- Independent release review passed with no blocking findings. It covered capture and diagnostic
  lifecycles, IPC privacy boundaries, provider compatibility, bounded scheduling and cancellation.
- Load the new code by restarting Blbe. No settings migration, new dependencies, Docker restart
  or Docker image rebuild is required; distributing an installed build requires normal packaging.
