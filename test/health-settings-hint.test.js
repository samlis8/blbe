const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('listening hint remains visible beside a previous failure and clears when paused', () => {
  const source = fs.readFileSync(path.join(__dirname, '../renderer/settings/health-section.js'), 'utf8');
  const render = source.slice(source.indexOf('function renderHealth()'), source.indexOf("healthDetailsToggle.addEventListener('click'"));
  const node = () => ({classList:{toggle(){}},setAttribute(key,value){this[key]=value;},replaceChildren(){},append(){}});
  const nodes = new Map();
  const scope = {health:{completedAt:1,items:[{id:'answer',label:'回答模型',status:'failed'}]},appState:{capturing:true,paused:false},
    pendingSystemRetry:null,pendingMicCapture:null,healthManualRequest:null,icon:()=>'<svg></svg>',startingHealth:false,healthDetailsOpen:false,blbe:{platform:'darwin'},relativeTime:()=> '7 分钟前',elapsed:()=>'',
    document:{createElement:node},$:selector=>{if(!nodes.has(selector))nodes.set(selector,node());return nodes.get(selector);}};
  for (const name of ['healthSystemRetry','healthMicHelp','healthSystemHelp','healthMicStart','healthAction','healthSampleButton','healthSummary','healthDetailsToggle','healthHost','healthList']) scope[name]=node();
  vm.createContext(scope); vm.runInContext(render,scope); scope.renderHealth();
  assert.equal(nodes.get('#health-blocked').hidden,false);
  assert.equal(nodes.get('#health-blocked').textContent,'当前正在监听中，请先停止监听（⌥⌘P）后再测试。');
  assert.match(scope.healthSummary.textContent,/有 1 项需要处理/);
  assert.equal(scope.healthAction.disabled,true);
  scope.appState={capturing:true,paused:true};scope.renderHealth();
  assert.equal(nodes.get('#health-blocked').hidden,true, 'pause hides the warning even while audio is stopping');
  assert.equal(scope.healthAction.disabled,true, 'capture must stop before testing');
  scope.appState={capturing:false,paused:true};scope.renderHealth();
  assert.equal(nodes.get('#health-blocked').hidden,true);
  assert.equal(scope.healthAction.disabled,false);
  assert.equal(scope.healthSampleButton.disabled,false);
  assert.match(scope.healthSummary.textContent,/有 1 项需要处理/);
  const status = () => nodes.get('#health-status')['data-state'];
  assert.equal(status(), 'failed');
  scope.health.stale = true; scope.renderHealth();
  assert.equal(status(), 'failed', 'outdated failures stay red');
  scope.health.running = true; scope.renderHealth();
  assert.equal(status(), 'running', 'a new run takes precedence over old failures');
  scope.health.runId = 1; scope.healthManualRequest = { runId: 1, channel: 'you' }; scope.renderHealth();
  assert.equal(scope.healthSummary.textContent, '需人工操作，请展开信息');
  scope.healthDetailsOpen = true; scope.renderHealth();
  assert.match(scope.healthSummary.textContent, /正在检测/);
  scope.healthDetailsOpen = false;
  scope.healthManualRequest = null; scope.renderHealth();
  assert.match(scope.healthSummary.textContent, /正在检测/);
  scope.health = { completedAt: 1, items: [{ status: 'ok' }, { status: 'skipped' }] }; scope.renderHealth();
  assert.equal(status(), 'passed');
  scope.health.stale = true; scope.renderHealth();
  assert.equal(status(), 'stale');
  scope.health.items.push({ status: 'unverified' }); scope.renderHealth();
  assert.equal(status(), 'incomplete', 'unverified checks must not look passed');
  scope.healthDetailsOpen = true; scope.renderHealth();
  assert.equal(scope.healthDetailsToggle['aria-expanded'], 'true');
  assert.equal(scope.healthHost.hidden, false);
  scope.health = { items: [{ id: 'microphone', status: 'ok' }, { id: 'system-audio', status: 'running' }] };
  scope.renderHealth();
  assert.equal(scope.healthMicHelp.hidden, true);
  assert.equal(scope.healthSystemHelp.hidden, false);
  scope.pendingSystemRetry = { runId: 1 }; scope.health.running = true; scope.renderHealth();
  assert.equal(scope.healthSystemHelp.hidden, true);
  assert.equal(scope.healthSystemRetry.hidden, false);
  scope.pendingSystemRetry = null; scope.renderHealth();
  assert.equal(scope.healthSystemHelp.hidden, false);
  assert.equal(scope.healthSystemRetry.hidden, true);
  scope.health.items[1].status = 'ok'; scope.renderHealth();
  assert.equal(scope.healthSystemHelp.hidden, true);
  scope.health = { running: true, items: [{ id: 'microphone', status: 'pending' }, { id: 'system-audio', status: 'pending' }] };
  scope.renderHealth();
  assert.equal(scope.healthMicHelp.hidden, true, 'pending microphone does not show guidance');
  scope.health.items[0].status = 'running'; scope.renderHealth();
  assert.equal(scope.healthMicHelp.hidden, false);
  scope.health.running = false; scope.renderHealth();
  assert.equal(scope.healthMicHelp.hidden, true, 'stopped checks hide microphone guidance');
  assert.equal(scope.healthSystemHelp.hidden, false, 'a new run restores system audio controls');
  scope.health = { items: [] }; scope.renderHealth();
  assert.equal(status(), 'idle');
  assert.equal(scope.healthDetailsToggle.disabled, true);
  assert.equal(nodes.get('#health-chevron').hidden, true);
});

// Exercise the actual event wiring, including a missed event while Settings was inactive.
test('settings refreshes listening state on focus and ignores stale snapshots', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../renderer/settings/health-section.js'), 'utf8');
  const wiring = source.slice(source.indexOf('function updateAppState('), source.indexOf("navigator.mediaDevices?.addEventListener('devicechange'"));
  const events = new Map();
  const windowEvents = new Map();
  const pending = [];
  const rendered = [];
  const scope = {
    appState: { paused: false, capturing: true, revision: 1 },
    blbe: { on: (name, callback) => events.set(name, callback), appState: () => new Promise(resolve => pending.push(resolve)) },
    window: { addEventListener: (name, callback) => windowEvents.set(name, callback) },
    renderHealth: () => rendered.push(scope.appState)
  };
  vm.createContext(scope);
  vm.runInContext(wiring, scope);
  pending.shift()({ paused: false, capturing: true, revision: 1 });
  await Promise.resolve();
  events.get('app:state')({ paused: true, capturing: false, revision: 2 });
  assert.equal(rendered.at(-1).paused, true);
  windowEvents.get('focus')();
  events.get('app:state')({ paused: false, capturing: true, revision: 4 });
  pending.shift()({ paused: true, capturing: false, revision: 3 });
  await Promise.resolve();
  assert.equal(rendered.at(-1).paused, false, 'an older request must not overwrite a live event');
  windowEvents.get('focus')();
  pending.shift()({ paused: true, capturing: false, revision: 5 });
  await Promise.resolve();
  assert.equal(rendered.at(-1).paused, true, 'focus recovers a missed pause event without reopening');
});

test('start, stop and capture requests preserve the user-selected detail expansion', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../renderer/settings/health-section.js'), 'utf8');
  const action = source.slice(source.indexOf("healthAction.addEventListener('click'"), source.indexOf('const healthCaptureStops'));
  const capture = source.slice(source.indexOf("blbe.on('health:capture-request'"), source.indexOf("window.addEventListener('beforeunload'", source.indexOf("blbe.on('health:capture-request'")));
  for (const expanded of [false, true]) {
    let click;
    let onCapture;
    let stops = 0;
    const scope = {
      health: { running: false }, startingHealth: false, healthDetailsOpen: expanded,
      healthSystemConfirm: {}, healthSampleOpenedAt: 0, healthLiveRunId: 0,
      beforeStart: async () => {},
      prepareSystemCapture() {}, updateHealth: next => { scope.health = next; },
      $: () => ({}), renderHealth() {}, captureHealthAudio() {},
      setTimeout: () => 1,
      healthAction: { addEventListener: (_name, callback) => { click = callback; } },
      blbe: {
        platform: 'darwin', on: (_name, callback) => { onCapture = callback; },
        healthStart: async () => ({ running: true, runId: 1 }),
        healthStop: () => { stops++; }
      }
    };
    vm.createContext(scope);
    vm.runInContext(action + capture, scope);
    await click();
    assert.equal(scope.healthDetailsOpen, expanded, 'start preserves expansion');
    for (const channel of ['you', 'them']) {
      onCapture({ runId: 1, channel });
      assert.equal(scope.healthDetailsOpen, expanded, `${channel} capture preserves expansion`);
    }
    await click();
    assert.equal(stops, 1);
    assert.equal(scope.healthDetailsOpen, expanded, 'stop preserves expansion');
  }
});


test('each running task expands once, while progress and stop preserve manual collapse', () => {
  const source = fs.readFileSync(path.join(__dirname, '../renderer/settings/health-section.js'), 'utf8');
  const code = source.slice(source.indexOf('function updateHealth('), source.indexOf("blbe.on('health:capture-request'"));
  const notes = { '#health-mic-note': { textContent: '旧的重试提示' }, '#health-system-note': { textContent: '测试片段正在重复播放…' } };
  const scope = { $: id => notes[id], health: null, healthLiveRunId: 0, healthExpandedRunId: 0, healthDetailsOpen: false,
    micWaitTimer: null, healthManualRequest: null, healthCaptureStops: new Map(), systemWaitTimer: null,
    clearTimeout() {}, renderHealth() {}, blbe: { on() {} } };
  vm.createContext(scope); vm.runInContext(code, scope);
  scope.updateHealth({ runId: 1, running: true });
  assert.equal(scope.healthDetailsOpen, true);
  assert.equal(notes['#health-system-note'].textContent, '播放测试音源，听到声音后勾选确认，系统将回采 6 秒并验证转写。');
  assert.equal(notes['#health-mic-note'].textContent, '请对着麦克风说一句话，系统会自动检测(等待10秒)；');
  notes['#health-system-note'].textContent = '本轮正在播放';
  scope.healthDetailsOpen = false;
  scope.healthManualRequest = { runId: 1, channel: 'you' };
  scope.updateHealth({ runId: 1, running: true });
  assert.equal(scope.healthDetailsOpen, false);
  assert.equal(scope.healthManualRequest.channel, 'you');
  assert.equal(notes['#health-system-note'].textContent, '本轮正在播放');
  scope.updateHealth({ runId: 1, running: false });
  assert.equal(scope.healthDetailsOpen, false);
  assert.equal(scope.healthManualRequest, null);
  scope.updateHealth({ runId: 1, running: true });
  assert.equal(scope.health.running, false, 'a late start response cannot resurrect a stopped run');
  scope.updateHealth({ runId: 2, running: true });
  assert.equal(scope.healthDetailsOpen, true);
  assert.equal(notes['#health-system-note'].textContent, '播放测试音源，听到声音后勾选确认，系统将回采 6 秒并验证转写。');
  assert.equal(notes['#health-mic-note'].textContent, '请对着麦克风说一句话，系统会自动检测(等待10秒)；');
  notes['#health-system-note'].textContent = '本轮正在播放';
  scope.healthDetailsOpen = false;
  scope.updateHealth({ runId: 1, running: true });
  assert.equal(scope.healthDetailsOpen, false, 'old events cannot expand a new task');
});

test('microphone automatically captures once and exposes retry only after a failed attempt', () => {
  const source = fs.readFileSync(path.join(__dirname, '../renderer/settings/health-section.js'), 'utf8');
  const clickCode = source.slice(source.indexOf("healthMicStart.addEventListener"), source.indexOf("healthAction.addEventListener('click'"));
  const requestStart = source.indexOf("blbe.on('health:capture-request'");
  const requestCode = source.slice(requestStart, source.indexOf("window.addEventListener('beforeunload'", requestStart));
  const stopCode = source.slice(source.indexOf('function clearHealthManualRequest('), source.indexOf("blbe.on('health:capture-stop'"));
  let click, request;
  let captures = 0;
  const scope = {
    health: { running: true, runId: 1, items: [{ id: 'microphone' }] }, pendingMicCapture: null, pendingSystemCapture: null,
    pendingSystemRetry: null, healthManualRequest: null, healthCaptureStops: new Map(),
    $: () => ({}), healthMicStart: { addEventListener: (_event, fn) => { click = fn; } },
    blbe: { on: (_event, fn) => { request = fn; } },
    renderHealth() {}, captureHealthAudio: () => { captures++; }
  };
  vm.createContext(scope); vm.runInContext(clickCode + requestCode + stopCode, scope);
  request({ runId: 1, channel: 'you', retry: false });
  assert.equal(captures, 1);
  assert.equal(scope.pendingMicCapture, null);
  request({ runId: 1, channel: 'you', retry: true });
  assert.equal(captures, 1, 'failed attempts must wait for the retry button');
  assert.ok(scope.pendingMicCapture);
  click(); click();
  assert.equal(captures, 2, 'double click does not duplicate capture');
  assert.equal(scope.pendingMicCapture, null);
  request({ runId: 1, channel: 'you', retry: true });
  scope.stopHealthCapture({ runId: 1, channel: 'you' });
  click();
  assert.equal(captures, 2, 'stop invalidates pending retries');
});

test('microphone attempts capture ten seconds and ignore results after cancellation', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../renderer/settings/health-section.js'), 'utf8');
  const code = source.slice(source.indexOf('async function captureHealthAudio('), source.indexOf('function clearHealthManualRequest('));
  let finish, start, tick, time = 0;
  const note = {};
  const sent = [];
  const timers = new Set();
  const scope = { health: { runId: 1, running: true }, healthCaptureStops: new Map(),
    createHealthAudioCapture: () => ({ stop() {}, capture(channel, duration, onStarted) {
      start = onStarted;
      assert.equal(channel, 'you'); assert.equal(duration, 10000);
      return new Promise(resolve => { finish = resolve; });
    } }), navigator: {}, AudioContext: class {}, MediaStream: class {},
    clearHealthManualRequest() {}, blbe: { healthPcm: data => sent.push(data) },
    Date: { now: () => time },
    setInterval(fn) { tick = fn; timers.add(fn); return fn; }, clearInterval(fn) { timers.delete(fn); },
    $: selector => selector === '#health-mic-note' ? note : ({ value: 'unknown' }) };
  vm.createContext(scope); vm.runInContext(code, scope);
  const first = scope.captureHealthAudio({ runId: 1, channel: 'you' });
  assert.equal(timers.size, 0, 'permission waiting must not start the countdown');
  start();
  assert.match(note.textContent, /等待10秒/);
  time = 3400; tick(); assert.match(note.textContent, /等待7秒/);
  time = 11000; tick(); assert.match(note.textContent, /等待0秒/);
  finish({ activeFrames: 4 }); await first;
  assert.equal(timers.size, 0, 'completion clears countdown');
  assert.equal(sent.length, 1);
  const second = scope.captureHealthAudio({ runId: 1, channel: 'you' });
  start();
  scope.healthCaptureStops.get('1:you')();
  assert.equal(timers.size, 0, 'stop immediately clears countdown');
  scope.health.running = false;
  finish({ activeFrames: 4 }); await second;
  assert.equal(sent.length, 1);
});


test('system audio retry restores controls and starts a fresh confirmation window once', () => {
  const source = fs.readFileSync(path.join(__dirname, '../renderer/settings/health-section.js'), 'utf8');
  const code = source.slice(source.indexOf("healthSystemRetry.addEventListener"), source.indexOf("healthMicStart.addEventListener"));
  let click, timeout;
  let waits = 0;
  const scope = { pendingSystemRetry: { runId: 1, channel: 'them' }, pendingSystemCapture: null,
    health: { running: true, runId: 1, items: [{ id: 'system-audio', status: 'failed', detail: 'failure' }] },
    healthSystemConfirm: { checked: true }, healthSampleOpenedAt: 100, systemWaitTimer: null,
    healthSystemRetry: { addEventListener: (_event, fn) => { click = fn; } },
    setTimeout: fn => { waits++; timeout = fn; }, clearTimeout() {}, renderHealth() {} };
  vm.createContext(scope); vm.runInContext(code, scope);
  click(); click();
  assert.equal(waits, 1);
  assert.equal(scope.pendingSystemRetry, null);
  assert.equal(scope.pendingSystemCapture.runId, 1);
  assert.equal(scope.healthSystemConfirm.checked, false);
  assert.equal(scope.healthSampleOpenedAt, 0);
  assert.equal(scope.health.items[0].status, 'running');
});
