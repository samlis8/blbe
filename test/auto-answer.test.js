const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/panel/auto-answer.js');

test('translation processes ordinary English speech without requiring a question', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.setTranslationEnabled(true);
  auto.onThemTranscript('Today we are going to discuss our engineering team.');
  fire();
  assert.deepEqual(asks, [{ mode: 'translate', text: 'Today we are going to discuss our engineering team.' }]);
});

test('translation preserves greetings and still requests both outputs for a question', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m, undefined, undefined, text => text.replace('Hello.\n', ''));
  auto.setTranslationEnabled(true);
  auto.onThemTranscript('Hello.');
  auto.onThemTranscript('Why this role?');
  fire();
  assert.deepEqual(asks, [{ mode: 'answerThis', text: 'Hello.\nWhy this role?' }]);
});

test('statements arriving during generation are translated immediately', async () => {
  const { auto, asks, fire } = harness(await load());
  auto.setTranslationEnabled(true);
  auto.onAnswerStart();
  auto.onThemTranscript('Our team works across three time zones.');
  fire();
  assert.equal(asks.length, 1);
  auto.onAnswerEnd();
  assert.deepEqual(asks, [{ mode: 'translate', text: 'Our team works across three time zones.' }]);
});

test('disabling translation after dispatch does not invent an answer', async () => {
  const { auto, asks, fire } = harness(await load());
  auto.setTranslationEnabled(true);
  auto.onAnswerStart();
  auto.onThemTranscript('The next section is about our benefits.');
  fire();
  auto.setTranslationEnabled(false);
  auto.onAnswerEnd();
  assert.deepEqual(asks, [{ mode: 'translate', text: 'The next section is about our benefits.' }]);
});

test('translation is not discarded by candidate speech and respects disable and session reset', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.setTranslationEnabled(true);
  auto.onThemTranscript('The role is based in London.');
  auto.onYouSpeechEnd(m.USER_ANSWERING_MS);
  fire();
  assert.equal(asks.length, 1);
  auto.onAnswerEnd();
  auto.setTranslationEnabled(false);
  auto.onThemTranscript('We also have an office in Paris.');
  fire();
  assert.equal(asks.length, 1);
  auto.setTranslationEnabled(true);
  auto.resetSession();
  fire();
  assert.equal(asks.length, 1);
  auto.setEnabled(false);
  auto.onThemTranscript('No automatic output now.');
  fire();
  assert.equal(asks.length, 1);
});

function harness(m, isQuestion = (text) => /[?？]$/.test(text), isSameQuestion = (a, b) => a === b, questionText = (text) => text) {
  const asks = [];
  const timers = [];
  const clock = { now: 0 };
  const auto = m.createAutoAnswer({
    isQuestion,
    isSameQuestion,
    questionText,
    ask: (payload) => asks.push(payload),
    now: () => clock.now,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: (t) => { if (t) t.cleared = true; }
  });
  const fire = () => { const live = timers.filter((t) => !t.cleared && !t.fired); live.forEach((t) => { t.fired = true; t.fn(); }); };
  return { auto, asks, timers, fire, clock };
}

test('the pause counts from when they stopped talking, so a slow transcript is answered at once', async () => {
  const m = await load();
  const { auto, asks, timers, fire, clock } = harness(m);
  auto.onThemSpeech(true);
  auto.onThemSpeech(false);
  clock.now = m.QUESTION_PAUSE_MS + 400;
  auto.onThemTranscript('你为什么离职？');
  assert.equal(timers.at(-1).ms, 0);
  fire();
  assert.deepEqual(asks, [{ mode: 'answerThis', text: '你为什么离职？' }]);
});

test('a quick transcript waits only for the rest of the pause', async () => {
  const m = await load();
  const { auto, timers, clock } = harness(m);
  auto.onThemSpeech(true);
  auto.onThemSpeech(false);
  clock.now = 300;
  auto.onThemTranscript('你为什么离职？');
  assert.equal(timers.at(-1).ms, m.QUESTION_PAUSE_MS - 300);
});

test('answers a finished question after the pause', async () => {
  const m = await load();
  const { auto, asks, timers, fire } = harness(m);
  auto.onThemTranscript('你为什么');
  auto.onThemTranscript('离职？');
  assert.equal(timers.at(-1).ms, m.QUESTION_PAUSE_MS);
  assert.equal(timers.filter((t) => !t.cleared).length, 1, 'each new fragment restarts the pause');
  fire();
  assert.deepEqual(asks, [{ mode: 'answerThis', text: '你为什么\n离职？' }]);
});

test('does nothing for a statement or when disabled', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.onThemTranscript('好的，我们继续。');
  fire();
  auto.setEnabled(false);
  auto.onThemTranscript('那你为什么离职？');
  fire();
  assert.deepEqual(asks, []);
});

test('a question that arrives mid-answer is answered right after', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.onAnswerStart();
  auto.onThemTranscript('说说你的项目？');
  fire();
  assert.deepEqual(asks, []);
  auto.onAnswerEnd();
  assert.deepEqual(asks, [{ mode: 'answerThis', text: '说说你的项目？' }]);
});

test('stopping a generation drops queued speech and allows an explicit next answer', async () => {
  const { auto, asks, fire } = harness(await load());
  auto.onAnswerStart();
  auto.onThemTranscript('说说你的项目？');
  fire();
  auto.reset();
  auto.answerNow();
  assert.deepEqual(asks, [{ mode: 'say', text: '' }]);
});

test('a question pending while an answer streams waits for their pause if they are still talking', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.onAnswerStart();
  auto.onThemTranscript('说说你的项目？');
  fire(); // onPause fires while busy -> question is queued as pending
  assert.deepEqual(asks, []);

  auto.onThemSpeech(true);
  auto.onAnswerEnd();
  assert.deepEqual(asks, [], 'not asked at onAnswerEnd while they are still speaking');

  auto.onThemSpeech(false);
  fire();
  assert.deepEqual(asks, [{ mode: 'answerThis', text: '说说你的项目？' }], 'asked once after the pause fires');
});

test('my own long reply clears what they said that was not judged yet', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.setEnabled(false);
  auto.onThemTranscript('你为什么离职？');
  fire();
  auto.onYouSpeechEnd(m.USER_ANSWERING_MS - 1);
  auto.answerNow();
  assert.deepEqual(asks.at(-1), { mode: 'answerThis', text: '你为什么离职？' });
  auto.onAnswerStart();
  auto.onAnswerEnd();
  auto.onThemTranscript('还有别的原因吗？');
  auto.onYouSpeechEnd(m.USER_ANSWERING_MS);
  auto.answerNow();
  assert.deepEqual(asks.at(-1), { mode: 'say', text: '' });
});

test('answer now uses the pending question, or asks what to say next', async () => {
  const m = await load();
  const { auto, asks, timers } = harness(m, () => false);
  auto.answerNow();
  auto.onAnswerStart();
  auto.onAnswerEnd();
  auto.onThemTranscript('嗯，接下来');
  auto.answerNow();
  assert.deepEqual(asks, [{ mode: 'say', text: '' }, { mode: 'answerThis', text: '嗯，接下来' }]);
  assert.ok(timers.every((t) => t.cleared), 'answer now cancels the pause timer');
  auto.onAnswerStart();
  auto.answerNow();
  assert.equal(asks.length, 2, 'ignored while an answer is streaming');
});

test('reset drops everything pending', async () => {
  const m = await load();
  const { auto, asks, timers, fire } = harness(m);
  auto.onThemTranscript('你为什么离职？');
  auto.reset();
  fire();
  auto.answerNow();
  assert.deepEqual(asks, [{ mode: 'say', text: '' }]);
  auto.onThemSpeech(true);
  auto.reset();
  auto.onThemTranscript('你为什么离职？');
  assert.equal(timers.filter((t) => !t.cleared && !t.fired).length, 1, 'reset forgets that they were speaking');
});

test('a session reset releases an answer that was cancelled before done', async () => {
  const m = await load();
  const { auto, asks } = harness(m);
  auto.answerNow();
  auto.resetSession();
  auto.answerNow();
  assert.deepEqual(asks, [{ mode: 'say', text: '' }, { mode: 'say', text: '' }]);
});

test('waits for the interviewer to stop talking before starting the pause', async () => {
  const m = await load();
  const { auto, asks, timers, fire } = harness(m);
  auto.onThemSpeech(true);
  auto.onThemSpeech(false);
  assert.equal(timers.length, 0, 'nothing to answer yet');
  auto.onThemSpeech(true);
  auto.onThemTranscript('你为什么离职？');
  assert.equal(timers.length, 0, 'no pause while they are still speaking');
  fire();
  assert.deepEqual(asks, []);
  auto.onThemSpeech(false);
  assert.equal(timers.at(-1).ms, m.QUESTION_PAUSE_MS);
  fire();
  assert.deepEqual(asks, [{ mode: 'answerThis', text: '你为什么离职？' }]);
});

test('the interviewer speaking again cancels a pending pause', async () => {
  const m = await load();
  const { auto, asks, timers, fire } = harness(m);
  auto.onThemTranscript('你为什么离职？');
  auto.onThemSpeech(true);
  assert.ok(timers.every((t) => t.cleared), 'speech start cancels the pause');
  fire();
  assert.deepEqual(asks, []);
  auto.onThemTranscript('是因为薪资吗？');
  auto.onThemSpeech(false);
  fire();
  assert.deepEqual(asks, [{ mode: 'answerThis', text: '你为什么离职？\n是因为薪资吗？' }]);
});

test('does not answer the same question twice in a row', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.onThemTranscript('你为什么离职？');
  fire();
  auto.onAnswerStart();
  auto.onThemTranscript('你为什么离职？');
  fire();
  auto.onAnswerEnd();
  auto.onThemTranscript('你为什么离职？');
  fire();
  assert.deepEqual(asks, [{ mode: 'answerThis', text: '你为什么离职？' }]);
  auto.onThemTranscript('你期望的薪资是多少？');
  fire();
  assert.deepEqual(asks.at(-1), { mode: 'answerThis', text: '你期望的薪资是多少？' });
});

test('a question whose answer failed is answered again when repeated', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.onThemTranscript('你为什么离职？');
  fire();
  auto.onAnswerStart();
  auto.onAnswerEnd(false);
  auto.onThemTranscript('你为什么离职？');
  fire();
  assert.equal(asks.length, 2);
});

test('answer now answers even a repeated question', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.onThemTranscript('你为什么离职？');
  fire();
  auto.onAnswerStart();
  auto.onAnswerEnd();
  auto.onThemTranscript('你为什么离职？');
  auto.answerNow();
  assert.equal(asks.length, 2);
});

test('my own talking keeps a question that is waiting for the current answer', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m);
  auto.onAnswerStart();
  auto.onThemTranscript('说说你的项目？');
  fire();
  auto.onYouSpeechEnd(m.USER_ANSWERING_MS + 1000);
  auto.onAnswerEnd();
  assert.deepEqual(asks, [{ mode: 'answerThis', text: '说说你的项目？' }]);
});

test('two questions back to back send one request until the first answer starts', async () => {
  const m = await load();
  const { auto, asks, fire, clock } = harness(m);
  auto.onThemSpeech(true);
  auto.onThemSpeech(false, 1500);
  clock.now = 2000;
  auto.onThemTranscript('你为什么离职？');
  fire();
  auto.onThemTranscript('你期望的薪资是多少？');
  fire();
  assert.equal(asks.length, 1, 'the second waits instead of being dropped by a busy main process');
  auto.onAnswerStart();
  auto.onAnswerEnd();
  assert.deepEqual(asks.at(-1), { mode: 'answerThis', text: '你期望的薪资是多少？' });
});

test('a click on their side does not restart the pause', async () => {
  const m = await load();
  const { auto, timers, clock } = harness(m);
  auto.onThemSpeech(true);
  auto.onThemSpeech(false, 1500);
  clock.now = 300;
  auto.onThemTranscript('你为什么离职？');
  assert.equal(timers.at(-1).ms, m.QUESTION_PAUSE_MS - 300);
  clock.now = 400;
  auto.onThemSpeech(true);
  clock.now = 1000;
  auto.onThemSpeech(false, 0);
  assert.equal(timers.at(-1).ms, 0, 'the silence before the click still counts');
});

test('their voice leaking into my mic does not clear what they said', async () => {
  const m = await load();
  const { auto, asks, fire, clock } = harness(m);
  auto.onThemSpeech(true);
  clock.now = 3000;
  auto.onThemSpeech(false, 3000);
  auto.onThemTranscript('我们先聊聊你上一份工作，');
  clock.now = 3100;
  auto.onYouSpeechEnd(2900); // the speakers' echo of the same sentence
  auto.onThemSpeech(true);
  auto.onThemTranscript('你为什么离开？');
  auto.onThemSpeech(false, 1500);
  fire();
  assert.deepEqual(asks, [{ mode: 'answerThis', text: '我们先聊聊你上一份工作，\n你为什么离开？' }]);
});

test('asks with the question alone, without the small talk around it', async () => {
  const m = await load();
  const { auto, asks, fire } = harness(m, undefined, undefined, (text) => text.replace('能听到吗？\n', ''));
  auto.onThemTranscript('能听到吗？');
  auto.onThemTranscript('你为什么离职？');
  fire();
  assert.deepEqual(asks, [{ mode: 'answerThis', text: '你为什么离职？' }]);
});

test('busy follow-ups translate immediately and share one answer without retranslating', async () => {
  const { auto, asks, fire } = harness(await load());
  auto.setTranslationEnabled(true);
  auto.onAnswerStart();
  for (const text of ['Why?', 'How?']) {
    auto.onThemTranscript(text);
    fire();
  }
  assert.deepEqual(asks, [{ mode: 'translate', text: 'Why?' }, { mode: 'translate', text: 'How?' }]);
  auto.onAnswerEnd();
  assert.deepEqual(asks[2], { mode: 'answerThis', text: 'Why?\nHow?', translated: true });
});

test('pause adapts to punctuation and question detection', async () => {
  const { auto, timers } = harness(await load());
  for (const [text, ms] of [['Why?', 300], ['Hello.', 450], ['Next', 600], ['First,', 900]]) {
    auto.reset();
    auto.onThemTranscript(text);
    assert.equal(timers.at(-1).ms, ms);
  }
});

test('queued questions keep clarifications ending in a period with translation on or off', async () => {
  for (const enabled of [true, false]) {
    const { auto, asks, fire } = harness(await load());
    auto.setTranslationEnabled(enabled);
    auto.onAnswerStart();
    for (const text of ['这个项目你负责什么？', '主要讲技术部分。']) {
      auto.onThemTranscript(text);
      fire();
    }
    auto.onAnswerEnd();
    assert.deepEqual(asks.at(-1), { mode: 'answerThis', text: '这个项目你负责什么？\n主要讲技术部分。',
      ...(enabled ? { translated: true } : {}) });
    assert.equal(asks.length, enabled ? 3 : 1);
  }
});

test('repeated questions before and after a pause translate once and keep distinct follow-ups', async () => {
  const { isLikelyCompleteQuestion, isSameQuestion } = await import('../renderer/panel/question-detect.js');
  const { auto, asks, fire } = harness(await load(), isLikelyCompleteQuestion, isSameQuestion);
  auto.setTranslationEnabled(true);
  auto.onAnswerStart();
  const question = '为什么选择 Kafka？';
  auto.onThemTranscript(question);
  auto.onThemTranscript(question);
  fire();
  auto.onThemTranscript('为什么选择 Kafka?');
  fire();
  auto.onThemTranscript('为什么选择 Redis？');
  fire();
  auto.onAnswerEnd();
  assert.deepEqual(asks, [{ mode: 'translate', text: question },
    { mode: 'translate', text: '为什么选择 Redis？' },
    { mode: 'answerThis', text: question + '\n为什么选择 Redis？', translated: true }]);
});
