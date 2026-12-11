# AstroVani — The Cosmic Journey

A voice-first astrology experience. The user talks to **Jyotishi**, an AI Astrologer with a live avatar, who collects their
birth details, opens a Birth Sky, Kundli, Palmistry reading and Cosmic Thread timeline as the conversation moves, and can
hand the user to a **real human astrologer over a PSTN phone call** when the topic calls for it.

Built with React + TypeScript + Vite and Three.js (frontend), Node.js + Express + Zod (backend), Agora RTC and
Conversational AI, OpenAI, Murf TTS, Anam Avatar, and the Agora PSTN gateway with a Vobiz SIP trunk.

## What the app does

The journey has five chapters, all in one continuous Jyotishi session:

| # | Chapter | What happens |
|---|---|---|
| 1 | **Arrival** | The user starts with their voice. Jyotishi collects name, date, time and place of birth naturally; details appear as they are captured. The other chapters stay locked until the profile is complete. |
| 2 | **Birth Sky** | Animated Navagraha. Each planet is introduced in turn and glows while it is discussed. |
| 3 | **Kundli** | North Indian chart board with Lagna, Moon sign, nakshatra and Dasha. A Traditional Guidance panel (puja, mantra, gemstone, practice) follows the conversation per planet, and doshas are assessed against the calculated chart (Mangal/Manglik, Kaal Sarp, Pitru, Guru Chandal, Shani/Sade Sati, Grahan, Nadi). A dosha that is not indicated is reported as such and gets no remedies. |
| 4 | **Palmistry** | Camera capture with live validation, then heart, head, life and fate lines traced and explained. |
| 5 | **Cosmic Thread** | Vimshottari Dasha timeline with career, relationships, remedies and gemstone branches the user can ask about. |

Also included:

- **Human astrologer handoff.** When the user asks for a person, or wants to book a puja or buy a gemstone (which the
  app cannot do), Jyotishi offers an astrologer. After the user's consent, the backend phones an astrologer, a briefing
  agent summarises the user and their request, the astrologer presses 1, and the call is moved into the user's session.
  Afterwards the user can continue with Jyotishi. See [docs/astrologer-handoff.md](docs/astrologer-handoff.md).
- **Multilingual conversation** in English, Hindi, Tamil, Telugu, Marathi and Kannada, including mixed speech such as Hinglish.
- **Scope guard.** Jyotishi stays within astrology; booking, buying and practical details go to a human astrologer.
- **End Cosmic Journey** (or the × button, or a dropped session) resets the whole app to Arrival: form, chart, palm,
  guidance and transcript are cleared, because details are session-only.
- Sanitised Agora `/join` request logging in the backend terminal, plus TTS and Avatar diagnostics endpoints.

## Repository layout

```
backend/                 Express API (TypeScript, built with tsc)
  src/server.ts            routes (session, agent control, palm, handoff, PSTN webhook)
  src/config.ts            environment settings and CORS allow-list
  src/services/
    agoraConvoAi.ts        Conversational AI start/update, Jyotishi prompt, UI-signal rules
    languageGuide.ts       multilingual prompt rules
    profileExtractor.ts    birth details extracted from live transcript turns
    chartGenerator.ts      birth chart from real astronomical calculation
    birthLocation.ts       place -> coordinates + timezone
    palmVision.ts, palmTraits.ts   palm line analysis and wording
    agoraPstn.ts, handoff.ts   astrologer handoff
frontend/                React + Vite app
  src/App.tsx              journey orchestration, chapter lock, handoff and reset logic
  src/hooks/useAgoraSession.ts   Agora RTC, transcripts, data-stream UI signals
  src/scenes/              BirthSky, Kundli, Palm, CosmicThread scenes
  src/components/          Arrival form, guide panel, journey rail, astrologer handoff card
  src/lib/language.ts      language detection and translated chapter scripts
  scripts/                 MediaPipe and remedy-image setup
docs/astrologer-handoff.md   handoff: flow, env, nginx, webhook, troubleshooting
scripts/                 verification scripts (language, chart generator, Kundli geometry)
```

## Run locally

Developed on Node 22.

```bash
cp .env.example .env
# Fill in the Agora, OpenAI, Murf and Anam values (see Environment variables below).
# The astrologer handoff also needs the PSTN values (AGORA_PSTN_AUTH, AGORA_PSTN_SIP, VOBIZ_FROM_NUMBER,
# ASTROLOGER_NUMBERS, PSTN_WEBHOOK_SECRET, PSTN_PUBLIC_BASE_URL); without them the feature stays off
# and the rest of the app works normally.
npm install
npm run dev
```

| | URL |
|---|---|
| Frontend | `http://localhost:5173` |
| Backend health | `http://localhost:3000/api/health` |
| TTS diagnostics | `http://localhost:3000/api/diagnostics/tts` |
| Avatar diagnostics | `http://localhost:3000/api/diagnostics/avatar` |

`npm run dev` starts both the backend and the frontend. The frontend dev server proxies `/api` to the backend.
Agora RTC tokens are mandatory. Enable the Primary Certificate for the App ID in the Agora Console, set
`AGORA_APP_CERTIFICATE` in the server `.env`, and install the token library once with
`npm install agora-token -w backend`. The backend then issues a short-lived, per-channel RTC token for every join (the
browser, the guide agent, the avatar, the briefing agent and the phone leg), and tokens are renewed while a session
runs. The server refuses to start without the certificate or the library. See
[Agora token authentication](#agora-token-authentication).

Other commands:

```bash
npm run build            # backend (tsc) then frontend (tsc -b + vite build)
npm start                # run the built backend (node backend/dist/server.js)
npm run verify           # language and chapter-transition checks (npm run verify:language)
node scripts/verify-chart-generator.mjs
node scripts/verify-kundli-houses.mjs
```

Testing the astrologer handoff locally needs a public URL for the gateway webhook; see the handoff doc for the tunnel
instructions. Tunnels are for local testing only.

## Environment variables

`.env.example` documents every variable with comments. The groups:

| Group | Variables |
|---|---|
| App | `NODE_ENV`, `PORT` (default 3000), `FRONTEND_URL` (extra CORS origins) |
| Agora RTC + Conversational AI | `AGORA_APP_ID`, `AGORA_APP_CERTIFICATE`, `AGORA_TOKEN_TTL_SECONDS`, `AGORA_TOKEN_RENEW_LEAD_SECONDS`, `AGORA_AVATAR_TOKEN_TTL_SECONDS`, `AGORA_EVENTS_WEBHOOK_SECRET`, `AGORA_CUSTOMER_ID`, `AGORA_CUSTOMER_SECRET`, `AGORA_AGENT_UID`, `AGORA_AVATAR_UID`, `AGORA_AGENT_IDLE_TIMEOUT_SECONDS`, `AGORA_ASR_LANGUAGE`, `AGORA_AGENT_GREETING`, `AGORA_GREETING_INTERRUPTIBLE`, `AGORA_FORCE_GREETING_VIA_SPEAK`, `AGORA_ENABLE_UI_TOOLS` |
| OpenAI | `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_LLM_URL`, `OPENAI_VISION_MODEL` (palm analysis; defaults to `OPENAI_MODEL`) |
| Murf TTS | `MURF_API_KEY`, `MURF_VOICE_ID`, `MURF_LOCALE`, `MURF_MODEL`, `MURF_RATE`, `MURF_PITCH`, `MURF_SAMPLE_RATE`, `MURF_BASE_URL`, `MURF_EXTRA_PARAMS_JSON` |
| Anam Avatar | `ANAM_API_KEY`, `ANAM_AVATAR_ID`, `ANAM_SAMPLE_RATE`, `ANAM_QUALITY`, `ANAM_VIDEO_ENCODING`, `ANAM_EXTRA_PARAMS_JSON` |
| Reserved, not used yet | `MOCK_MODE` (only changes a label in `/api/health` and the startup log; the chart is always calculated) |
| Human astrologer handoff | `AGORA_PSTN_AUTH`, `AGORA_PSTN_SIP`, `VOBIZ_FROM_NUMBER`, `ASTROLOGER_NUMBERS`, `PSTN_WEBHOOK_SECRET`, `PSTN_PUBLIC_BASE_URL`, `RATE_SESSIONS_PER_IP_PER_HOUR`, `RATE_HANDOFF_PER_SESSION_PER_HOUR`, `RATE_HANDOFF_PER_IP_PER_HOUR`, `RATE_HANDOFF_GLOBAL_PER_HOUR`, `AGORA_PSTN_REGION`, `PSTN_RING_TIMEOUT_SECONDS`, `PSTN_ACCEPT_TIMEOUT_SECONDS`, `PSTN_MAX_CALL_SECONDS` |

The Anam and Murf values are read automatically: the avatar is enabled when both Anam values are set. The handoff stays
off until its required values are set. **Never commit `.env`** (it is git-ignored) or paste its values into chats or
issues; rotate any key that has been exposed.

### Murf schema used in the Agora start request

```json
{
  "tts": {
    "vendor": "murf",
    "params": {
      "api_key": "<MURF_API_KEY>",
      "base_url": "wss://global.api.murf.ai/v1/speech/stream-input",
      "voiceId": "<MURF_VOICE_ID>",
      "locale": "<MURF_LOCALE>",
      "rate": 0,
      "pitch": 0,
      "model": "FALCON",
      "sample_rate": 24000
    }
  }
}
```

### Anam schema used in the Agora start request

```json
{
  "avatar": {
    "vendor": "anam",
    "enable": true,
    "params": {
      "api_key": "<ANAM_API_KEY>",
      "avatar_id": "<ANAM_AVATAR_ID>",
      "agora_uid": "10001",
      "agora_token": "",
      "sample_rate": 24000,
      "quality": "high",
      "video_encoding": "H264"
    }
  }
}
```

## Deployment

Production runs on one EC2 server: nginx serves the built frontend (`frontend/dist`) and proxies `/api/` to one Node process managed by pm2.

| | Host | Served by |
|---|---|---|
| API and webhook | `https://<api-host>` | nginx `/api/` proxied to the backend on port 3001; everything else returns 404 |

- The backend listens on `PORT=3001` on the server (3000 is used by another app there). Keep HTTPS on: the microphone and
  camera need a secure origin.
- `frontend/.env.production` leaves `VITE_API_BASE_URL` empty, so the browser calls `/api/...` on its own host
  and nginx forwards it. To call a different backend origin, set `VITE_API_BASE_URL` (no trailing slash, no `/api`
  suffix) before building.
- The CORS allow-list in `backend/src/config.ts` already includes `http://localhost:5173` and the production hosts.
  `FRONTEND_URL` adds more comma-separated origins (for example another test host); `*` allows any.
- nginx must raise the request body limit for the palm upload: `client_max_body_size 16m;` in the `/api/` location
  (nginx defaults to 1 MB; the palm image is base64, up to 8 MB in Express).
- Run **one** backend process (pm2 fork mode). Handoff state is in memory.

Deploy and verify:

```bash
cd ~/AstroVani
git fetch origin && git checkout main && git pull
npm ci
npm run build -w backend && npm run build -w frontend
pm2 restart astrovani --update-env
pm2 status                                          # online, restart count stable
curl -s https://<api-host>/api/handoff/available
```

Do not deploy while a human-astrologer call is in progress. The full checklist, nginx details, rollback and
troubleshooting are in [docs/astrologer-handoff.md](docs/astrologer-handoff.md).

## Astrologer handoff and the Vobiz SIP trunk

The handoff places a real phone call to a human astrologer. The backend never speaks SIP: it asks the **Agora PSTN
gateway** to dial, and the gateway reaches the phone network through a **Vobiz SIP trunk**.

```
AstroVani backend --HTTPS--> Agora PSTN gateway --SIP (UDP 5060)--> Vobiz trunk --> astrologer's phone
                                    |
                                    +-- call audio bridged into an Agora RTC channel
```

What comes from Vobiz, and where it goes in the server `.env`:

| Item | Variable |
|---|---|
| SIP host, port and credentials, as one string | `AGORA_PSTN_SIP="<trunk-id>.sip.vobiz.ai:5060;transport=udp;username=<user>;password=<pass>"` |
| Caller number rented from Vobiz, `+` format | `VOBIZ_FROM_NUMBER` |
| Astrologer numbers, `+` format, dialled in order | `ASTROLOGER_NUMBERS` |

Keep the SIP string in quotes (it contains semicolons). `AGORA_PSTN_AUTH` is a separate credential: it authorises the
request to the Agora gateway. `PSTN_WEBHOOK_SECRET` and `PSTN_PUBLIC_BASE_URL` set where the gateway posts call events.

How a call runs:

1. The backend POSTs `outbound` to the gateway with the astrologer's number (`to`), your Vobiz number (`from`), the trunk
   string (`sip`), a private briefing channel, and the webhook URL. The request blocks until the phone is answered or fails.
2. A briefing agent reads a short summary to the astrologer and asks them to press 1.
3. On the gateway's `dtmf_received` event with digit 1, the backend sends `rebridge`, which moves the same phone leg into the
   user's channel. If the astrologer does not answer or declines, the next number is tried.
4. `call_hangup` ends the handoff.

On the Vobiz side, make sure of the following (check these with Vobiz):

- The trunk is active and its credentials are current, and the account has enough balance.
- It is allowed to call your astrologers' numbers (including any international or number-range rules).
- The caller number is one Vobiz lets you present.

Port 5060 is used between Agora and Vobiz, so nothing needs opening on the EC2 server for SIP. The server only needs its
HTTPS webhook reachable (port 443).

If a call fails, read the log line `[pstn] outbound -> HTTP ...`: `401` means `AGORA_PSTN_AUTH` is wrong, and a reason such
as `Busy` or `Invalid` points at the number or the Vobiz trunk rules. If the phone rings but pressing 1 does nothing, the
webhook is unreachable. The trunk password lets anyone place calls on your Vobiz account, so keep it only in the server
`.env` and rotate it if it is ever exposed. Full flow, nginx and troubleshooting:
[docs/astrologer-handoff.md](docs/astrologer-handoff.md).

## Agora token authentication

Every Agora join uses a server-issued token for one channel and uid:

Every token lasts 30 minutes (`AGORA_TOKEN_TTL_SECONDS`, default 1800) and is renewed without ending the session:

| Who joins | Token | How it is renewed |
|---|---|---|
| The user's browser | Returned by `POST /api/agora/rtc-session` | The Web SDK fires `token-privilege-will-expire` about 30 s before expiry; the page fetches a new token from `POST /api/agora/rtc-token` (retrying on failure) and calls `client.renewToken`, so audio and video keep running. |
| Guide agent | Created when the agent starts | The server tracks each running agent and, `AGORA_TOKEN_RENEW_LEAD_SECONDS` (default 5 min) before expiry, sends Agora's Update-agent call with only `properties.token`. The agent stays in the channel. Agora's `104 agent expire` notification, if you point it at `POST /api/agora/events/<AGORA_EVENTS_WEBHOOK_SECRET>`, triggers the same renewal. |
| Avatar | Created with the agent (`AGORA_AVATAR_TOKEN_TTL_SECONDS`, default 30 min) | **No renewal route is documented by Agora for the avatar.** Whether the agent's token update also covers it must be confirmed with a live test (see docs). |
| Briefing agent and the phone leg | Created for the private briefing channel and, on `rebridge`, for the user's channel | Not renewed. The briefing lasts about a minute, and the phone call is capped at `PSTN_MAX_CALL_SECONDS` (default 30 min), which must not exceed the token lifetime (the server warns at startup if it does). |

The browser sends the session secret it received with the session (`X-Session-Key`) to renew, and renewal is rate
limited. There is no token-less mode: the Primary Certificate must be enabled for the App ID, and in the Agora Console
App ID-only authentication should be turned off so that joins without a token are refused.

## Data and accuracy

Nothing in the journey is mock data. The old fixed sample chart and sample palm are no longer used (`backend/src/mockData.ts`
is kept only as unused reference).

- **Birth chart.** Computed from the user's birth details on the server (`backend/src/services/chartGenerator.ts`):
  the place is resolved to coordinates (OpenStreetMap Nominatim) and timezone (`tz-lookup`), local time is converted to
  UTC, planetary positions come from `astronomy-engine`, converted to sidereal using a Lahiri/Chitrapaksha ayanamsha
  approximation. Lagna, Moon sign, nakshatra, houses, retrogression and the Vimshottari Dasha (from the Moon's
  longitude) are derived from that. The same input always gives the same chart, and different inputs give different
  charts. If the place cannot be resolved, the app reports it instead of showing a sample chart, and no chapter opens
  before the chart exists. The backend needs outbound internet access for the place lookup.
- **Interpretation.** Guidance text (planets, houses, doshas, remedies, Dasha themes) is general and traditional. The
  app presents it as traditional Vedic interpretation, not as a certified or personalised prediction.
- **Palm.** The captured palm is analysed by an OpenAI vision model (`OPENAI_VISION_MODEL`) together with in-browser hand
  landmarks. Each of the heart, head, life and fate lines is reported as detected, approximate or not clear, and the
  description on screen is built on the backend so Jyotishi says what is shown. The wording of each reading is
  traditional palmistry, not scientific fact.
- Birth details are session-only. Nothing is written to a database, and palm images are not stored.

## Multilingual conversation

Jyotishi follows the user between English, Hindi, Tamil, Telugu, Marathi and Kannada without being asked, including
mixed speech such as Hinglish and Tanglish.

- **ASR (Agora ARES):** `AGORA_ASR_LANGUAGE` is a comma-separated list of BCP-47 tags sent as `asr.language`. ARES
  recognises them together. With several languages, voice-activity detection (not semantic) decides when the user has
  finished speaking. Without it ARES defaults to en-US and does not recognise other languages.
- **LLM:** the system prompt (`backend/src/services/languageGuide.ts`) tells the model to follow the user's language,
  mirror code-mixing, write native script and spell numbers as words so TTS does not read digits in English.
- **App scripts:** chapter introductions and transition sentences are translated for Hindi and Tamil
  (`frontend/src/lib/language.ts`); other languages use English for those lines (Marathi uses the Hindi lines). The app
  infers the conversation language from the script of what the user says. Chapter changes are recognised from the exact
  transition sentences listed in the prompt, so the prompt and `language.ts` must stay in sync: run
  `npm run verify:language` after changing either.
- **TTS (Murf):** one voice serves the whole session. Choose a Murf voice that supports your languages
  (`MURF_VOICE_ID`, `MURF_LOCALE`, optional `MURF_EXTRA_PARAMS_JSON`); an English-only voice speaks Hindi and Tamil with
  an English accent.
- **Translations:** Hindi and Tamil text should be reviewed by native speakers before launch. Telugu and Kannada
  scripted lines are not translated yet.

## Conversation-driven UI

Jyotishi has the predefined `_publish_message` tool. The model publishes small semantic JSON commands through the Agora
data stream; the React client validates each against a fixed whitelist and applies the scene change, highlight or
card. The browser never executes code from the model. Set `AGORA_ENABLE_UI_TOOLS=true` (the default in
`.env.example`).

```json
{"type":"ui_signal","target":"birth_sky","action":"show"}
{"type":"ui_signal","target":"kundli","action":"show"}
{"type":"ui_signal","target":"palmistry","action":"show"}
{"type":"ui_signal","target":"cosmic_thread","action":"show"}
{"type":"ui_signal","target":"planet","action":"highlight","value":"saturn"}
{"type":"ui_signal","target":"kundli_guidance","action":"highlight","value":"puja"}
{"type":"ui_signal","target":"palm_line","action":"highlight","value":"life_line"}
{"type":"ui_signal","target":"astrologer","action":"offer"}
```

`kundli_guidance` values are `puja`, `mantra`, `gemstone`, `practice`; `palm_line` values are `heart_line`, `head_line`,
`life_line`, `fate_line`; `planet` values are the nine Navagraha. The `astrologer` / `offer` signal only shows the
consent card; the call is placed only after the user confirms.

### How it stays reliable

- The greeting uses Agora's native `llm.greeting_message` as the only startup greeting. Keep
  `AGORA_GREETING_INTERRUPTIBLE=false` and `AGORA_FORCE_GREETING_VIA_SPEAK=false` so it is not interrupted or replayed.
- The transcript shows only final turns (`turn_status: 1`, `final: true` or `is_final: true`); incremental ASR/LLM
  fragments are buffered. It keeps the full session history and scrolls to the newest turn.
- Arrival → Birth Sky opens deterministically after all four birth details are captured and the chart is ready, with a
  2.2-second local fallback if the model omits the signal. Profile fields already captured are preserved when later
  extraction turns omit them.
- A chapter never opens before its chart exists; early announcements are parked and replayed when the chart is ready.
- If a model leaks `ui_signal` JSON into normal text, the frontend recovers the whitelisted signal, applies it and strips
  it from the transcript. The request also carries an LLM stop sequence for `{"type":"ui_signal"` so such text does not
  reach TTS.
- During an astrologer call the chapters are locked; the guide is stopped and then rejoins at the same chapter.

### Debugging UI signals

If a chapter does not switch, open the browser console and look for:

- `[ConvoAI datastream decoded]` — every fully reconstructed data-stream JSON packet.
- `[ConvoAI UI signal]` — a whitelisted `_publish_message` command was recognised.
- `[AstroVani] Applying Jyotishi UI signal:` — React applied the command.
- `[AstroVani] No birth_sky ui_signal received in time; applying safe Birth Sky fallback.` — no usable signal arrived, so
  the Arrival → Birth Sky transition was applied locally.
- `[guidance] panel -> ...` — which planet and card the Kundli guidance panel switched to (it is held on booking turns).

## Palmistry

Palmistry uses MediaPipe Hand Landmarker in the browser to validate an open, centred, upright and steady palm (palm
side facing the camera, fingers straight) before enabling capture. The palm is then geometrically **rectified**: a
three-point affine warp maps the wrist and outer knuckles onto fixed canonical positions, so crease search bands, the
palm mask and the estimated-line templates share one coordinate space.

### MediaPipe assets are self-hosted

`npm install` is followed automatically by `npm run setup:mediapipe` (wired to `predev`/`prebuild` in
`frontend/package.json`). It copies the tasks-vision WASM out of `node_modules` into
`frontend/public/mediapipe/wasm` and downloads `hand_landmarker.task` (~7.5 MB) into `frontend/public/models/`. Both
paths are git-ignored. The CDNs remain only as a fallback.

If the detector cannot load from any source, **palm capture is disabled** and the Palmistry panel says what failed:
without landmarks the crease guides cannot be placed correctly, so declining to capture is preferred over drawing guesses.

To install the assets manually:

```bash
cd frontend && npm run setup:mediapipe        # add -- --force to refresh
```

The script ends with a verification block; both lines must read `OK`:

```
[setup-mediapipe]   WASM  OK      public/mediapipe/wasm/vision_wasm_internal.js
[setup-mediapipe]   model OK      public/models/hand_landmarker.task
```

If the model line says `MISSING`, download it from the URL the script prints and place it at
`frontend/public/models/hand_landmarker.task`.

### Capture diagnostics

The captured palm has a **Debug** toggle that draws the detected hand skeleton, the canonical landmark anchors and the
palm mask, projected through the transform the capture actually used. It reads `no landmarks` when a capture fell back
to an unrectified crop.

## Remedy images

The Kundli guidance panel draws a temple illustration by default. To use photographs, run
`npm run setup:remedy-images -w frontend` or drop files into `frontend/public/remedies/` as described in
`frontend/public/remedies/README.md`. The images are git-ignored because licensing is per deployment, and nothing
breaks if they are absent.

## Security

- Secrets live only in `.env` (git-ignored). On the server keep it at mode `600` and do not leave `.env.bak` copies.
- The PSTN webhook is unsigned; the long random secret in its URL is its only protection. Keep it out of logs and chats.
- **The handoff places real phone calls.** It stays off until every PSTN setting is present, including an explicit
  `https://` `PSTN_PUBLIC_BASE_URL` (there is no default). Requests need a server-issued session secret
  (`X-Session-Key`) and are rate limited per session, per IP and globally. See
  [docs/astrologer-handoff.md](docs/astrologer-handoff.md#access-control-and-rate-limits).
- **RTC authentication.** Every join needs a server-issued, 30-minute token, and the server will not start without
  `AGORA_APP_CERTIFICATE`.
- The Primary Certificate is a secret: keep it only in the server `.env`, never in the frontend or the repository.
- Rotate any key, trunk password or webhook secret that has been exposed.
