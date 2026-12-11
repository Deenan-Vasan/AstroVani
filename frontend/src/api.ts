import type { BirthProfile, BirthProfileExtraction, ChartData, PalmResult } from './types';

/**
 * Where the backend lives. Empty in local development, so every request stays
 * relative and the Vite dev server proxies /api to http://localhost:3000. On a
 * static host such as Vercel there is no proxy, so VITE_API_BASE_URL points at
 * the deployed backend origin (e.g. https://astrovani.agoraaidemo.in) and the
 * browser calls it directly. That backend must allow this site's origin in CORS.
 */
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');

/** Prefixes an /api path with the configured backend origin. */
function apiUrl(path: string) {
  return `${API_BASE_URL}${path}`;
}

/**
 * Secrets the backend issued with each RTC session. They are sent back on the calls that cost
 * money (starting the agent, requesting an astrologer) so only the session that created a
 * channel can use it. Kept in memory only.
 */
const sessionKeys = new Map<string, string>();
const handoffChannels = new Map<string, string>();

function keyHeaders(channel: string | undefined): Record<string, string> {
  const key = channel ? sessionKeys.get(channel) : undefined;
  return key ? { 'X-Session-Key': key } : {};
}

async function json<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error || `Request failed (${response.status})`);
  return body as T;
}

export async function createSession(profile: BirthProfile) {
  return json<{ sessionId: string; chart: ChartData }>(await fetch(apiUrl('/api/session'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(profile)
  }));
}

export async function extractBirthProfile(transcript: string[], current: Partial<BirthProfile>) {
  return json<BirthProfileExtraction>(await fetch(apiUrl('/api/profile/extract'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transcript, current })
  }));
}

export async function createAgoraRtcSession() {
  const session = await json<{
    appId: string;
    channel: string;
    uid: number;
    sessionKey: string;
    /** Short-lived RTC token; empty in App-ID-only demo mode. */
    token: string;
    authentication: 'app-id-only' | 'token';
    agentUid: number;
    avatarUid: number;
  }>(await fetch(apiUrl('/api/agora/rtc-session'), { method: 'POST' }));
  sessionKeys.set(session.channel, session.sessionKey);
  return session;
}

export async function startAgoraAgent(input: { channel: string; clientUid: number; profile?: BirthProfile; resume?: { chapter?: string; language?: string } }) {
  return json<{ agent_id: string; status?: string; state?: string; greeting_text?: string; greeting_sent?: boolean }>(await fetch(apiUrl('/api/agora/agent/start'), {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...keyHeaders(input.channel) }, body: JSON.stringify(input)
  }));
}

export async function greetAgoraAgent(agentId: string) {
  return json<{ success: boolean; text: string }>(await fetch(apiUrl('/api/agora/agent/greet'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId })
  }));
}

/**
 * Re-brief a running agent on the generated chart. Called once voice onboarding has all
 * four birth details, because the agent joined before they existed.
 */
export async function updateAgentChart(agentId: string, profile: BirthProfile) {
  return json<{ success: boolean; chart: ChartData }>(await fetch(apiUrl('/api/agora/agent/chart'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId, profile })
  }));
}

export async function speakAgoraAgent(agentId: string, text: string, interruptable = true, priority?: 'INTERRUPT' | 'APPEND' | 'IGNORE') {
  return json<{ success: boolean }>(await fetch(apiUrl('/api/agora/agent/speak'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId, text, interruptable, priority })
  }));
}

/** Tell the running agent which language the user is speaking now. */
export async function updateAgentLanguage(agentId: string, language: string, replayText?: string) {
  return json<{ success: boolean }>(await fetch(apiUrl('/api/agora/agent/language'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId, language, replayText })
  }));
}

export async function thinkAgoraAgent(agentId: string, text: string) {
  return json<{ success: boolean }>(await fetch(apiUrl('/api/agora/agent/think'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId, text })
  }));
}

export async function updateAgentPalm(agentId: string, profile: Partial<BirthProfile> | undefined, palm: PalmResult) {
  return json<{ success: boolean }>(await fetch(apiUrl('/api/agora/agent/palm'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId, profile, palm })
  }));
}

export async function stopAgoraAgent(agentId: string) {
  return json<{ success: boolean }>(await fetch(apiUrl('/api/agora/agent/stop'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId })
  }));
}

export async function analyzePalm(
  imageDataUrl: string,
  enhancedImageDataUrl?: string,
  creaseCandidateImageDataUrl?: string,
  cvCandidates?: unknown[],
  // Present only when the capture was rectified into canonical palm space, which lets
  // the backend apply exact anatomical bounds instead of permissive generic ones.
  thumbSide?: 'left' | 'right'
) {
  return json<PalmResult>(await fetch(apiUrl('/api/palm/analyze'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ imageDataUrl, enhancedImageDataUrl, creaseCandidateImageDataUrl, cvCandidates, thumbSide })
  }));
}

/** A fresh RTC token for the live session, so the browser stays connected past the token lifetime. */
export async function renewRtcToken(channel: string, uid: number) {
  return json<{ token: string }>(await fetch(apiUrl('/api/agora/rtc-token'), {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...keyHeaders(channel) }, body: JSON.stringify({ channel, uid })
  }));
}

export type HandoffStatus = 'calling' | 'briefing' | 'connecting' | 'connected' | 'ended' | 'unavailable' | 'cancelled' | 'failed';

export async function getHandoffAvailable() {
  return json<{ available: boolean }>(await fetch(apiUrl('/api/handoff/available')));
}

export async function requestHandoff(input: {
  channel: string; clientUid: number; agentId?: string; profile?: Partial<BirthProfile>;
  palmSummary?: string; reason?: string; recentUserLines?: string[]; focus?: string;
}) {
  const result = await json<{ id: string; status: HandoffStatus }>(await fetch(apiUrl('/api/handoff/request'), {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...keyHeaders(input.channel) }, body: JSON.stringify(input)
  }));
  handoffChannels.set(result.id, input.channel);
  return result;
}

export async function getHandoffStatus(id: string) {
  return json<{ id: string; status: HandoffStatus; message: string }>(await fetch(apiUrl(`/api/handoff/${encodeURIComponent(id)}`), { headers: keyHeaders(handoffChannels.get(id)) }));
}

export async function cancelHandoff(id: string) {
  return json<{ success: boolean }>(await fetch(apiUrl(`/api/handoff/${encodeURIComponent(id)}/cancel`), { method: 'POST', headers: keyHeaders(handoffChannels.get(id)) }));
}
