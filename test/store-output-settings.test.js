const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function loadStore(saved = '{}') {
  const module = { exports: {} };
  let persisted = saved;
  const temporary = new Map();
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/store'), 'utf8'), {
    module, process, Buffer,
    require: id => {
      if (id === 'electron') return { safeStorage: require('./fake-safe-storage.cjs'), app: { getPath: () => '/test-user-data' } };
      if (id === 'fs') return { readFileSync: () => persisted, writeFileSync: (file, data) => temporary.set(file, data),
        renameSync: (file) => { persisted = temporary.get(file); temporary.delete(file); }, unlinkSync: file => temporary.delete(file) };
      if (id.startsWith('./')) return require('../src/' + id.slice(2));
      return require(id);
    }
  });
  return { store: module.exports, saved: () => persisted };
}

test('new and pre-translation settings default both outputs on without overwriting other preferences', () => {
  for (const saved of ['{}', '{"autoAnswer":false,"answerLength":"short"}']) {
    const { store } = loadStore(saved);
    const settings = store.getSettings();
    assert.equal(settings.translationEnabled, true);
    assert.equal(settings.answerEnabled, true);
    assert.equal(settings.englishAnswerEnabled, false);
    assert.equal(settings.englishStyle, 'simple');
    if (JSON.parse(saved).autoAnswer === false) assert.equal(settings.autoAnswer, false);
  }
});

test('output switches persist independently across reloads', () => {
  const { store, saved } = loadStore();
  store.setSettings({ translationEnabled: false });
  assert.equal(store.getSettings().answerEnabled, true);
  store.setSettings({ englishAnswerEnabled: true });
  store.setSettings({ answerEnabled: false });
  const reloaded = loadStore(saved()).store;
  assert.equal(reloaded.getSettings().translationEnabled, false);
  assert.equal(reloaded.getSettings().answerEnabled, false);
  assert.equal(reloaded.getSettings().englishAnswerEnabled, true);
});

test('loading old settings restores Chinese only when neither answer language is enabled', () => {
  for (const saved of [
    { answerEnabled: false },
    { translationEnabled: true, answerEnabled: false, englishAnswerEnabled: false }
  ]) {
    const { store } = loadStore(JSON.stringify(saved));
    assert.equal(store.getSettings().answerEnabled, true);
    assert.equal(store.getSettings().englishAnswerEnabled, false);
  }
  const { store } = loadStore('{"answerEnabled":false,"englishAnswerEnabled":true}');
  assert.equal(store.getSettings().answerEnabled, false);
  assert.equal(store.getSettings().englishAnswerEnabled, true);
});

test('the last answer cannot be disabled and rejected saves leave memory and disk unchanged', () => {
  const { store, saved } = loadStore();
  store.setSettings({ translationEnabled: false });
  const before = saved();
  assert.throws(() => store.setSettings({ answerEnabled: false }), /至少开启一种/);
  assert.equal(saved(), before);
  assert.equal(store.getSettings().answerEnabled, true);
  store.setSettings({ answerEnabled: false, englishAnswerEnabled: true });
  const englishOnly = saved();
  assert.throws(() => store.setSettings({ englishAnswerEnabled: false, translationEnabled: true }), /至少开启一种/);
  assert.equal(saved(), englishOnly);
  assert.equal(store.getSettings().translationEnabled, false);
  store.setSettings({ answerEnabled: true, englishAnswerEnabled: false });
  assert.equal(loadStore(saved()).store.getSettings().answerEnabled, true);
});

test('Replicate defaults migrate and its credentials persist independently', () => {
  const { store, saved } = loadStore('{"apiKeys":{"openrouter":"existing-test-key"}}');
  assert.equal(store.getSettings().apiKeys.replicate, '');
  assert.equal(store.getSettings().models.replicate, 'qwen/qwen3-7-plus');
  store.setSettings({ provider: 'replicate', apiKeys: { replicate: 'test-token' } });
  store.setSettings({ models: { replicate: 'meta/meta-llama-3-70b-instruct' } });
  const reloaded = loadStore(saved()).store.getSettings();
  assert.equal(reloaded.provider, 'replicate');
  assert.equal(reloaded.apiKeys.replicate, 'test-token');
  assert.equal(reloaded.apiKeys.openrouter, 'existing-test-key');
  assert.equal(reloaded.models.replicate, 'meta/meta-llama-3-70b-instruct');
});

test('Ollama server URL remains a persisted compatibility setting', () => {
  const { store, saved } = loadStore();
  store.setSettings({ apiKeys: { ollama: 'http://127.0.0.1:11434' } });
  const reloaded = loadStore(saved()).store.getSettings();
  assert.equal(reloaded.apiKeys.ollama, 'http://127.0.0.1:11434');
});
