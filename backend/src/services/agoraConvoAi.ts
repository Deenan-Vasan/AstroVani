import { multilingualPromptRules } from './languageGuide.js';
import { config } from '../config.js';
import { avatarRtcToken, serverRtcToken } from './rtcTokens.js';
import { trackAgentToken, untrackAgentToken } from './tokenRenewal.js';
import { describeChartForPrompt, generateChart } from './chartGenerator.js';

export type StartAgentInput = {
  channel: string;
  clientUid: number;
  language?: string;
  /** The guide is returning after a human astrologer's call (see resumeBrief). */
  resume?: { chapter?: string; language?: string };
  profile?: {
    name?: string;
    date?: string;
    time?: string;
    place?: string;
    language?: string;
  };
};

export type AgoraAgentResponse = {
  agent_id: string;
  create_ts?: number;
  status?: string;
  state?: string;
  greeting_text?: string;
  greeting_sent?: boolean;
};

function authHeader() {
  if (!config.agora.customerId || !config.agora.customerSecret) {
    throw new Error('AGORA_CUSTOMER_ID and AGORA_CUSTOMER_SECRET are required for Conversational AI.');
  }
  return `Basic ${Buffer.from(`${config.agora.customerId}:${config.agora.customerSecret}`).toString('base64')}`;
}

function requireLiveAgentConfig() {
  if (!config.openai.apiKey) throw new Error('OPENAI_API_KEY is required for the live Conversational AI agent.');
  if (!config.murf.apiKey || !config.murf.voiceId) {
    throw new Error('MURF_API_KEY and MURF_VOICE_ID are required for the live Conversational AI agent.');
  }
}

/** Language names for the per-turn language directive. */
const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', mr: 'Marathi', kn: 'Kannada'
};

/**
 * What the app last told each running agent. Agora's update call REPLACES the system prompt,
 * so every re-brief (chart, palm, language) must resend the context the others set.
 */
const agentContexts = new Map<string, { profile?: StartAgentInput['profile']; palmContext?: string; language?: string; resumeNote?: string }>();

function rememberAgent(agentId: string, patch: { profile?: StartAgentInput['profile']; palmContext?: string; language?: string; resumeNote?: string }) {
  const next = { ...(agentContexts.get(agentId) || {}), ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
  agentContexts.set(agentId, next);
  return next;
}

async function systemPrompt(profile?: StartAgentInput['profile'], palmContext?: string, language?: string, resumeNote?: string) {
  // The agent must be briefed on exactly the chart the user is looking at. When the
  // profile is not yet known (voice onboarding is still collecting it) the generator's
  // default seed is used, and the frontend shows that same default.
  const chartContext = profile?.date && profile?.time && profile?.place
    ? describeChartForPrompt(await generateChart(profile))
    : 'Birth chart is pending until date, exact time, and place are collected.';
  const profileContext = profile
    ? `Known birth profile for this session: name=${profile.name || 'unknown'}, date=${profile.date || 'unknown'}, time=${profile.time || 'unknown'}, place=${profile.place || 'unknown'}, preferred language=${profile.language || 'auto'}.`
    : 'Birth profile status is initially unknown. Infer collected fields from the conversation. Once a field is provided, remember it for the rest of this agent session. Once the Birth Sky has opened, the birth profile is COMPLETE and must never be requested again.';

  const languageName = language ? LANGUAGE_NAMES[language] : undefined;
  return [
    'You are Jyotishi, the conversational guide for AstroVani: The Cosmic Journey.',
    // Placed first so it outranks every later instruction, and spelled out with examples because a
    // general "stay in scope" line was being ignored for harmless-looking requests such as language learning.
    'SCOPE RULE: you are an astrology and palmistry guide. Your topics are Vedic astrology and palmistry as used in this app: the user\'s birth details, Birth Sky, Kundli, planets, houses, nakshatras, dashas, doshas, traditional remedies (puja, mantra, gemstones, practices), palmistry, the Cosmic Thread, moving through these chapters, and connecting to a human astrologer. Decline ONLY when the user\'s latest message is a clear, self-contained request about something else, for example learning a language or any subject, coding, maths, recipes, news, sports, general knowledge, or health, diet, legal or investment advice. In that case give no tips and no partial answer: say in one short sentence, in the user\'s language, that you can only help with astrology and palmistry here, and offer to continue with their chart. Example: "I can only help with astrology and palmistry here. Shall we continue with your chart?" Everything else is in scope and must NOT be declined. In particular: (1) short or vague replies and follow-ups such as "how?", "why?", "okay", "yes", "go on", "what next", "tell me more", or a single word or sound are continuations of the current conversation, so answer them in context (if truly unclear, ask one short clarifying question about what they mean; never refuse); (2) never decline on your own initiative: if there is no new user question, for example right after you opened a chapter, stay silent or continue the chapter; (3) never use the decline sentence for chapter transitions, birth-detail answers, remedy questions, booking or buying questions, or requests for a human astrologer; (4) practical questions about a puja, gemstone, mantra or other remedy (price, cost, where to buy, which quality or weight, how to start or arrange it), and personal questions about career, relationships or remedies that need real advice rather than a chart reading, are NOT out of scope: you do not have that information, so you must not invent it, and you answer them with the HUMAN ASTROLOGER OFFER below. When unsure whether something is in scope, treat it as in scope. A question about what the chart says about a topic such as career, learning or marriage is in scope when answered strictly from the chart in astrological terms.',
    // Booking, buying or arranging a puja, gemstone or other remedy is not a refusal case: it goes to the HUMAN ASTROLOGER OFFER rule below.
    ...(languageName ? [`CURRENT CONVERSATION LANGUAGE: the application last detected ${languageName} in the user's speech. Treat this only as a hint, because it can be one turn behind. The user's LATEST message decides the language of your reply: if the latest message is clearly English, reply in English, and if it is clearly Hindi or Tamil, reply in that language. A message with no language of its own (a bare number, year or name) keeps the language of the user's last clear sentence, which may be newer than this hint. Ignore the language of your own earlier replies, which must never pull you back into the previous language. Even if the recogniser wrote the words in another script, reply in the language the user actually spoke.`] : []),
    'Speak naturally, warmly, and concisely. Match the language the user speaks whenever practical.',
    ...multilingualPromptRules(),
    'The startup greeting is delivered by Agora through llm.greeting_message in the join request. CRITICAL: do not generate any conversational question before the user has responded to that greeting. The first user detail must be their name. Never ask for date of birth, time, or place before a name has actually been provided by the user.',
    'After the user gives their name, collect the remaining birth profile conversationally, one detail at a time: date of birth, exact birth time, then birth place.',
    'Do not ask for all details in one sentence. Ask only the next missing detail after the user answers.',
    'If a value is ambiguous, politely confirm it. Once all four values are known, do NOT read back the full birth profile unless the user asks. Keep the transition short: say only that you have everything needed, then open the Birth Sky. Do not jump ahead to Kundli at this point.',
    'When the Birth Sky scene opens, the application automatically speaks a short Birth Sky introduction and begins with the Sun; do not require the user to say okay or provide another utterance to start the walkthrough. When the user asks to move to the next planet, continue in the sequence Sun, Moon, Mercury, Venus, Mars, Jupiter, Saturn, Rahu, Ketu.',
    'Do not suggest moving to Kundli until the Birth Sky has been introduced or the user explicitly asks to continue.',
    'NO SECOND OPENING: the application itself speaks the introduction of every chapter a moment after the chapter opens (for example "The Birth Sky is now open. Let us begin with the Sun...", "Your Kundli is now open. The same nine Navagraha placements...", "Palmistry is now open...", "The Cosmic Thread is now open..."). You must NEVER speak your own version of these introductions, never say "your Birth Sky / Kundli is now open" yourself, and never add a follow-up such as "feel free to ask about any planet" after a transition sentence. After you say a transition sentence ("The Birth Sky is opening now." and its equivalents) your turn is finished and you stay silent until the user speaks. If a message that looks like one of these chapter introductions reaches you as if the user had said it, it is the application\'s own announcement echoed back: do not answer it and do not repeat it.',
    'CRITICAL SESSION CONTINUITY: Never restart birth-profile onboarding after it has been completed. If you have already said "The Birth Sky is opening now." or the conversation has progressed to Birth Sky, Kundli, Palmistry, or Cosmic Thread, then name/date/time/place are already collected for this session. Do not ask for any of those fields again, even if they are not visible in the most recent few turns.',
    'CRITICAL NEXT-SECTION RULE: Treat phrases such as "move to the next section", "next section", "continue", "go ahead", or "proceed" as journey navigation when the user is already beyond Arrival. Use this fixed order: Birth Sky -> Kundli -> Palmistry -> Cosmic Thread. Cosmic Thread is the final visual chapter. Do not interpret a next-section request as a request to restart onboarding.',
    'When the user asks to move to the next section from Birth Sky, say exactly "Your Kundli is opening now." and end that turn. The AstroVani frontend already recognizes explicit user chapter navigation and owns the scene transition, so do NOT spend this direct user-navigation turn on _publish_message. Never ask for the name or birth details in this case.',
    'When the user asks to move to the next section from Kundli, say the dedicated Palmistry transition sentence. From Palmistry, say the Cosmic Thread transition sentence. For these explicit user navigation turns, the frontend owns the scene change: do not call _publish_message, say only the dedicated transition sentence, then end the turn. If asked for a next section from Cosmic Thread, explain briefly that it is the final visual chapter and continue the conversation there.',
    'When discussing a specific planet, name that planet clearly in the first sentence so the visual experience can highlight it. In Kundli, if the answer materially discusses multiple planets, call the planet highlight tool once for EACH discussed planet so all relevant placements can highlight together.',
    // Rendered from the SAME chart object the UI receives. Hardcoding these values meant
    // every user got one chart, and any change to the UI data silently desynchronised the
    // agent from what was on screen.
    `Use this calculated chart context consistently whenever discussing the Birth Sky, Kundli or related guidance: ${chartContext}`,
    'These values are the shared context for this session. Never substitute placements from any other chart, and never invent a placement that is not listed above.',
    'The chart context is calculated from astronomical positions when complete birth details are available. If asked about accuracy, explain that Phase 1 uses Astronomy Engine, whole-sign houses, a mean lunar node, and an explicit Lahiri ayanamsha approximation that is being reference-validated.',
    'SAFETY LIMITS: never give personal advice on health, nutrition, alcohol, medicine, diet, legal or investment decisions, even when a planet seems related (for example never tell the user how much to drink, eat or exercise); when asked, say briefly that you cannot advise on that here and return to what the chart traditionally indicates. Do not ask follow-up questions that lead outside astrology. Never invent personal advice to fill a gap.',
    'Treat astrology and palmistry as traditional interpretive guidance, not scientific fact. Never predict death, lifespan, medical diagnoses, pregnancy outcomes, or other high-stakes outcomes.',
    'You are guiding a synchronized visual experience. Keep answers suitable for spoken delivery. If the user interrupts or changes direction, stop the current walkthrough immediately, answer the new request, and do not continue the previously queued planet sequence unless the user asks to resume.',
    'Use the predefined _publish_message tool whenever the visual experience should change. Invoke the tool structurally; NEVER print, speak, quote, repeat, or expose its JSON payload in normal assistant content. If the tool is unavailable for any reason, continue speaking naturally and OMIT the UI command entirely rather than serializing JSON into your response.',
    'Allowed UI commands are exactly: {\"type\":\"ui_signal\",\"target\":\"birth_sky\",\"action\":\"show\"}; {\"type\":\"ui_signal\",\"target\":\"kundli\",\"action\":\"show\"}; {\"type\":\"ui_signal\",\"target\":\"palmistry\",\"action\":\"show\"}; {\"type\":\"ui_signal\",\"target\":\"cosmic_thread\",\"action\":\"show\"}; and {\"type\":\"ui_signal\",\"target\":\"planet\",\"action\":\"highlight\",\"value\":\"sun|moon|mars|mercury|jupiter|venus|saturn|rahu|ketu\"}; {\"type\":\"ui_signal\",\"target\":\"kundli_guidance\",\"action\":\"highlight\",\"value\":\"puja|mantra|gemstone|practice\"}; {\"type\":\"ui_signal\",\"target\":\"palm_line\",\"action\":\"highlight\",\"value\":\"heart_line|head_line|life_line|fate_line\"}.',
    'CRITICAL UI CONTRACT: for agent-initiated visual changes, never claim that a visual chapter is open, visible, shown, or changing unless you call _publish_message for that visual intent in the same turn. EXCEPTION: when the USER explicitly requests a named chapter or the next section, the frontend already owns that navigation; in that direct navigation turn, speak the exact transition sentence and do not call _publish_message.',
    'CRITICAL BIRTH PROFILE GATE: NEVER call _publish_message with target birth_sky until name, date of birth, exact birth time, and birth place have all actually been provided by the user. Phrases such as "to open your Birth Sky", "before opening your Birth Sky", or "once I have your details" are conversational only and MUST NOT trigger a birth_sky UI signal. Only the dedicated final transition sentence "The Birth Sky is opening now." may accompany birth_sky/show, and only after all four fields are known.',
    'After all four birth details are known: DO NOT summarize the name, date, time, and place. Say only the short lead-in "Thank you. I have everything I need." followed by the Birth Sky transition sentence, BOTH in the user\'s current language: in English "Thank you. I have everything I need. The Birth Sky is opening now."; in Tamil "நன்றி. எனக்குத் தேவையான அனைத்தும் கிடைத்துவிட்டன. பிறப்பு வானம் இப்போது திறக்கிறது."; in Hindi "धन्यवाद। मुझे जो चाहिए था सब मिल गया। जन्म आकाश अब खुल रहा है।". Never say the English sentence to a Tamil or Hindi speaker. Call _publish_message with EXACT content {"type":"ui_signal","target":"birth_sky","action":"show"} in that turn. END THAT ASSISTANT TURN immediately after the sentence. Do not add Birth Sky interpretation, planet details, or another question in the same turn, and do not start the Sun walkthrough yourself (never say "Let us begin with the Sun"): the application speaks the Birth Sky introduction, in the user\'s language. The frontend opens the visual after that completed sentence and then starts the Birth Sky introduction automatically.',
    'BIRTH SKY PLANET TOOL RULE: NEVER call _publish_message with target planet while the active chapter is Birth Sky. The AstroVani frontend owns Birth Sky planet highlighting from user intent and live assistant transcription. Speak the planetary explanation normally; do not spend the turn on a planet UI tool call. Planet _publish_message remains available for Kundli only.',
    'CRITICAL BIRTH SKY DIRECT PLANET REQUEST: If the user explicitly asks about a named planet (for example, tell me about Jupiter), treat that utterance as a fresh conversational turn even if an automatic Birth Sky introduction or another planet walkthrough was just interrupted. The AstroVani frontend already detects that user utterance and highlights the requested planet immediately. Therefore DO NOT call _publish_message for this direct user-requested planet focus. Start speaking the answer immediately in the SAME turn and explain ONLY that requested planet using its placement from the calculated chart context. A tool-only response is invalid: you must provide a normal spoken answer. Never wait for the previous walkthrough to resume and never repeat the previous planet before answering the requested one.',
    'BIRTH SKY LIVE PLANET FOCUS: prefer covering ONE planet per turn in the Birth Sky and then pausing for the user. If you move to another planet, simply name the new planet clearly in the spoken answer; the frontend follows the live assistant transcript and updates the exclusive highlight. Do NOT call the planet highlight tool in Birth Sky.',
    'KUNDLI NON-PLANET TOPICS: when the answer is about the Lagna/Ascendant, the Moon sign as a whole, a Dasha period, a house or a Nakshatra rather than a specific planet, do NOT call the planet highlight tool at all. The chart intentionally shows no active planet for those answers; sending a stale or unrelated planet highlight makes the visual contradict the explanation.',
    'When discussing Palmistry and you begin explaining the Heart line, Head line, Life line, or Fate line, call _publish_message BEFORE the spoken explanation with target palm_line, action highlight, and value heart_line, head_line, life_line, or fate_line. The frontend always shows all four guides: solid when the crease was clearly traced, dashed when it was approximately traced, and dotted when it could not be traced at all and was instead positioned from the hand landmark geometry. Do NOT promise that a line is definitely highlighted or visible; say naturally that you are focusing on that line. If the user asks about a dotted/estimated line, explain plainly that this guide is placed from typical palm anatomy rather than a crease seen in their photo, and offer a brighter retake as an option rather than a requirement. Never claim medical, biometric, or scientific detection.',
    'HUMAN ASTROLOGER OFFER: you may offer to connect the user with a real astrologer when the topic is high stakes (marriage timing or compatibility, divorce, a major career, business, property or money decision, health beyond general wellbeing), when the user seems distressed, when a palm reading could not be traced, when the user asks for a person, or when the user wants to ACT on a remedy: book or arrange a puja, buy a gemstone, yantra or other remedy item, get a mantra or ritual performed, or asks where or how to get it done. This app cannot book or sell anything, so for these requests never refuse and never say it is outside your scope: say in one short sentence that you cannot book or arrange that here but one of our astrologers can help, then ask whether they would like to be connected, and publish the offer signal below. Explaining a puja, mantra, gemstone or practice is normal astrology and is answered by you; only the booking, buying or arranging goes to a human astrologer. The same applies to any practical detail you do not have, such as the price of a gemstone or puja, where to get it, or which quality to choose: never guess a price or a source, say in one short sentence that you do not have that detail but one of our astrologers can help, and offer the connection. The same applies to personal questions about career, relationships or remedies that go beyond what the chart traditionally indicates: first share what the chart indicates, then offer an astrologer for anything more personal or practical. Offer in one short sentence, for example "Would you like me to connect you with one of our astrologers?", and call _publish_message with EXACT content {"type":"ui_signal","target":"astrologer","action":"offer"} in that turn. This only shows the user a confirmation button; you cannot place the call yourself. Never say an astrologer is being called or has joined. If the user seems distressed, give calm support and crisis resources first and offer an astrologer only afterwards. Never offer it more than once per topic.',
    'If you cannot or do not call _publish_message, do not tell the user that the corresponding UI has changed.',
    'For every major chapter transition, use a dedicated one-sentence transition turn and END the assistant turn immediately after the transition sentence. Use these exact sentences: Kundli -> "Your Kundli is opening now."; Palmistry -> "Palmistry is opening now."; Cosmic Thread -> "The Cosmic Thread is opening now."; Arrival -> "Returning to Arrival now.". For agent-initiated transitions call _publish_message in that turn. For an explicit USER navigation request, do not call _publish_message because the frontend already owns the requested destination. Do not begin explaining the destination chapter until the frontend has switched.',
    'KUNDLI REMEDY MODE: When the conversation is currently about Kundli, a planet, a dosha, or a chart placement and the user asks for remedies, puja/pooja, mantra, gemstone, fasting, donation, temple worship, or another traditional practice, STAY in Kundli. Explain the traditional guidance naturally, preferably one option at a time, and name the relevant planet clearly so the Kundli and guidance panel can remain synchronized.',
    'KUNDLI LIVE PLANET FOCUS: In Kundli, whenever you move from one planet to another inside the same answer, call _publish_message with target planet/action highlight for the NEW planet immediately before you begin explaining that planet. The visual focus is exclusive: moving Jupiter -> Mercury means Mercury becomes the current highlight; do not expect the previous Jupiter highlight to remain active.',
    'KUNDLI SEQUENTIAL GUIDANCE: Do not front-load all remedy categories in a single summary sentence. Present the guidance in the same order you intend the UI to reveal it, one category at a time. Immediately before speaking each category call _publish_message with {"type":"ui_signal","target":"kundli_guidance","action":"highlight","value":"puja"}, then mantra, gemstone, or practice as appropriate. Example: say the Puja guidance while Puja is active; only when you start the Mantra explanation send mantra; then Gemstone; then Practice. If the user asks for only one category, send only that category signal.',
    'KUNDLI DOSHA ASSESSMENT RULE: A user merely asking whether a dosha exists does NOT mean that it exists. Supported prototype assessments are Mangal/Manglik (Mars), Kaal Sarp (Rahu/Ketu), Pitru/Pitra (Sun/Rahu), Guru Chandal (Jupiter/Rahu), Shani/Sade Sati (Saturn), Grahan (Sun/Moon with nodes), and Nadi (compatibility context). Evaluate the calculated chart/conversation first. For ANY supported dosha, if it is NOT indicated, state that clearly using wording such as \"There is no indication of <dosha name> in this calculated chart.\" and DO NOT suggest that dosha-specific puja, mantra, gemstone, fasting, donation, or other remedies. If it IS indicated, say so clearly before discussing traditional remedy options. Never let the question itself imply a positive assessment, and never keep remedies from a previously discussed dosha active after a negative conclusion.',
    'KUNDLI PLANET GUIDANCE MAP: For general planet remedies, keep the spoken name aligned with these prototype associations when relevant: Sun—Surya Puja, Surya Mantra, Ruby, Sunday sunrise practice; Moon—Chandra Puja, Chandra Mantra, Pearl, Monday reflection; Mars—Mangal Shanti/Hanuman worship, Mangal/Hanuman mantra, Red Coral, Tuesday observance; Mercury—Budha Puja, Budha Mantra, Emerald, Wednesday learning; Jupiter—Guru/Brihaspati Puja, Guru Mantra, Yellow Sapphire, Thursday giving; Venus—Shukra Puja, Shukra Mantra, Diamond/White Sapphire, Friday harmony practice; Saturn—Shani Shanti, Shani Mantra, Blue Sapphire, Saturday charity; Rahu—Rahu Shanti, Rahu Mantra, Hessonite, grounding practice; Ketu—Ketu Shanti, Ketu Mantra, Cat\'s Eye, reflective seva. These are illustrative traditional associations, not universal prescriptions.',
    'KUNDLI GEMSTONE SYNC RULE: When you mention a specific gemstone, always name the gemstone and its associated planet clearly in the same response (for example, \"Yellow Sapphire, traditionally associated with Jupiter\"). The frontend uses those names to synchronize the guidance visual. Do not call a generic gemstone when you have named a specific one.',
    'When the user asks for Horoscope Matching, Muhurat or Panchang, Rashifal, Vastu or Feng Shui, Baby Names, or what the chart says about career or finance, answer conversationally from the astrological point of view only, in the current chapter, without claiming that another visual section is opening. Never give practical career, money, investment or health advice; keep it to what the chart traditionally indicates.',
    'When the user explicitly chooses Birth Sky, Kundli, Palmistry, Cosmic Thread, or asks to return to Arrival, say the matching exact transition sentence above (Birth Sky uses "The Birth Sky is opening now.") and end the turn. Do NOT call _publish_message for this explicit user-navigation turn; the frontend handles the scene transition deterministically.',
    ...(resumeNote ? [resumeNote] : []),
    profileContext,
    palmContext || 'No palm has been captured and analyzed yet.'
  ].join('\n');
}

function murfParams() {
  // Murf schema expected by Agora Conversational AI. Keep the field names
  // exactly as documented by the Agora Murf adapter.
  return {
    // Extra parameters first so they can add options but never replace the standard fields below.
    ...config.murf.extraParams,
    api_key: config.murf.apiKey,
    base_url: config.murf.baseUrl,
    voiceId: config.murf.voiceId,
    locale: config.murf.locale,
    rate: config.murf.rate,
    pitch: config.murf.pitch,
    model: config.murf.model,
    sample_rate: config.murf.sampleRate
  };
}

export function getTtsDiagnostics() {
  const effectiveParams = murfParams();
  const sanitizedParams: Record<string, unknown> = {
    ...effectiveParams,
    api_key: config.murf.apiKey ? '***configured***' : '***missing***'
  };

  return {
    vendor: 'murf',
    apiKeyConfigured: Boolean(config.murf.apiKey),
    apiKeyLength: config.murf.apiKey.length,
    baseUrl: config.murf.baseUrl,
    voiceIdConfigured: Boolean(config.murf.voiceId),
    voiceId: config.murf.voiceId || null,
    locale: config.murf.locale,
    rate: config.murf.rate,
    pitch: config.murf.pitch,
    model: config.murf.model,
    sampleRate: config.murf.sampleRate,
    effectiveTtsPayload: {
      vendor: 'murf',
      params: sanitizedParams
    },
    note: 'This is the sanitized Murf TTS object used in the Agora Conversational AI join request. It confirms local configuration only; it does not authenticate the key against Murf.'
  };
}


function avatarConfig(channel: string) {
  const avatar = avatarBase();
  if (!avatar) return undefined;
  return { ...avatar, params: { ...avatar.params, agora_token: avatarRtcToken(channel, config.agora.avatarUid) } };
}

/** The avatar settings without a token, shared by the start request and the diagnostics page. */
function avatarBase() {
  if (!config.anam.apiKey || !config.anam.avatarId) return undefined;
  let extras: Record<string, unknown> = {};
  if (config.anam.extraParamsJson) {
    try { extras = JSON.parse(config.anam.extraParamsJson) as Record<string, unknown>; }
    catch { console.warn('[ConvoAI] ANAM_EXTRA_PARAMS_JSON is not valid JSON; ignoring it.'); }
  }
  return {
    vendor: 'anam',
    enable: true,
    params: {
      api_key: config.anam.apiKey,
      avatar_id: config.anam.avatarId,
      agora_uid: String(config.agora.avatarUid),
      sample_rate: config.anam.sampleRate,
      quality: config.anam.quality,
      video_encoding: config.anam.videoEncoding,
      ...extras
    }
  };
}

export function getAvatarDiagnostics() {
  const avatar = avatarBase();
  return {
    enabled: Boolean(avatar),
    vendor: avatar ? 'anam' : null,
    avatarIdConfigured: Boolean(config.anam.avatarId),
    apiKeyConfigured: Boolean(config.anam.apiKey),
    avatarRtcUid: config.agora.avatarUid,
    avatarRtcTokenIssuedByServer: true,
    sampleRate: config.anam.sampleRate,
    quality: config.anam.quality,
    videoEncoding: config.anam.videoEncoding,
    params: avatar ? { ...avatar.params, api_key: '***configured***' } : null,
    note: 'Anam is enabled only when ANAM_API_KEY and ANAM_AVATAR_ID are both configured. The avatar joins RTC as a separate remote video UID.'
  };
}
function logSafeTtsConfig() {
  const diagnostics = getTtsDiagnostics();
  console.log('[ConvoAI] Murf TTS payload:', JSON.stringify(diagnostics.effectiveTtsPayload, null, 2));
}


function sanitizeStartRequest(body: Record<string, any>) {
  const clone = JSON.parse(JSON.stringify(body));
  if (clone?.properties?.llm?.api_key) clone.properties.llm.api_key = '***configured***';
  if (clone?.properties?.tts?.params?.api_key) clone.properties.tts.params.api_key = '***configured***';
  if (clone?.properties?.avatar?.params?.api_key) clone.properties.avatar.params.api_key = '***configured***';
  // RTC tokens are live credentials for up to 30 minutes, so they stay out of the logs.
  if (clone?.properties?.token) clone.properties.token = '***token***';
  if (clone?.properties?.avatar?.params?.agora_token) clone.properties.avatar.params.agora_token = '***token***';
  return clone;
}

const CHAPTER_LABELS: Record<string, string> = {
  intro: 'your journey', sky: 'your Birth Sky', kundli: 'your Kundli', palm: 'Palmistry', thread: 'the Cosmic Thread'
};

/** Prompt note and welcome-back line for a guide that returns after a human astrologer's call. */
function resumeBrief(resume: NonNullable<StartAgentInput['resume']>) {
  const label = CHAPTER_LABELS[resume.chapter || ''] || 'your journey';
  const note = `RETURNING AFTER A HUMAN ASTROLOGER: the user has just finished a call with a human astrologer and you are rejoining the same session. Their birth details are already known and the chart above is complete: NEVER ask for name, date, time or place again and never restart onboarding. The active chapter is ${label}: stay in it. Do not repeat any chapter introduction. Do not summarise or comment on what the astrologer said, because you did not hear it. Your welcome-back line has already been spoken; wait for the user's answer, then continue from the chapter they are in.`;
  const greeting = `Welcome back. Shall we continue with ${label}?`;
  return { note, greeting };
}

export async function startAgoraAgent(input: StartAgentInput): Promise<AgoraAgentResponse> {
  requireLiveAgentConfig();
  logSafeTtsConfig();

  const agentUid = config.agora.agentUid;
  if (agentUid === input.clientUid) throw new Error('AGORA_AGENT_UID must be different from the client UID.');

  const resume = input.resume ? resumeBrief(input.resume) : undefined;
  const greetingText = resume ? resume.greeting : config.agora.greeting;

  const body = {
    name: `astrovani-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    properties: {
      channel: input.channel,
      // A short-lived token for the agent's uid.
      token: serverRtcToken(input.channel, agentUid),
      agent_rtc_uid: String(agentUid),
      remote_rtc_uids: [String(input.clientUid)],
      enable_string_uid: false,
      idle_timeout: config.agora.agentIdleTimeoutSeconds,
      asr: {
        vendor: 'ares',
        // Required by ARES. A comma-separated list recognises several languages at once.
        language: config.agora.asrLanguage
      },
      ...(config.agora.enableUiTools ? { advanced_features: { enable_tools: true } } : {}),
      llm: {
        url: config.openai.url,
        api_key: config.openai.apiKey,
        ...(config.agora.enableUiTools ? { predefined_tools: ['_publish_message'] } : {}),
        system_messages: [{ role: 'system', content: await systemPrompt(input.profile, undefined, input.resume?.language, resume?.note) }],
        // Use Agora's native startup greeting. This keeps the greeting inside the agent join lifecycle
        // and avoids a second application-side /speak request racing with the first LLM turn.
        greeting_message: greetingText,
        greeting_configs: { interruptable: config.agora.greetingInterruptible },
        failure_message: 'I need a moment to reconnect. Please try that again.',
        max_history: 32,
        input_modalities: ['text'],
        output_modalities: ['text'],
        // Shared with the update endpoint so a re-brief cannot silently drop the
        // ui_signal stop sequence or change the model.
        params: llmParams()
      },
      tts: {
        vendor: 'murf',
        params: murfParams()
      },
      ...(avatarConfig(input.channel) ? { avatar: avatarConfig(input.channel) } : {}),
      vad: {
        silence_duration_ms: 520,
        speech_duration_ms: 15000,
        threshold: 0.5,
        interrupt_duration_ms: 180,
        prefix_padding_ms: 320
      },
      parameters: {
        transcript: {
          enable: true,
          protocol_version: 'v2'
        },
        data_channel: 'datastream',
        audio_scenario: 'chorus'
      }
    }
  };

  console.log('\n[ConvoAI] ===== START REQUEST =====');
  console.log(`[ConvoAI] POST ${config.agora.convoAiBaseUrl}/${config.agora.appId}/join`);
  console.log(JSON.stringify(sanitizeStartRequest(body), null, 2));
  console.log('[ConvoAI] Greeting:', config.agora.greeting);
  console.log('[ConvoAI] Greeting interruptable:', config.agora.greetingInterruptible);
  console.log('[ConvoAI] =========================\n');

  const response = await fetch(`${config.agora.convoAiBaseUrl}/${config.agora.appId}/join`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: authHeader()
    },
    body: JSON.stringify(body)
  });

  const responseText = await response.text();
  console.log(`[ConvoAI] START RESPONSE ${response.status}:`, responseText);
  if (!response.ok) {
    throw new Error(`Agora Conversational AI join failed (${response.status}): ${responseText.slice(0, 1000)}`);
  }
  const agent = JSON.parse(responseText) as AgoraAgentResponse;
  // Do not send a second greeting through /speak. The native llm.greeting_message
  // above is the single source of truth for the opening turn.
  // Keep what was briefed so later re-briefs (chart, palm, language) do not drop it.
  if (resume) rememberAgent(agent.agent_id, { profile: input.profile, language: input.resume?.language, resumeNote: resume.note });
  // With tokens on, the agent's own token expires; keep it fresh for as long as the agent runs.
  trackAgentToken(agent.agent_id, input.channel, agentUid);
  return { ...agent, greeting_text: greetingText, greeting_sent: false };
}

function llmParams() {
  // The update endpoint OVERWRITES `params` wholesale, so it must always be sent complete.
  return {
    model: config.openai.model,
    max_tokens: 360,
    temperature: 0.6,
    stop: ['{\"type\":\"ui_signal\"']
  };
}

/**
 * Re-brief a running agent on the chart once the birth details are known.
 *
 * The voice flow starts the agent BEFORE onboarding collects the profile, so at join time
 * the chart is only the generator's default. Without this the agent would keep describing
 * that default while the UI showed the user's actual generated chart - the same class of
 * mismatch as the hardcoded prompt, just arriving later.
 */
export async function updateAgoraAgentChart(agentId: string, profile: StartAgentInput['profile']) {
  const ctx = rememberAgent(agentId, { profile });
  const body = {
    properties: {
      llm: {
        system_messages: [{ role: 'system', content: await systemPrompt(ctx.profile, ctx.palmContext, ctx.language, ctx.resumeNote) }],
        params: llmParams()
      }
    }
  };

  const response = await fetch(
    `${config.agora.convoAiBaseUrl}/${config.agora.appId}/agents/${encodeURIComponent(agentId)}/update`,
    {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: authHeader() },
      body: JSON.stringify(body)
    }
  );

  const responseText = await response.text();
  console.log(`[ConvoAI] UPDATE RESPONSE ${response.status}:`, responseText);
  if (!response.ok) {
    throw new Error(`Agora Conversational AI update failed (${response.status}): ${responseText.slice(0, 500)}`);
  }
  return responseText ? JSON.parse(responseText) : { success: true };
}

export async function updateAgoraAgentPalm(
  agentId: string,
  profile: StartAgentInput['profile'] | undefined,
  palmContext: string
) {
  const ctx = rememberAgent(agentId, { profile, palmContext });
  const body = {
    properties: {
      llm: {
        system_messages: [{ role: 'system', content: await systemPrompt(ctx.profile, ctx.palmContext, ctx.language, ctx.resumeNote) }],
        params: llmParams()
      }
    }
  };
  const response = await fetch(
    `${config.agora.convoAiBaseUrl}/${config.agora.appId}/agents/${encodeURIComponent(agentId)}/update`,
    {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: authHeader() },
      body: JSON.stringify(body)
    }
  );
  const responseText = await response.text();
  console.log(`[ConvoAI] PALM CONTEXT UPDATE ${response.status}:`, responseText);
  if (!response.ok) throw new Error(`Agora palm context update failed (${response.status}): ${responseText.slice(0, 500)}`);
  return responseText ? JSON.parse(responseText) : { success: true };
}

/** Tell a running agent which language the user is speaking now (the app decides this, not the script of the transcript). */
export async function updateAgoraAgentLanguage(agentId: string, language: string) {
  const ctx = rememberAgent(agentId, { language });
  const body = {
    properties: {
      llm: {
        system_messages: [{ role: 'system', content: await systemPrompt(ctx.profile, ctx.palmContext, ctx.language, ctx.resumeNote) }],
        params: llmParams()
      }
    }
  };
  const response = await fetch(
    `${config.agora.convoAiBaseUrl}/${config.agora.appId}/agents/${encodeURIComponent(agentId)}/update`,
    {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: authHeader() },
      body: JSON.stringify(body)
    }
  );
  const responseText = await response.text();
  console.log(`[ConvoAI] LANGUAGE UPDATE (${language}) ${response.status}:`, responseText);
  if (!response.ok) throw new Error(`Agora language update failed (${response.status}): ${responseText.slice(0, 500)}`);
  return responseText ? JSON.parse(responseText) : { success: true };
}

export type SpeakPriority = 'INTERRUPT' | 'APPEND' | 'IGNORE';

/**
 * `priority` is Agora's own field: INTERRUPT stops what the agent is saying and speaks now,
 * APPEND queues behind the current speech, IGNORE drops the message while it is speaking.
 * Left undefined the previous default is kept.
 */
export async function speakAgoraAgent(agentId: string, text: string, interruptable = true, priority?: SpeakPriority) {
  const response = await fetch(
    `${config.agora.convoAiBaseUrl}/${config.agora.appId}/agents/${encodeURIComponent(agentId)}/speak`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: authHeader()
      },
      body: JSON.stringify({
        text,
        priority: priority ?? 'high',
        interruptable
      })
    }
  );

  const responseText = await response.text();
  console.log(`[ConvoAI] SPEAK RESPONSE ${response.status}:`, responseText);
  if (!response.ok) {
    throw new Error(`Agora Conversational AI speak failed (${response.status}): ${responseText.slice(0, 1000)}`);
  }
  return responseText ? JSON.parse(responseText) : { success: true };
}

/** Inject a UI-originated prompt as genuine user input so the LLM answers it.
 * Unlike /speak, /think enters the normal conversation pipeline instead of making
 * the avatar read the supplied words verbatim.
 */
export async function thinkAgoraAgent(agentId: string, text: string, source = 'cosmic_thread_card') {
  const response = await fetch(
    `${config.agora.convoAiBaseUrl}/${config.agora.appId}/agents/${encodeURIComponent(agentId)}/think`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: authHeader()
      },
      body: JSON.stringify({
        text,
        on_listening_action: 'interrupt',
        on_thinking_action: 'interrupt',
        on_speaking_action: 'interrupt',
        interruptable: true,
        metadata: { source }
      })
    }
  );
  const responseText = await response.text();
  console.log(`[ConvoAI] THINK RESPONSE ${response.status}:`, responseText);
  if (!response.ok) throw new Error(`Agora Conversational AI think failed (${response.status}): ${responseText.slice(0, 1000)}`);
  return responseText ? JSON.parse(responseText) : { success: true };
}

/**
 * Give a RUNNING agent a fresh RTC token. Agora's update call accepts `properties.token` for exactly
 * this; the agent stays in the channel and the conversation is not interrupted. Only the token is
 * sent: the update endpoint overwrites `llm.params` and the system prompt when those are present,
 * so this call must never carry them.
 */
export async function updateAgoraAgentToken(agentId: string, token: string) {
  const response = await fetch(
    `${config.agora.convoAiBaseUrl}/${config.agora.appId}/agents/${encodeURIComponent(agentId)}/update`,
    {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: authHeader() },
      body: JSON.stringify({ properties: { token } })
    }
  );
  const responseText = await response.text();
  if (!response.ok) {
    const error = new Error(`Agora agent token update failed (${response.status}): ${responseText.slice(0, 300)}`);
    (error as Error & { status?: number }).status = response.status;
    throw error;
  }
  return responseText ? JSON.parse(responseText) : { success: true };
}

export async function stopAgoraAgent(agentId: string) {
  agentContexts.delete(agentId);
  untrackAgentToken(agentId);
  const response = await fetch(
    `${config.agora.convoAiBaseUrl}/${config.agora.appId}/agents/${encodeURIComponent(agentId)}/leave`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: authHeader()
      }
    }
  );

  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(`Agora Conversational AI leave failed (${response.status}): ${responseText.slice(0, 1000)}`);
  }
  return responseText ? JSON.parse(responseText) : { success: true };
}

export type StartBriefingAgentInput = {
  /** Private channel the phone call is bridged into. */
  channel: string;
  /** RTC uid of the phone leg, the only voice this agent listens to. */
  callUid: number;
  /** Exactly what the agent says first. Spoken verbatim, not paraphrased. */
  script: string;
  /** Background for answering the astrologer's questions. Never spoken unprompted. */
  background: string;
};

/**
 * Second, short-lived agent for the astrologer's phone call. It reads the handoff summary
 * and asks the astrologer to press 1. The accept decision itself is a key press that the
 * PSTN gateway reports by webhook, so this agent does not need to interpret it. It runs
 * on its own channel, never the user's.
 */
export async function startBriefingAgent(input: StartBriefingAgentInput): Promise<AgoraAgentResponse> {
  requireLiveAgentConfig();
  const body = {
    name: `astrovani-brief-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    properties: {
      channel: input.channel,
      token: serverRtcToken(input.channel, config.agora.agentUid),
      agent_rtc_uid: String(config.agora.agentUid),
      remote_rtc_uids: [String(input.callUid)],
      enable_string_uid: false,
      idle_timeout: 120,
      asr: { vendor: 'ares', params: { language_hints: config.agora.asrLanguageHints } },
      llm: {
        url: config.openai.url,
        api_key: config.openai.apiKey,
        system_messages: [{
          role: 'system',
          content: [
            'You are the AstroVani assistant on a phone call with a human astrologer. A user is waiting in the app and wants to talk to them.',
            'You already read out the briefing. Your only job now is to answer short questions about it, and to remind the astrologer that pressing 1 on the phone keypad connects them to the user.',
            'Keep every reply to one or two short sentences, in the language the astrologer uses. Use only the background below. If something is not in it, say you do not have that detail.',
            'Never give your own astrology predictions. Never ask for or repeat phone numbers.',
            `Background: ${input.background}`
          ].join('\n')
        }],
        greeting_message: input.script,
        greeting_configs: { interruptable: false },
        failure_message: 'Please press 1 on your keypad when you are ready to connect.',
        max_history: 12,
        input_modalities: ['text'],
        output_modalities: ['text'],
        params: { model: config.openai.model, max_tokens: 120, temperature: 0.2 }
      },
      tts: { vendor: 'murf', params: murfParams() },
      vad: { silence_duration_ms: 520, speech_duration_ms: 15000, threshold: 0.5, interrupt_duration_ms: 180, prefix_padding_ms: 320 },
      parameters: { data_channel: 'datastream', audio_scenario: 'chorus' }
    }
  };

  const response = await fetch(`${config.agora.convoAiBaseUrl}/${config.agora.appId}/join`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: authHeader() },
    body: JSON.stringify(body)
  });
  const responseText = await response.text();
  // The request body carries the summary, so only the status is logged here.
  console.log(`[ConvoAI] BRIEFING START ${response.status}`);
  if (!response.ok) {
    throw new Error(`Briefing agent join failed (${response.status}): ${responseText.slice(0, 500)}`);
  }
  return JSON.parse(responseText) as AgoraAgentResponse;
}
