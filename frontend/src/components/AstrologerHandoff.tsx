import { useCallback, useEffect, useRef, useState } from 'react';
import type { BirthProfile } from '../types';
import { cancelHandoff, getHandoffAvailable, getHandoffStatus, requestHandoff, type HandoffStatus } from '../api';

type Props = {
  live: boolean;
  channel: string;
  uid: number | null;
  agentId: string | null;
  profile?: BirthProfile;
  transcript: string[];
  /** Increments each time the AI guide offers an astrologer. */
  offerSignal: number;
  getPalmSummary: () => string | undefined;
  /** Lets the panel show who is on the call (the guide leaves once the astrologer joins). */
  onStatusChange?: (status: HandoffStatus | null) => void;
  /** Starts the guide again in this channel after the astrologer has left. */
  onResumeGuide?: () => Promise<void>;
  /** What the user is looking at (for example "Ganesha Puja"), so the astrologer is told what to book. */
  getFocus?: () => string | undefined;
};

const TERMINAL: HandoffStatus[] = ['connected', 'ended', 'unavailable', 'cancelled', 'failed'];

/**
 * Astrologer handoff: asks for consent, starts the handoff on the backend and shows
 * its progress. The phone call and the move into this channel are handled server-side;
 * the browser only has to keep playing remote audio, which the Agora hook already does.
 */
export function AstrologerHandoff({ live, channel, uid, agentId, profile, transcript, offerSignal, getPalmSummary, onStatusChange, onResumeGuide, getFocus }: Props) {
  const [available, setAvailable] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'confirm' | 'working'>('idle');
  const [status, setStatus] = useState<HandoffStatus | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [resuming, setResuming] = useState(false);
  const handoffIdRef = useRef<string | null>(null);

  useEffect(() => { onStatusChange?.(status); }, [status, onStatusChange]);
  const pollRef = useRef<number | undefined>(undefined);
  const lastOfferRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    getHandoffAvailable().then(r => { if (!cancelled) setAvailable(r.available); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const stopPolling = useCallback(() => {
    if (pollRef.current) window.clearInterval(pollRef.current);
    pollRef.current = undefined;
  }, []);
  useEffect(() => stopPolling, [stopPolling]);

  // The guide offered an astrologer (or the user asked for one): show the confirmation card.
  useEffect(() => {
    if (offerSignal > lastOfferRef.current) {
      lastOfferRef.current = offerSignal;
      if (live && available && phase === 'idle') setPhase('confirm');
    }
  }, [offerSignal, live, available, phase]);

  // The session ended: forget any handoff state.
  useEffect(() => {
    if (!live && phase !== 'idle') {
      stopPolling();
      setPhase('idle');
      setStatus(null);
      setMessage('');
    }
  }, [live, phase, stopPolling]);

  const begin = useCallback(async () => {
    if (!channel || !uid) return;
    setError('');
    setPhase('working');
    setStatus('calling');
    setMessage('Reaching out to an astrologer…');
    const userLines = transcript.filter(l => l.startsWith('You:')).slice(-4).map(l => l.replace(/^You:\s*/, ''));
    try {
      const { id, status: first } = await requestHandoff({
        channel, clientUid: uid, agentId: agentId ?? undefined, profile,
        palmSummary: getPalmSummary(), recentUserLines: userLines, focus: getFocus?.()
      });
      handoffIdRef.current = id;
      setStatus(first);
      stopPolling();
      let misses = 0;
      pollRef.current = window.setInterval(async () => {
        try {
          const s = await getHandoffStatus(id);
          misses = 0;
          setStatus(s.status);
          setMessage(s.message);
          if (TERMINAL.includes(s.status) && s.status !== 'connected') stopPolling();
          // Once connected, keep a slow poll only to notice the astrologer leaving.
        } catch {
          // One missed poll is fine. If the request keeps failing (for example the backend
          // restarted and lost this handoff), stop instead of polling forever.
          misses += 1;
          if (misses >= 4) {
            stopPolling();
            setStatus('failed');
            setMessage('The astrologer request was interrupted. You can try again.');
          }
        }
      }, 2000);
    } catch (e) {
      setPhase('idle');
      setStatus(null);
      setError(e instanceof Error ? e.message : 'Unable to reach an astrologer right now.');
    }
  }, [agentId, channel, getFocus, getPalmSummary, profile, stopPolling, transcript, uid]);

  const cancel = useCallback(async () => {
    const id = handoffIdRef.current;
    stopPolling();
    if (id) { try { await cancelHandoff(id); } catch { /* the backend times it out anyway */ } }
    handoffIdRef.current = null;
    setPhase('idle');
    setStatus(null);
    setMessage('');
  }, [stopPolling]);

  const resumeGuide = useCallback(async () => {
    if (!onResumeGuide) return;
    setResuming(true);
    setError('');
    try {
      await onResumeGuide();
      handoffIdRef.current = null;
      setPhase('idle');
      setStatus(null);
      setMessage('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Jyotishi could not rejoin. Please try again.');
    } finally {
      setResuming(false);
    }
  }, [onResumeGuide]);

  const dismiss = useCallback(() => {
    handoffIdRef.current = null;
    setPhase('idle');
    setStatus(null);
    setMessage('');
  }, []);

  if (!live || !available) return null;

  // No standing button: the confirmation card only appears when the user asks for an
  // astrologer by voice, or the guide offers one (both arrive as the offer signal).
  if (phase === 'idle') {
    if (!error) return null;
    return (
      <div className="handoff-card">
        <div className="integration-error">{error}</div>
      </div>
    );
  }

  if (phase === 'confirm') {
    return (
      <div className="handoff-card">
        <strong>Talk to a real astrologer?</strong>
        <p>We will share your name, birth details and a short summary of this chat with them, so you do not have to repeat yourself. Jyotishi stays with you until they join.</p>
        <div className="handoff-actions">
          <button className="primary-btn" onClick={() => void begin()}>Yes, connect me</button>
          <button className="ghost-btn" onClick={() => setPhase('idle')}>Not now</button>
        </div>
      </div>
    );
  }

  const working = status === 'calling' || status === 'briefing' || status === 'connecting';
  return (
    <div className="handoff-card" role="status" aria-live="polite">
      <strong>{status === 'connected' ? 'Astrologer connected' : 'Astrologer'}</strong>
      <p>{message}</p>
      {status === 'connected' && <p className="handoff-note">Speak as you normally would. Jyotishi has stepped back.</p>}
      {working && <div className="handoff-actions"><button className="ghost-btn" onClick={() => void cancel()}>Cancel</button></div>}
      {status === 'ended' && onResumeGuide && <>
        <p className="handoff-note">Your journey is where you left it. Jyotishi can rejoin and continue from here.</p>
        <div className="handoff-actions"><button className="primary-btn" disabled={resuming} onClick={() => void resumeGuide()}>{resuming ? 'Bringing Jyotishi back…' : 'Continue with Jyotishi'}</button></div>
        {error && <div className="integration-error">{error}</div>}
      </>}
      {status && !working && status !== 'connected' && !(status === 'ended' && onResumeGuide) && <div className="handoff-actions"><button className="ghost-btn" onClick={dismiss}>Close</button></div>}
    </div>
  );
}
