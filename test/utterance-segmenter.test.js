const assert = require('node:assert/strict');
const test = require('node:test');
const { UtteranceSegmenter } = require('../src/utterance-segmenter');

const FRAME_SAMPLES = 480;
const FRAME_BYTES = FRAME_SAMPLES * 2;

function frame(amplitude) {
  const buffer = Buffer.alloc(FRAME_BYTES);
  for (let offset = 0; offset < buffer.length; offset += 2) buffer.writeInt16LE(amplitude, offset);
  return buffer;
}

function pushFrames(segmenter, amplitude, count) {
  for (let index = 0; index < count; index += 1) segmenter.push(frame(amplitude));
}

test('includes pre-roll and emits after the configured trailing silence', () => {
  const utterances = [];
  const speechStates = [];
  const segmenter = new UtteranceSegmenter({
    channel: 'you',
    onSpeechState: (_channel, speaking) => speechStates.push(speaking),
    onUtterance: (_channel, pcm) => utterances.push(pcm)
  });

  pushFrames(segmenter, 0, 10);
  pushFrames(segmenter, 1200, 8);
  pushFrames(segmenter, 0, 18);

  assert.equal(utterances.length, 1);
  assert.ok(utterances[0].length >= FRAME_BYTES * 30);
  assert.deepEqual(speechStates, [true, false]);
});

test('flushes a final active utterance when capture stops', () => {
  const utterances = [];
  const segmenter = new UtteranceSegmenter({
    channel: 'them',
    onUtterance: (_channel, pcm) => utterances.push(pcm)
  });
  pushFrames(segmenter, 1000, 8);
  segmenter.stop();
  assert.equal(utterances.length, 1);
  assert.ok(utterances[0].length >= FRAME_BYTES * 8);
});

test('a short burst is cancelled: speech states [true, false] and no utterance emitted', () => {
  const utterances = [];
  const speechStates = [];
  const segmenter = new UtteranceSegmenter({
    channel: 'them',
    onSpeechState: (_channel, speaking) => speechStates.push(speaking),
    onUtterance: (_channel, pcm) => utterances.push(pcm)
  });

  pushFrames(segmenter, 0, 10);
  pushFrames(segmenter, 1200, 2); // shorter than the default minSpeechFrames (4)
  pushFrames(segmenter, 0, 20); // past silenceFrames (15), confirms the cancel

  assert.deepEqual(speechStates, [true, false]);
  assert.equal(utterances.length, 0);

  // A real utterance right after is still captured normally.
  pushFrames(segmenter, 1200, 8);
  pushFrames(segmenter, 0, 18);

  assert.equal(utterances.length, 1);
  assert.deepEqual(speechStates, [true, false, true, false]);
});

test('splits long speech into bounded segments with overlap', () => {
  const utterances = [];
  const segmenter = new UtteranceSegmenter({
    channel: 'you',
    preRollMs: 60,
    minUtteranceMs: 30,
    maxUtteranceMs: 300,
    overlapMs: 60,
    onUtterance: (_channel, pcm) => utterances.push(pcm)
  });
  pushFrames(segmenter, 1000, 24);
  segmenter.stop();

  assert.ok(utterances.length >= 3);
  assert.equal(utterances[0].length, FRAME_BYTES * 10);
  assert.equal(utterances[1].length, FRAME_BYTES * 10);
  assert.ok(utterances.every((pcm) => pcm.length <= FRAME_BYTES * 10));
});

function earlyHarness(vadOptions) {
  const events = [];
  const segmenter = new UtteranceSegmenter({
    channel: 'them',
    vadOptions,
    onEarlyUtterance: (_channel, pcm) => events.push(['early', pcm.length]),
    onEarlyDiscard: () => events.push(['discard']),
    onUtterance: (_channel, pcm, { sameAsEarly }) => events.push(['final', pcm.length, sameAsEarly])
  });
  return { segmenter, events };
}

test('hands the utterance over early at a short pause, then marks the final one as the same speech', () => {
  const { segmenter, events } = earlyHarness({ pauseFrames: 8 });
  pushFrames(segmenter, 0, 10);
  pushFrames(segmenter, 1200, 8);
  pushFrames(segmenter, 0, 18);
  assert.deepEqual(events.map(([kind, , same]) => [kind, same]), [['early', undefined], ['final', true]]);
  assert.ok(events[0][1] < events[1][1], 'the early copy is the speech so far');
});

test('speech resuming after the early hand-over discards it', () => {
  const { segmenter, events } = earlyHarness({ pauseFrames: 8 });
  pushFrames(segmenter, 1200, 8);
  pushFrames(segmenter, 0, 9);
  pushFrames(segmenter, 1200, 4);
  pushFrames(segmenter, 0, 18);
  assert.deepEqual(events.map(([kind, , same]) => [kind, same]), [
    ['early', undefined], ['discard', undefined], ['early', undefined], ['final', true]
  ]);
});

test('no early hand-over unless short pauses are requested', () => {
  const { segmenter, events } = earlyHarness({});
  pushFrames(segmenter, 1200, 8);
  pushFrames(segmenter, 0, 18);
  assert.deepEqual(events.map(([kind, , same]) => [kind, same]), [['final', false]]);
});

test('an utterance that ends and the next that starts within one pushed chunk are both kept', () => {
  const utterances = [];
  const segmenter = new UtteranceSegmenter({
    channel: 'them',
    onUtterance: (_channel, pcm) => utterances.push(pcm.length)
  });
  pushFrames(segmenter, 1200, 10);
  pushFrames(segmenter, 0, 14);
  // One chunk: the last silent frame that confirms the end, then the next words.
  segmenter.push(Buffer.concat([frame(0), frame(1200), frame(1200), frame(1200), frame(1200)]));
  pushFrames(segmenter, 1200, 6);
  pushFrames(segmenter, 0, 18);
  assert.equal(utterances.length, 2);
  assert.ok(utterances[1] >= FRAME_BYTES * 10, 'the second utterance keeps its first words');
});

test('chunks that do not line up with speech frames still segment normally', () => {
  const utterances = [];
  const segmenter = new UtteranceSegmenter({
    channel: 'them',
    onUtterance: (_channel, pcm) => utterances.push(pcm.length)
  });
  const audio = Buffer.concat([...Array(10).fill(frame(0)), ...Array(10).fill(frame(1200)), ...Array(20).fill(frame(0))]);
  for (let offset = 0; offset < audio.length; offset += 1600) segmenter.push(audio.subarray(offset, offset + 1600));
  assert.equal(utterances.length, 1);
});
