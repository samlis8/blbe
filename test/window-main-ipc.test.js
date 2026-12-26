const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

function bootMain(options = {}) {
  const handlers = new Map();
  const screenListeners = new Map();
  const settingsPatches = [];
  let cursor = { x: 576, y: 80 };
  let ready;
  let panel;
  let trayActions;
  const settings = {
    windowX: null, windowY: null, windowWidth: null, windowHeight: null,
    apiKeys: {}, models: {}, provider: 'openrouter', ...options.settings
  };
  const display = { id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } };

  class FakeWindow {
    static getAllWindows() { return panel ? [panel] : []; }
    constructor(options) {
      panel = this;
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.sent = [];
      this.updates = [];
      this.webContents = { on() {}, send: (channel, value) => this.sent.push({ channel, value }) };
    }
    isDestroyed() { return false; }
    isVisible() { return true; }
    getBounds() { return { ...this.bounds }; }
    getPosition() { return [this.bounds.x, this.bounds.y]; }
    setBounds(bounds) { this.updates.push("bounds"); this.bounds = { ...bounds }; }
    setPosition(x, y) { this.updates.push("position"); this.bounds.x = x; this.bounds.y = y; }
    on() {}
    loadFile(file) { this.webContents.mainFrame = { url: pathToFileURL(file).href }; }
    setContentProtection() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setHiddenInMissionControl() {}
    setTitle() {}
    showInactive() {}
  }

  const electron = {
    app: {
      commandLine: { appendSwitch() {} },
      whenReady: () => ({ then: (callback) => { ready = callback(); } }),
      on() {}, setName() {}, getPath: () => '/tmp/blbe-test'
    },
    BrowserWindow: FakeWindow,
    ipcMain: { on: (name, handler) => handlers.set(name, handler), handle: (name, handler) => handlers.set(name, handler) },
    globalShortcut: { register: () => true, unregisterAll() {} },
    screen: {
      getPrimaryDisplay: () => display,
      getDisplayMatching: () => display,
      getDisplayNearestPoint: () => display,
      getCursorScreenPoint: () => cursor,
      on: (name, listener) => screenListeners.set(name, listener)
    },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDisplayMediaRequestHandler() {} } },
    desktopCapturer: {}, shell: {}, dialog: options.dialog || {}, systemPreferences: {}
  };
  const moduleStubs = {
    './src/health-sample-player': { createHealthSamplePlayer: () => ({ stop() {}, play: async () => {} }) },
    './src/store': options.store || { getSettings: () => settings, setSettings: (patch) => { Object.assign(settings, patch); settingsPatches.push(patch); return settings; } },
    './src/stt': options.stt || { createSTT: () => ({ available: false, providers: [] }), selectSegmentedProvider: () => null, speechSettingsKey: () => '' },
    './src/resume': {},
    './src/llm': { createLLM: options.createLLM || (() => ({ ready: false })) },
    './src/prompts': { MODES: options.modes || {} },
    './src/wav': options.wav || {},
    './src/vad': options.vad || { AdaptiveVAD: class { reset() {} }, AudioRingBuffer: class { clear() {} } },
    './src/stt-streaming': { createStreamingSTT: options.createStreamingSTT || (() => ({ type: 'batch' })) },
    './src/interview-context': { buildInterviewContext: options.buildInterviewContext || (() => ({})) }, './src/openrouter': options.openrouter || {},
    './src/health-check': options.healthCheck || { createHealthCheck: () => ({ state: () => ({ running: false, items: [] }), stop() {}, start: async () => ({ running: false, items: [] }) }), FIXED_QUESTION: '', FIXED_ANSWER_SYSTEM: '', matchesKeywords: () => true, configurationHash: () => '', STALE_AFTER_MS: 0 },
    './src/applink': { startAppLink() {}, stopAppLink() {}, recordEvent() {}, appLinkConsentState() {}, revokeAppLinkCaller() {} },
    './src/whisper-model-manager': { WhisperModelManager: class {} },
    './src/whisper-model-catalog': {}, './src/whisper-runtime': {}, './src/whisper-server-session': {},
    './src/segmented-transcriber': options.segmentedTranscriber || {}, './src/stt-language': options.sttLanguage || {},
    './src/tray': { SHORTCUTS: {}, canTogglePause: () => true, canAnswerNow: () => true, createTray: ({ actions }) => { trayActions = actions; return { update() {}, destroy() {} }; } },
    './src/task-models': require('../src/task-models'),
    './src/feature-queue': options.featureQueue || require('../src/feature-queue'),
    './src/session-manager': require('../src/session-manager'),
    './src/session-history': options.sessionHistory || require('../src/session-history'),
    './src/mock-interview-prompts': require('../src/mock-interview-prompts'),
    './src/interview-outputs': require('../src/interview-outputs'),
    './src/capture-controller': require('../src/capture-controller'),
    './src/health-controller': { createHealthController: args => require('../src/health-controller').createHealthController({
      ...args,
      services: { ...moduleStubs['./src/llm'], ...moduleStubs['./src/stt'], ...moduleStubs['./src/stt-streaming'],
        ...moduleStubs['./src/openrouter'], ...moduleStubs['./src/stt-language'], ...moduleStubs['./src/wav'] }
    }) },
    './src/ipc-policy': require('../src/ipc-policy'),
    './src/window-bounds': require('../src/window-bounds')
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const testHooks = {};
  vm.runInNewContext(source + `\nObject.assign(testHooks, {routeAudio, requestCapture, setPaused, resetSession, flushChannel, buffers, state, answerItems, archiveTranscript: liveSession.archiveTranscript, getSessionId: () => liveSession.id, getSttDisabled: () => sttDisabled, settingsWindow: () => settingsWin, attachSettings(window) {settingsWin=window; if(window)window.webContents.mainFrame={url:settingsUrl};} });`, {
    require: (id) => id === 'electron' ? electron : moduleStubs[id] || require(id),
    __dirname: path.join(__dirname, '..'), process: { platform: 'linux', env: {}, arch: 'x64' },
    console, setTimeout, clearTimeout, Buffer, AbortController, testHooks, settingsUrl: pathToFileURL(path.join(__dirname, '../renderer/settings/index.html')).href
  }, { filename: 'main.js' });
  return {
    async ready() { await ready; }, handlers, testHooks, panel: () => panel, trayActions: () => trayActions, settingsPatches, screenListeners,
    event(role = 'panel') { const wc = role === 'panel' ? panel.webContents : testHooks.settingsWindow()?.webContents; return { sender: wc, senderFrame: wc?.mainFrame }; },
    moveCursor: (next) => { cursor = next; }
  };
}

test('new panels have room for bilingual columns while saved window sizes remain unchanged', async () => {
  const fresh = bootMain();
  await fresh.ready();
  assert.equal(fresh.panel().getBounds().width, 740);
  const saved = bootMain({ settings: { windowWidth: 600, windowHeight: 400 } });
  await saved.ready();
  assert.equal(saved.panel().getBounds().width, 600);
  assert.equal(saved.panel().getBounds().height, 400);
});

test('main resize IPC leaves automatic sizing untouched until a real pointer delta, then persists the resized bounds', async () => {
  const app = bootMain();
  await app.ready();
  const resize = app.handlers.get('window:resize');
  const before = app.panel().getBounds();
  const payload = { direction: 'e', card: { left: 24, top: 20, width: 552, height: 180 } };

  resize(app.event(), 'start', payload);
  resize(app.event(), 'end');
  assert.deepEqual(app.panel().getBounds(), before, 'an edge click must leave automatic height alone');
  assert.ok(!app.settingsPatches.some((patch) => 'windowWidth' in patch));

  resize(app.event(), 'start', payload);
  app.moveCursor({ x: 676, y: 80 });
  resize(app.event(), 'move');
  assert.deepEqual(app.panel().getBounds(), { x: before.x, y: before.y, width: 700, height: 256 });
  assert.ok(app.panel().sent.some(({ channel }) => channel === 'window:fixed-size'));
  resize(app.event(), 'end');
  assert.deepEqual(JSON.parse(JSON.stringify(app.settingsPatches.at(-1))), {
    windowX: before.x, windowY: before.y, windowWidth: 700, windowHeight: 256
  });
  assert.equal(app.screenListeners.size, 2, 'every launch path installs display-boundary recovery');
});

test('moving the card avoids resize calls and skips unchanged cursor updates', async () => {
  const app = bootMain();
  await app.ready();
  const drag = app.handlers.get('window:drag');
  const before = app.panel().getBounds();
  drag(app.event(), 'start');
  drag(app.event(), 'move');
  assert.deepEqual(app.panel().updates, []);
  app.moveCursor({ x: 626, y: 100 });
  drag(app.event(), 'move');
  drag(app.event(), 'move');
  assert.deepEqual(app.panel().updates, ['position']);
  app.moveCursor({ x: 636, y: 110 });
  drag(app.event(), 'end');
  assert.deepEqual(app.panel().getBounds(), { ...before, x: before.x + 60, y: before.y + 30 });
  assert.deepEqual(app.panel().updates, ['position', 'position']);
});

test('resizing skips repeated geometry but applies the final release cursor', async () => {
  const app = bootMain();
  await app.ready();
  const resize = app.handlers.get('window:resize');
  resize(app.event(), 'start', { direction: 'e', card: { left: 24, top: 20, width: 552, height: 180 } });
  app.moveCursor({ x: 676, y: 80 });
  resize(app.event(), 'move');
  resize(app.event(), 'move');
  assert.deepEqual(app.panel().updates, ['bounds']);
  app.moveCursor({ x: 726, y: 80 });
  resize(app.event(), 'end');
  assert.equal(app.panel().getBounds().width, 750);
  assert.equal(app.settingsPatches.at(-1).windowWidth, 750);
});

test('batch capture reuses one STT session across flushes', async () => {
  let created = 0;
  let transcribed = 0;
  const vocabularies = [];
  const app = bootMain({
    healthCheck: require('../src/health-check'),
    stt: {
      createSTT: () => {
        created += 1;
        return { updateVocabulary: settings => vocabularies.push(settings.resumeText), available: true, transcribe: async () => {
          transcribed += 1;
          return { text: 'transcript', provider: 'openai' };
        } };
      },
      selectSegmentedProvider: () => null,
      speechSettingsKey: () => ''
    },
    wav: { rms16: () => 1000, wavToPcm: () => Buffer.alloc(0) }
  });
  await app.ready();

  app.testHooks.buffers.you = [Buffer.alloc(6400, 1)];
  await app.testHooks.flushChannel('you');
  app.testHooks.attachSettings({ isDestroyed: () => false, webContents: { send() {} } });
  await app.handlers.get('settings:set')(app.event('settings'), { resumeText: 'NewCompany' });
  app.testHooks.buffers.you = [Buffer.alloc(6400, 1)];
  await app.testHooks.flushChannel('you');

  assert.equal(vocabularies.at(-1), 'NewCompany');
  assert.equal(created, 1);
  assert.equal(transcribed, 2);
});

test('permanently disabled batch STT does not send later audio', async () => {
  let transcribed = 0;
  const app = bootMain({
    stt: {
      createSTT: () => ({ available: true, transcribe: async () => {
        transcribed += 1;
        return { text: '', error: { provider: 'openai', status: 401, message: 'denied' } };
      } }),
      selectSegmentedProvider: () => null,
      speechSettingsKey: () => ''
    },
    wav: { rms16: () => 1000, wavToPcm: () => Buffer.alloc(0) }
  });
  await app.ready();

  app.testHooks.buffers.you = [Buffer.alloc(6400, 1)];
  await app.testHooks.flushChannel('you');
  app.testHooks.buffers.you = [Buffer.alloc(6400, 1)];
  await app.testHooks.flushChannel('you');

  assert.equal(transcribed, 1);
  assert.equal(app.testHooks.getSttDisabled(), true);
});

test('new interview advances the session and tells the panel to clear local session state', async () => {
  const app = bootMain();
  await app.ready();
  app.trayActions().startNewInterview();
  const reset = app.panel().sent.find(({ channel }) => channel === 'session:reset');
  assert.deepEqual(JSON.parse(JSON.stringify(reset.value)), { sessionId: 2 });
  const appState = app.panel().sent.filter(({ channel }) => channel === 'app:state').at(-1).value;
  assert.equal(appState.sessionId, 2);
  assert.equal(appState.paused, false);
  assert.equal(appState.startedAt, null);
});

test('reset aborts active audio outputs and blocks late tokens, completions, asks, and capture errors', async () => {
  const calls = [];
  let ready = true;
  const app = bootMain({
    createLLM: () => ({
      ready,
      stream: ({ signal, onToken }) => new Promise((resolve) => { calls.push({ signal, onToken, resolve }); })
    }),
    settings: { englishAnswerEnabled: true },
    modes: { answerThis: { buildSystem: () => '', build: ({ userText }) => userText } },
    featureQueue: require('../src/feature-queue')
  });
  await app.ready();
  const ask = app.handlers.get('ask');
  ask(app.event(), { mode: 'answerThis', text: 'old question', source: 'audio', sessionId: 1 });
  await Promise.resolve();
  assert.equal(calls.length, 2);

  ready = false;
  app.trayActions().startNewInterview();
  for (const oldRun of calls) {
    assert.equal(oldRun.signal.aborted, true);
    oldRun.onToken('late token');
    oldRun.resolve('late answer');
  }
  ask(app.event(), { mode: 'answerThis', text: 'stale ask', source: 'typed', sessionId: 1 });
  app.handlers.get('capture:error')(app.event(), { message: 'stale capture error', sessionId: 1 });
  await Promise.resolve();
  await Promise.resolve();

  const afterReset = app.panel().sent.slice(app.panel().sent.findIndex(({ channel }) => channel === 'session:reset'));
  assert.equal(afterReset.some(({ channel }) => channel.startsWith('llm:')), false);
  assert.equal(afterReset.some(({ channel, value }) => channel === 'app:state' && value.error === 'stale capture error'), false);
  assert.equal(calls.length, 2, 'an old renderer ask cannot enter the new FIFO queue');
});

test('priority replacement stops the old answer before starting a new ID and ignores its late output', async () => {
  const calls = [];
  const app = bootMain({
    createLLM: () => ({ ready: true, stream: ({ signal, onToken }) => new Promise(resolve => calls.push({ signal, onToken, resolve })) }),
    modes: { answerThis: { buildSystem: () => '', build: ({ userText }) => userText } }, featureQueue: require('../src/feature-queue')
  });
  await app.ready();
  const ask = app.handlers.get('ask');
  ask(app.event(), { mode: 'answerThis', text: 'old', source: 'typed', sessionId: 1 });
  await Promise.resolve();
  ask(app.event(), { mode: 'answerThis', text: 'new', source: 'typed', priority: true, sessionId: 1 });
  await Promise.resolve();
  const starts = app.panel().sent.filter(({ channel }) => channel === 'llm:start');
  const stopped = app.panel().sent.find(({ channel, value }) => channel === 'llm:stopped' && value.reason === 'superseded');
  assert.equal(starts.length, 2);
  assert.ok(stopped);
  assert.equal(stopped.value.id, starts[0].value.id);
  assert.ok(app.panel().sent.indexOf(stopped) < app.panel().sent.indexOf(starts[1]));
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(app.testHooks.answerItems[0].outputs.answer.status, 'stopped');
  calls[0].onToken('late'); calls[0].resolve();
  calls[1].onToken('current'); calls[1].resolve();
  await new Promise(setImmediate);
  const oldTokens = app.panel().sent.filter(({ channel, value }) => channel === 'llm:token' && value.id === starts[0].value.id);
  assert.equal(oldTokens.length, 0);
  assert.ok(app.panel().sent.some(({ channel, value }) => channel === 'llm:token' && value.id === starts[1].value.id));
});

test('revision uses a completed main-owned answer as rewrite source and labels term explanations clearly', async () => {
  const requests = [];
  const app = bootMain({ modes: require('../src/prompts').MODES, featureQueue: require('../src/feature-queue'),
    createLLM: () => ({ ready: true, stream: async request => { requests.push(request); request.onToken('已完成回答'); } }) });
  await app.ready();
  app.handlers.get('ask')(app.event(), { mode: 'answerThis', text: '请介绍项目', source: 'typed', sessionId: 1 });
  await new Promise(setImmediate);
  const original = app.testHooks.answerItems[0];
  app.handlers.get('answer:revise')(app.event(), { id: original.id, kind: 'explain', term: '幂等性', sessionId: 1 });
  await new Promise(setImmediate);
  assert.equal(app.testHooks.answerItems.length, 2);
  assert.equal(app.testHooks.answerItems[1].question, '词句解释：幂等性');
  assert.ok(requests.at(-1).turns[0].text.includes('已完成回答'));
  const starts = app.panel().sent.filter(({ channel }) => channel === 'llm:start');
  assert.equal(starts[1].value.id > starts[0].value.id, true);
});

test('history IPC snapshots main-owned content, restores a paused new session, and exports only the selected record', async t => {
  const calls = [];
  const record = {
    version: 1, id: '123e4567-e89b-42d3-a456-426614174000', title: '已保存', savedAt: 1,
    transcript: [{ channel: 'them', text: '旧问题', ts: 1 }],
    items: [{ id: 7, question: '旧问题', source: 'audio', status: 'done', outputs: { answer: { raw: '旧回答', status: 'done' } } }]
  };
  const history = { save: snapshot => { calls.push(['save', snapshot]); return record; }, list: query => { calls.push(['list', query]); return [{ id: record.id, title: record.title, savedAt: 1, preview: '旧问题' }]; },
    get: id => { calls.push(['get', id]); return record; }, delete: id => { calls.push(['delete', id]); } };
  const destination = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'blbe-export-test-')), 'history.json');
  t.after(() => fs.rmSync(path.dirname(destination), { recursive: true, force: true }));
  const app = bootMain({ sessionHistory: { createSessionHistory: () => history }, dialog: { showSaveDialog: async () => ({ canceled: false, filePath: destination }) } });
  await app.ready();
  app.testHooks.archiveTranscript.push({ channel: 'them', text: '当前问题', ts: 2 });
  app.testHooks.answerItems.push({ id: 1, question: '当前问题', source: 'typed', status: 'streaming', outputs: {
    answer: { raw: '当前回答', status: 'streaming' }, englishAnswer: { raw: '', status: 'waiting' }
  } });
  const save = app.handlers.get('session:save');
  const list = app.handlers.get('session:list');
  const restore = app.handlers.get('session:restore');
  const exported = app.handlers.get('session:export');
  await save(app.event(), { title: '手动保存', sessionId: 1 });
  assert.equal(calls[0][0], 'save');
  assert.equal(calls[0][1].title, '手动保存');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0][1].transcript)), [{ channel: 'them', text: '当前问题', ts: 2 }]);
  assert.equal(calls[0][1].items[0].status, 'stopped');
  assert.equal(calls[0][1].items[0].outputs.answer.status, 'stopped');
  assert.equal(calls[0][1].items[0].outputs.englishAnswer.status, 'stopped');
  assert.deepEqual(await list(app.event(), { query: '问题' }), [{ id: record.id, title: record.title, savedAt: 1, preview: '旧问题' }]);
  await restore(app.event(), { id: record.id, sessionId: 1 });
  assert.equal(app.testHooks.getSessionId(), 2);
  assert.equal(app.testHooks.state.paused, true);
  assert.equal(app.testHooks.state.capturing, false);
  assert.equal(app.testHooks.answerItems[0].id, 7);
  assert.ok(app.panel().sent.some(({ channel, value }) => channel === 'session:restored' && value.recordId === record.id));
  assert.deepEqual(JSON.parse(JSON.stringify(await exported(app.event(), { id: record.id }))), { canceled: false, filePath: destination });
  const markdown = fs.readFileSync(destination, 'utf8');
  assert.match(markdown, /# 已保存/);
  assert.match(markdown, /旧问题/);
  assert.match(markdown, /旧回答/);
});

test('LLM failure marks all unfinished outputs as errors before history can snapshot them', async () => {
  const app = bootMain({ modes: { answerThis: { buildSystem: () => '', build: ({ userText }) => userText } }, featureQueue: require('../src/feature-queue'),
    createLLM: () => ({ ready: true, stream: async () => { throw new Error('provider failed'); } }) });
  await app.ready();
  app.handlers.get('ask')(app.event(), { mode: 'answerThis', text: '问题', source: 'typed', sessionId: 1 });
  await new Promise(setImmediate);
  const item = app.testHooks.answerItems[0];
  assert.equal(item.status, 'error');
  assert.equal(item.outputs.answer.status, 'error');
  assert.match(item.outputs.answer.error, /provider failed/);
});

test('main routes answer-language combinations by source and releases the queue', async () => {
  for (const source of ['typed', 'audio']) {
    for (const translationEnabled of [true, false]) {
      for (const [answerEnabled, englishAnswerEnabled] of [[true, false], [false, true], [true, true]]) {
        let calls = 0;
        const app = bootMain({ settings: { translationEnabled, answerEnabled, englishAnswerEnabled },
          modes: require('../src/prompts').MODES, featureQueue: require('../src/feature-queue'),
          createLLM: () => ({ ready: true, stream: async ({ onToken }) => { calls++; onToken('测试输出'); } }) });
        await app.ready();
        app.handlers.get('ask')(app.event(), { mode: 'answerThis', text: 'Why this role?', source, sessionId: 1 });
        await new Promise(setImmediate);
        const sent = app.panel().sent;
        const outputs = [source === 'audio' && translationEnabled && 'translation', answerEnabled && 'answer',
          englishAnswerEnabled && 'englishAnswer'].filter(Boolean);
        assert.equal(calls, outputs.length);
        assert.equal(app.testHooks.state.busy, false);
        assert.ok(sent.some(({ channel }) => channel === 'llm:done'));
        const started = sent.find(({ channel }) => channel === 'llm:start');
        assert.deepEqual(Array.from(started.value.outputs), outputs);
      }
    }
  }
});

test('spoken statements pass through auto trigger, IPC, provider and panel state as translation only', async () => {
  const { createAutoAnswer } = await import('../renderer/panel/auto-answer.js');
  const { isLikelyCompleteQuestion, isSameQuestion, questionText } = await import('../renderer/panel/question-detect.js');
  const { initialState, reduce } = await import('../renderer/panel/panel-state.js');
  const requests = [];
  const app = bootMain({ modes: require('../src/prompts').MODES, featureQueue: require('../src/feature-queue'),
    createLLM: () => ({ ready: true, stream: async request => { requests.push(request); request.onToken('我们团队在伦敦工作。'); } }) });
  await app.ready();
  let pause;
  const auto = createAutoAnswer({ isQuestion: isLikelyCompleteQuestion, isSameQuestion, questionText,
    ask: payload => app.handlers.get('ask')(app.event(), { ...payload, sessionId: 1 }),
    setTimer: fn => { pause = fn; }, clearTimer() {} });
  auto.setTranslationEnabled(true);
  auto.onThemTranscript('Our team works in London.');
  pause();
  await new Promise(setImmediate);
  assert.equal(requests.length, 1);
  assert.match(requests[0].system, /Translate/);
  let panel = initialState();
  const eventTypes = { 'llm:start': 'llmStart', 'llm:token': 'llmToken', 'llm:output-done': 'llmOutputDone', 'llm:done': 'llmDone' };
  for (const { channel, value } of app.panel().sent) {
    if (eventTypes[channel]) panel = reduce(panel, { ...value, type: eventTypes[channel], id: 1 });
  }
  assert.equal(panel.items.length, 1);
  assert.equal(panel.items[0].question, 'Our team works in London.');
  assert.equal(panel.items[0].outputs.translation.raw, '我们团队在伦敦工作。');
  assert.equal(panel.items[0].outputs.translation.status, 'done');
  assert.equal(panel.items[0].outputs.answer, undefined);
});

test('English self-introduction speech generates an answer with translation disabled', async () => {
  const { createAutoAnswer } = await import('../renderer/panel/auto-answer.js');
  const { isLikelyCompleteQuestion, isSameQuestion, questionText } = await import('../renderer/panel/question-detect.js');
  const { initialState, reduce } = await import('../renderer/panel/panel-state.js');
  for (const english of [false, true]) {
    const output = english ? 'englishAnswer' : 'answer';
    const text = english ? 'I am a software engineer.' : '您好，我是一名软件工程师。';
    const requests = [];
    const app = bootMain({ settings: { translationEnabled: false, answerEnabled: !english, englishAnswerEnabled: english },
      modes: require('../src/prompts').MODES, featureQueue: require('../src/feature-queue'),
      createLLM: () => ({ ready: true, stream: async request => { requests.push(request); request.onToken(text); } }) });
    await app.ready();
    let pause;
    const auto = createAutoAnswer({ isQuestion: isLikelyCompleteQuestion, isSameQuestion, questionText,
      ask: payload => app.handlers.get('ask')(app.event(), { ...payload, sessionId: 1 }),
      setTimer: fn => { pause = fn; }, clearTimer() {} });
    auto.setTranslationEnabled(true);
    auto.setTranslationEnabled(false);
    auto.onThemTranscript('hello mr.dj, please introduction youself');
    pause();
    await new Promise(setImmediate);
    assert.equal(requests.length, 1);
    let panel = initialState();
    const eventTypes = { 'llm:start': 'llmStart', 'llm:token': 'llmToken', 'llm:output-done': 'llmOutputDone', 'llm:done': 'llmDone' };
    for (const { channel, value } of app.panel().sent) {
      if (eventTypes[channel]) panel = reduce(panel, { ...value, type: eventTypes[channel], id: 1 });
    }
    assert.equal(panel.items.length, 1);
    assert.equal(panel.items[0].outputs[output].raw, text);
    assert.equal(panel.items[0].outputs[output].status, 'done');
    assert.equal(panel.items[0].outputs.translation, undefined);
    assert.match(requests[0].system, english ? /full spoken answer in English/ : /Simplified Chinese/);
  }
});

test('reset ignores late streaming transcription callbacks from the previous session', async () => {
  const callbacks = [];
  const app = bootMain({
    createLLM: () => ({ ready: true }),
    createStreamingSTT: (_settings, _channel, handlers) => {
      callbacks.push(handlers);
      return { type: 'streaming', instance: { connect() {}, disconnect() {}, sendAudio() {} } };
    }
  });
  await app.ready();
  const pause = app.handlers.get('panel:toggle-pause');
  pause(app.event());
  pause(app.event());
  await new Promise(setImmediate);
  assert.equal(callbacks.length, 2);
  const previous = callbacks[0];
  app.trayActions().startNewInterview();
  previous.onTranscript('you', '上一场转写');
  previous.onStatusChange('you', 'error');
  previous.onError({ provider: 'test', message: '上一场错误' });
  const resetAt = app.panel().sent.findIndex(({ channel }) => channel === 'session:reset');
  const afterReset = app.panel().sent.slice(resetAt + 1);
  assert.equal(afterReset.some(({ channel }) => channel === 'transcript' || channel === 'stt:status'), false);
});

test('a pause immediately after reset wins over its listening restart', async () => {
  const callbacks = [];
  const app = bootMain({
    createLLM: () => ({ ready: true }),
    createStreamingSTT: (_settings, _channel, handlers) => {
      callbacks.push(handlers);
      return { type: 'streaming', instance: { connect() {}, disconnect() {}, sendAudio() {} } };
    }
  });
  await app.ready();
  const pause = app.handlers.get('panel:toggle-pause');
  pause(app.event());
  pause(app.event());
  await new Promise(setImmediate);
  assert.equal(callbacks.length, 2);

  app.trayActions().startNewInterview();
  pause(app.event());
  await new Promise(setImmediate);
  assert.equal(callbacks.length, 2, 'reset must not restart capture after the user paused');
  const lastState = app.panel().sent.filter(({ channel }) => channel === 'app:state').at(-1).value;
  assert.equal(lastState.paused, true);
  assert.equal(lastState.capturing, false);
});

test('reset force-stops a segmented transcriber while its startup is still pending', async () => {
  let releaseStart;
  let forceStops = 0;
  const app = bootMain({
    createLLM: () => ({ ready: true }),
    stt: { createSTT: () => ({ available: false, providers: [] }), selectSegmentedProvider: () => 'openrouter', speechSettingsKey: () => '' },
    openrouter: { OpenRouterTranscriptionSession: class {} },
    sttLanguage: { resolveSttLanguage: () => 'zh', transcriptionLeadIn: () => '' },
    segmentedTranscriber: { SegmentedTranscriber: class {
      async start() { await new Promise((resolve) => { releaseStart = resolve; }); }
      async stop() {}
      async forceStop() { forceStops += 1; releaseStart(); }
    } }
  });
  await app.ready();
  const pause = app.handlers.get('panel:toggle-pause');
  pause(app.event());
  pause(app.event());
  await new Promise(setImmediate);
  app.trayActions().startNewInterview();
  await new Promise(setImmediate);
  assert.ok(forceStops >= 1, 'reset must cancel the pending transcriber without waiting for start');
});

test('a capture start queued before reset cannot run in the new session', async () => {
  let ready = true;
  let starts = 0;
  const app = bootMain({
    createLLM: () => ({ ready }),
    createStreamingSTT: () => {
      starts += 1;
      return { type: 'streaming', instance: { connect() {}, disconnect() {}, sendAudio() {} } };
    }
  });
  await app.ready();
  const pause = app.handlers.get('panel:toggle-pause');
  pause(app.event());
  pause(app.event());
  ready = false;
  app.trayActions().startNewInterview();
  await new Promise(setImmediate);
  assert.equal(starts, 0);
});

test('normal pause force-stops a segmented transcriber while startup is pending', async () => {
  let releaseStart;
  let forceStops = 0;
  const app = bootMain({
    createLLM: () => ({ ready: true }),
    stt: { createSTT: () => ({ available: false, providers: [] }), selectSegmentedProvider: () => 'openrouter', speechSettingsKey: () => '' },
    openrouter: { OpenRouterTranscriptionSession: class {} },
    sttLanguage: { resolveSttLanguage: () => 'zh', transcriptionLeadIn: () => '' },
    segmentedTranscriber: { SegmentedTranscriber: class {
      async start() { await new Promise((resolve) => { releaseStart = resolve; }); }
      async stop() {}
      async forceStop() { forceStops += 1; releaseStart(); }
    } }
  });
  await app.ready();
  const pause = app.handlers.get('panel:toggle-pause');
  pause(app.event());
  pause(app.event());
  await new Promise(setImmediate);
  pause(app.event());
  await new Promise(setImmediate);
  assert.ok(forceStops >= 1, 'pause must stop startup without waiting for its normal drain');
});

test('health main guards all capture entries and persists failed required configuration without private data', async () => {
  const app = bootMain({ healthCheck: require('../src/health-check'), wav: require('../src/wav'), settings: {resumeText:'SECRET_RESUME', profileNotes:'PRIVATE_NOTES'}, stt: { selectSegmentedProvider: () => null, speechSettingsKey: () => '', createSTT: () => ({ available: true, providers: ['fixture'], transcribe: async () => ({text:'声音检测面试'}) }) } });
  await app.ready();
  app.testHooks.setPaused(true);
  let complete;
  const finished = new Promise(resolve => { complete = resolve; });
  let micAttempts = 0;
  let systemAttempts = 0;
  const systemFailures = [];
  const wc = { send(channel, value) {
    if (channel === 'health:capture-request') {
      const success = value.channel === 'you' ? ++micAttempts === 3 : ++systemAttempts === 2;
      if (value.channel === 'you') assert.equal(value.retry, micAttempts > 1);
      queueMicrotask(() => app.handlers.get('health:pcm')(app.event('settings'), {...value,
        arrayBuffer: success ? new Int16Array(1600).fill(1000).buffer : new ArrayBuffer(0),
        activeFrames: success ? 4 : 0, captureElapsedMs: 1200, bluetooth: 'yes', sourceConfirmed:success}));
    }
    if (channel === 'health:state') {
      const failed = value.items.find(item => item.id === 'system-audio' && item.status === 'unverified' && item.conditions);
      if (failed) systemFailures.push(failed);
      if (value.completedAt) complete(value);
    }
  } };
  app.testHooks.attachSettings({webContents:wc,isDestroyed:()=>false});
  await app.handlers.get('health:start')(app.event('settings'));
  app.testHooks.setPaused(false);
  assert.ok(app.panel().sent.some(({channel,value}) => channel === 'panel:notice' && /正在检测/.test(value.message)));
  await app.testHooks.requestCapture(true);
  assert.equal(app.testHooks.state.paused,true);
  assert.equal(app.testHooks.state.capturing,false);
  const result = await finished;
  for (const id of ['auth','answer']) assert.equal(result.items.find(item=>item.id===id).status,'failed');
  assert.equal(systemAttempts, 2);
  assert.ok(systemFailures.length);
  assert.equal(systemFailures[0].conditions.bluetooth, 'yes');
  assert.equal(systemFailures[0].conditions.muted, 'unknown');
  assert.equal(systemFailures[0].elapsedMs, 1200);
  assert.equal(result.items.find(item=>item.id==='microphone').elapsedMs, 1200);
  assert.equal(result.items.find(item=>item.id==='system-audio').status,'ok');
  assert.equal(micAttempts, 3);
  assert.equal(result.items.find(item=>item.id==='microphone').status,'ok');
  const saved = app.settingsPatches.find(patch=>patch.healthCheck)?.healthCheck;
  assert.ok(saved.completedAt);
  assert.equal(JSON.stringify(saved).includes('SECRET_RESUME'),false);
  assert.equal(JSON.stringify(saved).includes('PRIVATE_NOTES'),false);
  app.handlers.get('health:device-changed')(app.event('settings'));
  assert.equal(app.handlers.get('health:get')(app.event('settings')).staleReason,'device');
  assert.ok(app.handlers.get('health:get')(app.event('settings')).items.length);
  app.testHooks.attachSettings(null);
  app.handlers.get('health:device-changed')(app.event());
  app.testHooks.attachSettings({webContents:wc,isDestroyed:()=>false});
  assert.equal(app.handlers.get('health:get')(app.event('settings')).staleReason, 'device');
});

test('persisted health broadcasts cannot suppress start and stop updates after an app restart', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../renderer/settings/health-section.js'), 'utf8');
  const update = source.slice(source.indexOf('function updateHealth('), source.indexOf("blbe.on('health:capture-request'"));
  // 1 collides with the first new run; a larger historical ID must not reject it either.
  for (const previousRunId of [1, 9]) {
    const saved = { runId: previousRunId, running: false, completedAt: Date.now() - 64 * 3600000,
      items: [{ id: 'answer', status: 'ok' }] };
    const app = bootMain({ healthCheck: require('../src/health-check'), settings: { healthCheck: saved } });
    await app.ready(); app.testHooks.setPaused(true);
    const rendered = [];
    const renderer = { health: saved, healthLiveRunId: 0, healthExpandedRunId: 0, healthDetailsOpen: false,
      healthManualRequest: null, pendingMicCapture: null, pendingSystemRetry: null, pendingSystemCapture: null,
      healthCaptureStops: new Map(), systemWaitTimer: null, clearTimeout, $: () => ({}), blbe: { on() {} },
      renderHealth: () => rendered.push({ running: renderer.health.running, cancelled: renderer.health.cancelled }) };
    vm.createContext(renderer); vm.runInContext(update, renderer);
    app.testHooks.attachSettings({ isDestroyed: () => false, webContents: { send(channel, value) {
      if (channel === 'health:state') renderer.updateHealth(value);
    } } });
    // A device notification republishes history before the user starts the first live check.
    app.handlers.get('health:device-changed')(app.event('settings'));
    const first = await app.handlers.get('health:start')(app.event('settings'));
    renderer.updateHealth(first);
    assert.equal(rendered.at(-1).running, true, `history ${previousRunId}: start must render without changing provider`);
    assert.equal(renderer.healthDetailsOpen, true);
    assert.equal(renderer.healthLiveRunId, first.runId);
    assert.equal(first.runId, 1);
    app.handlers.get('health:stop')(app.event('settings'));
    assert.equal(rendered.at(-1).running, false, 'stop must render without a settings save');
    assert.equal(rendered.at(-1).cancelled, true);
    const second = await app.handlers.get('health:start')(app.event('settings'));
    assert.equal(renderer.health.running, true);
    renderer.updateHealth(first);
    assert.equal(renderer.health.runId, second.runId, 'late events from an older live run remain rejected');
    app.handlers.get('health:stop')(app.event('settings'));
  }
});

test('stopping health immediately permits retry and old PCM cannot satisfy the new capture', async () => {
  const app = bootMain({healthCheck:require('../src/health-check'),wav:require('../src/wav')});
  await app.ready(); app.testHooks.setPaused(true);
  const wc={send(){}};
  app.testHooks.attachSettings({webContents:wc,isDestroyed:()=>false});
  const first=await app.handlers.get('health:start')(app.event('settings'));
  app.handlers.get('health:stop')(app.event('settings'));
  const savedStop = app.settingsPatches.at(-1).healthCheck;
  assert.equal(savedStop.runId, first.runId);
  assert.equal(savedStop.cancelled, true);
  assert.ok(savedStop.completedAt);
  assert.equal(savedStop.running, false);
  const second=await app.handlers.get('health:start')(app.event('settings'));
  assert.ok(second.runId>first.runId);
  app.handlers.get('health:pcm')(app.event('settings'),{runId:first.runId,channel:'you',arrayBuffer:new ArrayBuffer(0)});
  assert.equal(app.handlers.get('health:get')(app.event('settings')).runId,second.runId);
  app.testHooks.resetSession();
  assert.equal(app.testHooks.state.paused,true);
  assert.equal(app.handlers.get('health:get')(app.event('settings')).running,false);
});

test('health primary batch and configured backup are independent and use sanitized settings', async () => {
  const requests=[];
  let answerCalls = 0;
  const answer='- **经验**：软件开发。\n- **准备**：梳理案例。\n\n我会结合岗位要求介绍自己的经验。';
  const app=bootMain({healthCheck:require('../src/health-check'),wav:require('../src/wav'),modes:require('../src/prompts').MODES,
    settings:{provider:'custom',sttProvider:'auto',resumeText:'SECRET_RESUME',jobDescription:'SECRET_JOB',apiKeys:{openai:'fixture',groq:'fixture'}},
    createLLM:()=>({ready:true,model:'fixture',stream:async({system,onToken})=>{answerCalls++;assert.ok(!system.includes('SECRET_'));onToken(answer);return answer;}}),
    stt:{selectSegmentedProvider:()=>null,speechSettingsKey:()=>'',createSTT:(settings,{onlyProvider}={})=>({available:true,providers:onlyProvider?[onlyProvider]:['openai','groq'],transcribe:async()=>{requests.push({onlyProvider,resume:settings.resumeText,job:settings.jobDescription});return {text:'声音检测模拟面试'};}})}
  });
  await app.ready();app.testHooks.setPaused(true);
  let complete;const finished=new Promise(r=>complete=r);
  const wc={send(channel,value){if(channel==='health:capture-request')queueMicrotask(()=>app.handlers.get('health:pcm')(app.event('settings'),{...value,arrayBuffer:new Int16Array(1600).fill(1000).buffer,activeFrames:4,sourceConfirmed:true}));if(channel==='health:state'&&value.completedAt)complete(value);}};
  app.testHooks.attachSettings({webContents:wc,isDestroyed:()=>false});
  await app.handlers.get('health:start')(app.event('settings'));await finished;
  assert.deepEqual(requests.map(x=>x.onlyProvider),['openai','groq','openai']);
  assert.ok(requests.every(x=>x.resume===''&&x.job===''));
  assert.equal(answerCalls, 1, 'auth and answer diagnostics share one sanitized generation');
});

test('panel pause and resume publish settled listening state to the open settings window', async () => {
  const app = bootMain({
    settings: { provider: 'anthropic' },
    createLLM: () => ({ ready: true }),
    createStreamingSTT: () => ({ type: 'streaming', instance: { connect() {}, disconnect() {} } })
  });
  await app.ready();
  const updates = [];
  app.testHooks.attachSettings({ isDestroyed: () => false, webContents: { send: (channel, value) => {
    if (channel === 'app:state') updates.push(value);
  } } });
  await app.testHooks.requestCapture(true);
  const toggle = app.handlers.get('panel:toggle-pause');
  toggle(app.event());
  await new Promise(setImmediate);
  assert.equal(updates.at(-1).paused, true);
  assert.equal(updates.at(-1).capturing, false);
  toggle(app.event());
  await new Promise(setImmediate);
  assert.equal(updates.at(-1).paused, false);
  assert.equal(updates.at(-1).capturing, true);
  await assert.rejects(app.handlers.get('health:start')(app.event('settings')), /先暂停/);
  await app.testHooks.requestCapture(false);
});


test('system capture errors identify denied macOS prerequisites without claiming audio permission', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/health-controller.js'), 'utf8');
  const code = source.slice(source.indexOf('function captureFailure('), source.indexOf('const healthCheck ='));
  let permission = 'denied';
  const scope = { platform: 'darwin', mediaAccessStatus: () => permission };
  vm.createContext(scope); vm.runInContext(code, scope);
  assert.match(scope.captureFailure('NotReadableError', 'them').detail, /屏幕录制授权被拒绝/);
  assert.match(scope.captureFailure('NotAllowedError', 'you').detail, /麦克风授权被拒绝/);
  permission = 'granted';
  assert.equal(scope.captureFailure('NotReadableError', 'them').status, 'unverified');
  assert.match(scope.captureFailure('NotAllowedError', 'them').detail, /系统音频采集授权被拒绝/);
});

test('main settings IPC limits panel reads and broadcasts to safe display fields', async () => {
  const app = bootMain({ healthCheck: require('../src/health-check'), settings: {
    apiKeys: { replicate: 'SECRET_KEY' }, resumeText: 'PRIVATE_RESUME', jobDescription: 'PRIVATE_JOB',
    translationEnabled: true, answerEnabled: true, fontSize: 'medium'
  } });
  await app.ready();
  app.testHooks.attachSettings({ isDestroyed: () => false, webContents: { send() {} } });
  const get = app.handlers.get('settings:get');
  assert.equal(get(app.event()).apiKeys, undefined);
  assert.equal(get(app.event('settings')).apiKeys.replicate, 'SECRET_KEY');
  assert.throws(() => get({}), /IPC/);
  const set = app.handlers.get('settings:set');
  assert.throws(() => set(app.event(), { answerEnabled: false }), /IPC/);
  await assert.rejects(set(app.event('settings'), { healthCheck: {} }), /设置/);
  await set(app.event('settings'), { answerEnabled: false, englishAnswerEnabled: true });
  const changed = app.panel().sent.findLast(item => item.channel === 'settings:changed').value;
  assert.equal(changed.answerEnabled, false);
  assert.equal(changed.englishAnswerEnabled, true);
  assert.ok(!JSON.stringify(changed).includes('SECRET'));
  assert.ok(!JSON.stringify(changed).includes('PRIVATE'));
  assert.equal(changed.models, undefined);
});

test('settings saves return current revisions without waiting for transcription to drain', async () => {
  let saved = { apiKeys: {}, models: {}, provider: 'anthropic', sttLanguage: 'zh' };
  let releaseStop;
  const app = bootMain({
    store: { getSettings: () => saved, setSettings: patch => (saved = { ...saved, ...patch }) },
    healthCheck: require('../src/health-check'),
    stt: { createSTT: () => ({ available: false, providers: [] }), selectSegmentedProvider: () => 'openrouter', speechSettingsKey: s => s.sttLanguage },
    sttLanguage: { resolveSttLanguage: s => s.sttLanguage },
    segmentedTranscriber: { SegmentedTranscriber: class {
      async start() {} async stop() { await new Promise(resolve => { releaseStop = resolve; }); }
      async forceStop() { releaseStop?.(); }
    } }
  });
  await app.ready();
  app.testHooks.attachSettings({ isDestroyed: () => false, webContents: { send() {} } });
  await app.testHooks.requestCapture(true);
  const set = app.handlers.get('settings:set');
  let first;
  const slow = Promise.resolve(set(app.event('settings'), { sttLanguage: 'en' })).then(value => { first = value; });
  await new Promise(setImmediate);
  try {
    assert.equal(first?.sttLanguage, 'en', 'a successful save must not wait for audio shutdown');
    const second = await set(app.event('settings'), { provider: 'replicate' });
    assert.ok(second.revision > first.revision);
    assert.equal(app.handlers.get('settings:get')(app.event('settings')).provider, 'replicate');
  } finally { releaseStop(); await slow; }
});

test('main and segmented scheduler stop sending audio after permanent authentication failure', async () => {
  const { SegmentedTranscriber } = require('../src/segmented-transcriber');
  let calls = 0;
  class FixtureTranscriber extends SegmentedTranscriber {
    constructor(options) {
      super({ ...options, segmenterFactory: ({ channel, onUtterance }) => ({
        push: pcm => onUtterance(channel, pcm), stop() {}
      }) });
    }
  }
  const app = bootMain({
    stt: { createSTT: () => ({ available: false, providers: [] }), selectSegmentedProvider: () => 'openrouter', speechSettingsKey: () => '' },
    sttLanguage: { resolveSttLanguage: () => 'zh' },
    segmentedTranscriber: { SegmentedTranscriber: FixtureTranscriber },
    openrouter: { OpenRouterTranscriptionSession: class {
      async start() {} abortInferences() {} async stop() {}
      async transcribe() { calls++; throw Object.assign(new Error('fixture unauthorized'), { status: 401 }); }
    } }
  });
  await app.ready();
  await app.testHooks.requestCapture(true);
  try {
    app.testHooks.routeAudio('them', Buffer.alloc(32));
    await new Promise(setImmediate);
    assert.equal(app.testHooks.getSttDisabled(), true);
    app.testHooks.routeAudio('them', Buffer.alloc(32));
    await new Promise(setImmediate);
    assert.equal(calls, 1);
  } finally { await app.testHooks.requestCapture(false); }
});

test('live translation runs during an answer, routes by provider and stops both lanes', async () => {
  const calls = [];
  const app = bootMain({
    settings: { models: { openrouter: 'main' }, translationModels: { openrouter: 'fast' } },
    createLLM: settings => ({ ready: true, stream: request => new Promise(resolve => {
      calls.push({ model: settings.models.openrouter, request, resolve });
    }) }),
    modes: require('../src/prompts').MODES
  });
  await app.ready();
  const ask = (mode, text) => app.handlers.get('ask')(app.event(), { mode, text, translated: true, sessionId: 1 });
  ask('answerThis', 'Already translated?');
  ask('translate', 'New statement.');
  ask('translate', 'Next statement.');
  assert.deepEqual(calls.map(c => c.model), ['main', 'fast']);
  calls[1].resolve();
  await new Promise(setImmediate);
  assert.equal(calls[2].request.turns[0].text, 'Next statement.');
  assert.equal(app.testHooks.state.busy, true);
  app.handlers.get('answer:stop')(app.event(), { sessionId: 1 });
  for (const index of [0, 2]) {
    assert.equal(calls[index].request.signal.aborted, true);
    calls[index].request.onToken('late');
    calls[index].resolve();
  }
  await new Promise(setImmediate);
  assert.equal(app.testHooks.state.busy, false);
  assert.equal(app.panel().sent.filter(e => e.channel === 'llm:stopped').length, 2);
  assert.equal(app.panel().sent.some(e => e.channel === 'llm:token'), false);
});

test('a pending history read cannot overwrite a newer live session', async () => {
  let finish;
  const history = { get: () => new Promise(resolve => { finish = resolve; }) };
  const app = bootMain({ sessionHistory: { createSessionHistory: () => history } });
  await app.ready();
  const restoring = app.handlers.get('session:restore')(app.event(), { sessionId: 1, id: 'old' });
  app.testHooks.resetSession();
  app.testHooks.archiveTranscript.push({ channel: 'them', text: 'fresh', ts: 1 });
  finish({ id: 'old', transcript: [], items: [] });
  await assert.rejects(restoring, /会话已过期/);
  assert.equal(app.testHooks.getSessionId(), 2);
  assert.equal(app.testHooks.archiveTranscript[0].text, 'fresh');
});

test('batch transcription flushes on confirmed remote speech end without waiting for the periodic timer', async () => {
  const calls = [];
  const app = bootMain({ vad: require('../src/vad'), wav: require('../src/wav'), stt: {
    createSTT: () => ({ available: true, transcribe: async pcm => { calls.push(pcm.length); return { text: '测试问题' }; } }),
    selectSegmentedProvider: () => null, speechSettingsKey: () => ''
  } });
  await app.ready();
  for (let i = 0; i < 4; i++) app.testHooks.routeAudio('them', Buffer.alloc(2880, 8));
  for (let i = 0; i < 6; i++) app.testHooks.routeAudio('them', Buffer.alloc(2880));
  assert.deepEqual(calls, []);
  app.testHooks.routeAudio('them', Buffer.alloc(2880));
  assert.deepEqual(calls, [11 * 2880]);
  await new Promise(setImmediate);
  await app.testHooks.flushChannel('them');
  assert.equal(calls.length, 1);
  const end = app.panel().sent.find(event => event.channel === 'vad:state' && event.value.speaking === false);
  assert.equal(end.value.silenceMs, 600);
});
