const assert = require('node:assert/strict');
const test = require('node:test');
const { SegmentedTranscriber, classifyError } = require('../src/segmented-transcriber');

test('a one-at-a-time session serializes both channels', async () => {
  let activeInferences = 0;
  let maximumConcurrency = 0;
  const transcribedChannels = [];
  const transcripts = [];
  const fakeSession = {
    startCalls: 0,
    stopCalls: 0,
    async start() { this.startCalls += 1; },
    async transcribe(pcm) {
      activeInferences += 1;
      maximumConcurrency = Math.max(maximumConcurrency, activeInferences);
      await new Promise((resolve) => setImmediate(resolve));
      activeInferences -= 1;
      return pcm.toString();
    },
    abortInferences() {},
    async stop() { this.stopCalls += 1; }
  };

  const transcriber = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => fakeSession,
    segmenterFactory: (options) => ({
      push(pcm) {
        transcribedChannels.push(options.channel);
        options.onUtterance(options.channel, Buffer.from(pcm));
      },
      stop() {}
    }),
    onTranscript: (channel, text) => transcripts.push({ channel, text })
  });

  await transcriber.start();
  transcriber.push('you', Buffer.from('first'));
  transcriber.push('them', Buffer.from('second'));
  await transcriber.idle();
  await transcriber.stop();

  assert.equal(fakeSession.startCalls, 1);
  assert.equal(fakeSession.stopCalls, 1);
  assert.equal(maximumConcurrency, 1);
  assert.deepEqual(transcribedChannels, ['you', 'them']);
  assert.deepEqual(transcripts, [
    { channel: 'you', text: 'first' },
    { channel: 'them', text: 'second' }
  ]);
});

test('bounds shutdown drain time before aborting an in-flight inference', async () => {
  let rejectInference;
  const stopOptions = [];
  const reportedErrors = [];
  let abortCalls = 0;
  let transcribeCalls = 0;
  const fakeSession = {
    async start() {},
    async transcribe() {
      transcribeCalls += 1;
      return new Promise((_resolve, reject) => { rejectInference = reject; });
    },
    abortInferences() {
      abortCalls += 1;
      rejectInference(new Error('inference aborted'));
    },
    async stop(options) { stopOptions.push(options); }
  };
  const transcriber = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => fakeSession,
    segmenterFactory: (options) => ({
      push(pcm) { options.onUtterance(options.channel, Buffer.from(pcm)); },
      stop() {}
    }),
    drainTimeoutMs: 0,
    onError: (error) => reportedErrors.push(error)
  });

  await transcriber.start();
  transcriber.push('you', Buffer.from('pending'));
  transcriber.push('them', Buffer.from('discard me'));
  await transcriber.stop();
  await transcriber.idle();

  assert.equal(abortCalls, 1);
  assert.equal(transcribeCalls, 1);
  assert.deepEqual(reportedErrors, []);
  assert.deepEqual(stopOptions, [{ force: true }]);
});

test('drops silent-audio hallucinations before they reach the transcript', async () => {
  const transcripts = [];
  const transcriber = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => ({
      async start() {},
      async transcribe(pcm) { return pcm.toString(); },
      abortInferences() {},
      async stop() {}
    }),
    segmenterFactory: (options) => ({
      push(pcm) { options.onUtterance(options.channel, Buffer.from(pcm)); },
      stop() {}
    }),
    onTranscript: (channel, text) => transcripts.push(text)
  });

  await transcriber.start();
  transcriber.push('them', Buffer.from('谢谢观看。'));
  transcriber.push('them', Buffer.from('说说你的项目？'));
  await transcriber.idle();
  await transcriber.stop();

  assert.deepEqual(transcripts, ['说说你的项目？']);
});

function concurrentHarness(transcribe) {
  const calls = [];
  const transcripts = [];
  const segmenters = {};
  const transcriber = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => ({
      concurrent: true,
      async start() {},
      transcribe(pcm, options) { calls.push(pcm.length > 64 ? `${pcm.length} bytes` : pcm.toString()); return transcribe(pcm.toString(), options); },
      abortInferences() {},
      async stop() {}
    }),
    segmenterFactory: (options) => {
      segmenters[options.channel] = options;
      return { push(pcm) { options.onUtterance(options.channel, Buffer.from(pcm), { sameAsEarly: false }); }, stop() {} };
    },
    onTranscript: (channel, text) => transcripts.push({ channel, text })
  });
  return { transcriber, calls, transcripts, segmenters };
}

test('a concurrent session transcribes both channels at once', async () => {
  const pending = [];
  const { transcriber, transcripts } = concurrentHarness((text) => new Promise((resolve) => pending.push(() => resolve(text))));
  await transcriber.start();
  transcriber.push('you', Buffer.from('嗯好的'));
  transcriber.push('them', Buffer.from('你为什么离职？'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pending.length, 2, 'the interviewer does not wait behind my own utterance');
  pending[1]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(transcripts, [{ channel: 'them', text: '你为什么离职？' }]);
  pending[0]();
  await transcriber.idle();
});

test('asks only the interviewer channel for early copies, and only on a concurrent session', async () => {
  const concurrent = concurrentHarness(async (text) => text);
  await concurrent.transcriber.start();
  assert.equal(concurrent.segmenters.them.vadOptions.pauseFrames, 8);
  assert.equal(concurrent.segmenters.you.vadOptions.pauseFrames, undefined);

  const options = [];
  const serial = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => ({ async start() {}, async transcribe() { return ''; }, abortInferences() {}, async stop() {} }),
    segmenterFactory: (segmenterOptions) => { options.push(segmenterOptions.vadOptions.pauseFrames); return { push() {}, stop() {} }; }
  });
  await serial.start();
  assert.deepEqual(options, [undefined, undefined]);
});

test('reuses the early transcript when only silence followed', async () => {
  const { transcriber, calls, transcripts, segmenters } = concurrentHarness(async (text) => `text:${text}`);
  await transcriber.start();
  segmenters.them.onEarlyUtterance('them', Buffer.from('early'));
  segmenters.them.onUtterance('them', Buffer.from('final'), { sameAsEarly: true });
  await transcriber.idle();
  assert.deepEqual(calls, ['early']);
  assert.deepEqual(transcripts, [{ channel: 'them', text: 'text:early' }]);
});

test('transcribes the final utterance when the early copy was discarded or failed', async () => {
  const { transcriber, calls, transcripts, segmenters } = concurrentHarness(async (text) => {
    if (text === 'broken') throw new Error('network');
    return `text:${text}`;
  });
  await transcriber.start();
  segmenters.them.onEarlyUtterance('them', Buffer.from('early'));
  segmenters.them.onEarlyDiscard('them');
  segmenters.them.onUtterance('them', Buffer.from('final'), { sameAsEarly: false });
  await transcriber.idle();
  segmenters.them.onEarlyUtterance('them', Buffer.from('broken'));
  segmenters.them.onUtterance('them', Buffer.from('retry'), { sameAsEarly: true });
  await transcriber.idle();
  assert.deepEqual(calls, ['early', 'final', 'broken', 'retry']);
  assert.deepEqual(transcripts.map((t) => t.text), ['text:final', 'text:retry']);
});

test('a completed early failure never places its final utterance into backoff', async () => {
  const { transcriber, calls, transcripts, segmenters } = concurrentHarness(async (text) => {
    if (text === 'broken') throw new Error('network');
    return `text:${text}`;
  });
  await transcriber.start();
  segmenters.them.onEarlyUtterance('them', Buffer.from('broken'));
  await transcriber.idle();
  segmenters.them.onUtterance('them', Buffer.from('final'), { sameAsEarly: true });
  await transcriber.idle();

  assert.deepEqual(calls, ['broken', 'final']);
  assert.deepEqual(transcripts, [{ channel: 'them', text: 'text:final' }]);
});

test('a discarded early copy is cancelled', async () => {
  const signals = [];
  const { transcriber, segmenters } = concurrentHarness((_text, { signal } = {}) => {
    signals.push(signal);
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  });
  await transcriber.start();
  segmenters.them.onEarlyUtterance('them', Buffer.from('early'));
  segmenters.them.onEarlyDiscard('them');
  assert.equal(signals[0].aborted, true);
});

test('skips early copies of a long monologue', async () => {
  const { transcriber, calls, segmenters } = concurrentHarness(async () => 'text');
  await transcriber.start();
  const early = Buffer.alloc(16 * 16000 * 2);
  const final = Buffer.alloc(early.length + 960);
  segmenters.them.onEarlyUtterance('them', early);
  segmenters.them.onUtterance('them', final, { sameAsEarly: true });
  await transcriber.idle();
  assert.deepEqual(calls, [`${final.length} bytes`]);
});

function directSegmenterFactory(options) {
  return {
    push(pcm) { options.onUtterance(options.channel, Buffer.from(pcm), { sameAsEarly: false }); },
    stop() {},
    reset() {}
  };
}

test('a permanent transcription failure stops later utterances and marks the error fatal', async () => {
  let calls = 0;
  const errors = [];
  const transcriber = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => ({
      async start() {},
      async transcribe() {
        calls += 1;
        throw Object.assign(new Error('unauthorized'), { status: 401 });
      },
      abortInferences() {}, async stop() {}
    }),
    segmenterFactory: directSegmenterFactory,
    onError: (error) => errors.push(error)
  });

  await transcriber.start();
  transcriber.push('them', Buffer.from('first'));
  transcriber.push('them', Buffer.from('queued before the 401 is handled'));
  await transcriber.idle();
  transcriber.push('them', Buffer.from('after the 401'));
  await transcriber.idle();

  assert.equal(calls, 1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].fatal, true);
  assert.equal(errors[0].temporary, false);
  assert.equal(transcriber.acceptingAudio, false);
});

test('a 404 transcription failure is fatal because the configured endpoint or model is invalid', () => {
  assert.equal(classifyError({ status: 404, message: 'not found' }).fatal, true);
});

test('a permanent error during drain cancels the remaining queue and reports fatal once', async () => {
  let calls = 0;
  const errors = [];
  const transcriber = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => ({
      async start() {},
      async transcribe() {
        calls += 1;
        throw Object.assign(new Error('forbidden'), { status: 403 });
      },
      abortInferences() {}, async stop() {}
    }),
    segmenterFactory: directSegmenterFactory,
    drainTimeoutMs: 100,
    onError: (error) => errors.push(error)
  });

  await transcriber.start();
  transcriber.push('them', Buffer.from('first'));
  transcriber.push('them', Buffer.from('queued'));
  await transcriber.stop();

  assert.equal(calls, 1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].fatal, true);
});

test('a temporary error during drain cancels the remaining queue without entering backoff', async () => {
  let calls = 0;
  const errors = [];
  const transcriber = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => ({
      async start() {},
      async transcribe() {
        calls += 1;
        throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
      },
      abortInferences() {}, async stop() {}
    }),
    segmenterFactory: directSegmenterFactory,
    drainTimeoutMs: 100,
    onError: (error) => errors.push(error)
  });

  await transcriber.start();
  transcriber.push('them', Buffer.from('first'));
  transcriber.push('them', Buffer.from('queued'));
  await transcriber.stop();

  assert.equal(calls, 1);
  assert.deepEqual(errors, []);
});

test('a temporary failure drops audio during bounded backoff and accepts a later utterance', async () => {
  let clock = 0;
  let calls = 0;
  const errors = [];
  const transcripts = [];
  const transcriber = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => ({
      async start() {},
      async transcribe() {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error('rate limited'), { status: 429 });
        return 'recovered';
      },
      abortInferences() {}, async stop() {}
    }),
    segmenterFactory: directSegmenterFactory,
    transientBackoffMs: 100,
    now: () => clock,
    onError: (error) => errors.push(error),
    onTranscript: (_channel, text) => transcripts.push(text)
  });

  await transcriber.start();
  transcriber.push('them', Buffer.from('fails'));
  await transcriber.idle();
  transcriber.push('them', Buffer.from('during backoff'));
  await transcriber.idle();
  clock = 100;
  transcriber.push('them', Buffer.from('after backoff'));
  await transcriber.idle();

  assert.equal(calls, 2);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].temporary, true);
  assert.deepEqual(transcripts, ['recovered']);
});

test('rejects a new utterance when pending PCM reaches its configured limit', async () => {
  let release;
  let calls = 0;
  const statuses = [];
  const transcriber = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => ({
      async start() {},
      transcribe() {
        calls += 1;
        return new Promise((resolve) => { release = resolve; });
      },
      abortInferences() {}, async stop() {}
    }),
    segmenterFactory: directSegmenterFactory,
    maxPendingJobs: 8,
    maxPendingPcmBytes: 5,
    onStatus: (status) => statuses.push(status)
  });

  await transcriber.start();
  transcriber.push('them', Buffer.alloc(4));
  await new Promise(setImmediate);
  transcriber.push('them', Buffer.alloc(2));

  assert.equal(calls, 1);
  assert.ok(statuses.some((status) => status.status === 'backpressure'));
  release('first');
  await transcriber.idle();
});

test('rejects a new utterance when the pending job limit is reached', async () => {
  let release;
  let calls = 0;
  const statuses = [];
  const transcriber = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => ({
      async start() {},
      transcribe() {
        calls += 1;
        return new Promise((resolve) => { release = resolve; });
      },
      abortInferences() {}, async stop() {}
    }),
    segmenterFactory: directSegmenterFactory,
    maxPendingJobs: 1,
    maxPendingPcmBytes: 1024,
    onStatus: (status) => statuses.push(status)
  });

  await transcriber.start();
  transcriber.push('them', Buffer.alloc(4));
  transcriber.push('you', Buffer.alloc(4));

  assert.equal(calls, 1);
  assert.ok(statuses.some((status) => status.status === 'backpressure' && status.pending === 1));
  release('first');
  await transcriber.idle();
});

test('force stop releases queued PCM and settles idle even if an aborted request never resolves', async () => {
  let aborts = 0;
  const transcriber = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => ({
      async start() {},
      transcribe() { return new Promise(() => {}); },
      abortInferences() { aborts += 1; }, async stop() {}
    }),
    segmenterFactory: directSegmenterFactory
  });

  await transcriber.start();
  transcriber.push('them', Buffer.alloc(6400));
  transcriber.push('you', Buffer.alloc(3200));
  await new Promise(setImmediate);
  const activeJob = [...transcriber.jobs].find((job) => job.pcmBytes === 6400);
  await transcriber.forceStop();
  await transcriber.idle();

  assert.equal(aborts, 1);
  assert.equal(transcriber.pendingJobs, 0);
  assert.equal(transcriber.pendingPcmBytes, 0);
  assert.equal(activeJob.pcm, null, 'the scheduler releases its PCM reference after cancellation');
});

test('a restarted transcriber ignores a late result from its previous run', async () => {
  const pending = [];
  const transcripts = [];
  const transcriber = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => ({
      async start() {},
      transcribe() { return new Promise((resolve) => pending.push(resolve)); },
      abortInferences() {}, async stop() {}
    }),
    segmenterFactory: directSegmenterFactory,
    onTranscript: (_channel, text) => transcripts.push(text)
  });

  await transcriber.start();
  transcriber.push('them', Buffer.from('old'));
  await new Promise(setImmediate);
  await transcriber.forceStop();
  await transcriber.start();
  transcriber.push('them', Buffer.from('new'));
  await new Promise(setImmediate);
  pending[0]('old result');
  pending[1]('new result');
  await transcriber.idle();

  assert.deepEqual(transcripts, ['new result']);
});

test('force stop during startup prevents a late session start from accepting audio', async () => {
  let finishStart;
  let stops = 0;
  const transcriber = new SegmentedTranscriber({
    sessionOptions: {},
    sessionFactory: () => ({
      start() { return new Promise((resolve) => { finishStart = resolve; }); },
      async transcribe() { return 'late'; },
      abortInferences() {},
      async stop() { stops += 1; }
    }),
    segmenterFactory: directSegmenterFactory
  });

  const starting = transcriber.start();
  await new Promise(setImmediate);
  const stopping = transcriber.forceStop();
  finishStart();
  await Promise.all([starting, stopping]);

  assert.equal(transcriber.acceptingAudio, false);
  assert.equal(transcriber.segmenters.size, 0);
  assert.ok(stops >= 1);
});
