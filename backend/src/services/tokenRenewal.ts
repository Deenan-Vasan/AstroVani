import { timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { rtcToken } from './rtcTokens.js';
import { updateAgoraAgentToken } from './agoraConvoAi.js';

/**
 * Keeps a running Conversational AI agent's RTC token fresh, so a session is never cut when the
 * 30-minute token it started with runs out.
 *
 * Two triggers, same action:
 *  1. A timer set when the agent starts, firing `AGORA_TOKEN_RENEW_LEAD_SECONDS` before expiry.
 *     This needs no Agora Console setup and is the reliable path.
 *  2. Agora's `104 agent expire` notification ("the agent's token is about to expire"), delivered
 *     to POST /api/agora/events/:secret when the project's notification settings point there.
 *     It is a second, independent trigger for the same renewal.
 *
 * Renewal is Agora's Update-agent call with only `properties.token`: the agent stays in the channel
 * and the conversation is not interrupted. State is in memory, like the rest of the app (run one
 * backend process).
 */

type Tracked = { agentId: string; channel: string; uid: number; expiresAt: number; timer?: NodeJS.Timeout; renewals: number };

const tracked = new Map<string, Tracked>();
const MAX_TRACKED = 2000;
const RETRY_MS = 15_000;

/** Seconds before expiry to renew: the configured lead, but never more than a quarter of the lifetime. */
function leadSeconds() {
  return Math.min(config.agora.tokenRenewLeadSeconds, Math.floor(config.agora.tokenTtlSeconds / 4));
}

function schedule(t: Tracked, delayMs: number) {
  if (t.timer) clearTimeout(t.timer);
  t.timer = setTimeout(() => { void renewAgentToken(t.agentId, 'timer'); }, Math.max(1000, delayMs));
  t.timer.unref();
}

/** Start keeping `agentId`'s token fresh. */
export function trackAgentToken(agentId: string, channel: string, uid: number) {
  if (!agentId) return;
  if (tracked.size >= MAX_TRACKED && !tracked.has(agentId)) return;
  untrackAgentToken(agentId);
  const t: Tracked = { agentId, channel, uid, expiresAt: Date.now() + config.agora.tokenTtlSeconds * 1000, renewals: 0 };
  tracked.set(agentId, t);
  schedule(t, t.expiresAt - leadSeconds() * 1000 - Date.now());
}

export function untrackAgentToken(agentId: string) {
  const t = tracked.get(agentId);
  if (!t) return;
  if (t.timer) clearTimeout(t.timer);
  tracked.delete(agentId);
}

/**
 * Issue a new 30-minute token for the agent and hand it to Agora. Safe to call more than once;
 * whichever trigger fires first wins and the next one just extends the token again.
 * Returns true when the agent now holds a new token.
 */
export async function renewAgentToken(agentId: string, reason: 'timer' | 'agora-104'): Promise<boolean> {
  const t = tracked.get(agentId);
  if (!t) return false;
  try {
    await updateAgoraAgentToken(agentId, rtcToken(t.channel, t.uid));
  } catch (error) {
    const status = (error as { status?: number }).status;
    // The agent is gone (stopped, idle timeout, 72h limit): nothing left to keep alive.
    if (status === 404 || status === 410) {
      console.log(`[token] agent ${agentId} no longer exists, stopped renewing (${reason})`);
      untrackAgentToken(agentId);
      return false;
    }
    const msLeft = t.expiresAt - Date.now();
    console.warn(`[token] renewing agent ${agentId} failed (${reason}): ${(error as Error).message}`);
    // Try again shortly, as long as the current token is still valid.
    if (msLeft > RETRY_MS * 2) schedule(t, RETRY_MS);
    else untrackAgentToken(agentId);
    return false;
  }
  t.renewals += 1;
  t.expiresAt = Date.now() + config.agora.tokenTtlSeconds * 1000;
  schedule(t, t.expiresAt - leadSeconds() * 1000 - Date.now());
  console.log(`[token] agent ${agentId} token renewed (${reason}), renewal #${t.renewals}`);
  return true;
}

export function tokenRenewalStats() {
  return { tracked: tracked.size };
}

export function eventsSecretMatches(candidate: string) {
  const a = Buffer.from(candidate);
  const b = Buffer.from(config.agora.eventsWebhookSecret);
  return a.length === b.length && b.length > 0 && timingSafeEqual(a, b);
}

/**
 * Agora Conversational AI notification (productId 17). 104 = token about to expire: renew now.
 * 102 = agent left: stop tracking it. Anything else is ignored.
 */
export async function handleAgoraEvent(body: { eventType?: number; payload?: { agent_id?: string } }) {
  const agentId = body?.payload?.agent_id;
  if (!agentId) return;
  if (body.eventType === 104) await renewAgentToken(agentId, 'agora-104');
  else if (body.eventType === 102) untrackAgentToken(agentId);
}
