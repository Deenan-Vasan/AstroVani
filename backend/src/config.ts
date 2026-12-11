import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';

// Resolve the project-root .env explicitly. This works in both src/ (dev)
// and dist/ (production), and does not depend on the process working directory.
const rootEnvPath = fileURLToPath(new URL('../../.env', import.meta.url));
const envResult = dotenv.config({ path: rootEnvPath });

if (envResult.error && process.env.NODE_ENV !== 'production') {
  console.warn(`[config] Could not load ${rootEnvPath}: ${envResult.error.message}`);
}

function boolEnv(name: string, fallback: boolean) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  return ['1','true','yes','on'].includes(raw.trim().toLowerCase());
}

function numberEnv(name: string, fallback: number, allowZero = false) {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value)) return fallback;
  if (allowZero) return value >= 0 ? value : fallback;
  return value > 0 ? value : fallback;
}

/** Default recognition languages: Indian English plus the Indian languages the product targets. */
const DEFAULT_ASR_LANGUAGE = 'en-IN,ta-IN,hi-IN,te-IN,mr-IN,kn-IN';

/** AGORA_ASR_LANGUAGE as a clean comma-separated BCP-47 string (no spaces, no empties, no duplicates). */
function asrLanguageEnv() {
  const tags = (process.env.AGORA_ASR_LANGUAGE || DEFAULT_ASR_LANGUAGE).split(',').map(v => v.trim()).filter(Boolean);
  return [...new Set(tags.length ? tags : DEFAULT_ASR_LANGUAGE.split(','))].join(',');
}

/** Extra, non-secret Murf parameters as a JSON object (AGORA passes unlisted params through to Murf). */
function jsonObjectEnv(name: string): Record<string, unknown> {
  const raw = (process.env[name] || '').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    console.warn(`[config] ${name} must be a JSON object; ignoring it.`);
  } catch {
    console.warn(`[config] ${name} is not valid JSON; ignoring it.`);
  }
  return {};
}

function listEnv(name: string) {
  return (process.env[name] || '').split(',').map(v => v.trim().replace(/\/+$/, '')).filter(Boolean);
}

/**
 * Frontend origins that are always allowed through CORS. The deployed site lives on
 * a different host than this API (frontend: astrovaniai, backend: astrovani), so
 * every browser call to it is cross-origin. Baked in so a backend deploy needs no
 * extra environment config; FRONTEND_URL adds to this list rather than replacing
 * it, for Vercel preview domains and one-off hosts.
 */
const KNOWN_FRONTEND_ORIGINS = [
  'http://localhost:5173',
  'https://astrovaniai.agoraaidemo.in',
  // Same-origin callers, e.g. hitting the API host directly or a future co-hosted build.
  'https://astrovani.agoraaidemo.in'
];

export const config = {
  port: Number(process.env.PORT || 3000),
  frontendUrls: [...new Set([...KNOWN_FRONTEND_ORIGINS, ...listEnv('FRONTEND_URL')])],
  mockMode: (process.env.MOCK_MODE ?? 'true') === 'true',
  agora: {
    appId: (process.env.AGORA_APP_ID || '').trim(),
    customerId: (process.env.AGORA_CUSTOMER_ID || '').trim(),
    customerSecret: (process.env.AGORA_CUSTOMER_SECRET || '').trim(),
    convoAiBaseUrl: process.env.AGORA_CONVO_AI_BASE_URL || 'https://api.agora.io/api/conversational-ai-agent/v2/projects',
    agentUid: numberEnv('AGORA_AGENT_UID', 10000),
    avatarUid: numberEnv('AGORA_AVATAR_UID', 10001),
    // Primary Certificate for the App ID. Required: the server issues a short-lived RTC token for
    // every join (see services/rtcTokens.ts) and will not start without it.
    appCertificate: (process.env.AGORA_APP_CERTIFICATE || '').trim(),
    // Lifetime of every RTC token the server issues (browser, guide agent, avatar, briefing agent
    // and phone leg): 30 minutes. Agora needs at least a minute; shorter values are for testing renewal.
    tokenTtlSeconds: Math.max(60, numberEnv('AGORA_TOKEN_TTL_SECONDS', 1800)),
    // The avatar's token has no documented renewal route, so it can be given its own lifetime.
    // Defaults to the same 30 minutes (see docs/astrologer-handoff.md, "Token renewal").
    avatarTokenTtlSeconds: Math.max(60, numberEnv('AGORA_AVATAR_TOKEN_TTL_SECONDS', numberEnv('AGORA_TOKEN_TTL_SECONDS', 1800))),
    // How long before expiry the server renews a running agent's token on its own.
    tokenRenewLeadSeconds: numberEnv('AGORA_TOKEN_RENEW_LEAD_SECONDS', 300),
    // Set AGORA_TOKEN_LOG=true while testing to log who each token was issued for (never the token itself).
    tokenLog: boolEnv('AGORA_TOKEN_LOG', false),
    // Optional: path secret for Agora's "104 agent expire" notification (Console > Notifications).
    eventsWebhookSecret: (process.env.AGORA_EVENTS_WEBHOOK_SECRET || '').trim(),
    agentIdleTimeoutSeconds: numberEnv('AGORA_AGENT_IDLE_TIMEOUT_SECONDS', 120),
    // ARES takes ONE comma-separated string of BCP-47 tags in asr.language (required; it
    // otherwise falls back to en-US, which is why Tamil speech went unrecognised). More than one
    // language makes ARES recognise them together with no explicit switching.
    asrLanguage: asrLanguageEnv(),
    asrLanguageHints: asrLanguageEnv().split(','),
    greeting: process.env.AGORA_AGENT_GREETING || 'Namaste. Welcome to AstroVani, The Cosmic Journey. Together we can explore your birth sky, Kundli, palm, and life timeline through a live visual journey. To begin, tell me your name in any language.',
    greetingInterruptible: boolEnv('AGORA_GREETING_INTERRUPTIBLE', false),
    forceGreetingViaSpeak: boolEnv('AGORA_FORCE_GREETING_VIA_SPEAK', false),
    enableUiTools: boolEnv('AGORA_ENABLE_UI_TOOLS', true)
  },
  // Human-astrologer handoff through the Agora PSTN gateway and the Vobiz SIP trunk.
  // Everything secret (gateway authorization, trunk credentials, astrologer numbers,
  // webhook secret) comes from the server .env and is never logged or returned to a browser.
  pstn: {
    endpoint: (process.env.AGORA_PSTN_ENDPOINT || 'https://sipcm.agora.io/v1/api/pstn').trim(),
    authorization: (process.env.AGORA_PSTN_AUTH || '').trim(),
    // Whole trunk string, e.g. host:5060;transport=udp;username=...;password=...
    sip: (process.env.AGORA_PSTN_SIP || '').trim().replace(/^"|"$/g, ''),
    fromNumber: (process.env.VOBIZ_FROM_NUMBER || '').trim(),
    region: (process.env.AGORA_PSTN_REGION || 'AREA_CODE_AS').trim(),
    astrologerNumbers: (process.env.ASTROLOGER_NUMBERS || '').split(',').map(v => v.trim()).filter(Boolean),
    webhookSecret: (process.env.PSTN_WEBHOOK_SECRET || '').trim(),
    // Public origin the gateway can reach. The webhook is POSTed to
    // {publicBaseUrl}/api/pstn/webhook/{secret}.
    // No default on purpose: the handoff stays off until an explicit https URL is set, so a
    // forgotten value can never send calls or webhooks to someone else's domain.
    publicBaseUrl: (process.env.PSTN_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, ''),
    ringTimeoutSeconds: numberEnv('PSTN_RING_TIMEOUT_SECONDS', 40),
    acceptTimeoutSeconds: numberEnv('PSTN_ACCEPT_TIMEOUT_SECONDS', 90),
    maxCallSeconds: numberEnv('PSTN_MAX_CALL_SECONDS', 1800)
  },
  // Abuse limits for the endpoints that cost money (agent start, phone handoff).
  security: {
    sessionsPerIpPerHour: numberEnv('RATE_SESSIONS_PER_IP_PER_HOUR', 30),
    handoffPerSessionPerHour: numberEnv('RATE_HANDOFF_PER_SESSION_PER_HOUR', 3),
    handoffPerIpPerHour: numberEnv('RATE_HANDOFF_PER_IP_PER_HOUR', 5),
    handoffGlobalPerHour: numberEnv('RATE_HANDOFF_GLOBAL_PER_HOUR', 20)
  },
  openai: {
    apiKey: (process.env.OPENAI_API_KEY || '').trim(),
    model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    visionModel: process.env.OPENAI_VISION_MODEL || process.env.OPENAI_MODEL || 'gpt-4o-mini',
    url: process.env.OPENAI_LLM_URL || 'https://api.openai.com/v1/chat/completions'
  },
  anam: {
    apiKey: (process.env.ANAM_API_KEY || '').trim(),
    avatarId: (process.env.ANAM_AVATAR_ID || '960f614f-ea88-47c3-9883-f02094f70874').trim(),
    sampleRate: numberEnv('ANAM_SAMPLE_RATE', 24000),
    quality: (process.env.ANAM_QUALITY || 'high').trim(),
    videoEncoding: (process.env.ANAM_VIDEO_ENCODING || 'H264').trim(),
    extraParamsJson: (process.env.ANAM_EXTRA_PARAMS_JSON || '').trim()
  },
  murf: {
    apiKey: (process.env.MURF_API_KEY || '').trim(),
    baseUrl: (process.env.MURF_BASE_URL || 'wss://global.api.murf.ai/v1/speech/stream-input').trim(),
    voiceId: (process.env.MURF_VOICE_ID || 'Matthew').trim(),
    locale: (process.env.MURF_LOCALE || 'en-US').trim(),
    rate: numberEnv('MURF_RATE', 0, true),
    pitch: numberEnv('MURF_PITCH', 0, true),
    model: (process.env.MURF_MODEL || 'FALCON').trim(),
    sampleRate: numberEnv('MURF_SAMPLE_RATE', 24000),
    // Optional extra Murf parameters, e.g. a multilingual-voice option. Never overrides the standard fields.
    extraParams: jsonObjectEnv('MURF_EXTRA_PARAMS_JSON')
  }
};
