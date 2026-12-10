import { config } from '../config.js';
import { serverRtcToken } from './rtcTokens.js';

/**
 * Thin wrapper over the Agora PSTN gateway (single endpoint, JSON, `action` field).
 * Reference: https://github.com/AgoraIO-Solutions/pstn-doc
 *
 * Only the actions the handoff needs are exposed: outbound, rebridge, endcall.
 * The gateway answers HTTP 200 with {success:false, reason} for call-level failures
 * (for example "Busy" or "Invalid"), and uses 401/500/503 for request-level errors.
 */

export type PstnResult = { success: boolean; callid?: string; reason?: string; status?: number };

/**
 * Why PSTN_PUBLIC_BASE_URL cannot be used, or null when it is a usable public https origin.
 * The gateway posts call events there, so a missing, plain-http or malformed value must keep
 * the handoff switched off rather than fall back to a default.
 */
export function publicBaseUrlProblem(raw = config.pstn.publicBaseUrl): string | null {
  if (!raw) return 'PSTN_PUBLIC_BASE_URL is not set';
  let url: URL;
  try { url = new URL(raw); } catch { return 'PSTN_PUBLIC_BASE_URL is not a valid URL'; }
  if (url.protocol !== 'https:') return 'PSTN_PUBLIC_BASE_URL must start with https://';
  if (url.username || url.password) return 'PSTN_PUBLIC_BASE_URL must not contain credentials';
  if (url.pathname !== '/' || url.search || url.hash) return 'PSTN_PUBLIC_BASE_URL must be an origin only (no path, query or fragment)';
  if (!url.hostname.includes('.')) return 'PSTN_PUBLIC_BASE_URL must be a public host name';
  return null;
}

/** Names of the required handoff settings that are missing or unusable (empty when ready). */
export function pstnSetupProblems() {
  const p = config.pstn;
  const problems: string[] = [];
  if (!config.agora.appId) problems.push('AGORA_APP_ID is not set');
  if (!p.authorization) problems.push('AGORA_PSTN_AUTH is not set');
  if (!p.sip) problems.push('AGORA_PSTN_SIP is not set');
  if (!p.fromNumber) problems.push('VOBIZ_FROM_NUMBER is not set');
  if (p.astrologerNumbers.length === 0) problems.push('ASTROLOGER_NUMBERS is not set');
  if (p.webhookSecret.length < 16) problems.push('PSTN_WEBHOOK_SECRET must be at least 16 characters');
  const urlProblem = publicBaseUrlProblem();
  if (urlProblem) problems.push(urlProblem);
  return problems;
}

export function pstnConfigured() {
  return pstnSetupProblems().length === 0;
}

export function pstnWebhookUrl() {
  return `${config.pstn.publicBaseUrl}/api/pstn/webhook/${config.pstn.webhookSecret}`;
}

async function pstnPost(body: Record<string, unknown>): Promise<PstnResult> {
  const response = await fetch(config.pstn.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: config.pstn.authorization },
    body: JSON.stringify({ appid: config.agora.appId, ...body })
  });
  const text = await response.text();
  // Gateway replies hold only success, callid and reason, never credentials.
  console.log(`[pstn] ${String(body.action)} -> HTTP ${response.status} ${text.slice(0, 300)}`);
  let parsed: Record<string, unknown> = {};
  try { parsed = text ? JSON.parse(text) as Record<string, unknown> : {}; } catch { /* non-JSON body */ }
  if (!response.ok) {
    return { success: false, status: response.status, reason: `gateway HTTP ${response.status}` };
  }
  return {
    success: parsed.success === true,
    callid: typeof parsed.callid === 'string' ? parsed.callid : undefined,
    reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
    status: response.status
  };
}

/** Dial an astrologer and bridge the call into `channel` as `uid`. */
export function pstnOutbound(input: { to: string; channel: string; uid: number }) {
  return pstnPost({
    action: 'outbound',
    channel: input.channel,
    uid: String(input.uid),
    // A short-lived token for the phone leg's uid when a certificate is configured; empty in
    // App-ID-only demo mode.
    token: serverRtcToken(input.channel, input.uid),
    // "false" connects straight into the channel. The briefing agent does the asking.
    prompt: 'false',
    to: input.to,
    from: config.pstn.fromNumber,
    sip: config.pstn.sip,
    region: config.pstn.region,
    timeout: String(config.pstn.maxCallSeconds),
    webhook_url: pstnWebhookUrl(),
    // "10" is the gateway's profile for AI agents.
    audio_scenario: '10'
  });
}

/** Move the live phone leg from the briefing channel into the user's channel. */
export function pstnRebridge(input: {
  callid: string; channel: string; uid: number; currentChannel: string; currentUid: number;
}) {
  return pstnPost({
    action: 'rebridge',
    callid: input.callid,
    channel: input.channel,
    uid: String(input.uid),
    // The gateway rejects an empty token on rebridge ("token, channel, and uid required").
    // With a certificate this is a real short-lived token for the user's channel. In demo mode
    // the value is not verified, so the App ID serves as a non-empty placeholder.
    token: serverRtcToken(input.channel, input.uid) || config.agora.appId,
    current_channel: input.currentChannel,
    current_uid: String(input.currentUid),
    webhook_url: pstnWebhookUrl(),
    // Now two people talking, so back to the human-conferencing profile.
    audio_scenario: '0'
  });
}

export function pstnEndCall(callid: string) {
  return pstnPost({ action: 'endcall', callid });
}
