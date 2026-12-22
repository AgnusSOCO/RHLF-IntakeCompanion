# RHLF Live Intake Assistant

Live conversion intelligence for Richard Harris Law Firm's intake team:
transcribes RingEX calls in near-real-time (English + Spanish), coaches the
agent toward a signed retainer on the first call, guards compliance in
milliseconds, and grades every call automatically after hangup.

Three layers:

- **During the call** — transcription, firm-approved objection responses,
  instant risk flags, compliance guardrails (fee quotes, outcome promises,
  case valuations, legal conclusions — bilingual), close prompts when the
  caller is ready, multi-passenger scan, TCPA consent tracking.
- **After the call** — AI summary + structured fields, auto-QA scorecard with
  hard compliance gates, conversation metrics (talk ratio, dead air,
  interruptions), outcome classification, and a TCPA-safe follow-up cadence —
  every claim anchored to verbatim transcript evidence.
- **Supervisor surface** — live fleet monitoring, whisper coaching, a ranked
  QA review queue with transcript-anchored drilldowns, and raise-hand alerts
  from agents mid-call.

## Architecture

```
Caller <-> RingCentral desktop app (unchanged)
              | RingCentral playback        | agent headset mic
              v                             v
        +-------------------------------------------+
        | IntakeCompanion.exe (Windows, this repo)  |
        +-------------------------------------------+
              | binary PCM frames over WSS (/audio)
              v
        +-------------------------------------------+
        | server/ (Node/TypeScript)                 |
        |  RingEX webhook -> CallTracker            |
        |  Deepgram live STT  (2 streams/call)      |
        |  ObjectionEngine  (approved playbook)     |
        +-------------------------------------------+
              | JSON over WSS (/ui)
              v
        Agent UI — embedded in companion via WebView2,
        or standalone at https://<server>/ui/?extensionId=..&token=..
```

Agents keep answering calls in the RingCentral app. The companion only
captures while the backend reports an active call for that extension — no
off-call audio is recorded.

## Components

| Path | Purpose |
|---|---|
| `server/` | Node/TS backend: webhook ingestion, call tracking, per-call STT pipelines, objection detection, UI broadcast. Currently deployed on Railway: `https://rhlf-intake-assistant-production.up.railway.app` |
| `server/ui/` | React + Vite + Tailwind agent sidebar (shadcn-style components). Builds to `ui/dist`, served by the backend at `/ui/` and embedded in the companion via WebView2 |
| `server/playbook/playbook.json` | Firm-approved bilingual objection responses — seed data only, requires attorney review |
| `desktop/src/IntakeCompanion/` | C#/.NET 8 Windows tray app: process-loopback capture of RingCentral audio (Win build 20348+, endpoint-loopback fallback on Win10) + mic capture via NAudio |

## Setup

### Server

Deployed to Railway (`railway up` from `server/`). Env vars on the service:

- `DEEPGRAM_API_KEY` — required for transcription
- `LLM_PROVIDER` — `anthropic` (default on Railway) or `openai`
- `LLM_API_KEY` + `LLM_BASE_URL` + `LLM_MODEL` — AI assist for questions/objections
  not covered by the playbook. Anthropic: `LLM_BASE_URL=https://api.anthropic.com`,
  `LLM_MODEL=claude-haiku-4-5`. For `openai`, any OpenAI-compatible endpoint works
  (e.g. Groq `https://api.groq.com/openai/v1`, `llama-3.1-8b-instant`). Without a
  key, only the deterministic playbook runs.
- `AGENT_TOKEN` — shared PoC token; works for any extension that hasn't been paired
- `AGENT_TOKENS` — optional per-extension tokens: JSON `{"101":"tok","102":"tok2"}` or CSV `101:tok,102:tok2`. When set for an extension, it overrides everything else.
- **Agent pairing (preferred)** — dashboard Live calls → "Pair agent" mints a
  one-time 6-digit code (`POST /api/admin/pair`); the agent enters it in the
  companion setup dialog (or `--code 123456`), which exchanges it for a durable
  per-extension token (`POST /api/pair/exchange`). Once an extension is paired
  the shared `AGENT_TOKEN` no longer authenticates it — each paired agent is a
  distinct identity for history, dispositions, and dashboard attribution.
- `DATABASE_URL` — Postgres connection string (Railway Postgres plugin auto-provides it via `${{Postgres.DATABASE_URL}}`). Persists agents, call records, transcripts, summaries, coverage and feedback across deploys. Without it the service runs in-memory only.
- `ADMIN_TOKEN` — gates the admin surface for supervisor monitoring / dashboards
  (dev default `dev-admin` with a boot warning — set it in production).
  The built-in supervisor console lives at `/ui/?admin=<ADMIN_TOKEN>`. API:
  - `GET /api/agents` — live fleet snapshot + stored agents (name, companion connected, UI clients, active call, paused)
  - `GET /api/calls?limit=N` — recent call records: duration, segment/suggestion counts, feedback tallies, intake coverage, post-call AI summary + fields + coaching note
  - `GET /api/performance` — per-agent aggregates (calls, avg duration, suggestions, helpful %, avg intake coverage)
  - `wss://…/admin?token=…` — every agent event (transcripts, suggestions, checklist, flags, call lifecycle) tagged with `extensionId`
- `DEV_EVENTS=1` — enables `POST /dev/call-event` for testing without RingCentral; unset when real RC credentials are wired
- `DG_ENDPOINTING` — Deepgram endpointing in ms (default 300; Deepgram recommends 100 for code-switched EN/ES streams)
- `DISCLOSURE_NUDGE=1` — opt-in live recording-disclosure nudge (most firms disclose in the IVR; the call record always tracks disclosure either way)
- `PUBLIC_URL` + `RC_*` — needed for real RingEX telephony events

Local dev:

```bash
cd server
cp .env.example .env   # fill in values
npm install
npm run dev
```

Minimum for a working PoC: `AGENT_TOKEN`, `DEEPGRAM_API_KEY`. RingCentral
credentials + `PUBLIC_URL` (e.g. an HTTPS tunnel) enable real call events.

### Agent UI

Open `https://rhlf-intake-assistant-production.up.railway.app/ui/?extensionId=<ext>&token=<AGENT_TOKEN>`
(or the same URL on your local server when running `npm run dev`).

Two tabs:

- **Live call** — transcript, guidance cards, intake checklist with an
  "ask next" hint, live risk flags (red = needs attention now, amber = context),
  repeat-caller badge, post-call summary + coaching note.
- **History** — the agent's own past calls, grouped by day (Today / Yesterday /
  date), filterable by range (Today / 7d / 30d / All) and full-text search
  (caller number, summary, transcript). Each row expands to fields, key
  moments, coaching, and the full transcript.

Agent-facing endpoint: `GET /api/history?extensionId=&token=&from=<ms>&to=<ms>&q=`
— scoped to the calling agent's extension only.

### Features during a call

- Speculative assist — suggestions start on stable interim transcripts, so
  playbook hits and AI drafts often land before the final transcript.
- Live flags — medical emergency, already-represented, minor involved, DNC
  requests, recorded-statement admissions, uninsured/hit-and-run, and similar
  signals surface as chips while the caller is still speaking.
- Compliance guardrails — deterministic bilingual scanning of everything the
  AGENT says: fee quotes, outcome promises, case valuations, statute-of-
  limitations answers and legal conclusions warn in milliseconds (severity
  violation/urgent/caution) with corrective playbook phrasing. Zero-dollar /
  contingency education stays clean by design.
- Close prompts — buying-signal detection + intake coverage + call temperature
  drive either/or channel-choice close suggestions ("would text or email be
  easier?"). Hard gates: never before minute 3, never during emergencies or
  complaints, never after the agent already asked, max 2 per call with
  cooldowns. Multi-passenger scan prompts once for MVA intakes.
- TCPA consent tracking — latest signal wins, opt-outs override consent and
  can never be reverted by AI extraction.
- Recording-disclosure detection — the call record tracks whether disclosure
  was given; `DISCLOSURE_NUDGE=1` enables a live one-time nudge after 45s.
- Intake checklist — 11 standard PI fields fill in as they're covered; the
  first uncovered field surfaces a suggested question to ask next. Agents can
  correct any lead-sheet field inline — corrections are server-authoritative
  (`POST /api/field`) and override later AI extraction.
- Raise hand — one click (`POST /api/raise-hand`) alerts supervisors on the
  admin channel mid-crisis; no confirm dialog by design.
- Repeat-caller detection — the call banner shows "Called Nx before" when the
  number has prior records.
- Post-call — AI summary, structured fields, key moments, and a coaching note,
  all persisted and shown to the agent plus the dashboard.
- Dispositions — after the call the agent picks an outcome (Signed / Call back /
  Attorney review / Not qualified / Spam) via `POST /api/disposition`; the
  auto-classified outcome is highlighted as a suggestion, never a selection.
  Feeds the dashboard outcomes funnel.

### Post-call intelligence (automatic, every call)

Computed in the pipeline at finalize — 100% of calls, not a sampled audit:

- **Auto-QA scorecard** — weighted dimensions (compliance, discovery,
  empathy, conversion, process) with hard gates that auto-fail regardless of points:
  outcome promises, fee quotes, case valuations, legal conclusions. Every
  finding carries timestamped verbatim evidence. Outcome pass/review/fail.
- **Conversation metrics** — caller/agent talk ratio, response latency, dead
  air, interruptions, unanswered caller moments, speaking pace.
- **Outcome classification** — consultation-booked / needs-followup /
  not-qualified / spam / existing-client / dropped-unknown / incomplete, with
  confidence and reasons. Suggests the agent's disposition pick.
- **Follow-up cadence** — channel-aware, TCPA-safe attempt plan (text only
  where consent was captured, opt-outs hard-stop everything) with stop
  conditions, all evidence-anchored.
- **Conversion record** — asks made, close prompts shown, buying signals,
  violations, disclosure state — persisted per call for analytics.

### Supervisor console

`/ui/?admin=<ADMIN_TOKEN>` — QA review queue ranked by urgency (gate failures
first, then missed closes, then review/low scores), outcome-strip counts, and
per-call drilldowns: scorecard with evidence quotes, transcript, conversion
signals, conversation metrics, follow-up plan. The queue surfaces automatically:
gate fails, buying-signal-but-no-ask calls, low coverage, alert flags,
unhelpful suggestions, missing dispositions.

### Windows companion

CI builds the exe on every push that touches `desktop/` — grab the
`IntakeCompanion` artifact from the latest "Build Windows companion" workflow
run on GitHub. Or build locally:

```powershell
cd desktop\src\IntakeCompanion
dotnet publish -c Release
.\bin\Release\net8.0-windows\win-x64\publish\IntakeCompanion.exe
```

The companion is a **WinForms tray app** that can simply be double-clicked.
On first run a setup dialog asks for extension + agent token (server defaults
to the hosted backend) plus an optional display name shown in the dashboard;
settings persist to
`%APPDATA%\RHLF\IntakeCompanion\config.json`. Command-line args
(`--server/--extension/--token/--name/--process-name/--loopback-mode`) override
saved values and are re-saved.

Closing the window hides it to the system tray (right-click menu: status,
Open assistant, Pause/Resume capture, Exit). The window embeds the backend
agent UI via WebView2 — transcript and objection suggestions appear there
during calls. If the WebView2 runtime is missing it falls back to a
status/log panel (install the Evergreen runtime for the full UI).
It reconnects automatically if the backend restarts or the network drops,
and resumes capture mid-call.

Requirements: RingCentral desktop app running. Flags:

- `--loopback-mode auto|process|endpoint` — `process` captures only
  RingCentral's audio (requires Windows build 20348+, i.e. Windows 11);
  `endpoint` captures everything on the default output device (any Win10+) —
  degraded fallback, other apps' audio is captured too. `auto` (default) picks
  process when supported.
- `--process-name <name>` — RingCentral process name (default `RingCentral`;
  verify the real name on fleet hardware, e.g. `tasklist | findstr /i ring`).
- `--diag` — show all render/capture audio endpoints in a dialog and exit.

### Windows test results (desktop box, Win10 build 19045, no RingCentral)

Verified end-to-end: companion → backend over LAN WebSocket, `callStart`/
`callEnd` control, endpoint-loopback audio frames at real-time rate, capture
stop on call end.

- Process loopback is unavailable on build 19045 → endpoint fallback engaged
  automatically. **Process-loopback isolation still unverified — needs a
  Windows 11 (build 20348+) machine.**
- Test box had no active microphone endpoint — mic path compiles and fails
  gracefully but is unverified. Needs a headset.
- Endpoint loopback emits audio only while something renders on the device —
  silence produces no frames (acceptable; STT just sees a gap).
- Fixed during testing: `BufferedWaveProvider.ReadFully` must be `false` or the
  resampler stream never ends and the app emits silence at CPU speed (~MB/s
  instead of ~32KB/s).

### Without a real RingCentral account

Inject a synthetic call event to exercise the pipeline:

```bash
curl -X POST http://localhost:8080/dev/call-event -H 'content-type: application/json' -d '{
  "body": {
    "telephonySessionId": "s-test-1",
    "parties": [
      {"id": "p-1", "direction": "Inbound", "status": {"code": "Answered"},
       "owner": {"extensionId": "101"}, "from": {"phoneNumber": "+17025550000"}},
      {"id": "p-2", "direction": "Inbound", "status": {"code": "Answered"},
       "to": {"phoneNumber": "+17025550101"}}
    ]
  }
}'
```

(End it by posting the same event with `"code": "Disconnected"` on party p-1.)

## PoC validation checklist (Phase 1 gates)

- [ ] Process loopback isolates RingCentral audio on real fleet hardware
      (Windows build >= 20348 confirmed on every agent PC)
- [ ] Mic channel = the headset the agent actually uses (default comms device)
- [ ] `callStart` timing: does the pipeline capture the first words of the call?
- [ ] Assistant pause/mute semantics: RC app mute does NOT stop mic capture —
      companion `p` key / UI button is the pause control; firm must approve
- [ ] Hold, blind/attended transfer, call flip, supervisor listen/whisper/barge
      (playback channel may contain supervisor speech — suggestions suppressed
      when caller audio is ambiguous)
- [ ] Headset unplug, device switch, app restart, sleep/wake recovery
- [ ] Audio never assigned to the wrong call or captured off-call
- [ ] Companion failure never affects the live call

## Known PoC limitations

- Webhook delivery requires a public HTTPS endpoint; WebSocket transport or
  RingCentral subscription management can replace it later.
- Shared `AGENT_TOKEN` is PoC-only; use `AGENT_TOKENS` per extension or replace
  with SSO + per-agent auth before production.
- Transcripts + summaries persist in Postgres — raw audio is still never
  stored. A retention/deletion policy for transcript PII is needed before
  production rollout.
- `Gone` party status (transfers/monitoring joins) currently ends assistance;
  refine if mid-call transfers must keep assisting.
- RingCentral mute is client-side: verify on real hardware whether assistant
  must mirror it and how to detect it.
