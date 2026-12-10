import { randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Session proof and rate limits for the endpoints that cost money (agent start, phone handoff).
 *
 * The app has no user accounts. Instead, `POST /api/agora/rtc-session` issues a random secret
 * that is bound to that session's channel and uid. The browser sends it back in the
 * `X-Session-Key` header, so a caller who never created the session (a script that only knows
 * the URL) cannot start an agent or trigger a phone call for it. This is possession of a
 * server-issued secret, not a login, so it is combined with rate limits below.
 *
 * Everything is in memory, like the handoff state: a backend restart makes live sessions
 * ask the user to start the journey again.
 */

type Session = { key: string; uid: number; createdAt: number; agentIds: Set<string> };

const sessions = new Map<string, Session>();
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;

function sweep(now: number) {
  for (const [channel, s] of sessions) {
    if (now - s.createdAt > SESSION_TTL_MS) sessions.delete(channel);
  }
  // Hard cap so a flood of session requests cannot grow memory without bound.
  while (sessions.size > MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (oldest === undefined) break;
    sessions.delete(oldest);
  }
}

/** Registers a new session and returns its secret. */
export function issueSession(channel: string, uid: number) {
  const now = Date.now();
  sweep(now);
  const key = randomBytes(24).toString('hex');
  sessions.set(channel, { key, uid, createdAt: now, agentIds: new Set() });
  return key;
}

function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** True when `key` is the secret issued for this channel (and uid, when given) and has not expired. */
export function sessionKeyValid(channel: string, key: string, uid?: number) {
  const s = sessions.get(channel);
  if (!s || !key) return false;
  if (Date.now() - s.createdAt > SESSION_TTL_MS) { sessions.delete(channel); return false; }
  if (uid !== undefined && s.uid !== uid) return false;
  return safeEqual(s.key, key);
}

export function rememberSessionAgent(channel: string, agentId: string) {
  sessions.get(channel)?.agentIds.add(agentId);
}

/** A handoff is only allowed for a guide agent that this session actually started. */
export function sessionOwnsAgent(channel: string, agentId: string | undefined) {
  return Boolean(agentId && sessions.get(channel)?.agentIds.has(agentId));
}

/** Sliding-window counter. `allow(key)` records a hit and says whether it is within the limit. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private limit: number, private windowMs: number) {}

  allow(key: string) {
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter(t => now - t < this.windowMs);
    if (recent.length >= this.limit) { this.hits.set(key, recent); return false; }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10000) this.prune(now);
    return true;
  }

  retryAfterSeconds(key: string) {
    const first = (this.hits.get(key) ?? [])[0];
    return first ? Math.max(1, Math.ceil((first + this.windowMs - Date.now()) / 1000)) : 1;
  }

  private prune(now: number) {
    for (const [k, times] of this.hits) {
      if (!times.some(t => now - t < this.windowMs)) this.hits.delete(k);
    }
  }
}
