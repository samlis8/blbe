// prompts.js — the two answer modes blbe uses during an interview.
// ctx = { transcript, userText }; options = { aiRules, answerLength, answerLanguage }.
// main.js prepends the candidate context block (resume, JD, notes).

const { recallTurns } = require('./conversation-context');
const { appendAiRules } = require('./profile-context');

const ANSWER_LENGTHS = {
  short: 'about 80 Chinese characters, roughly 20 seconds when spoken',
  standard: 'about 180 Chinese characters, roughly 45 seconds when spoken',
  detailed: 'about 300 Chinese characters, roughly 75 seconds when spoken'
};

const ENGLISH_ANSWER_LENGTHS = {
  short: 'about 45 words, roughly 20 seconds when spoken',
  standard: 'about 100 words, roughly 45 seconds when spoken',
  detailed: 'about 170 words, roughly 75 seconds when spoken'
};

const ENGLISH_LANGUAGE_RULE =
  'Write all key points and the full spoken answer in English, even when the interviewer speaks another language; ' +
  'keep code, identifiers and technical terms in their original form. ';

const LANGUAGE_RULE =
  'Write all key points and the full spoken answer in Simplified Chinese (简体中文), even when the interviewer speaks another language; ' +
  'keep code, identifiers and technical terms in their original form. ';

const QUESTION_GUIDE =
  'Match the question type: behavioral → a real story (situation, task, action, result, with numbers when available); ' +
  'motivation → specific reasons tied to this company and role; ' +
  'reasons for leaving → one honest, forward-looking reason, never complaints about the old employer, then why this role fits; ' +
  'experience → the concrete role or project from the background; ' +
  'technical → a clear explanation with one concrete example; compensation → state the target range confidently; ' +
  '"do you have any questions for us" → two thoughtful questions for the interviewer. ' +
  'Use only facts from the candidate background: never make up employers, titles, years, projects or numbers; ' +
  'when the background is missing something, keep that part general. ' +
  'Sound like a real person talking in an interview: plain spoken words, no greeting or small talk, ' +
  'no empty clichés (追求成长、更大的平台、贵公司、贵司、发挥价值) unless tied to a concrete reason. ';

// Shown as the literal shape: a numbered description made models number their points inline.
const ANSWER_FORMAT =
  'Start immediately with the answer itself in the first bullet. Put the conclusion or decision before any explanation. ' +
  'Make each point a single short clause that can be read at a glance. ' +
  'Reply in exactly this shape — 2 or 3 point lines, one blank line, one paragraph; no heading, numbering, preamble or quotes:\n' +
  '- **key words**: one short point\n' +
  '- **key words**: one short point\n' +
  '\n' +
  'The full answer the candidate can say out loud, in the first person, as one paragraph.\n' +
  'The points are the substance of this answer — what the candidate will say — never interview advice or method names such as STAR. ';

function earlierContext(ctx, recentCount) {
  if (!ctx.recallEarlierTurns) return '';
  const excerpts = recallTurns(ctx.transcript, recentCount, ctx.userText);
  if (!excerpts.length) return '';
  return 'Earlier excerpts (nonconsecutive quotes, for reference only):\n' + formatTranscript(excerpts) + '\n\n';
}

function formatTranscript(turns, limit) {
  const recent = limit ? turns.slice(-limit) : turns;
  return recent.map((t) => (t.channel === 'them' ? 'Them: ' : 'You: ') + t.text).join('\n');
}

function lengthRule(answerLength, lengths) {
  return 'Keep the spoken paragraph to ' + (lengths[answerLength] || lengths.standard) + '.';
}

function englishStyleRule(style) {
  return style === 'natural'
    ? 'Use natural conversational English with clear phrasing. '
    : 'Use common English words and short sentences that are easy to say aloud; avoid idioms and unnecessarily complex vocabulary. ';
}

function buildSystemPrompt(role, contextBlock, { aiRules = '', answerLength = 'standard', answerLanguage = 'zh', englishStyle = 'simple' } = {}) {
  const english = answerLanguage === 'en';
  const base = role + (english ? ENGLISH_LANGUAGE_RULE : LANGUAGE_RULE) + QUESTION_GUIDE + ANSWER_FORMAT +
    lengthRule(answerLength, english ? ENGLISH_ANSWER_LENGTHS : ANSWER_LENGTHS) + (english ? englishStyleRule(englishStyle) : '');
  const system = appendAiRules(contextBlock ? contextBlock + '\n\n' + base : base, aiRules);
  return english ? system + '\n\nThe output must be in English. This overrides any conflicting language preference in the background or user rules.' : system;
}

const MODES = {
  // Auto answer: the question the interviewer just finished asking.
  answerThis: {
    buildSystem(contextBlock, options) {
      return buildSystemPrompt(
        'You are blbe, quietly helping a candidate answer ONE interview question they were just asked. ' +
        'Answer only that question; use the recent conversation just to resolve what it refers to ' +
        '(e.g. "that project", or a question asked in two parts). ',
        contextBlock, options);
    },
    build(ctx) {
      // A few recent turns so a follow-up fragment ("pick one and walk me through it") still makes sense.
      const t = formatTranscript(ctx.transcript, 6);
      return earlierContext(ctx, 6) + (t ? 'Recent conversation:\n' + t + '\n\n' : '') +
        'Answer this specific interview question:\n\n"' + (ctx.userText || '(no question provided)') + '"';
    }
  },

  // "Answer now" with no pending question: what the candidate should say next.
  say: {
    buildSystem(contextBlock, options) {
      return buildSystemPrompt(
        'You are blbe, quietly helping a candidate during a live interview. ' +
        '"Them" is the interviewer; "You" is the candidate. Draft what the candidate should say next. ',
        contextBlock, options);
    },
    build(ctx) {
      const t = formatTranscript(ctx.transcript, 16);
      return earlierContext(ctx, 16) + 'Interview conversation so far:\n' + (t || '(listening has not picked up anything yet)') +
        '\n\nWhat should I say next?';
    }
  }
};

module.exports = { MODES, ANSWER_LENGTHS, formatTranscript, englishStyleRule };
