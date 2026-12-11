import { createRequire } from 'node:module';
import { config } from '../config.js';

/**
 * Server-issued, short-lived Agora RTC tokens. Tokens are mandatory: every join carries one for a
 * single channel and uid, and it expires (default 30 minutes). That covers the browser, the guide
 * agent, the avatar, the briefing agent and the phone leg. The Agora project must have its
 * Primary Certificate enabled, and AGORA_APP_CERTIFICATE must be set, or the server will not start.
 *
 * `agora-token` is a CommonJS package, hence createRequire.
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

/** Fails fast at startup when tokens cannot be created, instead of quietly joining without them. */
export function assertRtcTokensReady() {
  if (!config.agora.appId) throw new Error('AGORA_APP_ID is empty. Agora RTC tokens are mandatory, so it must be set.');
  if (!config.agora.appCertificate) throw new Error('AGORA_APP_CERTIFICATE is empty. Agora RTC tokens are mandatory: enable the Primary Certificate for this App ID in the Agora Console and put it in the server .env.');
  try {
    load();
  } catch {
    throw new Error('The "agora-token" package is not installed. Run: npm install agora-token -w backend');
  }
  // Prove the certificate and App ID can sign a token before the first user arrives.
  rtcToken('startup-self-test', 1, 60);
}

/**
 * A token for `uid` in `channel`, valid for `ttlSeconds` from now (default: AGORA_TOKEN_TTL_SECONDS, 30 minutes).
 * agora-token v2 takes both expiry arguments as seconds from now, so one value sets the token and its privileges.
 */
export function rtcToken(channel: string, uid: number, ttlSeconds = config.agora.tokenTtlSeconds) {
  const { RtcTokenBuilder, RtcRole } = load();
  if (config.agora.tokenLog) console.log(`[token] issued uid=${uid} channel=${channel} lifetime=${ttlSeconds}s`);
  return RtcTokenBuilder.buildTokenWithUid(
    config.agora.appId, config.agora.appCertificate, channel, uid, RtcRole.PUBLISHER, ttlSeconds, ttlSeconds
  );
}

/** Token for a server-side participant (guide agent, briefing agent, phone leg): same 30-minute life as the browser's. */
export function serverRtcToken(channel: string, uid: number) {
  return rtcToken(channel, uid, config.agora.tokenTtlSeconds);
}

/** Token for the avatar's uid. Own lifetime setting because Agora documents no way to renew it mid-session. */
export function avatarRtcToken(channel: string, uid: number) {
  return rtcToken(channel, uid, config.agora.avatarTokenTtlSeconds);
}
