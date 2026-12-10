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
| `PSTN_PUBLIC_BASE_URL` | yes | Public https origin, no path, for example `https://your-domain.example`. Always set it explicitly |
| `AGORA_PSTN_REGION` | no | Default `AREA_CODE_AS` |
| `AGORA_PSTN_ENDPOINT` | no | Default `https://sipcm.agora.io/v1/api/pstn` |
| `PSTN_RING_TIMEOUT_SECONDS` | no | Default 40 |
| `PSTN_ACCEPT_TIMEOUT_SECONDS` | no | Default 90 |
| `PSTN_MAX_CALL_SECONDS` | no | Default 1800 |

The feature stays **off** until every required value except `PSTN_PUBLIC_BASE_URL` is set. Make sure
`PSTN_PUBLIC_BASE_URL` points at your public HTTPS address, not a tunnel. `.env` changes need a backend restart:
`pm2 restart astrovani --update-env`.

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
| Cancel does not stop a ringing call | Known limit: `outbound` blocks until answered, so a ringing call ends at the ring timeout |

## Known limits

- In-memory state, single process.
- The on-screen item comes from the Kundli guidance panel. Elsewhere the briefing relies on the user's own words.
