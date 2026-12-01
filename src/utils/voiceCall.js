import { normalizeAnswer } from './answer.js';

export function createVoiceEndpoint({ silenceMs = 1000, idleMs = 14000, maxMs = 35000 } = {}) {
  let elapsed = 0, voiced = 0, quiet = 0, noise = 0.02;
  return (level, durationMs) => {
    elapsed += durationMs;
    if (level >= Math.max(0.045, noise * 2.2)) {
      voiced += durationMs;
      quiet = 0;
    } else {
      quiet += durationMs;
      noise = noise * 0.96 + level * 0.04;
    }
    if (voiced >= 220 && (quiet >= silenceMs || elapsed >= maxMs)) return { type: 'turn', trailingMs: quiet };
    if (voiced < 220 && elapsed >= idleMs) return { type: 'idle' };
    return null;
  };
}

const words = text => normalizeAnswer(text).split(/\s+/).filter(Boolean);

export function isVoiceInterruption(transcript, playback) {
  const incoming = words(transcript);
  const spoken = words(playback);
  if (!incoming.length || !spoken.length) return false;
  const phrase = incoming.join(' ');
  if (` ${spoken.join(' ')} `.includes(` ${phrase} `)) return false;
  if (/^(?:stop|wait|hold on|let me speak)$/.test(phrase)) return true;
  if (incoming.length < 3) return false;
  const matches = incoming.filter(word => spoken.includes(word)).length;
  return matches / incoming.length < 0.65;
}
