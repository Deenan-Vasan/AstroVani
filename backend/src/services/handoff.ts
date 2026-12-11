import { randomUUID, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { generateChart } from './chartGenerator.js';
import { makeChannelName, makeRtcUid } from './agoraRtcSession.js';
import { pstnConfigured, pstnEndCall, pstnOutbound, pstnRebridge } from './agoraPstn.js';
import { speakAgoraAgent, startBriefingAgent, stopAgoraAgent } from './agoraConvoAi.js';

/**
 * Warm hand-off from the AI guide to a human astrologer.
 *
 *   user asks -> guide keeps talking -> PSTN call to astrologer 1 into a private briefing
 *   channel -> briefing agent reads the summary, asks for "1" -> on 1: stop briefing agent,
 *   rebridge the same call into the user's channel -> guide introduces and stops.
 *   No answer / no key / failure -> next astrologer -> none left: the guide carries on.
 *
 * State is in memory on purpose (two astrologers, short calls). A restart mid-handoff
 * drops the state, and the gateway's call timeout ends any orphaned call.
 */

export type HandoffStatus =
  | 'calling'      // dialling an astrologer
  | 'briefing'     // astrologer answered, briefing agent speaking
  | 'connecting'   // astrologer accepted, moving the call into the user's channel
  | 'connected'    // astrologer is in the user's channel
  | 'ended'        // astrologer hung up after connecting
  | 'unavailable'  // nobody accepted
  | 'cancelled'    // user cancelled
  | 'failed';

export type HandoffRequest = {
  userChannel: string;
  userUid: number;
  guideAgentId?: string;
  profile?: { name?: string; date?: string; time?: string; place?: string; language?: string };
  palmSummary?: string;
  reason?: string;
  recentUserLines?: string[];
  /** What the user has on screen, e.g. "Ganesha Puja". */
  focus?: string;
};

type Handoff = {
  id: string;
  status: HandoffStatus;
  req: HandoffRequest;
  index: number;                 // which astrologer is being tried
  briefingChannel: string;
  callUid: number;
  callId?: string;
  briefingAgentId?: string;
  astrologerUid?: number;
  summary: { script: string; background: string };
  timers: Set<ReturnType<typeof setTimeout>>;
  briefingStarted: boolean;
  createdAt: number;
};

const handoffs = new Map<string, Handoff>();
const TERMINAL: HandoffStatus[] = ['ended', 'unavailable', 'cancelled', 'failed'];

const HOLD_LINE = "One moment, I'm reaching out to an astrologer for you. I'm still here with you while we wait.";
const NONE_LINE = "I'm sorry, none of our astrologers could join right now. I'm still here, and happy to keep going together.";
const INTRO_LINE = "Your astrologer has joined. I'll step back now.";

function isActive(h: Handoff) { return !TERMINAL.includes(h.status); }

function clean(text: string | undefined, max: number) {
  return (text || '').replace(/\s+/g, ' ').replace(/[<>{}]/g, '').trim().slice(0, max);
}

function later(h: Handoff, ms: number, fn: () => void) {
  const t = setTimeout(() => { h.timers.delete(t); try { fn(); } catch (e) { console.error('[handoff] timer error:', e); } }, ms);
  h.timers.add(t);
}
function clearTimers(h: Handoff) { for (const t of h.timers) clearTimeout(t); h.timers.clear(); }

/** Never put an astrologer's number or a user's details in a log line. */
function log(h: Handoff, message: string) { console.log(`[handoff ${h.id.slice(0, 8)}] ${message}`); }

/** Replies that carry no information on their own ("Yes.", "Okay") and must not be passed on as the reason. */
const FILLER = /^(?:yes|yeah|yep|yup|ok|okay|sure|no|nope|please|hello|hi|hmm|hm|thanks|thank you|go ahead|fine|alright|right|ஆம்|சரி|हाँ|हां|जी)[\s.!?]*$/i;

function substantiveLines(lines?: string[]) {
  return (lines ?? []).map(l => clean(l, 200)).filter(l => l && !FILLER.test(l));
}

/** "I want to book puja." becomes "Deenan wants to book puja and is looking for your support." */
function describeNeed(who: string, ask: string, focus?: string) {
  let t = ask.replace(/[.!?\s]+$/, '');
  if (focus) {
    // "book this puja" -> "book the Ganesha Puja"; "book puja" -> "book puja (the Ganesha Puja shown in the app)".
    const named = t.replace(/\b(?:this|that|the)\s+(?:puja|pooja|gemstone|stone|mantra|practice|remedy|ritual)\b/i, `the ${focus}`);
    const bare = t.replace(/\b(?:this|that|it)$/i, `the ${focus}`);
    t = named !== t ? named : bare !== t ? bare : (t.toLowerCase().includes(focus.toLowerCase()) ? t : `${t} (the ${focus} shown in the app)`);
  }
  const support = 'looking for your support';
  let m = t.match(/^i\s+want\s+to\s+(.+)$/i);
  if (m) return `${who} wants to ${m[1]} and is ${support}.`;
  m = t.match(/^i(?:\s+would|'d)\s+like\s+to\s+(.+)$/i);
  if (m) return `${who} would like to ${m[1]} and is ${support}.`;
  m = t.match(/^i\s+need\s+to\s+(.+)$/i);
  if (m) return `${who} needs to ${m[1]} and is ${support}.`;
  m = t.match(/^i\s+need\s+(.+)$/i);
  if (m) return `${who} needs ${m[1]} and is ${support}.`;
  m = t.match(/^(?:please\s+)?(book|arrange|buy|get|schedule|perform|organi[sz]e|order)\s+(.+)$/i);
  if (m) return `${who} wants to ${m[1].toLowerCase()} ${m[2]} and is ${support}.`;
  return `${who} asked: ${t}. They are ${support}.`;
}

async function buildSummary(req: HandoffRequest) {
  const p = req.profile;
  const known = [p?.name, p?.date, p?.time, p?.place].every(Boolean);
  let chartLine = '';
  if (known) {
    try {
      const c = await generateChart({ name: p!.name!, date: p!.date!, time: p!.time!, place: p!.place! });
      chartLine = `Lagna ${c.lagna}, Moon sign ${c.moonSign}, nakshatra ${c.nakshatra}, running ${c.dasha} dasha.`;
    } catch { /* the summary still works without the chart */ }
  }
  const who = p?.name ? `${clean(p.name, 40)}` : 'A user';
  const born = known ? `Born ${clean(p!.date, 20)} at ${clean(p!.time, 12)} in ${clean(p!.place, 60)}.` : 'Birth details are not complete yet.';
  // What the astrologer is told they are needed for. Bare answers such as "Yes." (the reply to
  // the connect offer) say nothing, so the last real request is used and phrased about the person.
  const lines = substantiveLines(req.recentUserLines);
  const ask = clean(req.reason, 200) || lines[lines.length - 1] || '';
  const focus = clean(req.focus, 100);
  const need = ask ? describeNeed(who, ask, focus || undefined) : '';
  const lang = clean(p?.language, 20);
  const script = [
    'Hello, this is AstroVani.',
    `${who} is waiting for you in the app.`,
    born,
    chartLine,
    need,
    lang ? `Their language preference is ${lang}.` : '',
    'Can you connect now? Please press 1 on your keypad.'
  ].filter(Boolean).join(' ');
  const background = [
    `User: ${who}. ${born} ${chartLine}`,
    req.palmSummary ? `Palm reading summary: ${clean(req.palmSummary, 500)}` : '',
    lines.length ? `Recent things the user said: ${lines.join(' | ')}` : ''
  ].filter(Boolean).join('\n');
  return { script, background };
}

async function guideSay(h: Handoff, text: string) {
  if (!h.req.guideAgentId) return;
  try { await speakAgoraAgent(h.req.guideAgentId, text, true); } catch (e) { log(h, `guide speak failed: ${(e as Error).message}`); }
}

async function stopBriefing(h: Handoff) {
  const id = h.briefingAgentId;
  h.briefingAgentId = undefined;
  if (id) { try { await stopAgoraAgent(id); } catch { /* already gone */ } }
}

async function hangUp(h: Handoff) {
  if (h.callId) { try { await pstnEndCall(h.callId); } catch (e) { log(h, `endcall failed: ${(e as Error).message}`); } }
}

async function finish(h: Handoff, status: HandoffStatus, line?: string) {
  if (!isActive(h)) return;
  h.status = status;
  clearTimers(h);
  log(h, `-> ${status}`);
  await stopBriefing(h);
  if (status !== 'ended') await hangUp(h);
  if (line) await guideSay(h, line);
  // Keep the record briefly so the browser's last status poll still finds it.
  setTimeout(() => handoffs.delete(h.id), 10 * 60 * 1000).unref?.();
}

/** Drop the current astrologer and dial the next, or give up. */
async function tryNext(h: Handoff, why: string) {
  if (!isActive(h)) return;
  log(h, `astrologer ${h.index + 1} did not connect (${why})`);
  clearTimers(h);
  await stopBriefing(h);
  await hangUp(h);
  h.callId = undefined;
  h.briefingStarted = false;
  h.index += 1;
  if (h.index >= config.pstn.astrologerNumbers.length) {
    await finish(h, 'unavailable', NONE_LINE);
    return;
  }
  await dial(h);
}

async function dial(h: Handoff) {
  h.status = 'calling';
  h.briefingChannel = makeChannelName('astrovani-brief');
  h.callUid = makeRtcUid();
  const to = config.pstn.astrologerNumbers[h.index];
  log(h, `dialling astrologer ${h.index + 1} of ${config.pstn.astrologerNumbers.length}`);
  let result;
  try {
    result = await pstnOutbound({ to, channel: h.briefingChannel, uid: h.callUid });
  } catch (e) {
    return void tryNext(h, `gateway unreachable: ${(e as Error).message}`);
  }
  if (!result.success || !result.callid) return void tryNext(h, result.reason || 'outbound rejected');
  h.callId = result.callid;
  // The gateway only replies once the phone has been answered, so success here means the
  // astrologer is on the line. Start the briefing from this point, instead of relying only on
  // the webhook, which can be late or lost (it needs the public tunnel to be reachable).
  // startBriefing is idempotent, so a webhook that arrives as well does no harm.
  later(h, 1000, () => { void startBriefing(h); });
  later(h, config.pstn.ringTimeoutSeconds * 1000, () => { if (h.status === 'calling') void tryNext(h, 'no answer'); });
}

async function startBriefing(h: Handoff) {
  if (h.briefingStarted || !isActive(h) || h.status === 'connecting' || h.status === 'connected') return;
  h.briefingStarted = true;
  h.status = 'briefing';
  clearTimers(h);
  later(h, config.pstn.acceptTimeoutSeconds * 1000, () => { if (h.status === 'briefing') void tryNext(h, 'no key press'); });
  try {
    const agent = await startBriefingAgent({
      channel: h.briefingChannel, callUid: h.callUid, script: h.summary.script, background: h.summary.background
    });
    h.briefingAgentId = agent.agent_id;
    log(h, 'briefing agent started');
  } catch (e) {
    void tryNext(h, `briefing agent failed: ${(e as Error).message}`);
  }
}

async function accept(h: Handoff) {
  if (h.status !== 'briefing' || !h.callId) return;
  h.status = 'connecting';
  clearTimers(h);
  log(h, 'astrologer pressed 1, moving the call into the user channel');
  await stopBriefing(h);
  h.astrologerUid = makeRtcUid();
  let result;
  try {
    result = await pstnRebridge({
      callid: h.callId, channel: h.req.userChannel, uid: h.astrologerUid,
      currentChannel: h.briefingChannel, currentUid: h.callUid
    });
  } catch (e) {
    return void tryNext(h, `rebridge unreachable: ${(e as Error).message}`);
  }
  if (!result.success) return void tryNext(h, `rebridge refused: ${result.reason || 'unknown'}`);
  // The webhook confirms the move. If it never arrives, treat it as failed.
  later(h, 15000, () => { if (h.status === 'connecting') void tryNext(h, 'rebridge not confirmed'); });
}

async function connected(h: Handoff) {
  if (h.status !== 'connecting') return;
  h.status = 'connected';
  clearTimers(h);
  log(h, 'astrologer is in the user channel');
  await guideSay(h, INTRO_LINE);
  // The guide only listens to the user, so it is stopped after the introduction so it cannot
  // talk over the astrologer. Wait roughly as long as the line takes to speak.
  const guide = h.req.guideAgentId;
  if (guide) later(h, 800 + INTRO_LINE.length * 55, () => { void stopAgoraAgent(guide).catch(() => undefined); });
}

export function handoffAvailable() { return pstnConfigured(); }

export async function requestHandoff(req: HandoffRequest) {
  if (!pstnConfigured()) throw new HandoffError(503, 'Astrologer handoff is not configured.');
  for (const h of handoffs.values()) {
    if (isActive(h) && h.req.userChannel === req.userChannel) return { id: h.id, status: h.status };
  }
  const active = [...handoffs.values()].filter(isActive).length;
  if (active >= config.pstn.astrologerNumbers.length) throw new HandoffError(429, 'All astrologers are busy right now. Please try again shortly.');

  const h: Handoff = {
    id: randomUUID(), status: 'calling', req, index: 0,
    briefingChannel: '', callUid: 0, summary: await buildSummary(req),
    timers: new Set(), briefingStarted: false, createdAt: Date.now()
  };
  handoffs.set(h.id, h);
  void guideSay(h, HOLD_LINE);
  void dial(h);
  return { id: h.id, status: h.status };
}

export class HandoffError extends Error {
  constructor(public httpStatus: number, message: string) { super(message); }
}

/** The user channel a handoff belongs to, so callers can be checked against their own session. */
export function handoffOwner(id: string) {
  return handoffs.get(id)?.req.userChannel ?? null;
}

export function getHandoff(id: string) {
  const h = handoffs.get(id);
  if (!h) return null;
  return { id: h.id, status: h.status, message: statusMessage(h.status) };
}

export async function cancelHandoff(id: string) {
  const h = handoffs.get(id);
  if (!h) return false;
  await finish(h, 'cancelled');
  return true;
}

function statusMessage(s: HandoffStatus) {
  switch (s) {
    case 'calling': return 'Reaching out to an astrologer…';
    case 'briefing': return 'An astrologer is being briefed…';
    case 'connecting': return 'Connecting you now…';
    case 'connected': return 'Your astrologer is on the line.';
    case 'ended': return 'The astrologer has left the call.';
    case 'unavailable': return 'No astrologer could join right now.';
    case 'cancelled': return 'Cancelled.';
    default: return 'Something went wrong connecting an astrologer.';
  }
}

export function webhookSecretMatches(candidate: string) {
  const a = Buffer.from(candidate);
  const b = Buffer.from(config.pstn.webhookSecret);
  return a.length === b.length && b.length > 0 && timingSafeEqual(a, b);
}

type GatewayEvent = {
  event?: string; callid?: string; channel?: string; uid?: string | number; digits?: string; rebridge?: boolean;
};

function findForEvent(ev: GatewayEvent) {
  for (const h of handoffs.values()) {
    if (!isActive(h)) continue;
    if (ev.callid && h.callId && ev.callid === h.callId) return h;
    if (ev.channel && (ev.channel === h.briefingChannel || ev.channel === h.req.userChannel)) return h;
  }
  return undefined;
}

/** Gateway lifecycle events. Fire-and-forget on their side, no retries, so handlers are idempotent. */
export async function handleGatewayEvent(ev: GatewayEvent) {
  const h = findForEvent(ev);
  if (!h) return;
  if (ev.callid && !h.callId) h.callId = ev.callid;
  switch (ev.event) {
    case 'call_answered':
      // Normally agora_bridge_start follows within a moment; this is the fallback if it is lost.
      later(h, 2500, () => { void startBriefing(h); });
      break;
    case 'agora_bridge_start':
      if (ev.channel === h.req.userChannel) await connected(h);
      else if (ev.channel === h.briefingChannel) await startBriefing(h);
      break;
    case 'agora_bridge_failed':
      if (h.status === 'connecting') await tryNext(h, 'rebridge failed');
      break;
    case 'dtmf_received':
      if (h.status === 'briefing') {
        if ((ev.digits || '').includes('1')) await accept(h);
        else log(h, 'a key other than 1 was pressed, treating it as a no');
        if (!(ev.digits || '').includes('1') && h.status === 'briefing') await tryNext(h, 'declined');
      }
      break;
    case 'call_hangup':
      if (h.status === 'connected') await finish(h, 'ended');
      else if (h.status === 'calling' || h.status === 'briefing' || h.status === 'connecting') await tryNext(h, 'astrologer hung up');
      break;
    default:
      break;
  }
}
