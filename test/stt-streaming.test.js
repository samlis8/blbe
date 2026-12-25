const test = require('node:test');
const assert = require('node:assert/strict');
const { OpenAIRealtimeSTT, DeepgramStreamingSTT, createStreamingSTT } = require('../src/stt-streaming');

test('selected OpenAI STT is a streaming session and disconnect cancels a pending reconnect', async () => {
  const streaming = createStreamingSTT({ sttProvider: 'openai', apiKeys: { openai: 'key' } }, 'health', {
    onTranscript() {}, onInterim() {}, onError() {}, onStatusChange() {}
  });
  assert.equal(streaming.type, 'streaming');
  assert.equal(streaming.provider, 'openai-realtime');

  const session = new OpenAIRealtimeSTT('key');
  session._reconnectDelay = 1;
  let reconnects = 0;
  session.connect = async () => { reconnects += 1; };
  session._attemptReconnect();
  session.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(reconnects, 0);
});

test('Deepgram disconnect cancels a pending reconnect', async () => {
  const session = new DeepgramStreamingSTT('key');
  session._reconnectDelay = 1;
  let reconnects = 0;
  session.connect = async () => { reconnects += 1; };
  session._attemptReconnect();
  session.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(reconnects, 0);
});

test('OpenAI streaming commits diagnostic audio after its transcription session is ready', () => {
  const sent = [];
  const session = new OpenAIRealtimeSTT('key');
  session.ws = { readyState: 1, send: (payload) => sent.push(JSON.parse(payload)) };
  session.finishAudio();
  assert.equal(sent.length, 0);
  session._handleEvent({ type: 'session.updated' });
  assert.deepEqual(sent, [{ type: 'input_audio_buffer.commit' }]);
});

test('Deepgram buffers audio while reconnecting and flushes it after the socket opens', () => {
  const sent = [];
  const session = new DeepgramStreamingSTT('key');
  session.ws = { readyState: 0 };
  session.sendAudio(Buffer.from([1, 2, 3, 4]));
  assert.equal(session._pendingAudio.length, 1);

  session.ws = { readyState: 1, send: (chunk) => sent.push(chunk) };
  session._flushPendingAudio();
  assert.deepEqual(sent, [Buffer.from([1, 2, 3, 4])]);
  assert.equal(session._pendingAudio.length, 0);
});

test('Deepgram clears queued reconnect audio when stopped', () => {
  const session = new DeepgramStreamingSTT('key');
  session.ws = { readyState: 0, close() {} };
  session.sendAudio(Buffer.from([1, 2, 3, 4]));
  session.disconnect();
  assert.equal(session._pendingAudio.length, 0);
});
