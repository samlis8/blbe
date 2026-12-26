const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { wavToPcm } = require('../src/wav');
const { UtteranceSegmenter } = require('../src/utterance-segmenter');

test('replay speech with a controlled transcript arrival and reuse confirmed silence only for complete turns', async () => {
  const { createAutoAnswer } = await import('../renderer/panel/auto-answer.js');
  const { isLikelyCompleteQuestion, questionText, isSameQuestion } = await import('../renderer/panel/question-detect.js');
  const audio = fs.readFileSync(path.join(__dirname, '../assets/health-check/sample-zh.wav'));
  const pcm = Buffer.concat([wavToPcm(audio), Buffer.alloc(32000)]);
  let now = 0;
  const events = [];
  const segmenter = new UtteranceSegmenter({
    channel: 'them', vadOptions: { onsetThreshold: 200, offsetThreshold: 120, silenceFrames: 20 },
    onSpeechState: (_, speaking, duration, silence) => events.push({ now, speaking, duration, silence })
  });
  for (let i = 0; i < pcm.length; i += 2880) {
    now += 90;
    segmenter.push(pcm.subarray(i, i + 2880));
  }
  const end = events.at(-1);
  assert.equal(end.silence, 600);
  function dispatchDelay(text, delay, credit) {
    let timer, sent;
    const auto = createAutoAnswer({ isQuestion: isLikelyCompleteQuestion, questionText, isSameQuestion,
      ask: () => { sent = now; }, now: () => now,
      setTimer(fn, ms) { timer = { fn, time: now + ms }; return timer; },
      clearTimer() { timer = null; }
    });
    auto.setTranslationEnabled(true);
    now = events[0].now;
    auto.onThemSpeech(true);
    if (delay < 0) { now = end.now + delay; auto.onThemTranscript(text); }
    now = end.now;
    auto.onThemSpeech(false, end.duration, credit ? end.silence : 0);
    if (delay >= 0) { now += delay; auto.onThemTranscript(text); }
    now = timer.time;
    timer.fn();
    return sent - end.now + end.silence;
  }
  for (const [delay, before, after] of [[-100, 900, 600], [100, 900, 700], [450, 1050, 1050]]) {
    assert.equal(dispatchDelay('你为什么离职？', delay, false), before);
    assert.equal(dispatchDelay('你为什么离职？', delay, true), after);
  }
  assert.equal(dispatchDelay('首先，', 100, true), 1500);
});
