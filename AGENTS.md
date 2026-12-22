# RHLF IntakeCompanion — agent knowledge

## Verification commands
- `cd server && npm run typecheck` — server typecheck (tsc --noEmit)
- `cd server && npx vitest run` — full server test suite (390+ tests)
- `cd server/ui && npx tsc --noEmit` — UI typecheck
- `cd server/ui && npm run build` — UI bundle build (also validates compile)
- Desktop (C#/.NET 8 WinForms) can only build on Windows with dotnet SDK — not verifiable on macOS.

## Architecture in one paragraph
RingCentral webhook → `server/src/ringcentral/callTracker.ts` → `hub.ts` starts a per-call `CallPipeline` (`server/src/audio/pipeline.ts` — the heart). Pipeline runs two Deepgram streams (caller channel 0 / agent channel 1), deterministic per-final scans (fastFlags, compliance, close/buying signals, playbook objections) in milliseconds, plus a 12s LLM extraction pass for checklist/fields/nudges/score. Everything fans out over WebSocket to the agent UI (`/ui`), the desktop companion (`/audio`), and admin (`/admin`). At finalize: summary + deterministic post-call analytics (`assist/qa.ts`, `assist/conversationMetrics.ts`, `assist/disposition.ts`, `assist/followup.ts`) persisted via `store.ts` (Postgres JSONB columns) and broadcast.

## Authority rules that must not regress (test-covered)
- TCPA consent: the deterministic per-final scanner is authoritative once set; LLM extraction must never overwrite `consent_to_text` afterwards.
- Agent field corrections (`setField` / POST /api/field): human edits are authoritative; extraction never reverts them.
- Close prompts: never into alert flags, never before minute 3, never after the agent already asked, max 2 per call with 4-min cooldown.
- Compliance scanner is for AGENT speech only; caller speech is never scanned for violations.
- `duration` in TranscriptEntry is MILLISECONDS (converted from Deepgram seconds at capture). Deepgram-native `start`/`duration` in stt.ts are seconds.

## Tuning knobs (env)
- `DG_ENDPOINTING` (default 300): Deepgram officially recommends 100ms for code-switched multilingual streams (`language=multi`). Evaluate 100 vs 300 per deployment.
- `DISCLOSURE_NUDGE=1`: opt-in live recording-disclosure reminder after 45s. Detection + QA data run regardless; most firms disclose in the IVR.
- `DEV_EVENTS=1`: enables POST /dev/call-event for local call simulation.
- LLM: `LLM_PROVIDER` (anthropic|openai-compatible), `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`. Anthropic path uses prompt caching with static system prompts (Haiku 4.5's 4096-token cache minimum is currently NOT met by prompt sizes — caching is correctly wired but inactive until prompts grow or the model changes).

## Known unaudited issues — desktop companion (C#, verified by code reading only, needs Windows build)
1. `BackendSocket.ReceiveLoop` parses each `ReceiveAsync` result as a complete JSON message — no EndOfMessage/fragmentation handling. Fragmented control frames would throw and drop the connection. Low probability (small messages) but real.
2. Silence-dropping: when the captured endpoint/process renders no audio, NO frames flow to Deepgram. Deepgram endpointing depends on in-stream silence, so caller finals can be delayed during quiet stretches. Fix direction: wall-clock silence injection (emit 100ms zero-PCM frames on the caller channel when no chunk has arrived for ~500ms). The mic channel continuously produces ambient frames in practice.
3. ~~Companion reconnect mid-call~~ FIXED server-side: startPipeline now no-ops when it already serves the session, so reconnects and duplicate webhook events can't destroy accumulated call state (was the highest-severity find — previously a mid-call socket blip wiped the pipeline).

## Swarm/orchestration notes
- Test env vars live in `server/vitest.config.ts` (`LLM_API_KEY=test-key`, `DISCLOSURE_NUDGE=1`) because config.ts snapshots env at import time and ESM hoisting makes per-file assignments useless.
- The pipeline test harness (tests/pipeline.test.ts) mocks stt.ts + ai.ts at module level and drives everything through injected transcript finals + fake timers — use it for any pipeline behavior test.

## End-to-end simulation without telephony or API keys

`DEV_EVENTS=1` enables `POST /dev/call-event` which injects RAW RingCentral
webhook-shaped events (NOT simplified ones):

```json
{"body":{"telephonySessionId":"sim-001","parties":[
  {"id":"p1","owner":{"extensionId":"101"},"status":{"code":"Answered"},"to":{"phoneNumber":"+17025550001"}},
  {"id":"p2","status":{"code":"Answered"},"from":{"phoneNumber":"+17025551234"}}]}}
```

End with the same shape but agent party `status.code = "Disconnected"`.
This drives the full chain: tracker → pipeline start → field edits → finalize →
store. Verified round trip: `/api/field` returns 200 during a live sim call,
409 when no call is active.
