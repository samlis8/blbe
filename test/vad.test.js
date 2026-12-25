const assert = require('node:assert/strict');
const test = require('node:test');
const { AdaptiveVAD } = require('../src/vad');

const FRAME_SAMPLES = 480; // 30ms @ 16kHz, matches AdaptiveVAD's default frame size
const FRAME_BYTES = FRAME_SAMPLES * 2;

function frame(amplitude) {
  const buffer = Buffer.alloc(FRAME_BYTES);
  for (let offset = 0; offset < buffer.length; offset += 2) buffer.writeInt16LE(amplitude, offset);
  return buffer;
}

function pushFrames(vad, amplitude, count) {
  for (let index = 0; index < count; index += 1) vad.processChunk(frame(amplitude));
}

function harness() {
  const starts = [];
  const ends = [];
  const cancels = [];
  const vad = new AdaptiveVAD({
    onSpeechStart: () => starts.push(true),
    onSpeechEnd: (durationMs) => ends.push(durationMs),
    onSpeechCancel: () => cancels.push(true)
  });
  return { vad, starts, ends, cancels };
}

test('a burst shorter than minSpeechFrames is cancelled, not emitted as an utterance', () => {
  const { vad, starts, ends, cancels } = harness();

  pushFrames(vad, 3000, 2); // shorter than the default minSpeechFrames (4)
  pushFrames(vad, 0, 20); // well past silenceFrames (15), confirms the end

  assert.equal(starts.length, 1);
  assert.equal(cancels.length, 1);
  assert.equal(ends.length, 0);
});

test('a speech stretch at or above minSpeechFrames ends normally, no cancel', () => {
  const { vad, starts, ends, cancels } = harness();

  pushFrames(vad, 3000, 10); // well above the default minSpeechFrames (4)
  pushFrames(vad, 0, 20);

  assert.equal(starts.length, 1);
  assert.equal(ends.length, 1);
  assert.equal(ends[0], 300); // 10 frames * 30ms
  assert.equal(cancels.length, 0);
});

function pauseHarness(pauseFrames) {
  const events = [];
  const vad = new AdaptiveVAD({
    pauseFrames,
    onSpeechStart: () => events.push('start'),
    onSpeechEnd: () => events.push('end'),
    onSpeechCancel: () => events.push('cancel'),
    onPause: () => events.push('pause'),
    onResume: () => events.push('resume')
  });
  return { vad, events };
}

test('reports a short pause before the end, and speech resuming after it', () => {
  const { vad, events } = pauseHarness(8);
  pushFrames(vad, 3000, 10);
  pushFrames(vad, 0, 9);
  pushFrames(vad, 3000, 5);
  pushFrames(vad, 0, 20);
  assert.deepEqual(events, ['start', 'pause', 'resume', 'pause', 'end']);
});

test('a silence shorter than the pause resumes without a pause event', () => {
  const { vad, events } = pauseHarness(8);
  pushFrames(vad, 3000, 10);
  pushFrames(vad, 0, 5);
  pushFrames(vad, 3000, 5);
  pushFrames(vad, 0, 20);
  assert.deepEqual(events, ['start', 'pause', 'end']);
});

test('no pause events for a click or when pauses are not requested', () => {
  const click = pauseHarness(8);
  pushFrames(click.vad, 3000, 2);
  pushFrames(click.vad, 0, 20);
  assert.deepEqual(click.events, ['start', 'cancel']);

  const plain = pauseHarness(undefined);
  pushFrames(plain.vad, 3000, 10);
  pushFrames(plain.vad, 0, 20);
  assert.deepEqual(plain.events, ['start', 'end']);
});

test('a soft sound after the pause counts as speaking again', () => {
  const { vad, events } = pauseHarness(8);
  pushFrames(vad, 3000, 10);
  pushFrames(vad, 0, 9);
  pushFrames(vad, 200, 3); // above the silence level, below the speech-start level
  pushFrames(vad, 0, 20);
  assert.deepEqual(events, ['start', 'pause', 'resume', 'end']);
});
