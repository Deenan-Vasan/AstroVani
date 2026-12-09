import { config } from '../config.js';

/**
 * Thin wrapper over the Agora PSTN gateway (single endpoint, JSON, `action` field).
 * Reference: https://github.com/AgoraIO-Solutions/pstn-doc
 *
 * Only the actions the handoff needs are exposed: outbound, rebridge, endcall.
 * The gateway answers HTTP 200 with {success:false, reason} for call-level failures
 * (for example "Busy" or "Invalid"), and uses 401/500/503 for request-level errors.
 */

export type PstnResult = { success: boolean; callid?: string; reason?: string; status?: number };

export function pstnConfigured() {
  const p = config.pstn;
  return Boolean(
    config.agora.appId && p.authorization && p.sip && p.fromNumber &&
    p.astrologerNumbers.length > 0 && p.webhookSecret.length >= 16
  );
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
    // Empty token: this project runs with the Primary Certificate disabled.
    token: '',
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
    // The Primary Certificate is disabled, so the value is not verified; use the App ID as a
    // non-empty placeholder (the same approach the avatar token uses).
    token: config.agora.appId,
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
