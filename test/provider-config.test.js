const assert = require('node:assert/strict');
const test = require('node:test');
const {
  PROVIDER_IDS,
  API_KEY_PROVIDER_IDS,
  STT_PROVIDER_IDS,
  PROVIDER_LABELS,
  DEFAULT_MODELS,
  OPENROUTER_BACKUP_MODELS
} = require('../src/provider-config');

const loadSettingsFields = () => import('../renderer/settings/settings-fields.js');

test('main provider configuration preserves every existing provider, model default, and OpenRouter backup', () => {
  assert.deepEqual(PROVIDER_IDS, ['openrouter', 'replicate', 'openai', 'anthropic', 'gemini', 'groq', 'minimax', 'azure', 'ollama', 'custom']);
  assert.deepEqual(API_KEY_PROVIDER_IDS, [...PROVIDER_IDS, 'deepgram']);
  assert.deepEqual(STT_PROVIDER_IDS, ['auto', 'openrouter', 'openai', 'deepgram', 'groq', 'gemini', 'local']);
  assert.equal(PROVIDER_LABELS.openrouter, 'OpenRouter');
  assert.equal(DEFAULT_MODELS.openrouter, 'deepseek/deepseek-v4.1-flash');
  assert.equal(DEFAULT_MODELS.replicate, 'qwen/qwen3-7-plus');
  assert.deepEqual(OPENROUTER_BACKUP_MODELS, ['qwen/qwen3.8-flash']);
});

test('renderer settings exposes the same provider ids without importing main-process configuration', async () => {
  const { PROVIDERS, STT_PROVIDERS, SUGGESTED_MODELS } = await loadSettingsFields();
  assert.deepEqual(PROVIDERS.map(({ id }) => id), PROVIDER_IDS);
  assert.deepEqual(STT_PROVIDERS.map(({ id }) => id), STT_PROVIDER_IDS);
  assert.equal(PROVIDERS.find(({ id }) => id === 'openrouter').label, PROVIDER_LABELS.openrouter);
  assert.ok(SUGGESTED_MODELS.openrouter.includes(DEFAULT_MODELS.openrouter));
});
