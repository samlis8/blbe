const test = require('node:test');
const assert = require('node:assert/strict');

const { createFeatureQueue, normalizeAsk } = require('../src/feature-queue');

test('accepts audio translation requests but rejects blank or typed translation requests', () => {
  assert.deepEqual(normalizeAsk({ mode: 'translate', text: 'Hello there.' }), { mode: 'translate', text: 'Hello there.', source: 'audio' });
  assert.equal(normalizeAsk({ mode: 'translate', text: '  ' }), null);
  assert.equal(normalizeAsk({ mode: 'translate', text: 'Hello', source: 'typed' }), null);
});

test('normalizes typed questions and rejects unsafe typed input', () => {
  assert.deepEqual(normalizeAsk({ mode: 'answerThis', text: '  手动问题  ', source: 'typed' }), { mode: 'answerThis', text: '手动问题', source: 'typed' });
  assert.equal(normalizeAsk({ mode: 'answerThis', text: '   ', source: 'typed' }), null);
  assert.equal(normalizeAsk({ mode: 'say', text: '问题', source: 'typed' }), null);
  assert.deepEqual(normalizeAsk({ mode: 'answerThis', text: '语音问题' }), { mode: 'answerThis', text: '语音问题', source: 'audio' });
});

test('preserves the explicit priority flag for a valid ask', () => {
  assert.deepEqual(normalizeAsk({ mode: 'answerThis', text: '最新问题', priority: true }),
    { mode: 'answerThis', text: '最新问题', source: 'audio', priority: true });
  assert.equal(normalizeAsk({ mode: 'answerThis', text: '最新问题', priority: 'true' }), null);
});

test('runs every ask in FIFO order and continues after a failure', async () => {
  const started = [];
  let releaseFirst;
  const first = new Promise((resolve) => { releaseFirst = resolve; });
  const queue = createFeatureQueue(async ({ text }) => {
    started.push(text);
    if (text === 'first') await first;
    if (text === 'broken') throw new Error('provider failed');
  });

  queue.enqueue({ text: 'first' });
  queue.enqueue({ text: 'broken' });
  queue.enqueue({ text: 'third' });
  assert.deepEqual(started, ['first']);
  releaseFirst();
  await queue.idle();
  assert.deepEqual(started, ['first', 'broken', 'third']);
});

test('reset drops pending work and starts the new generation without waiting for an abandoned run', async () => {
  const started = [];
  let releaseOld;
  const old = new Promise((resolve) => { releaseOld = resolve; });
  const queue = createFeatureQueue(async ({ text }) => {
    started.push(text);
    if (text === 'old') await old;
  });
  queue.enqueue({ text: 'old' });
  queue.enqueue({ text: 'discarded' });
  queue.reset();
  queue.enqueue({ text: 'new' });
  assert.deepEqual(started, ['old', 'new']);
  releaseOld();
  await queue.idle();
  assert.deepEqual(started, ['old', 'new']);
});

test('bounded queue rejects excess work without replacing accepted FIFO requests', async () => {
  let release;
  const seen = [];
  const queue = createFeatureQueue(async item => {
    seen.push(item.text);
    if (item.text === 'active') await new Promise(resolve => { release = resolve; });
  }, { maxPending: 2 });
  queue.enqueue({ text: 'active' });
  assert.equal(queue.enqueue({ text: 'one' }), 1);
  assert.equal(queue.enqueue({ text: 'two' }), 2);
  assert.equal(queue.enqueue({ text: 'excess' }), -1);
  release(); await queue.idle();
  assert.deepEqual(seen, ['active', 'one', 'two']);
  queue.enqueue({ text: 'after drain' }); await queue.idle();
  assert.equal(seen.at(-1), 'after drain');
});

test('priority replacement aborts the active run and drops obsolete queued work', async () => {
  const started = [];
  const current = [];
  let aborts = 0;
  let releaseOld;
  const queue = createFeatureQueue(async ({ text }, { isCurrent }) => {
    started.push(text);
    if (text === 'old') await new Promise((resolve) => { releaseOld = resolve; });
    current.push([text, isCurrent()]);
  }, { abortCurrent: () => { aborts += 1; } });
  queue.enqueue({ text: 'old' });
  queue.enqueue({ text: 'obsolete' });
  queue.enqueue({ text: 'latest', priority: true });
  releaseOld();
  await queue.idle();
  assert.equal(aborts, 1);
  assert.deepEqual(started, ['old', 'latest']);
  assert.deepEqual(current, [['latest', true], ['old', false]]);
});
