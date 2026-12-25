const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../renderer/settings/health-audio.js'), 'utf8');
const load = () => import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

test('cancel settles immediately and stops a media stream returned after cancellation', async () => {
  const { createHealthAudioCapture } = await load();
  let grant, stopped = 0;
  const capture = createHealthAudioCapture({mediaDevices:{getUserMedia:()=>new Promise(r=>grant=r)}});
  const result = capture.capture('you');
  capture.stop();
  assert.equal((await result).cancelled, true);
  grant({getTracks:()=>[{stop(){stopped++;}}]});
  await new Promise(r=>setImmediate(r));
  assert.equal(stopped,1);
});

test('permission errors are separate from silence and an audio track with no PCM is not sound', async () => {
  const { createHealthAudioCapture } = await load();
  const denied = createHealthAudioCapture({mediaDevices:{getUserMedia:async()=>{throw Object.assign(new Error('denied'),{name:'NotAllowedError'});}}});
  assert.equal((await denied.capture('you')).errorName, 'NotAllowedError');
  let finish, stopped=0, closed=0, cleared=0;
  const node=()=>({connect(){},disconnect(){},gain:{value:1}});
  class Context {createMediaStreamSource(){return node();}createScriptProcessor(){return node();}createGain(){return node();}close(){closed++;}}
  const track={stop(){stopped++;}};
  const capture=createHealthAudioCapture({mediaDevices:{getUserMedia:async()=>({getTracks:()=>[track],getAudioTracks:()=>[track],getVideoTracks:()=>[]})},AudioContext:Context,MediaStream:class{},setTimer(fn){finish=fn;return 1;},clearTimer(){cleared++;}});
  const result=capture.capture('you');await new Promise(r=>setImmediate(r));finish();
  assert.equal((await result).activeFrames,0);assert.equal((await result).arrayBuffer.byteLength,0);
  assert.equal(stopped,1);assert.equal(closed,1);assert.equal(cleared,1);
});

test('microphone finishes after speech and 600ms silence; pauses, noise and system audio do not finish early', async () => {
  const { createHealthAudioCapture } = await load();
  for (const channel of ['you', 'them']) {
    let processor, deadline, stopped = 0, resolved = false;
    const node = () => ({ connect() {}, disconnect() {}, gain: {} });
    class Context {
      sampleRate = 16000;
      createMediaStreamSource() { return node(); }
      createScriptProcessor() { processor = node(); return processor; }
      createGain() { return node(); }
      close() {}
    }
    const track = { stop() { stopped++; } };
    const stream = { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
    const capture = createHealthAudioCapture({ mediaDevices: { getUserMedia: async () => stream, getDisplayMedia: async () => stream },
      AudioContext: Context, MediaStream: class {}, setTimer(fn) { deadline = fn; return 1; }, clearTimer() {} });
    const pending = capture.capture(channel, 10000).then(value => { resolved = true; return value; });
    await new Promise(setImmediate);
    const frame = level => processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(2048).fill(level) } });
    for (let i = 0; i < 20; i++) frame(0);
    frame(.01);
    for (let i = 0; i < 5; i++) frame(0);
    await Promise.resolve();
    assert.equal(resolved, false, 'initial silence and one brief noise do not finish capture');
    frame(.01); frame(.01);
    frame(0); frame(0);
    await Promise.resolve();
    assert.equal(resolved, false, 'short pauses do not finish capture');
    frame(.01);
    for (let i = 0; i < 5; i++) frame(0);
    await Promise.resolve();
    assert.equal(resolved, channel === 'you');
    if (channel === 'them') deadline();
    const result = await pending;
    assert.equal(result.activeFrames, 4);
    assert.equal(stopped, 1);
    assert.ok(result.arrayBuffer.byteLength > 0);
  }
});


test('capture timing excludes time spent granting microphone permission', async () => {
  const { createHealthAudioCapture } = await load();
  let time = 0, grant, deadline, started = 0;
  const node = () => ({ connect() {}, disconnect() {}, gain: {} });
  class Context { createMediaStreamSource() { return node(); } createScriptProcessor() { return node(); } createGain() { return node(); } close() {} }
  const track = { stop() {} };
  const capture = createHealthAudioCapture({ now: () => time,
    mediaDevices: { getUserMedia: () => new Promise(resolve => { grant = resolve; }) },
    AudioContext: Context, MediaStream: class {}, setTimer: fn => { deadline = fn; }, clearTimer() {} });
  const pending = capture.capture('you', 10000, () => { started++; });
  assert.equal(started, 0);
  time = 60000;
  grant({ getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] });
  await new Promise(setImmediate);
  assert.equal(started, 1, 'countdown starts only after media permission and setup');
  time = 62000; deadline();
  assert.equal((await pending).captureElapsedMs, 2000);
});
