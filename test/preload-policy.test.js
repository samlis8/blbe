const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function load(role) {
  let api; const listeners = new Map();
  vm.runInNewContext(fs.readFileSync(require.resolve('../preload'), 'utf8'), {
    process: { platform: 'linux', argv: [`--blbe-window=${role}`], isMainFrame: true },
    require: id => id === 'electron' ? {
      contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
      ipcRenderer: { on: (ch, fn) => listeners.set(ch, fn), removeListener: ch => listeners.delete(ch), invoke() {}, send() {} }
    } : require('../src/ipc-policy')
  });
  return { api, listeners };
}
test('panel preload has no settings mutation, health capture, profile or model file APIs', () => {
  const { api, listeners } = load('panel');
  for (const method of ['settingsSet', 'healthStart', 'pickProfileDocument', 'whisperModelImport', 'quit']) assert.equal(api[method], undefined);
  assert.equal(typeof api.ask, 'function');
  for (const method of ['stopAnswer', 'reviseAnswer', 'saveSession', 'listSessions', 'getSession', 'restoreSession', 'exportSession', 'deleteSession']) {
    assert.equal(typeof api[method], 'function');
  }
  api.on('health:capture-request', () => {});
  assert.equal(listeners.size, 0);
  const remove = api.on('transcript', () => {});
  assert.equal(listeners.size, 1);
  remove();
  assert.equal(listeners.size, 0);
});
test('settings and permissions preloads expose only their own capabilities', () => {
  const settings = load('settings').api;
  assert.equal(typeof settings.settingsSet, 'function');
  assert.equal(settings.ask, undefined);
  assert.equal(settings.saveSession, undefined);
  const permissions = load('permissions').api;
  assert.equal(typeof permissions.openPane, 'function');
  assert.equal(permissions.settingsGet, undefined);
  assert.equal(load('unknown').api.settingsGet, undefined);
});
