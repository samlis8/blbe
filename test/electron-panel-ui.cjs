// Real renderer / preload checks in an isolated Electron profile, without capture or provider calls.
// Run with: npm run test:panel-ui (requires a graphical desktop).
const electron = require('electron');
if (typeof electron === 'string') {
  const { spawn } = require('node:child_process');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [__filename], { env, stdio: 'inherit' });
  child.on('error', error => { console.error(error); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
  return;
}

const { app, BrowserWindow, ipcMain } = electron;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = process.env.BLBE_PANEL_FIXTURE_ROOT || path.resolve(__dirname, '..');
const { createIpcBoundary, panelSettings } = require(path.join(root, 'src/ipc-policy'));
const { buildOutputRequests } = require(path.join(root, 'src/interview-outputs'));
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'blbe-panel-ui-')));
const settings = { autoAnswer: false, translationEnabled: true, answerEnabled: true, englishAnswerEnabled: true,
  fontSize: 'medium', windowWidth: 740, windowHeight: 720 };
let state = { ready: true, capturing: true, paused: false, protected: true, startedAt: Date.now() - 504000, revision: 1 };
let win;
let sessionId = 1;
let nextAnswerId = 1, activeAnswerId = null, answerRunning = false;
const asks = [], actions = [], errors = [], checks = [], dragEvents = [];
const revisions = [], historyActions = [];
const savedId = '11111111-1111-4111-8111-111111111111';
const savedRecord = { version: 1, id: savedId, title: '已保存的面试 <img src=x>', savedAt: Date.now(),
  transcript: [{ channel: 'them', text: 'Saved interview question', ts: Date.now() }],
  items: [{ id: 800, question: 'Saved interview question', source: 'audio', status: 'done',
    outputs: { answer: { raw: '已保存的参考回答。', status: 'done' } } }] };
const records = new Map([[savedId, savedRecord]]);
const ipc = createIpcBoundary(ipcMain, () => ({ panel: win }), root);
const send = (channel, payload = {}) => {
  if (channel === 'llm:start') {
    activeAnswerId = payload.id ?? nextAnswerId++;
    nextAnswerId = Math.max(nextAnswerId, activeAnswerId + 1);
    answerRunning = true;
  }
  if (['llm:done', 'llm:error', 'llm:stopped'].includes(channel)) answerRunning = false;
  win.webContents.send(channel, { ...(channel.startsWith('llm:') ? { id: activeAnswerId } : {}), ...payload, sessionId });
};
function appState(patch) { state = { ...state, ...patch, revision: state.revision + 1 }; send('app:state', state); }
ipc.handle('settings:get', () => panelSettings(settings));
ipc.handle('app:state', () => ({ ...state, sessionId }));
ipc.on('ask', (_event, payload) => asks.push(payload));
ipc.on('panel:toggle-pause', () => { actions.push('pause'); appState({ paused: !state.paused, capturing: state.paused, startedAt: state.paused ? Date.now() : null }); });
ipc.on('settings:open', () => actions.push('settings'));
ipc.on('panel:hide', () => actions.push('hide'));
ipc.on('window:drag', (_event, phase) => dragEvents.push(phase));
ipc.on('answer:stop', (_event, payload) => { assert.equal(payload.sessionId, sessionId); actions.push('stop'); send('llm:stopped', { reason: 'user' }); });
ipc.on('answer:revise', (_event, payload) => { assert.equal(payload.sessionId, sessionId); revisions.push(payload); });
ipc.handle('session:list', (_event, { query = '' } = {}) => [...records.values()]
  .filter(record => JSON.stringify(record).includes(query)).map(({ id, title, savedAt }) => ({ id, title, savedAt, preview: 'Saved interview question' })));
let delayedRecord;
ipc.handle('session:get', async (_event, { id }) => {
  historyActions.push(['get', id]);
  if (id === savedId && delayedRecord) await delayedRecord;
  return records.get(id);
});
ipc.handle('session:save', (_event, { title, sessionId: expected }) => {
  assert.equal(expected, sessionId); assert.equal(typeof title, 'string');
  const record = { ...savedRecord, id: '22222222-2222-4222-8222-222222222222', title };
  records.set(record.id, record); historyActions.push(['save', title]); return record;
});
ipc.handle('session:restore', (_event, { id, sessionId: expected }) => {
  assert.equal(expected, sessionId); sessionId++; send('session:reset');
  appState({ paused: true, capturing: false, startedAt: null, error: null });
  send('session:restored', { recordId: id, title: records.get(id).title, ...records.get(id) });
  historyActions.push(['restore', id]); return { sessionId };
});
ipc.handle('session:export', (_event, { id }) => { historyActions.push(['export', id]); return { canceled: false, filePath: '/tmp/blbe-history-fixture.md' }; });
ipc.handle('session:delete', (_event, { id }) => { historyActions.push(['delete', id]); records.delete(id); return true; });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const js = code => win.webContents.executeJavaScript(code);
async function until(code) {
  for (let i = 0; i < 100; i++) { if (await js(code)) return; await delay(20); }
  throw new Error('Renderer condition timed out: ' + code);
}
async function hover(inside) {
  await js(`document.dispatchEvent(new MouseEvent('mousemove', { clientX: ${inside ? 65 : 2}, clientY: ${inside ? 60 : 2}, bubbles: true }))`);
  await delay(210);
}
async function clickAt(selector) {
  const point = await js(`(()=>{const rect=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:Math.round(rect.left+rect.width/2),y:Math.round(rect.top+rect.height/2)}})()`);
  win.webContents.sendInputEvent({ type: 'mouseMove', ...point });
  win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
  win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
  await delay(40);
}
async function revealClick(selector) {
  await js(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);
  await clickAt(selector);
}
async function screenshot(name) {
  if (!process.env.BLBE_PANEL_SCREENSHOTS) return;
  fs.mkdirSync(process.env.BLBE_PANEL_SCREENSHOTS, { recursive: true });
  await delay(80);
  fs.writeFileSync(path.join(process.env.BLBE_PANEL_SCREENSHOTS, name + '.png'), (await win.webContents.capturePage()).toPNG());
}
async function question(outputs, text = 'Tell me about a challenging project you worked on.', source) {
  const count = await js(`document.querySelectorAll('.item').length`);
  const now = Date.now();
  send('llm:start', { question: text, outputs, source, enqueuedAt: now - 20, startedAt: now,
    ...(source === 'typed' ? {} : { speechEndAt: now - 200, silenceMs: 600, transcriptAt: now - 100 }) });
  await until(`document.querySelectorAll('.item').length === ${count + 1} &&
    document.querySelector('.item:last-child [data-output="${outputs[0]}"]') !== null`);
}
async function complete(outputs) {
  for (const output of outputs) send('llm:output-done', { output });
  send('llm:done', { ok: true });
  await until(`document.querySelector('.item:last-child').dataset.status !== 'streaming'`);
}
const chinese = '- **支付服务重构**\n- **分阶段交付**\n\n一个有挑战的项目是重构支付服务。我和团队先识别高风险改动，再拆成小步骤上线，每次发布前验证关键流程。这段经历让我学会在交付速度和系统可靠性之间做好平衡。';
const english = '- **Payment service**\n- **Small, safe releases**\n\nOne challenging project was **rebuilding our payment service**. I worked with the team to identify risky changes and split the rollout into smaller steps. We tested the critical flows before each release. That experience taught me to **balance delivery speed with reliability**.';

app.whenReady().then(async () => {
  try {
    win = new BrowserWindow({ show: false, width: 740, height: 720, transparent: true, frame: false,
      webPreferences: { preload: path.join(root, 'preload.js'), additionalArguments: ['--blbe-window=panel'],
        contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false } });
    win.webContents.on('console-message', (_event, level, message) => { if (level === 3) errors.push(message); });
    await win.loadFile(path.join(root, 'renderer/panel/index.html'));
    await until(`!document.querySelector('#typed-question-input').disabled`);
    send('app:state', state);
    send('transcript', { channel: 'them', text: 'Interview fixture.' });
    await hover(true);
    const emptyInputTop = await js(`document.querySelector('#typed-question-input').getBoundingClientRect().top`);

    await question(['translation', 'answer', 'englishAnswer']);
    await js(`window.batchCount = 0; window.originalTimer = window.setTimeout;
      window.setTimeout = (fn, ms, ...args) => {
        if (ms === 33) window.batchCount++;
        return window.originalTimer(fn, ms, ...args);
      }; void 0;`);
    send('llm:token', { output: 'translation', text: '讲讲你参与过的一个有挑战的项目。' });
    send('llm:token', { output: 'answer', text: '- **支付服务重构**\n- **分阶段交付**\n\n' });
    await until(`document.querySelector('.item [data-output="answer"] ul') !== null`);
    assert.match(await js(`getComputedStyle(document.querySelector('.item [data-output="answer"] ul'), '::before').content`), /回答提纲/);
    assert.equal(await js('window.batchCount'), 0, 'first chunk of each output bypasses the batch timer');
    await js(`window.firstList = document.querySelector('.item [data-output="answer"] ul')`);
    for (const text of chinese.split('\n\n')[1]) send('llm:token', { output: 'answer', text });
    await until(`document.querySelector('.item [data-output="answer"]').textContent.includes('可靠性')`);
    assert.equal(await js(`document.querySelector('.item [data-output="answer"] ul') === window.firstList`), true);
    assert.ok(await js('window.batchCount > 0'), 'later chunks use the batch timer');
    await js('window.setTimeout = window.originalTimer; void 0');
    checks.push('streaming preserves completed Markdown nodes across token bursts');
    send('llm:token', { output: 'englishAnswer', text: english });
    await complete(['translation', 'answer', 'englishAnswer']);
    assert.equal(await js(`document.querySelector('.item .question [data-output="translation"]') !== null`), true,
      'translation belongs with its source question');
    await clickAt('#control-history');
    await revealClick('#latency summary');
    await until(`!document.querySelector('#latency-table').hidden`);
    assert.equal(await js(`document.querySelector('#latency-table tbody td').textContent`), '停顿到首字');
    assert.ok(await js(`Number(document.querySelector('#latency-table tbody td:nth-child(2)').textContent) >= 800`));
    await js(`document.querySelector('#latency-output').value='translation';document.querySelector('#latency-output').dispatchEvent(new Event('change'))`);
    assert.equal(await js(`document.querySelector('#latency-table tbody').rows.length`), 7);
    await revealClick('#latency-clear');
    await until(`document.querySelector('#latency-table').hidden`);
    await revealClick('#latency summary');
    await revealClick('[data-drawer-action="close"]');
    checks.push('outline visible during streaming and per-output session diagnostics switch and clear');
    const columns = await js(`(()=>{const a=document.querySelector('[data-output="answer"]').getBoundingClientRect();const b=document.querySelector('[data-output="englishAnswer"]').getBoundingClientRect();return {a:{top:a.top,left:a.left,right:a.right,width:a.width},b:{top:b.top,left:b.left,width:b.width}}})()`);
    assert.ok(Math.abs(columns.a.top - columns.b.top) < 2);
    assert.ok(columns.b.left > columns.a.right);
    assert.ok(Math.abs(columns.a.width - columns.b.width) < 2);
    assert.equal(await js(`getComputedStyle(document.querySelector('#card')).backgroundColor`), 'rgba(20, 22, 28, 0.92)');
    assert.equal(await js(`getComputedStyle(document.querySelector('#card')).opacity`), '1');
    assert.ok(Math.abs(await js(`document.querySelector('#typed-question-input').getBoundingClientRect().top`) - emptyInputTop) < 2,
      'fixed-size empty and answered states keep the input anchored');
    checks.push('question + translation, equal bilingual columns, background alpha and fixed input anchor');
    await screenshot('bilingual');

    await js(`document.querySelector('#control-pause').click()`);
    await until(`document.querySelector('#status-label').textContent === '已暂停'`);
    const pausedTime = await js(`document.querySelector('#status-time').textContent`);
    assert.match(pausedTime, /^\d{2}:\d{2}$/);
    await delay(1100);
    assert.equal(await js(`document.querySelector('#status-time').textContent`), pausedTime, 'paused timer stays frozen');
    assert.equal(await js(`document.querySelector('#status-time').parentElement === document.querySelector('#status-label').parentElement`), true);
    assert.match(await js(`getComputedStyle(document.querySelector('#status-time'),'::before').content`), /·/);
    await js(`document.querySelector('#control-settings').click();document.querySelector('#control-hide').click()`);
    assert.deepEqual(actions, ['pause', 'settings', 'hide']);
    await js(`document.querySelector('#control-pause').click()`);
    await until(`document.querySelector('#status-label').textContent === '收听中'`);
    assert.equal(await js(`document.querySelector('#status-time').textContent`), '00:00');
    send('vad:state', { channel: 'them', speaking: true });
    await until(`!document.querySelector('#status-wave').hidden`);
    assert.equal(await js(`document.querySelector('#status-label').nextElementSibling.id`), 'status-time',
      'speech animation must not separate status from its timer');
    await js(`document.querySelector('#control-pause').click()`);
    await until(`document.querySelector('#status-label').textContent === '已暂停'`);
    checks.push('pause/resume header timer grouping and preserved settings/hide actions');

    for (const output of ['answer', 'englishAnswer']) {
      await question([output]);
      send('llm:token', { output, text: output === 'answer' ? chinese : english });
      await complete([output]);
      const single = await js(`(()=>{const item=document.querySelector('.item:last-child');const output=item.querySelector('[data-output]');return {names:Array.from(item.querySelectorAll('[data-output]')).map(e=>e.dataset.output),width:output.getBoundingClientRect().width,parent:output.parentElement.getBoundingClientRect().width}})()`);
      assert.deepEqual(single.names, [output]); assert.ok(Math.abs(single.width - single.parent) < 2);
    }
    await question(['translation'], 'Our team works remotely.');
    send('llm:token', { output: 'translation', text: '我们团队远程办公。' });
    await complete(['translation']);
    assert.equal(await js(`document.querySelectorAll('.item:last-child .outputs [data-output]').length`), 0);
    await question(['answer'], null); send('llm:token', { output: 'answer', text: chinese }); await complete(['answer']);
    assert.equal(await js(`document.querySelector('.item:last-child .question').hidden`), true);
    checks.push('Chinese-only, English-only, translation-only and no-question manual answer layouts');

    await question(['translation', 'answer', 'englishAnswer']);
    send('llm:token', { output: 'answer', text: chinese });
    send('llm:token', { output: 'englishAnswer', text: 'Partial English answer.' });
    send('llm:output-error', { output: 'translation', message: 'Translation fixture timeout' });
    send('llm:output-error', { output: 'englishAnswer', message: 'English fixture timeout' });
    await complete(['answer']);
    assert.equal(await js(`document.querySelector('.item:last-child [data-output="englishAnswer"]').dataset.status`), 'error');
    assert.equal(await js(`document.querySelector('.item:last-child .question [data-output="translation"]').dataset.status`), 'error');
    assert.match(await js(`document.querySelector('.item:last-child [data-output="answer"] .body').textContent`), /支付/);
    checks.push('partial translation/English failures preserve successful Chinese output');

    for (const [width, height, fontSize] of [[408, 640, 'medium'], [320, 640, 'large'], [740, 256, 'large']]) {
      win.setContentSize(width, height);
      settings.fontSize = fontSize; send('settings:changed', panelSettings(settings));
      await delay(120);
      const bounds = await js(`(()=>{const card=document.querySelector('#card');const item=document.querySelector('.item:last-child');const a=item.querySelector('[data-output="answer"]').getBoundingClientRect();const b=item.querySelector('[data-output="englishAnswer"]').getBoundingClientRect();return {overflow:card.scrollWidth>card.clientWidth+1,ab:a.bottom,bt:b.top,clipped:card.getBoundingClientRect().bottom>innerHeight,at:a.top}})()`);
      assert.equal(bounds.overflow, false); assert.equal(bounds.clipped, false);
      if (width <= 620) assert.ok(bounds.bt >= bounds.ab, 'narrow windows stack the answers');
    }
    checks.push('narrow screens, large text and minimum window height stay inside the card');
    win.setContentSize(740, 720); settings.fontSize = 'medium'; send('settings:changed', panelSettings(settings));
    await hover(true);

    await js(`(()=>{const input=document.querySelector('#typed-question-input');input.focus();input.value='Typed <question>';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('compositionstart',{bubbles:true}));input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));})()`);
    assert.equal(asks.length, 0, 'IME confirmation must not submit');
    await js(`document.querySelector('#typed-question-submit').click()`); assert.equal(asks.length, 0);
    await js(`document.querySelector('#typed-question-input').dispatchEvent(new Event('compositionend',{bubbles:true}));document.querySelector('#typed-question-submit').click()`);
    await delay(30); assert.equal(asks.length, 1); assert.equal(asks[0].text, 'Typed <question>'); assert.equal(asks[0].source, 'typed');
    await js(`(()=>{const input=document.querySelector('#typed-question-input');input.value='Enter question';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()`);
    await delay(30); assert.equal(asks.length, 2);
    await js(`document.querySelector('#typed-question-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await hover(false);
    assert.equal(await js(`document.querySelector('#card').classList.contains('typed-question-active')`), false);
    checks.push('send button and Enter share submission, IME and Escape behavior');
    const typedOutputs = buildOutputRequests({ ...asks[0], settings }).map(request => request.output);
    await question(typedOutputs, asks[0].text, asks[0].source);
    for (const output of typedOutputs) send('llm:token', { output, text: output === 'answer' ? chinese : english });
    await complete(typedOutputs);
    assert.deepEqual(await js(`Array.from(document.querySelectorAll('.item:last-child [data-output]')).map(el=>el.dataset.output)`), ['answer', 'englishAnswer']);
    assert.equal(await js(`document.querySelector('.item:last-child .question-translation') === null`), true);
    checks.push('typed questions show enabled reference answers without a translation row');

    for (let i = 0; i < 5; i++) {
      await question(['answer', 'englishAnswer'], `History ${i}`);
      send('llm:token', { output: 'answer', text: chinese.repeat(2) });
      send('llm:token', { output: 'englishAnswer', text: english.repeat(2) });
      if (i < 4) await complete(['answer', 'englishAnswer']);
    }
    await js(`const list=document.querySelector('#answers');list.scrollTop=0;list.dispatchEvent(new Event('scroll'))`);
    send('llm:token', { output: 'englishAnswer', text: '\n\nMore streaming content.' });
    await delay(40);
    assert.ok(await js(`document.querySelector('#answers').scrollTop < 2`), 'streaming cannot steal history scroll position');
    assert.equal(await js(`(()=>{const items=Array.from(document.querySelectorAll('.item')).map(e=>e.getBoundingClientRect());return items.some((rect,i)=>i>0 && rect.top<items[i-1].bottom-1)})()`), false);
    await complete(['answer', 'englishAnswer']);
    checks.push('long bilingual history does not overlap or steal manual scroll position');
    for (const [width, height] of [[740, 720], [408, 480]]) {
      win.setContentSize(width, height);
      for (const inputVisible of [false, true]) {
        await hover(inputVisible);
        const notice = await js(`(()=>{const n=document.querySelector('#notice');const rect=n.getBoundingClientRect();return {height:rect.height,clientHeight:n.clientHeight,scrollHeight:n.scrollHeight,bottom:rect.bottom,descriptionBottom:n.querySelector('.notice-hint').getBoundingClientRect().bottom}})()`);
        await screenshot(`notice-history-${width}-${inputVisible ? 'input' : 'no-input'}`);
        assert.ok(notice.scrollHeight <= notice.clientHeight + 1 && notice.descriptionBottom <= notice.bottom,
          'answer history must not squeeze or clip the status notice: ' + JSON.stringify({ width, height, inputVisible, notice }));
      }
    }
    win.setContentSize(740, 720);
    checks.push('long answers preserve the full notice with and without the input on wide and narrow panels');

    sessionId = 2; send('session:reset');
    win.webContents.send('llm:token', { output: 'englishAnswer', text: 'late token', sessionId: 1 });
    await until(`document.querySelectorAll('.item').length === 0`);
    assert.equal(await js(`document.querySelector('#status-time').textContent`), '', 'new interview clears frozen timer');
    await hover(true);
    assert.ok(Math.abs(await js(`document.querySelector('#typed-question-input').getBoundingClientRect().top`) - emptyInputTop) < 2);
    checks.push('session reset discards old output and timer, preserving empty input anchor');
    settings.windowWidth = null; settings.windowHeight = null;
    send('settings:changed', panelSettings(settings));
    await until(`!document.querySelector('#card').classList.contains('fixed-size')`);
    await question(['answer', 'englishAnswer']);
    send('llm:token', { output: 'answer', text: chinese.repeat(3) });
    send('llm:token', { output: 'englishAnswer', text: english.repeat(3) });
    await complete(['answer', 'englishAnswer']);
    const adaptive = await js(`(()=>{const card=document.querySelector('#card').getBoundingClientRect();const list=document.querySelector('#answers');const input=document.querySelector('#typed-question-input').getBoundingClientRect();return {bottom:card.bottom,viewport:innerHeight,inputBottom:input.bottom,scrollable:list.scrollHeight>list.clientHeight}})()`);
    assert.ok(adaptive.bottom <= adaptive.viewport);
    assert.ok(adaptive.inputBottom <= adaptive.bottom);
    assert.equal(adaptive.scrollable, true);
    assert.equal(await js(`(()=>{const n=document.querySelector('#notice');return n.scrollHeight<=n.clientHeight+1})()`), true,
      'adaptive panels must also preserve the full ordinary notice above long answers');
    checks.push('unsaved adaptive window height keeps long content scrollable and input inside the card');

    settings.windowWidth = 740; settings.windowHeight = 720;
    send('settings:changed', panelSettings(settings));
    sessionId++; send('session:reset');
    appState({ ready: true, capturing: true, paused: false, startedAt: Date.now(), error: null });
    await until(`document.querySelectorAll('.item').length === 0 && document.querySelector('#notice .notice-icon') !== null`);
    assert.ok(await js(`document.querySelector('#notice .notice-title').textContent.length > 0`));
    assert.ok(await js(`document.querySelector('#notice .notice-hint').textContent.length > 0`));
    assert.equal(await js(`document.querySelector('#notice').getAttribute('aria-live')`), 'polite');
    assert.notEqual(await js(`getComputedStyle(document.querySelector('#notice')).backgroundColor`), 'rgba(0, 0, 0, 0)');
    appState({ error: 'Initial transcription error fixture.' });
    await until(`document.querySelector('#notice details') !== null`);
    assert.equal(await js(`document.querySelector('#notice .notice-hint').textContent.includes('已保留')`), false);
    await clickAt('#notice summary');
    assert.equal(await js(`document.querySelector('#notice details').open`), true);
    await question(['answer', 'englishAnswer']);
    send('llm:token', { output: 'answer', text: chinese });
    send('llm:token', { output: 'englishAnswer', text: english });
    await complete(['answer', 'englishAnswer']);
    assert.equal(await js(`document.querySelector('#notice details').open`), true,
      'the first answer must preserve expanded details for the same error');
    assert.equal(await js(`document.querySelector('#notice .notice-hint').textContent.includes('已保留')`), true);
    appState({ error: 'A different transcription error fixture.' });
    await until(`document.querySelector('#notice details').textContent.includes('A different')`);
    assert.equal(await js(`document.querySelector('#notice details').open`), false, 'new errors start collapsed');
    appState({ error: null });
    await until(`document.querySelector('#notice').hidden`);
    checks.push('the first answer preserves expanded error details and a different error starts collapsed');
    appState({ paused: true, capturing: false, startedAt: null });
    await until(`document.querySelector('#notice [data-action="toggle-pause"]') !== null`);
    assert.equal(await js(`document.querySelector('#notice .notice-action svg') !== null`), true);
    await screenshot('notice-paused');
    const pauseActions = actions.filter(action => action === 'pause').length;
    await clickAt('#notice [data-action="toggle-pause"]');
    await until(`document.querySelector('#status-label').textContent === '收听中'`);
    assert.equal(actions.filter(action => action === 'pause').length, pauseActions + 1);
    assert.equal(await js(`document.querySelector('#notice').hidden`), true, 'ordinary hints disappear when answers are present');
    checks.push('inset notice structure, polite announcements and real resume action');

    const errorText = 'OpenRouter timeout <img src=x onerror="window.noticeInjected=true"> ' + 'detail'.repeat(80);
    appState({ error: errorText });
    await until(`document.querySelector('#notice details') !== null`);
    assert.equal(await js(`document.querySelector('#notice details').open`), false);
    assert.equal(await js(`document.querySelector('#notice details').textContent.includes(${JSON.stringify(errorText)})`), true);
    assert.equal(await js(`document.querySelector('#notice img') === null && window.noticeInjected !== true`), true);
    assert.equal(await js(`document.querySelector('#notice .notice-action').textContent`), '检查连接');
    await screenshot('notice-error-collapsed');
    const beforeDrag = dragEvents.length;
    await clickAt('#notice summary');
    assert.equal(await js(`document.querySelector('#notice details').open`), true);
    assert.equal(dragEvents.length, beforeDrag, 'opening details must not drag the frameless window');
    await js(`window.noticeDetails = document.querySelector('#notice details')`);
    await question(['answer']);
    send('llm:token', { output: 'answer', text: 'An incoming answer must preserve expanded details.' });
    await complete(['answer']);
    await delay(1100);
    assert.equal(await js(`document.querySelector('#notice details') === window.noticeDetails && window.noticeDetails.open`), true);
    await screenshot('notice-error');
    const settingsActions = actions.filter(action => action === 'settings').length;
    await clickAt('#notice [data-action="open-settings"]');
    assert.equal(actions.filter(action => action === 'settings').length, settingsActions + 1);
    checks.push('safe full error details, pointer interaction and expansion preserved across ticks/tokens');

    for (const [width, height, fixedSize = true] of [[740, 720], [408, 480], [408, 360], [740, 301], [408, 256], [408, 256, false]]) {
      win.setContentSize(width, height);
      settings.windowWidth = fixedSize ? width : null; settings.windowHeight = fixedSize ? height : null;
      settings.fontSize = 'large'; send('settings:changed', panelSettings(settings));
      await hover(true);
      const bounds = await js(`(()=>{const card=document.querySelector('#card');const notice=document.querySelector('#notice');notice.scrollTop=0;const rect=card.getBoundingClientRect();const nr=notice.getBoundingClientRect();const input=document.querySelector('#typed-question-input').getBoundingClientRect();const answers=document.querySelector('#answers').getBoundingClientRect();return {overflow:card.scrollWidth>card.clientWidth+1,noticeOverflow:notice.scrollWidth>notice.clientWidth+1,inputBottom:input.bottom,inputTop:input.top,cardBottom:rect.bottom,noticeBottom:nr.bottom,titleBottom:notice.querySelector('.notice-title').getBoundingClientRect().bottom,answersBottom:answers.bottom}})()`);
      assert.equal(bounds.overflow, false, JSON.stringify({ width, height, bounds }));
      assert.equal(bounds.noticeOverflow, false, JSON.stringify({ width, height, bounds }));
      assert.ok(bounds.inputBottom <= bounds.cardBottom, 'expanded errors must keep the input inside the card ' + JSON.stringify({width,height,bounds}));
      assert.ok(bounds.inputTop >= bounds.noticeBottom - 1, 'notice cannot overlap the input');
      assert.ok(bounds.answersBottom <= bounds.inputTop + 1, 'answer region cannot overlap the input');
      assert.ok(bounds.titleBottom <= bounds.noticeBottom, 'short windows must show the complete notice title');
      if (height === 480) await screenshot('notice-narrow');
    }
    await screenshot('notice-small');
    await js(`document.querySelector('#notice .notice-action').scrollIntoView({block:'nearest'})`);
    const actionBounds = await js(`(()=>{const notice=document.querySelector('#notice');const n=notice.getBoundingClientRect();const a=notice.querySelector('.notice-action').getBoundingClientRect();return {top:n.top,bottom:n.bottom,actionTop:a.top,actionBottom:a.bottom,scrollTop:notice.scrollTop,scrollHeight:notice.scrollHeight}})()`);
    assert.ok(actionBounds.actionTop >= actionBounds.top - 1 && actionBounds.actionBottom <= actionBounds.bottom + 1,
      'minimum-height panels must allow the notice action to scroll fully into view: ' + JSON.stringify(actionBounds));
    const narrowSettingsActions = actions.filter(action => action === 'settings').length;
    await clickAt('#notice .notice-action');
    assert.equal(actions.filter(action => action === 'settings').length, narrowSettingsActions + 1);
    checks.push('expanded long errors fit narrow and minimum-height panels without covering input');
    win.setContentSize(740, 720); settings.fontSize = 'medium';
    settings.windowWidth = 740; settings.windowHeight = 720; send('settings:changed', panelSettings(settings));

    appState({ ready: false, capturing: false, error: null, setupMessage: 'Missing key <script>example</script>' });
    await until(`document.querySelector('#notice').textContent.includes('Missing key')`);
    assert.equal(await js(`document.querySelector('#notice script') === null`), true);
    assert.equal(await js(`document.querySelector('#typed-question-input').disabled`), true);
    assert.equal(await js(`document.querySelector('#notice [data-action="open-settings"]') !== null`), true);
    appState({ ready: true, capturing: true, startedAt: Date.now() - 21000, error: null });
    await until(`document.querySelector('#notice').textContent.includes('还没听到对方')`);
    assert.equal(await js(`document.querySelector('#notice [data-action="open-settings"]') !== null`), true);
    checks.push('setup guidance and silent-audio hint preserve setup and listening conditions');

    send('panel:notice', { message: '转写暂时失败，已跳过未发送的音频片段，稍后会自动恢复。' });
    await until(`document.querySelector('#notice').textContent.includes('稍后会自动恢复')`);
    assert.equal(await js(`document.querySelector('#notice').dataset.tone`), 'warning');
    await delay(6300);
    await until(`document.querySelector('#notice').textContent.includes('还没听到对方')`);
    send('panel:notice', { message: 'Unknown <img src=x> message' });
    await until(`document.querySelector('#notice').textContent.includes('Unknown <img src=x> message')`);
    assert.equal(await js(`document.querySelector('#notice img') === null`), true);
    sessionId++; send('session:reset');
    await until(`!document.querySelector('#notice').textContent.includes('Unknown')`);
    checks.push('temporary notices preserve six-second expiry, safe fallback and session reset');

    appState({ ready: true, capturing: true, paused: false, startedAt: Date.now(), error: null });
    await hover(true);
    const originalQuestion = 'Tell me about your project.';
    send('llm:start', { question: originalQuestion, outputs: ['answer', 'englishAnswer'], waitingOutputs: ['englishAnswer'] });
    await until(`document.querySelector('.item:last-child [data-output="englishAnswer"]').dataset.status === 'waiting'`);
    send('llm:token', { output: 'answer', text: '这是已生成的部分内容。' });
    await until(`!document.querySelector('#control-stop').hidden`);
    const stoppedId = activeAnswerId;
    await clickAt('#control-stop');
    await until(`document.querySelector('.item:last-child').dataset.status === 'stopped'`);
    const stoppedText = await js(`document.querySelector('.item:last-child').textContent`);
    send('llm:token', { id: stoppedId, output: 'answer', text: 'LATE_TOKEN' });
    send('llm:output-start', { id: stoppedId, output: 'englishAnswer' });
    send('llm:done', { id: stoppedId, ok: true });
    send('llm:error', { id: stoppedId, message: 'LATE_ERROR' });
    await delay(30);
    assert.equal(await js(`document.querySelector('.item:last-child').textContent`), stoppedText);
    assert.equal(await js(`document.querySelectorAll('.item').length`), 1);
    assert.match(stoppedText, /这是已生成的部分内容/);
    checks.push('stop preserves partial text, clears waiting output and ignores late events for that answer');

    send('llm:start', { question: originalQuestion, outputs: ['answer', 'englishAnswer'], waitingOutputs: ['englishAnswer'] });
    await until(`document.querySelectorAll('.item').length === 2`);
    await revealClick('.item:last-child [data-answer-action="edit-question"]');
    await js(`window.questionDraft=document.querySelector('.item:last-child .question-editor input');window.questionDraft.value='Corrected question';window.questionDraft.focus()`);
    send('transcript', { channel: 'them', text: 'Another question arrived while editing.' });
    send('llm:token', { output: 'answer', text: chinese });
    await delay(1100);
    assert.equal(await js(`document.querySelector('.item:last-child .question-editor input') === window.questionDraft && window.questionDraft.value === 'Corrected question' && document.activeElement === window.questionDraft`), true);
    const asksBeforeEdit = asks.length;
    await revealClick('.item:last-child .question-editor button[type="submit"]');
    assert.equal(asks.length, asksBeforeEdit + 1);
    assert.equal(asks.at(-1).text, 'Corrected question');
    assert.equal(asks.at(-1).priority, true);
    assert.equal(await js(`document.querySelector('.item:last-child .question-text').textContent`), originalQuestion,
      'editing creates a new request rather than changing the question of an existing answer');
    send('llm:stopped', { reason: 'superseded' });
    send('llm:start', { question: 'Corrected question', source: 'typed', outputs: ['answer', 'englishAnswer'], waitingOutputs: ['englishAnswer'] });
    send('llm:token', { output: 'answer', text: chinese });
    send('llm:output-done', { output: 'answer' });
    await until(`document.querySelector('.item:last-child [data-output="englishAnswer"]').dataset.status === 'waiting'`);
    await screenshot('controls-bilingual-waiting');
    send('llm:output-start', { output: 'englishAnswer' });
    send('llm:token', { output: 'englishAnswer', text: english });
    await complete(['englishAnswer']);
    checks.push('question correction survives speech, tokens and timer ticks; priority replacement preserves the old question');

    const revisedId = activeAnswerId;
    const actionBase = '.item:last-child [data-output="answer"]';
    await revealClick(actionBase + ' [data-answer-action="shorter"]');
    await revealClick(actionBase + ' [data-answer-action="example"]');
    await revealClick(actionBase + ' [data-answer-action="explain"]');
    await js(`window.termDraft=document.querySelector('.item:last-child [data-output="answer"] .explain-editor input');window.termDraft.value='idempotency';window.termDraft.focus()`);
    await delay(1100);
    assert.equal(await js(`window.termDraft === document.querySelector('.item:last-child [data-output="answer"] .explain-editor input') && window.termDraft.value === 'idempotency'`), true);
    await revealClick(actionBase + ' .explain-editor button[type="submit"]');
    assert.deepEqual(revisions.map(({ id, kind, term }) => ({ id, kind, ...(term ? { term } : {}) })), [
      { id: revisedId, kind: 'shorter' }, { id: revisedId, kind: 'example' }, { id: revisedId, kind: 'explain', term: 'idempotency' }
    ]);
    checks.push('shorter, alternative example and stable term explanation controls send the correct answer ID');

    await clickAt('#control-history');
    await until(`!document.querySelector('#panel-drawer').hidden && document.querySelectorAll('.history-entry').length === 1`);
    assert.equal(await js(`document.querySelector('#history-list img') === null`), true);
    await revealClick('#recent-speech-details summary');
    assert.match(await js(`document.querySelector('#recent-speech').textContent`), /Another question/);
    const asksBeforeLatest = asks.length;
    await revealClick('[data-drawer-action="answer-latest"]');
    assert.equal(asks.length, asksBeforeLatest + 1);
    assert.equal(asks.at(-1).priority, true);
    assert.match(asks.at(-1).text, /Another question/);
    await js(`window.speechDraft=document.querySelector('#recent-speech-input');window.speechDraft.value='Corrected latest speech';window.speechDraft.dispatchEvent(new Event('input',{bubbles:true}));window.speechDraft.focus()`);
    send('transcript', { channel: 'them', text: 'A different fragment while correcting speech.' });
    await delay(1100);
    assert.equal(await js(`document.querySelector('#recent-speech-input') === window.speechDraft && window.speechDraft.value === 'Corrected latest speech'`), true);
    await revealClick('#recent-speech-form button');
    assert.equal(asks.at(-1).text, 'Corrected latest speech');
    assert.equal(asks.at(-1).priority, true); assert.equal(asks.at(-1).source, 'typed');
    await js(`window.savedTitleDraft=document.querySelector('#history-title');window.savedTitleDraft.value='我的面试记录';window.savedTitleDraft.focus()`);
    send('transcript', { channel: 'them', text: 'New speech while naming the session.' });
    await delay(1100);
    assert.equal(await js(`document.querySelector('#history-title') === window.savedTitleDraft && window.savedTitleDraft.value === '我的面试记录'`), true);
    await revealClick('#history-save-form button');
    await until(`document.querySelectorAll('.history-entry').length === 2`);
    assert.deepEqual(historyActions.find(([action]) => action === 'save'), ['save', '我的面试记录']);
    let releaseRecord;
    delayedRecord = new Promise(resolve => { releaseRecord = resolve; });
    await js(`document.querySelectorAll('.history-entry')[0].click(); document.querySelectorAll('.history-entry')[1].click()`);
    await until(`document.querySelector('#history-record h2')?.textContent === '我的面试记录'`);
    releaseRecord();
    await delay(100);
    assert.equal(await js(`document.querySelector('#history-record h2').textContent`), '我的面试记录');
    checks.push('out-of-order history reads preserve the latest selection');
    await js(`document.querySelector('#history-search').value='面试 <img';document.querySelector('#history-search').dispatchEvent(new Event('input',{bubbles:true}))`);
    await until(`document.querySelectorAll('.history-entry').length === 1`);
    await revealClick('.history-entry');
    await until(`!document.querySelector('#history-record').hidden`);
    assert.equal(await js(`document.querySelector('#history-record img') === null`), true);
    assert.match(await js(`document.querySelector('#history-record').textContent`), /已保存的参考回答/);
    assert.equal(await js(`document.querySelector('.history-transcript').open`), false);
    await revealClick('.history-transcript summary');
    assert.equal(await js(`document.querySelector('.history-transcript').open`), true);
    assert.match(await js(`document.querySelector('.history-transcript').textContent`), /Saved interview question/);
    await screenshot('controls-history');
    checks.push('local history save, search and safe viewing preserve user input while speech arrives');

    for (const [width, height] of [[408, 480], [408, 256]]) {
      win.setContentSize(width, height); await delay(100);
      const drawerBounds = await js(`(()=>{const el=document.querySelector('#panel-drawer');const rect=el.getBoundingClientRect();return {top:rect.top,bottom:rect.bottom,overflow:el.scrollWidth>el.clientWidth+1,scrollable:el.scrollHeight>el.clientHeight}})()`);
      assert.ok(drawerBounds.top >= 0 && drawerBounds.bottom <= height, JSON.stringify(drawerBounds));
      assert.equal(drawerBounds.overflow, false); assert.equal(drawerBounds.scrollable, true);
      await screenshot('controls-history-' + height);
    }
    await revealClick('#history-record [data-history-action="export"]');
    assert.ok(historyActions.some(([action, id]) => action === 'export' && id === savedId));
    await revealClick('#history-record [data-history-action="restore"]');
    assert.equal(historyActions.some(([action]) => action === 'restore'), false, 'restore needs the visible confirmation');
    await revealClick('#history-confirm [data-confirm-action="confirm"]');
    await until(`document.querySelector('#panel-drawer').hidden && document.querySelector('#status-label').textContent === '已暂停'`);
    assert.match(await js(`document.querySelector('#answers').textContent`), /Saved interview question/);
    assert.equal(answerRunning, false);
    await clickAt('#control-history');
    await revealClick('.history-entry');
    await until(`!document.querySelector('#history-record').hidden`);
    await revealClick('#history-record [data-history-action="delete"]');
    assert.equal(records.has(savedId), true);
    await revealClick('#history-confirm [data-confirm-action="confirm"]');
    await until(`document.querySelectorAll('.history-entry').length === 0`);
    assert.equal(records.has(savedId), false);
    await revealClick('[data-drawer-action="return-latest"]');
    assert.equal(await js(`document.querySelector('#panel-drawer').hidden`), true);
    await clickAt('#control-history');
    await js(`document.querySelector('#history-search').focus();document.querySelector('#history-search').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    assert.equal(await js(`document.querySelector('#panel-drawer').hidden`), true);
    checks.push('history remains usable at minimum height; export, confirmed paused restore and confirmed delete work');

    const beforeSkipped = asks.length;
    send('answer:now'); await delay(40);
    assert.equal(asks.length, beforeSkipped + 1);
    send('llm:done', { id: nextAnswerId++, skipped: true, ok: true });
    send('answer:now'); await delay(40);
    assert.equal(asks.length, beforeSkipped + 2, 'a skipped request without llm:start must release the answer lock');
    await question(['answer'], 'A subsequent active answer.');
    const beforeOldSkipped = asks.length;
    send('llm:done', { id: stoppedId, skipped: true, ok: true });
    send('answer:now'); await delay(40);
    assert.equal(asks.length, beforeOldSkipped, 'an old skipped request cannot release a different active answer');
    checks.push('skipped requests without a start release automatic answering without unlocking a newer answer');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ checks, rendererErrors: errors }, null, 2));
  } catch (error) { console.error(error); process.exitCode = 1; }
  finally { win?.destroy(); app.exit(process.exitCode || 0); }
});
setTimeout(() => { console.error('Panel UI verification timed out'); app.exit(1); }, 60000).unref();
