const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createIpcBoundary, panelSettings, validateSettingsPatch, allowedMethod, allowedEvent, allowedExternalUrl } = require('../src/ipc-policy');

function fixture() {
  const root = path.resolve(__dirname, '..');
  const windows = Object.fromEntries(['panel', 'settings', 'permissions'].map(role => {
    const file = role === 'permissions' ? 'renderer/permissions.html' : `renderer/${role}/index.html`;
    return [role, { isDestroyed: () => false, webContents: { mainFrame: { url: pathToFileURL(path.join(root, file)).href } } }];
  }));
  const handlers = new Map();
  const ipc = createIpcBoundary({ handle: (ch, fn) => handlers.set(ch, fn), on: (ch, fn) => handlers.set(ch, fn) }, () => windows, root);
  const event = role => ({ sender: windows[role].webContents, senderFrame: windows[role].webContents.mainFrame });
  return { ipc, handlers, windows, event };
}

test('IPC authorizes by real window and main frame, not renderer-supplied role', () => {
  const { ipc, handlers, windows, event } = fixture();
  ipc.handle('settings:set', () => 'saved');
  const handler = handlers.get('settings:set');
  assert.equal(handler(event('settings')), 'saved');
  for (const invalid of [event('panel'), event('permissions'), {}, { ...event('settings'), sender: {} },
    { ...event('settings'), senderFrame: { url: event('settings').senderFrame.url } }]) {
    assert.throws(() => handler(invalid), /IPC/);
  }
  windows.settings.webContents.mainFrame.url = 'https://example.com';
  assert.throws(() => handler(event('settings')), /IPC/);
});

test('unauthorized fire-and-forget requests are dropped', () => {
  const { ipc, handlers, event } = fixture();
  let called = 0;
  ipc.on('ask', () => called++);
  handlers.get('ask')(event('settings'));
  assert.equal(called, 0);
  handlers.get('ask')(event('panel'));
  assert.equal(called, 1);
});

test('panel settings never contain keys, profiles or endpoints', () => {
  const result = panelSettings({ apiKeys: { openai: 'secret' }, resumeText: 'private', baseUrl: 'private-host',
    fontSize: 'large', autoAnswer: false, translationEnabled: true, answerEnabled: false, englishAnswerEnabled: true, windowWidth: 500, windowHeight: 300 });
  assert.deepEqual(Object.keys(result).sort(), ['answerEnabled', 'englishAnswerEnabled', 'autoAnswer', 'fontSize', 'translationEnabled', 'windowHeight', 'windowWidth'].sort());
  assert.equal(result.autoAnswer, false);
  assert.ok(!JSON.stringify(result).includes('private'));
});

test('settings patches reject internal fields, wrong types and prototype keys', () => {
  for (const patch of [null, [], { healthCheck: {} }, { windowWidth: 20 }, { translationEnabled: 'false' },
    { englishAnswerEnabled: 'true' }, { englishAnswerEnabled: null },
    { provider: 'unknown' }, { apiKeys: { unknown: 'k' } }, { models: null }, { localWhisper: { threads: -1 } },
    JSON.parse('{"__proto__":{"polluted":true}}')]) {
    assert.throws(() => validateSettingsPatch(patch), /设置/);
  }
  const valid = { provider: 'replicate', apiKeys: { replicate: 'key' }, models: { replicate: 'qwen/model' }, translationEnabled: false, englishAnswerEnabled: true };
  assert.deepEqual(validateSettingsPatch(valid), valid);
  const groqListening = { sttProvider: 'groq', apiKeys: { groq: 'key' } };
  assert.deepEqual(validateSettingsPatch(groqListening), groqListening);
  const ollamaServer = { apiKeys: { ollama: 'http://127.0.0.1:11434' } };
  assert.deepEqual(validateSettingsPatch(ollamaServer), ollamaServer);
});

test('preload capability and event allowlists separate roles', () => {
  assert.equal(allowedMethod('panel', 'settingsGet'), true);
  assert.equal(allowedMethod('panel', 'settingsSet'), false);
  assert.equal(allowedMethod('permissions', 'settingsGet'), false);
  assert.equal(allowedMethod('settings', 'healthStart'), true);
  assert.equal(allowedEvent('panel', 'health:capture-request'), false);
  assert.equal(allowedEvent('settings', 'health:capture-request'), true);
  assert.equal(allowedEvent('permissions', 'transcript'), false);
  for (const method of ['stopAnswer', 'reviseAnswer', 'saveSession', 'listSessions', 'getSession', 'restoreSession', 'exportSession', 'deleteSession']) {
    assert.equal(allowedMethod('panel', method), true);
    assert.equal(allowedMethod('settings', method), false);
  }
  assert.equal(allowedEvent('panel', 'llm:stopped'), true);
  assert.equal(allowedEvent('panel', 'session:restored'), true);
});

test('settings validate the English style preference', () => {
  assert.deepEqual(validateSettingsPatch({ englishStyle: 'simple' }), { englishStyle: 'simple' });
  assert.deepEqual(validateSettingsPatch({ englishStyle: 'natural' }), { englishStyle: 'natural' });
  assert.throws(() => validateSettingsPatch({ englishStyle: 'verbose' }), /设置/);
});

test('only the two existing macOS privacy links can be opened', () => {
  assert.equal(allowedExternalUrl('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'), true);
  assert.equal(allowedExternalUrl('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'), true);
  for (const url of ['file:///tmp/a', 'https://example.com', 'javascript:alert(1)', 'x-apple.systempreferences:other', null]) assert.equal(allowedExternalUrl(url), false);
});
