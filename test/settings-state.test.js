const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('a late save response cannot switch dynamic fields back to an old provider', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../renderer/settings/settings.js'), 'utf8');
  const apply = source.slice(source.indexOf('function applySettings('), source.indexOf('let healthSection;'));
  const save = source.slice(source.indexOf('async function save('), source.indexOf('function debounced('));
  let resolveOld;
  const scope = {
    settings: { provider: 'anthropic', revision: 0 }, healthSection: null, failedSaves: new Set(),
    $: () => ({}), buildPatch: (key, value) => ({ [key]: value }),
    blbe: { settingsSet: patch => patch.sttLanguage
      ? new Promise(resolve => { resolveOld = resolve; })
      : Promise.resolve({ provider: 'replicate', sttLanguage: 'en', revision: 2 }) }
  };
  vm.createContext(scope); vm.runInContext(apply + save, scope);
  const older = scope.save('sttLanguage', 'en');
  await scope.save('provider', 'replicate');
  resolveOld({ provider: 'anthropic', sttLanguage: 'en', revision: 1 });
  await older;
  assert.equal(scope.settings.provider, 'replicate');
  assert.equal(scope.settings.revision, 2);
});

test('settings restore the final reference-answer switch when it is rejected or cannot be saved', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../renderer/settings/settings.js'), 'utf8');
  const controls = source.slice(source.indexOf('const REFERENCE_ANSWER_PATHS'), source.indexOf('// Generic bindings for fields whose settings path is fixed.'));
  const fields = new Map([
    ['answerEnabled', { checked: true, disabled: false }],
    ['englishAnswerEnabled', { checked: false, disabled: false }]
  ]);
  const error = { textContent: '', hidden: true };
  const scope = {
    settings: { answerEnabled: true, englishAnswerEnabled: false },
    document: { querySelector: selector => fields.get(selector.match(/"(.+)"/)[1]) },
    $: selector => selector === '#answer-settings-error' ? error : null,
    answerToggleValue: (settings, path) => path === 'englishAnswerEnabled' ? settings[path] === true : settings[path] !== false,
    canSetReferenceAnswer: (settings, path, enabled) => enabled || (path === 'answerEnabled' ? settings.englishAnswerEnabled === true : settings.answerEnabled !== false),
    save: async () => false
  };
  vm.createContext(scope);
  vm.runInContext(controls + ';this.saveReferenceAnswerToggle = saveReferenceAnswerToggle;', scope);

  fields.get('answerEnabled').checked = false;
  await scope.saveReferenceAnswerToggle('answerEnabled', false);
  assert.equal(fields.get('answerEnabled').checked, true);
  assert.equal(error.textContent, '中文和英文参考回答至少要开启一项。');
  assert.equal(error.hidden, false);

  error.hidden = true;
  error.textContent = '';
  fields.get('englishAnswerEnabled').checked = true;
  await scope.saveReferenceAnswerToggle('englishAnswerEnabled', true);
  assert.equal(fields.get('englishAnswerEnabled').checked, false, 'a failed IPC save restores the confirmed setting');
  assert.equal(fields.get('answerEnabled').disabled, false);
  assert.equal(fields.get('englishAnswerEnabled').disabled, false);
});
