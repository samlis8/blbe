const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resolveSttLanguage,
  isoLanguageCode,
  transcriptionLeadIn,
  deepgramLanguage,
  geminiLanguageHint
} = require('../src/stt-language');
const { buildVocabPrompt, looksLikeHallucination } = require('../src/stt');
const { createStreamingSTT } = require('../src/stt-streaming');
const { WhisperServerSession } = require('../src/whisper-server-session');

const callbacks = { onTranscript() {}, onInterim() {}, onError() {}, onStatusChange() {} };

test('transcription language defaults to Chinese and rejects unknown values', () => {
  assert.equal(resolveSttLanguage(undefined), 'zh');
  assert.equal(resolveSttLanguage({}), 'zh');
  assert.equal(resolveSttLanguage({ sttLanguage: 'fr' }), 'zh');
  assert.equal(resolveSttLanguage({ sttLanguage: 'en' }), 'en');
  assert.equal(resolveSttLanguage({ sttLanguage: 'auto' }), 'auto');
});

test('each provider gets its own spelling of the chosen language', () => {
  assert.equal(isoLanguageCode('zh'), 'zh');
  assert.equal(isoLanguageCode('auto'), undefined);
  assert.equal(deepgramLanguage('zh'), 'zh');
  assert.equal(deepgramLanguage('auto'), 'multi');
  assert.match(geminiLanguageHint('zh'), /Simplified Chinese/);
  assert.equal(geminiLanguageHint('auto'), '');
});

test('only Chinese transcription gets the Simplified Chinese lead-in', () => {
  assert.match(transcriptionLeadIn('zh'), /简体中文/);
  assert.equal(transcriptionLeadIn('en'), '');
  assert.ok(buildVocabPrompt({ sttLanguage: 'zh' }).startsWith(transcriptionLeadIn('zh')));
  assert.ok(buildVocabPrompt({ sttLanguage: 'en' }).startsWith('CI/CD'));
});

test('streaming providers are built with the configured language', () => {
  const deepgram = createStreamingSTT({ sttLanguage: 'zh', apiKeys: { deepgram: 'k' } }, 'them', callbacks);
  const openai = createStreamingSTT({ sttLanguage: 'en', apiKeys: { openai: 'k' } }, 'them', callbacks);
  assert.equal(deepgram.instance.language, 'zh');
  assert.equal(openai.instance.language, 'en');
});

test('local whisper passes the lead-in as its initial prompt only when set', () => {
  const base = { executablePath: '/bin/whisper-server', runtimeDirectory: '/bin', modelPath: '/m.bin', language: 'zh' };
  const withPrompt = new WhisperServerSession({ ...base, prompt: transcriptionLeadIn('zh') })._buildArguments(1, '/x');
  const withoutPrompt = new WhisperServerSession(base)._buildArguments(1, '/x');
  assert.equal(withPrompt[withPrompt.indexOf('--prompt') + 1], transcriptionLeadIn('zh'));
  assert.ok(!withoutPrompt.includes('--prompt'));
});

test('silent-audio Mandarin artifacts are dropped but real Chinese speech is kept', () => {
  assert.equal(looksLikeHallucination('谢谢观看。'), true);
  assert.equal(looksLikeHallucination('请不吝点赞 订阅 转发 打赏支持明镜与点点栏目'), true);
  assert.equal(looksLikeHallucination('请介绍一下你最有挑战的项目。'), false);
});
