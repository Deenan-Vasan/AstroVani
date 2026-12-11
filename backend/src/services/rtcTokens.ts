import { createRequire } from 'node:module';
import { config } from '../config.js';

/**
 * Server-issued, short-lived Agora RTC tokens.
 *
 * Token authentication is on when AGORA_APP_CERTIFICATE is set (the Agora project's Primary
 * Certificate must be enabled for the same App ID). Every join then carries a token for one
 * channel and uid that expires: the browser, the guide agent, the avatar, the briefing agent
 * and the phone leg. With no certificate the app runs in App-ID-only demo mode and tokens are
 * empty strings, exactly as before.
 *
 * The `agora-token` package is loaded only when tokens are on, so demo mode needs no extra
 * install. It is a CommonJS package, hence createRequire.
 */

type TokenLib = {
  RtcTokenBuilder: {
    buildTokenWithUid(appId: string, appCertificate: string, channel: string, uid: number, role: number, tokenExpire: number, privilegeExpire: number): string;
  };
  RtcRole: { PUBLISHER: number };
};

const requireFromHere = createRequire(import.meta.url);
let lib: TokenLib | null = null;

function load(): TokenLib {
  if (!lib) lib = requireFromHere('agora-token') as TokenLib;
  return lib;
}

export function rtcTokensEnabled() {
  return Boolean(config.agora.appCertificate);
}

/** Fails fast at startup when tokens are on but cannot be created, instead of quietly joining without them. */
export function assertRtcTokensReady() {
  if (!rtcTokensEnabled()) return;
  if (!config.agora.appId) throw new Error('AGORA_APP_CERTIFICATE is set but AGORA_APP_ID is empty.');
  try {
    load();
  } catch {
    throw new Error('AGORA_APP_CERTIFICATE is set but the "agora-token" package is not installed. Run: npm install agora-token -w backend');
  }
  // Prove the certificate and App ID can sign a token before the first user arrives.
  rtcToken('startup-self-test', 1, 60);
}

/**
 * A token for `uid` in `channel`, valid for `ttlSeconds` (defaults to the browser lifetime).
 * Returns '' in demo mode, which Agora accepts when the certificate is off.
 */
export function rtcToken(channel: string, uid: number, ttlSeconds = config.agora.tokenTtlSeconds) {
  if (!rtcTokensEnabled()) return '';
  const { RtcTokenBuilder, RtcRole } = load();
  return RtcTokenBuilder.buildTokenWithUid(
    config.agora.appId, config.agora.appCertificate, channel, uid, RtcRole.PUBLISHER, ttlSeconds, ttlSeconds
  );
}

/** Longer-lived token for server-side participants (agents, avatar, phone leg) that cannot refresh in-call. */
export function serverRtcToken(channel: string, uid: number) {
  return rtcToken(channel, uid, config.agora.agentTokenTtlSeconds);
}
