const test = require('node:test');
const assert = require('node:assert/strict');
const { MODES, ANSWER_LENGTHS } = require('../src/prompts');

const RULES = '- Never use em-dashes.\n- Keep it casual.';

test('only the two interview modes remain', () => {
  assert.deepEqual(Object.keys(MODES).sort(), ['answerThis', 'say']);
});

test('every mode replies in Simplified Chinese by default', () => {
  for (const [name, mode] of Object.entries(MODES)) {
    assert.match(mode.buildSystem(null, {}), /Simplified Chinese/, `${name} should default to Simplified Chinese`);
  }
});

test('English answers use English with word-based lengths and the same candidate context and format', () => {
  for (const mode of Object.values(MODES)) {
    for (const [answerLength, words] of [['short', 45], ['standard', 100], ['detailed', 170], ['bogus', 100]]) {
      const system = mode.buildSystem('CANDIDATE_CONTEXT', { answerLanguage: 'en', answerLength });
      assert.ok(system.startsWith('CANDIDATE_CONTEXT'));
      assert.match(system, /Write all key points and the full spoken answer in English/);
      assert.match(system, new RegExp(`about ${words} words`));
      assert.doesNotMatch(system, /Simplified Chinese|Chinese characters/);
      assert.match(system, /say out loud/);
      assert.match(system, /never make up employers/);
    }
  }
});

test('English output language takes precedence over conflicting custom rules', () => {
  const system = MODES.answerThis.buildSystem('', { answerLanguage: 'en', aiRules: '回答必须用中文。' });
  assert.ok(system.includes('回答必须用中文。'));
  assert.match(system.slice(system.indexOf('回答必须用中文。')), /English.*overrides.*language/i);
});

test('simple English uses short sentences while natural English keeps a conversational style', () => {
  const simple = MODES.answerThis.buildSystem('', { answerLanguage: 'en', englishStyle: 'simple' });
  const natural = MODES.answerThis.buildSystem('', { answerLanguage: 'en', englishStyle: 'natural' });
  assert.match(simple, /short sentences|common words/i);
  assert.match(natural, /natural conversational English/i);
  assert.doesNotMatch(MODES.answerThis.buildSystem('', { answerLanguage: 'zh', englishStyle: 'simple' }), /common English words/i);
});

test('every mode asks for key points first, then a speakable paragraph', () => {
  for (const [name, mode] of Object.entries(MODES)) {
    const system = mode.buildSystem(null, {});
    assert.match(system, /\n- \*\*key words\*\*: .+\n- \*\*key words\*\*: .+\n\n/, `${name} should show bold bullet key points`);
    assert.doesNotMatch(system, /\n1\) /, `${name} should not number the shape, models copy it`);
    assert.match(system, /say out loud/, `${name} should ask for a speakable paragraph`);
  }
});

test('answer length follows the setting and falls back to standard', () => {
  assert.match(MODES.say.buildSystem(null, { answerLength: 'short' }), new RegExp(ANSWER_LENGTHS.short));
  assert.match(MODES.say.buildSystem(null, { answerLength: 'detailed' }), new RegExp(ANSWER_LENGTHS.detailed));
  assert.match(MODES.say.buildSystem(null, { answerLength: 'bogus' }), new RegExp(ANSWER_LENGTHS.standard));
  assert.match(ANSWER_LENGTHS.short, /80/);
  assert.match(ANSWER_LENGTHS.standard, /180/);
  assert.match(ANSWER_LENGTHS.detailed, /300/);
});

test('user rules are appended only when present', () => {
  for (const mode of Object.values(MODES)) {
    assert.ok(mode.buildSystem(null, { aiRules: RULES }).includes('USER RULES'));
    assert.ok(!mode.buildSystem(null, { aiRules: '' }).includes('USER RULES'));
    assert.ok(!mode.buildSystem(null, {}).includes('USER RULES'));
  }
});

test('the candidate context block comes first', () => {
  const system = MODES.answerThis.buildSystem('ZZ_CONTEXT_ZZ', {});
  assert.ok(system.startsWith('ZZ_CONTEXT_ZZ'));
});

test('answerThis carries a little recent conversation so a two-part question still makes sense', () => {
  const transcript = [
    { channel: 'them', text: '你之前做过哪些项目？' },
    { channel: 'you', text: '做过支付和风控。' }
  ];
  const text = MODES.answerThis.build({ transcript, userText: '挑一个讲讲。' });
  assert.match(text, /你之前做过哪些项目/);
  assert.match(text, /"挑一个讲讲。"/);
  assert.ok(!MODES.answerThis.build({ transcript: [], userText: 'Why?' }).includes('Recent conversation'));
});

test('say works from the conversation so far', () => {
  const text = MODES.say.build({ transcript: [{ channel: 'them', text: '聊聊你的离职原因' }], userText: '' });
  assert.match(text, /Them: 聊聊你的离职原因/);
  assert.match(MODES.say.build({ transcript: [], userText: '' }), /listening has not picked up anything yet/);
});

test('answers stick to the real background and sound like a person talking', () => {
  const system = MODES.answerThis.buildSystem(null, {});
  assert.match(system, /never make up employers, titles, years, projects or numbers/);
  assert.match(system, /reasons for leaving → one honest, forward-looking reason/);
  assert.match(system, /no greeting or small talk/);
});
