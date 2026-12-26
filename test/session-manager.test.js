const test = require('node:test');
const assert = require('node:assert/strict');
const { createSessionManager } = require('../src/session-manager');
const { buildOutputRequests } = require('../src/interview-outputs');

test('long sessions retain bounded live context and independent snapshots across resets', () => {
  const session = createSessionManager();
  for (let i = 0; i < 5000; i++) {
    const turn = { channel: 'them', text: String(i), ts: i };
    session.pushTranscript(turn);
    session.pushArchiveTranscript(turn);
  }
  const saved = session.snapshot('long');
  assert.equal(saved.transcript.length, 5000);
  assert.equal(session.transcript.length, 200);
  assert.equal(session.transcript[0].ts, 4800);
  const first = session.allocateAnswerId();
  for (let i = 0; i < 50; i++) {
    session.replace();
    assert.equal(session.transcript.length, 0);
    session.replace(saved);
    session.transcript[0].text = 'edit';
    assert.equal(session.archiveTranscript[4800].text, '4800');
  }
  assert.equal(session.id, 101);
  assert.ok(session.allocateAnswerId() > first);
  assert.throws(() => session.replace({ transcript: [{ text: 'x'.repeat(4194305) }] }), /上限/);
  assert.equal(session.id, 101);
  assert.equal(session.transcript.length, 200);
});

test('earlier bilingual excerpts stay opt-in, bounded and out of translation and system prompts', () => {
  const transcript = ['Kafka 一', 'Kafka 二', '订单系统 三', 'Kafka 四', ...Array(6).fill('recent')]
    .map(text => ({ channel: 'you', text }));
  const build = recallEarlierTurns => buildOutputRequests({ mode: 'answerThis', text: '为什么订单系统用 Kafka？',
    transcript, settings: { recallEarlierTurns } });
  assert.doesNotMatch(build(false)[1].turns[0].text, /Kafka 四/);
  const [translation, answer] = build(true);
  assert.doesNotMatch(translation.turns[0].text, /Kafka 四/);
  assert.doesNotMatch(answer.system, /Kafka 四/);
  assert.match(answer.turns[0].text, /Kafka 二[\s\S]*订单系统 三[\s\S]*Kafka 四[\s\S]*Recent conversation/);
  assert.doesNotMatch(answer.turns[0].text, /Kafka 一/);
});

test('choice follow-ups prefer candidate decisions, defer to recent context and skip ties', () => {
  const { recallTurns } = require('../src/conversation-context');
  const turn = text => ({ channel: 'you', text });
  const recent = Array.from({ length: 6 }, () => turn('嗯。'));
  const order = turn('订单系统使用 Kafka 处理支付事件，峰值 5000 条每秒。');
  const other = turn('缓存采用了 Redis。');
  const question = '那你们为什么这么选？';
  const turns = [order, turn('也考虑过 RabbitMQ。'), ...recent];
  assert.equal(recallTurns(turns, 6, question)[0].text, order.text);
  assert.deepEqual(recallTurns([turn('我们没有使用 Kafka。'), ...recent], 6, question), []);
  assert.deepEqual(recallTurns([other, ...turns], 6, question), []);
  assert.deepEqual(recallTurns([...turns, other], 6, question), []);
  assert.equal(recallTurns([other, ...turns, turn('订单系统呢？')], 6, question)[0].text, order.text);
  assert.equal(recallTurns([turn('We chose Kafka.'), ...recent], 6, 'Why did you choose it?')[0].text, 'We chose Kafka.');
  const prompt = enabled => buildOutputRequests({ mode: 'answerThis', text: question, transcript: turns,
    settings: { recallEarlierTurns: enabled } })[1].turns[0].text;
  assert.match(prompt(true), /5000/);
  assert.doesNotMatch(prompt(false), /5000/);
});
