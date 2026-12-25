const assert = require('node:assert/strict');
const test = require('node:test');
const { createSTT, selectSegmentedProvider, speechSettingsKey } = require('../src/stt');
const { createStreamingSTT } = require('../src/stt-streaming');

const callbacks = {
  onTranscript() {},
  onInterim() {},
  onError() {},
  onStatusChange() {}
};

test('explicit local mode never constructs a cloud fallback', () => {
  const settings = {
    sttProvider: 'local',
    apiKeys: { openai: 'openai-key', gemini: 'gemini-key', deepgram: 'deepgram-key' }
  };
  assert.equal(createSTT(settings).available, false);
  assert.deepEqual(createStreamingSTT(settings, 'you', callbacks), {
    type: 'batch',
    provider: 'local',
    instance: null
  });
});

test('explicit cloud selection does not cross-fallback to another provider', () => {
  const openai = createSTT({
    sttProvider: 'openai',
    apiKeys: { openai: 'openai-key', gemini: 'gemini-key' }
  });
  const gemini = createSTT({
    sttProvider: 'gemini',
    apiKeys: { openai: 'openai-key', gemini: 'gemini-key' }
  });
  assert.deepEqual(openai.providers, ['openai']);
  assert.deepEqual(gemini.providers, ['gemini']);
});

test('segmented transcription is used for local and OpenRouter, and auto only falls back to OpenRouter', () => {
  assert.equal(selectSegmentedProvider({ sttProvider: 'local', apiKeys: {} }), 'local');
  assert.equal(selectSegmentedProvider({ sttProvider: 'openrouter', apiKeys: {} }), 'openrouter');
  assert.equal(selectSegmentedProvider({ sttProvider: 'auto', apiKeys: { openrouter: 'k' } }), 'openrouter');
  assert.equal(selectSegmentedProvider({ sttProvider: 'auto', apiKeys: { openrouter: 'k', openai: 'k' } }), null);
  assert.equal(selectSegmentedProvider({ sttProvider: 'openai', apiKeys: { openrouter: 'k' } }), null);
  assert.equal(selectSegmentedProvider({ apiKeys: {} }), null);
});

test('OpenRouter selection never opens a streaming or batch cloud connection', () => {
  const settings = { sttProvider: 'openrouter', apiKeys: { openrouter: 'k', openai: 'k', deepgram: 'k' } };
  assert.equal(createStreamingSTT(settings, 'them', callbacks).instance, null);
  assert.equal(createSTT(settings).available, false);
});

test('speechSettingsKey ignores settings that speech-to-text never reads', () => {
  const base = {
    provider: 'anthropic',
    sttProvider: 'auto',
    sttLanguage: 'zh',
    localWhisper: { modelId: 'base.en' },
    sttModel: 'whisper-1',
    apiKeys: { anthropic: 'a-key', openai: 'o-key' },
    resumeText: 'a résumé',
    fontSize: 14
  };
  const key = speechSettingsKey(base);
  assert.equal(speechSettingsKey({ ...base, provider: 'openai' }), key);
  assert.equal(speechSettingsKey({ ...base, apiKeys: { ...base.apiKeys, anthropic: 'different' } }), key);
  assert.equal(speechSettingsKey({ ...base, resumeText: 'a different résumé' }), key);
  assert.equal(speechSettingsKey({ ...base, fontSize: 18 }), key);
});

test('speechSettingsKey changes with anything speech-to-text reads', () => {
  const base = {
    sttProvider: 'auto',
    sttLanguage: 'zh',
    localWhisper: { modelId: 'base.en' },
    sttModel: 'whisper-1',
    apiKeys: { openrouter: 'or-key', deepgram: 'dg-key' }
  };
  const key = speechSettingsKey(base);
  assert.notEqual(speechSettingsKey({ ...base, sttProvider: 'local' }), key);
  assert.notEqual(speechSettingsKey({ ...base, sttLanguage: 'en' }), key);
  assert.notEqual(speechSettingsKey({ ...base, localWhisper: { modelId: 'small.en' } }), key);
  assert.notEqual(speechSettingsKey({ ...base, apiKeys: { ...base.apiKeys, openrouter: 'different' } }), key);
  assert.notEqual(speechSettingsKey({ ...base, apiKeys: { ...base.apiKeys, deepgram: 'different' } }), key);
});
