import { isClarification } from './tutorTurn.js';
import { normalizeAnswer } from './answer.js';

export function isVoicePracticeTurn(text) {
  const line = String(text || '').trim();
  return /[a-z]/i.test(line) && !isClarification(line) &&
    !/^(?:i(?:['’]m| am) sorry|uh+|um+)[.!?,\s]*$/i.test(line);
}

export function doctorOpeningClarification(scenario, messages) {
  if (scenario.id !== 'doctor' || messages.length !== 2 || messages[0].content !== scenario.opening) return null;
  const learner = messages[1];
  if (learner.role !== 'user' || isVoicePracticeTurn(learner.content)) return null;
  return 'No problem. How are you feeling today?';
}

export function parseVoiceCoachReply(output, mode) {
  const [spoken, note] = String(output || '').trim().split(/\n+\s*РУССК(?:АЯ РЕПЛИКА|ИЙ КОММЕНТАРИЙ)\s*:/i, 2);
  const text = spoken.trim();
  if (!/[a-z]/i.test(text) || /\p{Script=Cyrillic}|\x60{3}|<\|/u.test(text)) return null;
  const [comment, example] = (note || '').split(/\n+\s*АНГЛИЙСКИЙ ПРИМЕР\s*:/i, 2).map(value => value.trim());
  const hasComment = mode !== 'english' && comment && /[а-яё]/i.test(comment) && comment.length <= 220 && !/\n|```|<\|/.test(comment);
  const hasExample = hasComment && example && /[a-z]/i.test(example) && example.length <= 130 && !/[а-яё\n]|```|<\|/i.test(example);
  return {
    text,
    ...(hasComment && { comment }),
    ...(hasExample && { example }),
  };
}

const russianBridges = [
  'Попробуй ответить на английском одним коротким предложением.',
  'Можно ответить своими словами. Добавь одну деталь, если получится.',
  'Если трудно подобрать слово, скажи ту же мысль проще.',
];

export function voiceRussianBridge(messages) {
  const used = messages.filter(message => message.role === 'assistant' && message.comment).slice(-2).map(message => message.comment);
  return russianBridges.find(phrase => !used.includes(phrase)) || russianBridges[0];
}

export function asksForVoiceExplanation(text) {
  const line = String(text || '').trim();
  return /^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:help\s+me|explain(?:\s+.{1,100})?\s+in\s+russian|what\s+does\s+.+\s+mean|how\s+do\s+i\s+say\s+.+|why\s+do\s+we\s+say\s+.+)(?:[ ,]+please)?[?.!\s]*$/i.test(line)
    || /^(?:объясни|поясни|переведи)(?:\s+.*)?$/i.test(line);
}

export const isVoiceSupportTurn = text => isClarification(text) || asksForVoiceExplanation(text) || /[а-яё]/i.test(text || '');

export function firstSpokenSentence(output) {
  const text = output.trimStart();
  for (const match of text.matchAll(/[.!?][”"']?(?=\s)/g)) {
    const candidate = text.slice(0, match.index + match[0].length);
    if (/\b(?:mr|ms|mrs|dr|st|prof|sr|jr|vs|e\.g|i\.e|[A-Z])\.$/i.test(candidate) || candidate.length < 12) continue;
    if (/^\s*(?:assistant|lingo|doctor|receptionist|waiter|recruiter)\s*:/i.test(candidate)) return null;
    return parseVoiceCoachReply(candidate, 'english')?.text || null;
  }
  return null;
}

export function repeatsVoiceQuestion(reply, messages) {
  const latest = messages.at(-1)?.content || '';
  if (isClarification(latest) || /\b(?:repeat|say (?:it|that) again)\b/i.test(latest)) return false;
  const questions = text => (text?.match(/[^.!?\n]+\?/g) || []).map(normalizeAnswer);
  const old = new Set(messages.filter(message => message.role === 'assistant').flatMap(message => questions(message.content)));
  return questions(reply).some(question => question.split(' ').length >= 3 && old.has(question));
}
