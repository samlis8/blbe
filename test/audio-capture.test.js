const test = require('node:test');
const assert = require('node:assert/strict');

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function stream(audio = true) {
  const tracks = [{ stopped: false, stop() { this.stopped = true; } }];
  return {
    getAudioTracks: () => audio ? tracks : [],
    getVideoTracks: () => [],
    getTracks: () => tracks
  };
}

test('a stopped startup closes a microphone that resolves late and cannot emit into the next session', async () => {
  const previousNavigator = global.navigator;
  const first = deferred();
  const second = deferred();
  const previousAudioContext = global.AudioContext;
  const previousWorkletNode = global.AudioWorkletNode;
  let worklet;
  let getUserMediaCalls = 0;
  Object.defineProperty(global, 'navigator', {
    configurable: true,
    value: { mediaDevices: {
      getUserMedia: () => (++getUserMediaCalls === 1 ? first.promise : second.promise),
      getDisplayMedia: async () => stream(false)
    } }
  });
  global.AudioContext = class {
    constructor() { this.audioWorklet = { addModule: async () => {} }; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    close() {}
  };
  global.AudioWorkletNode = class {
    constructor() { this.port = {}; worklet = this; }
    disconnect() {}
  };
  const { createAudioCapture } = await import('../renderer/panel/audio-capture.js');
  const pcm = [];
  const capture = createAudioCapture({
    platform: 'darwin', onMicPcm: (data, sessionId) => pcm.push({ data, sessionId }),
    onSystemPcm: () => {}, onError: () => {}, log: () => {}
  });

  const firstStart = capture.start(1);
  capture.stop();
  const stale = stream();
  first.resolve(stale);
  await firstStart;
  assert.equal(stale.getTracks()[0].stopped, true);
  assert.deepEqual(pcm, []);

  capture.stop();
  const secondStart = capture.start(2);
  const current = stream();
  second.resolve(current);
  await secondStart;
  assert.equal(current.getTracks()[0].stopped, false);
  worklet.port.onmessage({ data: 'new PCM' });
  assert.deepEqual(pcm, [{ data: 'new PCM', sessionId: 2 }]);
  capture.stop();
  assert.equal(current.getTracks()[0].stopped, true);

  if (previousNavigator === undefined) delete global.navigator;
  else Object.defineProperty(global, 'navigator', { configurable: true, value: previousNavigator });
  if (previousAudioContext === undefined) delete global.AudioContext;
  else global.AudioContext = previousAudioContext;
  if (previousWorkletNode === undefined) delete global.AudioWorkletNode;
  else global.AudioWorkletNode = previousWorkletNode;
});
