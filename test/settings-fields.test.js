const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/settings/settings-fields.js');

test('buildPatch nests dotted paths', async () => {
  const { buildPatch } = await load();
  assert.deepEqual(buildPatch('resumeText', 'x'), { resumeText: 'x' });
  assert.deepEqual(buildPatch('apiKeys.openrouter', 'k'), { apiKeys: { openrouter: 'k' } });
  assert.deepEqual(buildPatch('apiKeys.ollama', 'http://127.0.0.1:11434'), { apiKeys: { ollama: 'http://127.0.0.1:11434' } });
  assert.deepEqual(buildPatch('localWhisper.modelId', 'small'), { localWhisper: { modelId: 'small' } });
});

test('readPath reads nested values with a fallback', async () => {
  const { readPath } = await load();
  const settings = { apiKeys: { openrouter: 'k' }, models: { openrouter: 'qwen/qwen3.8-flash' } };
  assert.equal(readPath(settings, 'apiKeys.openrouter'), 'k');
  assert.equal(readPath(settings, 'models.openrouter'), 'qwen/qwen3.8-flash');
  assert.equal(readPath(settings, 'apiKeys.openai'), '');
  assert.equal(readPath(settings, 'missing.path'), '');
});

test('reference-answer switches keep Chinese on by default and never allow both languages to be disabled', async () => {
  const { answerToggleValue, canSetReferenceAnswer } = await load();
  const legacy = {};
  assert.equal(answerToggleValue(legacy, 'answerEnabled'), true);
  assert.equal(answerToggleValue(legacy, 'englishAnswerEnabled'), false);
  assert.equal(canSetReferenceAnswer({ answerEnabled: true, englishAnswerEnabled: false }, 'answerEnabled', false), false);
  assert.equal(canSetReferenceAnswer({ answerEnabled: false, englishAnswerEnabled: true }, 'englishAnswerEnabled', false), false);
  assert.equal(canSetReferenceAnswer({ answerEnabled: true, englishAnswerEnabled: false }, 'englishAnswerEnabled', true), true);
  assert.equal(canSetReferenceAnswer({ answerEnabled: true, englishAnswerEnabled: true }, 'answerEnabled', false), true);
});

test('each provider shows only the fields it needs', async () => {
  const { providerFields, PROVIDERS } = await load();
  assert.deepEqual(providerFields('openrouter'), ['key']);
  assert.deepEqual(providerFields('custom'), ['baseUrl', 'key']);
  assert.deepEqual(providerFields('azure'), ['key', 'azureEndpoint']);
  assert.deepEqual(providerFields('minimax'), ['key', 'minimaxRegion']);
  assert.deepEqual(providerFields('ollama'), ['ollamaUrl']);
  assert.equal(PROVIDERS[0].id, 'openrouter');
});

test('an extra speech key is asked for only when listening uses a different account', async () => {
  const { sttKeyProvider } = await load();
  assert.equal(sttKeyProvider({ provider: 'openrouter', sttProvider: 'openrouter' }), null);
  assert.equal(sttKeyProvider({ provider: 'anthropic', sttProvider: 'openai' }), 'openai');
  assert.equal(sttKeyProvider({ provider: 'openrouter', sttProvider: 'deepgram' }), 'deepgram');
  assert.equal(sttKeyProvider({ provider: 'openrouter', sttProvider: 'groq' }), 'groq');
  assert.equal(sttKeyProvider({ provider: 'openrouter', sttProvider: 'local' }), null);
  assert.equal(sttKeyProvider({ provider: 'openrouter', sttProvider: 'auto' }), null);
});

test('Groq can be selected as a keyed listening provider', async () => {
  const { STT_PROVIDERS } = await load();
  assert.equal(STT_PROVIDERS.find(({ id }) => id === 'groq')?.label, 'Groq');
});

test('model suggestions exist for OpenRouter', async () => {
  const { SUGGESTED_MODELS } = await load();
  assert.ok(SUGGESTED_MODELS.openrouter.includes('qwen/qwen3.8-flash'));
});

test('Replicate exposes its own key and model while listening keeps a separate provider', async () => {
  const { PROVIDERS, SUGGESTED_MODELS, providerFields, sttKeyProvider, buildPatch } = await load();
  assert.equal(PROVIDERS.find(provider => provider.id === 'replicate')?.label, 'Replicate');
  assert.deepEqual(providerFields('replicate'), ['key']);
  assert.equal(SUGGESTED_MODELS.replicate[0], 'qwen/qwen3-7-plus');
  assert.deepEqual(buildPatch('apiKeys.replicate', 'test-token'), { apiKeys: { replicate: 'test-token' } });
  assert.equal(sttKeyProvider({ provider: 'replicate', sttProvider: 'openrouter' }), 'openrouter');
});
