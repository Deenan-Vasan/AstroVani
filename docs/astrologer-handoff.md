# Human astrologer handoff

How the "talk to a human astrologer" feature works, how to configure it, and how to keep it running.
This document contains no secrets. Real values live only in the server's `.env`.

## What it does

While the user is in a Cosmic Journey with the AI guide (Jyotishi), they can be handed to a human
astrologer over a real phone call:

1. The user asks for an astrologer, or the guide offers one (for example when the user wants to book a
   puja or buy a gemstone). The app shows a consent card.
2. The user clicks **Yes, connect me**.
3. The backend dials astrologer 1 through the Agora PSTN gateway (over the Vobiz SIP trunk) into a
   **private briefing channel**. A second Conversational AI agent reads a short summary
   (who the user is, birth details, what they want, which item is on screen) and asks the astrologer
   to press 1.
4. On **1** (`dtmf_received`): the briefing agent is stopped and the same phone call is **re-bridged**
   into the user's channel. The guide says "Your astrologer has joined. I'll step back now." and stops.
5. User and astrologer talk. The journey chapters are locked while the astrologer is on the call.
6. When the astrologer hangs up, the card offers **Continue with Jyotishi**. The guide rejoins the same
   channel at the same chapter.
7. If astrologer 1 does not answer or declines, astrologer 2 is tried. If nobody accepts, the guide
   carries on.

State is kept **in memory** on purpose (two astrologers, short calls). Restarting the backend during a
handoff drops it; the gateway's call timeout ends any orphaned call.

## Where the code is

| Area | File |
|---|---|
| Gateway client (`outbound`, `rebridge`, end call) | `backend/src/services/agoraPstn.ts` |
| Handoff state machine, briefing text, timers | `backend/src/services/handoff.ts` |
| Briefing / guide agents, resume prompt, astrologer offer rules | `backend/src/services/agoraConvoAi.ts` |
| Routes and webhook | `backend/src/server.ts` |
| Settings | `backend/src/config.ts` (`config.pstn`) |
| Consent card, polling, resume button | `frontend/src/components/AstrologerHandoff.tsx` |
| Chapter lock, resume, reset to Arrival | `frontend/src/App.tsx` |

### Handoff statuses

`calling` (dialling) -> `briefing` (astrologer answered, briefing agent speaking) -> `connecting`
(accepted, moving the call) -> `connected` (in the user's channel) -> `ended` (astrologer hung up).
Other end states: `unavailable` (nobody accepted), `cancelled`, `failed`. Finished records are deleted
after 10 minutes.

### HTTP routes

| Route | Purpose |
|---|---|
| `GET /api/handoff/available` | `{"available":true}` when every required setting is present |
| `POST /api/handoff/request` | Start a handoff (channel, uid, profile, recent user lines, on-screen item) |
| `GET /api/handoff/:id` | Status for the polling card |
| `POST /api/handoff/:id/cancel` | User cancels |
| `POST /api/pstn/webhook/:secret` | Gateway events. A wrong secret gets a 404 |

Webhook events used: `call_initiated`, `call_ringing`, `call_answered`, `agora_bridge_start`,
`agora_bridge_end`, `dtmf_received`, `call_hangup`. Webhooks are **unsigned**, so the secret in the
URL is the only protection.

## Environment variables

All go in the server `.env` (never in git). See `.env.example`.

| Variable | Required | Meaning |
|---|---|---|
| `AGORA_PSTN_AUTH` | yes | Authorization header value Agora provisioned for the app ID |
| `AGORA_PSTN_SIP` | yes | Whole trunk string: `<host>:5060;transport=udp;username=<user>;password=<pass>` (keep the quotes) |
| `VOBIZ_FROM_NUMBER` | yes | Caller number shown to the astrologer, `+` format |
| `ASTROLOGER_NUMBERS` | yes | Comma-separated, `+` format, tried in order |
| `PSTN_WEBHOOK_SECRET` | yes | At least 16 random characters: `openssl rand -hex 24` |
| `PSTN_PUBLIC_BASE_URL` | yes | Public https origin, no path, for example `https://your-domain.example`. **No default**: the handoff stays off until it is set to a valid https URL |
| `RATE_SESSIONS_PER_IP_PER_HOUR` | no | Default 30 |
| `RATE_HANDOFF_PER_SESSION_PER_HOUR` | no | Default 3 |
| `RATE_HANDOFF_PER_IP_PER_HOUR` | no | Default 5 |
| `RATE_HANDOFF_GLOBAL_PER_HOUR` | no | Default 20 |
| `AGORA_PSTN_REGION` | no | Default `AREA_CODE_AS` |
| `AGORA_PSTN_ENDPOINT` | no | Default `https://sipcm.agora.io/v1/api/pstn` |
| `PSTN_RING_TIMEOUT_SECONDS` | no | Default 40 |
| `PSTN_ACCEPT_TIMEOUT_SECONDS` | no | Default 90 |
| `PSTN_MAX_CALL_SECONDS` | no | Default 1800 |

The feature stays **off** until every required value is set, including a valid `https://` origin in
`PSTN_PUBLIC_BASE_URL` (a missing, `http://`, malformed or path-bearing value keeps it off). At startup the log says
either `[startup] Astrologer handoff is on.` or `[startup] Astrologer handoff is off: <what is missing>.`
`.env` changes need a backend restart: `pm2 restart astrovani --update-env`.

## Access control and rate limits

There are no user accounts, so a phone call is protected by a server-issued session secret plus limits:

- `POST /api/agora/rtc-session` issues a random secret bound to that session's channel and uid. The browser
  sends it back as the `X-Session-Key` header.
- `POST /api/agora/agent/start` and `POST /api/handoff/request` return **401** without a valid secret for that
  channel and uid. A handoff is also refused unless the guide agent named in the request was started by the same
  session.
- `GET /api/handoff/:id` and `POST /api/handoff/:id/cancel` only work for the session the handoff belongs to
  (otherwise 404).
- Rate limits return **429** with a `Retry-After` header: new sessions per IP, and handoff requests per session,
  per IP and globally (the `RATE_*` variables above). Only one handoff can be active per session, and no more than
  one per astrologer number overall.
- The per-IP limits use the address nginx forwards (`X-Forwarded-For`, one proxy hop trusted), so nginx must set it.
- Secrets and counters are in memory. After a backend restart, open sessions get 401 and the user starts again.

This limits abuse of a public demo; it is not user authentication. Add real sign-in before exposing the handoff to
untrusted traffic at scale.

## RTC tokens

The phone call is token-protected end to end: the outbound request carries a
token for the briefing channel and the phone leg's uid, and `rebridge` carries a token for the user's channel and the
astrologer's uid. The briefing agent and
guide agent each get a token for their own channel. All tokens last 30 minutes. The phone leg's token is never renewed, so `PSTN_MAX_CALL_SECONDS` must stay at or below `AGORA_TOKEN_TTL_SECONDS` (the server logs a warning at startup if not). The Primary Certificate must be enabled for the same App ID, and
`npm install agora-token -w backend` must have been run. See the README section "Agora token authentication".

### Token renewal

- **Browser:** renewed in the page on the Web SDK `token-privilege-will-expire` event.
- **Guide agent:** renewed by the server with a token-only Update-agent call, on a timer before expiry and when Agora sends the `104 agent expire` notification (optional; set `AGORA_EVENTS_WEBHOOK_SECRET` and use `https://<api-host>/api/agora/events/<secret>` as the notification URL for Conversational AI events in the Agora Console).
- **Avatar:** Agora's documentation shows no renewal for the avatar's token. To check whether the agent update covers it, start a session with `AGORA_TOKEN_TTL_SECONDS=120` and watch whether the avatar video is still there after 3 minutes. If it drops, raise `AGORA_AVATAR_TOKEN_TTL_SECONDS` to cover your longest session.
- Logs show `[token] agent … token renewed` each time; tokens themselves are never logged.

## nginx and webhook setup (production)

There are two public host names on the same server:

- **API / webhook host** (for example `api.your-domain.example`): nginx proxies `/api/` to the backend on
  `localhost:3001` and returns 404 for everything else. This is the address in `PSTN_PUBLIC_BASE_URL`.
- **Site host** (for example `app.your-domain.example`, its own file under `/etc/nginx/conf.d/`): serves the
  built frontend from `<repo>/frontend/dist` (`try_files $uri $uri/ /index.html`) and proxies `/api/` to
  the same backend. This is the address users open.

Requirements:

- Port 443 open to the internet. The gateway's IPs cannot be allow-listed, so the secret in the URL matters.
- `/api/pstn/webhook/` must not be cached, blocked or rate-limited.
- Run **one** backend process (`pm2`, fork mode, not cluster). State is in memory; a second process would miss events.
- The same nginx also serves other apps. Only change the astrovani server blocks.

No tunnel is used in production: quick tunnel addresses change on every restart and can be rate-limited,
and they carry no uptime guarantee. A tunnel is for local testing only. Set `PSTN_PUBLIC_BASE_URL` to the
tunnel address, and restart the backend.

### Verify after every deploy

```
pm2 status                                                  # online, uptime growing, restart count not rising
curl -s https://<api-host>/api/handoff/available            # {"available":true}
curl -i -X POST https://<api-host>/api/pstn/webhook/wrong   # 404 from Express, not an nginx page or a timeout
pm2 logs astrovani --lines 30
```

Then place one real test call: open the site, reach Kundli, say "Book this puja", accept, press 1 on the
astrologer's phone, talk, hang up, **Continue with Jyotishi**, then End Cosmic Journey (returns to Arrival).
Tell the astrologer first; it rings a real phone.

A healthy call logs, in order: the dial attempt, webhook `call_initiated` / `call_ringing` /
`call_answered`, the briefing agent starting, `dtmf_received` with digit 1, `rebridge` returning HTTP 200,
then `call_hangup` and status `ended`.

## Deploy and roll back

```
cd <repo>
git log --oneline -1                 # note this commit: it is the rollback point
git fetch origin && git checkout main && git pull
npm ci
npm run build -w backend && npm run build -w frontend
pm2 restart astrovani --update-env
```

Do not deploy during a live handoff. To roll back: `git checkout <noted commit>`, rebuild both, and
`pm2 restart astrovani --update-env`.

## Security notes

- Secrets (gateway authorization, trunk password, astrologer numbers, webhook secret) live only in the
  server `.env` (permissions `600`). Do not commit them, paste them into chats, or leave `.env.bak` copies.
- The webhook secret is never logged.
- Rotate the trunk password and API keys if they are ever exposed, then update `.env` and restart.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `available` is `false` | A required value is missing or blank (`AGORA_PSTN_AUTH`, `AGORA_PSTN_SIP`, `VOBIZ_FROM_NUMBER`, `ASTROLOGER_NUMBERS`, or `PSTN_WEBHOOK_SECRET` under 16 characters) |
| Phone never rings | Read the gateway's `outbound` response in the logs for the reason; check trunk credentials and numbers |
| Rings, pressing 1 does nothing | `dtmf_received` is not arriving: the webhook is unreachable (run the curl above, check the nginx block and port 443) |
| Briefing does not name the item | The summary uses the user's last request and the item on the Kundli guidance panel (`focus` sent by the frontend) |
| 401 "Session expired" on a handoff | The backend restarted or the session is older than 6 hours: start the journey again |
| 429 on a handoff or session | A rate limit was hit: wait for `Retry-After` or raise the `RATE_*` value |
| Cancel does not stop a ringing call | Known limit: `outbound` blocks until answered, so a ringing call ends at the ring timeout |

## Known limits

- In-memory state, single process.
- The on-screen item comes from the Kundli guidance panel. Elsewhere the briefing relies on the user's own words.
