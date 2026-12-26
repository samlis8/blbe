const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/panel/panel-state.js');

const LISTENING = { ready: true, setupMessage: '', capturing: true, paused: false, error: null, protected: true, startedAt: 1000 };

async function listening() {
  const m = await load();
  return { m, state: m.reduce(m.initialState(), { type: 'appState', appState: LISTENING }) };
}

test('an unconfigured app shows the setup card', async () => {
  const m = await load();
  const state = m.reduce(m.initialState(), { type: 'appState', appState: { ...LISTENING, ready: false, capturing: false, setupMessage: '还没填写 OpenRouter 的 API 密钥。' } });
  const view = m.selectView(state);
  assert.equal(view.mode, 'setup');
  assert.equal(view.statusLabel, '未开始');
  assert.equal(view.tone, 'idle');
});

test('listening with nothing heard yet is idle, then silent after 20 seconds', async () => {
  const { m, state } = await listening();
  assert.equal(m.selectView(m.reduce(state, { type: 'tick', now: 1000 + 19999 })).mode, 'idle');
  const silent = m.reduce(state, { type: 'tick', now: 1000 + m.SILENT_AFTER_MS });
  assert.equal(m.selectView(silent).mode, 'silent');
  const heard = m.reduce(silent, { type: 'vad', channel: 'them', speaking: true });
  assert.equal(m.selectView(heard).mode, 'speaking');
  assert.equal(m.selectView(m.reduce(heard, { type: 'vad', channel: 'them', speaking: false })).mode, 'idle');
});

test('my own voice does not count as hearing the other side', async () => {
  const { m, state } = await listening();
  const next = m.reduce(m.reduce(state, { type: 'vad', channel: 'you', speaking: true }), { type: 'tick', now: 1000 + m.SILENT_AFTER_MS });
  assert.equal(m.selectView(next).mode, 'silent');
});

test('a new listening session resets what was heard', async () => {
  const { m, state } = await listening();
  const heard = m.reduce(state, { type: 'transcript', channel: 'them' });
  const restarted = m.reduce(heard, { type: 'appState', appState: { ...LISTENING, startedAt: 50000 } });
  assert.equal(m.selectView(m.reduce(restarted, { type: 'tick', now: 50000 + m.SILENT_AFTER_MS })).mode, 'silent');
});

test('answers stream into the newest item and history is capped', async () => {
  const { m, state } = await listening();
  let s = state;
  for (let i = 0; i < m.MAX_ITEMS + 2; i++) {
    s = m.reduce(s, { type: 'llmStart', id: i, question: `问题 ${i}` });
    s = m.reduce(s, { type: 'llmToken', text: '- 要点' });
    s = m.reduce(s, { type: 'llmToken', text: '\n\n回答' });
    s = m.reduce(s, { type: 'llmDone' });
  }
  assert.equal(s.items.length, m.MAX_ITEMS);
  assert.equal(s.items[0].question, '问题 2');
  assert.equal(s.items.at(-1).raw, '- 要点\n\n回答');
  assert.equal(s.items.at(-1).outputs.answer.status, 'done');
  assert.equal(s.items.at(-1).status, 'done');
});

test('translation and answer tokens stay on their own outputs until both finish', async () => {
  const { m, state } = await listening();
  let next = m.reduce(state, { type: 'llmStart', id: 1, question: 'What is your greatest strength?', outputs: ['translation', 'answer'] });
  next = m.reduce(next, { type: 'llmToken', output: 'translation', text: '你最大的优势是什么？' });
  next = m.reduce(next, { type: 'llmToken', output: 'answer', text: '我最大的优势是能够快速把复杂问题拆解并推进落地。' });
  next = m.reduce(next, { type: 'llmOutputDone', output: 'translation' });
  assert.equal(next.items[0].outputs.translation.raw, '你最大的优势是什么？');
  assert.equal(next.items[0].outputs.translation.status, 'done');
  assert.equal(next.items[0].outputs.answer.raw, '我最大的优势是能够快速把复杂问题拆解并推进落地。');
  assert.equal(next.items[0].outputs.answer.status, 'streaming');
  assert.equal(next.items[0].raw, next.items[0].outputs.answer.raw, 'legacy answer content remains available as raw');
  assert.equal(next.items[0].status, 'streaming');
  next = m.reduce(next, { type: 'llmOutputDone', output: 'answer' });
  assert.equal(next.items[0].status, 'done');
});

test('English reference answers stream independently and keep Chinese results visible when they fail', async () => {
  const { m, state } = await listening();
  let next = m.reduce(state, { type: 'settings', settings: { translationEnabled: false, answerEnabled: true, englishAnswerEnabled: true } });
  assert.equal(next.englishAnswerEnabled, true);
  assert.equal(next.outputsEnabled, true);
  next = m.reduce(next, { type: 'llmStart', id: 1, question: 'q', outputs: ['answer', 'englishAnswer'] });
  next = m.reduce(next, { type: 'llmToken', output: 'answer', text: '中文参考回答' });
  next = m.reduce(next, { type: 'llmOutputDone', output: 'answer' });
  next = m.reduce(next, { type: 'llmToken', output: 'englishAnswer', text: 'English reference answer' });
  next = m.reduce(next, { type: 'llmOutputError', output: 'englishAnswer', message: 'English model timed out' });
  assert.equal(next.items[0].outputs.answer.status, 'done');
  assert.equal(next.items[0].outputs.answer.raw, '中文参考回答');
  assert.equal(next.items[0].outputs.englishAnswer.status, 'error');
  assert.equal(next.items[0].outputs.englishAnswer.error, 'English model timed out');
  assert.equal(next.items[0].status, 'done');
  assert.equal(next.items[0].error, null);
});

test('routes identified output events to their own item and leaves newer work untouched', async () => {
  const { m, state } = await listening();
  let next = m.reduce(state, { type: 'llmStart', id: 11, question: 'first', outputs: ['answer'] });
  next = m.reduce(next, { type: 'llmStart', id: 12, question: 'second', outputs: ['answer'] });
  next = m.reduce(next, { type: 'llmToken', id: 11, output: 'answer', text: 'first partial' });
  next = m.reduce(next, { type: 'llmOutputDone', id: 11, output: 'answer' });
  next = m.reduce(next, { type: 'llmToken', id: 99, output: 'answer', text: 'stale' });
  next = m.reduce(next, { type: 'llmError', id: 99, message: 'stale error' });
  assert.equal(next.items[0].outputs.answer.raw, 'first partial');
  assert.equal(next.items[0].outputs.answer.status, 'done');
  assert.equal(next.items[1].outputs.answer.raw, '');
  assert.equal(next.items[1].outputs.answer.status, 'streaming');
  assert.equal(next.items.length, 2);
});

test('keeps dependent English waiting, starts it explicitly, and preserves partial output when stopped', async () => {
  const { m, state } = await listening();
  let next = m.reduce(state, { type: 'llmStart', id: 11, question: 'q', outputs: ['answer', 'englishAnswer'], waitingOutputs: ['englishAnswer'] });
  assert.equal(next.items[0].outputs.englishAnswer.status, 'waiting');
  next = m.reduce(next, { type: 'llmToken', id: 11, output: 'answer', text: '中文答案' });
  next = m.reduce(next, { type: 'llmOutputDone', id: 11, output: 'answer' });
  next = m.reduce(next, { type: 'llmOutputStart', id: 11, output: 'englishAnswer' });
  next = m.reduce(next, { type: 'llmToken', id: 11, output: 'englishAnswer', text: 'Partial' });
  next = m.reduce(next, { type: 'llmStopped', id: 11 });
  assert.equal(next.items[0].outputs.answer.status, 'done');
  assert.equal(next.items[0].outputs.englishAnswer.raw, 'Partial');
  assert.equal(next.items[0].outputs.englishAnswer.status, 'stopped');
  assert.equal(next.items[0].status, 'done');
});

test('restoring a saved session replaces items and exposes the latest speaker text', async () => {
  const { m, state } = await listening();
  const items = [{ id: 8, question: 'saved', source: 'audio', outputs: { answer: { raw: 'saved answer', status: 'done', error: null } }, status: 'done' }];
  const next = m.reduce(state, { type: 'sessionRestored', items, transcript: [
    { channel: 'you', text: 'hello', ts: 1 }, { channel: 'them', text: 'latest question', ts: 2 }
  ] });
  assert.deepEqual(next.items, items);
  assert.equal(next.recentThemText, 'latest question');
});

test('one output can fail without turning the completed sibling into an error', async () => {
  const { m, state } = await listening();
  let next = m.reduce(state, { type: 'llmStart', id: 1, question: 'q', outputs: ['translation', 'answer'] });
  next = m.reduce(next, { type: 'llmOutputError', output: 'translation', message: '翻译服务暂时不可用' });
  assert.equal(next.items[0].outputs.translation.status, 'error');
  assert.equal(next.items[0].outputs.translation.error, '翻译服务暂时不可用');
  assert.equal(next.items[0].status, 'streaming');
  next = m.reduce(next, { type: 'llmToken', output: 'answer', text: '中文参考回答' });
  next = m.reduce(next, { type: 'llmOutputDone', output: 'answer' });
  assert.equal(next.items[0].outputs.answer.status, 'done');
  assert.equal(next.items[0].status, 'done');
  assert.equal(next.items[0].error, null);
});

test('legacy token events are routed to the answer output', async () => {
  const { m, state } = await listening();
  let next = m.reduce(state, { type: 'llmStart', id: 1, question: 'q' });
  next = m.reduce(next, { type: 'llmToken', text: '现有事件仍是参考回答' });
  next = m.reduce(next, { type: 'llmDone' });
  assert.equal(next.items[0].outputs.answer.raw, '现有事件仍是参考回答');
  assert.equal(next.items[0].raw, '现有事件仍是参考回答');
  assert.equal(next.items[0].status, 'done');
});

test('streaming shows the answering state with the live tone', async () => {
  const { m, state } = await listening();
  const view = m.selectView(m.reduce(state, { type: 'llmStart', id: 1, question: null }));
  assert.equal(view.mode, 'answering');
  assert.equal(view.tone, 'live');
});

test('typed questions retain their source for a keyboard marker in the view', async () => {
  const { m, state } = await listening();
  const next = m.reduce(state, { type: 'llmStart', id: 1, question: '手动问题', source: 'typed' });
  assert.equal(next.items[0].source, 'typed');
  assert.equal(m.reduce(state, { type: 'llmStart', id: 2, question: '语音问题' }).items[0].source, undefined);
});

test('an answer error lands on the streaming item, or a new one when none is streaming', async () => {
  const { m, state } = await listening();
  const failed = m.reduce(m.reduce(state, { type: 'llmStart', id: 1, question: 'q' }), { type: 'llmError', message: '模型没有响应' });
  assert.equal(failed.items[0].status, 'error');
  assert.equal(failed.items[0].error, '模型没有响应');
  const orphan = m.reduce(state, { type: 'llmError', message: '还没连接 AI' });
  assert.equal(orphan.items.length, 1);
  assert.equal(orphan.items[0].error, '还没连接 AI');
});

test('pause and transcription errors change the status line', async () => {
  const { m, state } = await listening();
  const paused = m.selectView(m.reduce(state, { type: 'appState', appState: { ...LISTENING, capturing: false, paused: true } }));
  assert.equal(paused.mode, 'paused');
  assert.equal(paused.statusLabel, '已暂停');
  assert.equal(paused.tone, 'paused');
  const broken = m.selectView(m.reduce(state, { type: 'appState', appState: { ...LISTENING, error: 'OpenRouter 转写出错' } }));
  assert.equal(broken.mode, 'error');
  assert.equal(broken.statusLabel, '转写中断');
  assert.equal(broken.tone, 'error');
  assert.equal(broken.errorMessage, 'OpenRouter 转写出错');
});

test('pausing freezes the elapsed time until a fresh listening session starts', async () => {
  const { m, state } = await listening();
  const running = m.reduce(state, { type: 'tick', now: 61000 });
  const paused = m.reduce(running, {
    type: 'appState',
    appState: { ...LISTENING, capturing: false, paused: true, startedAt: null, revision: 5 }
  });
  assert.equal(m.selectView(paused).elapsed, '01:00');
  const repeatedPause = m.reduce(m.reduce(paused, { type: 'tick', now: 180000 }), {
    type: 'appState',
    appState: { ...LISTENING, capturing: false, paused: true, startedAt: null, revision: 6 }
  });
  assert.equal(m.selectView(repeatedPause).elapsed, '01:00');
  const staleResume = m.reduce(repeatedPause, {
    type: 'appState',
    appState: { ...LISTENING, capturing: true, paused: false, startedAt: 181000, revision: 5 }
  });
  assert.equal(m.selectView(staleResume).elapsed, '01:00', 'an older app state cannot clear the frozen time');
  const resumed = m.reduce(repeatedPause, {
    type: 'appState',
    appState: { ...LISTENING, capturing: true, paused: false, startedAt: 200000, revision: 7 }
  });
  assert.equal(m.selectView(m.reduce(resumed, { type: 'tick', now: 203000 })).elapsed, '00:03');
  assert.equal(m.selectView(m.reduce(repeatedPause, { type: 'sessionReset' })).elapsed, null);
});

test('status label, elapsed time and stealth badge while listening', async () => {
  const { m, state } = await listening();
  const view = m.selectView(m.reduce(state, { type: 'tick', now: 1000 + 754000 }));
  assert.equal(view.statusLabel, '收听中');
  assert.equal(view.elapsed, '12:34');
  assert.equal(view.showStealth, true);
  const speaking = m.selectView(m.reduce(state, { type: 'vad', channel: 'them', speaking: true }));
  assert.equal(speaking.statusLabel, '对方正在说话');
  assert.equal(speaking.showWave, true);
  const loading = m.selectView(m.reduce(state, { type: 'sttStatus', status: 'loading' }));
  assert.equal(loading.statusLabel, '正在加载本地模型');
});

test('formatElapsed pads minutes and adds hours past one hour', async () => {
  const { formatElapsed } = await load();
  assert.equal(formatElapsed(0), '00:00');
  assert.equal(formatElapsed(65000), '01:05');
  assert.equal(formatElapsed(3723000), '1:02:03');
});

test('consent requests are shown until answered and font size follows settings', async () => {
  const { m, state } = await listening();
  const asked = m.reduce(state, { type: 'consent', request: { id: 'c1', message: 'm', detail: 'd', allowLabel: '允许' } });
  assert.equal(asked.consent.id, 'c1');
  assert.equal(m.reduce(asked, { type: 'consentDone' }).consent, null);
  assert.equal(m.reduce(state, { type: 'settings', settings: { fontSize: 'large' } }).fontSize, 'large');
});

test('output settings default to Chinese output and keep an English-only answer flow enabled', async () => {
  const { m } = await listening();
  const defaults = m.initialState();
  assert.equal(defaults.translationEnabled, true);
  assert.equal(defaults.answerEnabled, true);
  assert.equal(defaults.englishAnswerEnabled, false);
  const translationOnly = m.reduce(defaults, { type: 'settings', settings: { answerEnabled: false } });
  assert.equal(translationOnly.translationEnabled, true);
  assert.equal(translationOnly.answerEnabled, false);
  assert.equal(translationOnly.outputsEnabled, true);
  const disabled = m.reduce(defaults, { type: 'settings', settings: { translationEnabled: false, answerEnabled: false } });
  assert.equal(disabled.outputsEnabled, false);
  assert.equal(m.selectView(disabled).outputsEnabled, false);
  const englishOnly = m.reduce(defaults, { type: 'settings', settings: { translationEnabled: false, answerEnabled: false, englishAnswerEnabled: true } });
  assert.equal(englishOnly.outputsEnabled, true);
});

test('the card offers pause while listening, resume while paused, and nothing before AI is connected', async () => {
  const { m, state } = await listening();
  const live = m.selectView(state);
  assert.equal(live.canPause, true);
  assert.equal(live.paused, false);
  const paused = m.selectView(m.reduce(state, { type: 'appState', appState: { ...LISTENING, capturing: false, paused: true } }));
  assert.equal(paused.canPause, true);
  assert.equal(paused.paused, true);
  const setup = m.selectView(m.reduce(state, { type: 'appState', appState: { ...LISTENING, ready: false, capturing: false } }));
  assert.equal(setup.canPause, false);
});

test('a late, older app state never overwrites a newer one', async () => {
  const { m, state } = await listening();
  const paused = m.reduce(state, { type: 'appState', appState: { ...LISTENING, capturing: false, paused: true, revision: 7 } });
  const stale = m.reduce(paused, { type: 'appState', appState: { ...LISTENING, capturing: true, paused: true, revision: 6 } });
  assert.equal(stale.capturing, false, 'revision 6 arrived after 7 and is dropped');
  const same = m.reduce(paused, { type: 'appState', appState: { ...LISTENING, capturing: false, paused: true, revision: 7 } });
  assert.equal(same.paused, true, 'the boot snapshot can repeat the latest revision');
});

test('session reset clears visible answers and listening evidence', async () => {
  const { m, state } = await listening();
  const answered = m.reduce(m.reduce(state, { type: 'transcript', channel: 'them' }), { type: 'llmStart', id: 1, question: '旧问题', outputs: ['translation', 'answer'] });
  const reset = m.reduce(answered, { type: 'sessionReset', sessionId: 2 });
  assert.deepEqual(reset.items, []);
  assert.equal(reset.heardThem, false);
  assert.equal(reset.themSpeaking, false);
  assert.equal(reset.translationEnabled, true, 'session changes do not reset output settings');
  assert.equal(reset.answerEnabled, true, 'session changes do not reset output settings');
});

test('a blocked-action notice is temporary and preserves answers and errors', async () => {
  const m = await load();
  const original = { ...m.initialState(), paused:true, ready:true, error:'existing', items:[{id:1,raw:'保留回答',status:'done'}] };
  const notified = m.reduce(original, {type:'notice',message:'正在检测，请先停止检测。',now:1000});
  assert.equal(m.selectView(notified).actionNotice, '正在检测，请先停止检测。');
  assert.equal(notified.error, 'existing'); assert.equal(notified.items, original.items);
  assert.equal(m.selectView(m.reduce(notified,{type:'tick',now:7000})).actionNotice, null);
  assert.equal(m.selectView(m.reduce(notified,{type:'sessionReset'})).actionNotice, null);
});

test('a slow answer stays visible while short translations rotate through history', async () => {
  const { m, state } = await listening();
  let s = m.reduce(state, { type: 'llmStart', id: 1, outputs: ['answer'] });
  for (let id = 2; id < m.MAX_ITEMS + 5; id++) {
    s = m.reduce(s, { type: 'llmStart', id, outputs: ['translation'] });
    s = m.reduce(s, { type: 'llmDone', id });
  }
  s = m.reduce(s, { type: 'llmToken', id: 1, text: 'still here' });
  assert.equal(s.items.length, m.MAX_ITEMS);
  assert.equal(s.items[0].raw, 'still here');
});
