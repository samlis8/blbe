const { AdaptiveVAD, AudioRingBuffer } = require('./vad');

const DEFAULT_SAMPLE_RATE = 16000;
const PCM_BYTES_PER_SAMPLE = 2;
const DEFAULT_PRE_ROLL_MS = 300;
const DEFAULT_MIN_UTTERANCE_MS = 180;
const DEFAULT_MAX_UTTERANCE_MS = 25000;
const DEFAULT_OVERLAP_MS = 300;

class UtteranceSegmenter {
  /** Segment one PCM channel into bounded utterances without writing audio to disk. */
  constructor({
    channel,
    sampleRate = DEFAULT_SAMPLE_RATE,
    preRollMs = DEFAULT_PRE_ROLL_MS,
    minUtteranceMs = DEFAULT_MIN_UTTERANCE_MS,
    maxUtteranceMs = DEFAULT_MAX_UTTERANCE_MS,
    overlapMs = DEFAULT_OVERLAP_MS,
    vadOptions = {},
    onSpeechState = () => {},
    onUtterance = () => {},
    onEarlyUtterance = () => {},
    onEarlyDiscard = () => {}
  }) {
    if (!channel) throw new Error('UtteranceSegmenter requires a channel.');
    this.channel = channel;
    this.sampleRate = sampleRate;
    this.minimumBytes = this._millisecondsToBytes(minUtteranceMs);
    this.maximumBytes = this._millisecondsToBytes(maxUtteranceMs);
    this.overlapBytes = this._millisecondsToBytes(overlapMs);
    this.onSpeechState = onSpeechState;
    this.onUtterance = onUtterance;
    this.onEarlyUtterance = onEarlyUtterance;
    this.onEarlyDiscard = onEarlyDiscard;
    // 'none' | 'due' (a short pause started this push) | 'sent' (the early copy is still valid)
    this.early = 'none';
    this.ringBuffer = new AudioRingBuffer(preRollMs, sampleRate);
    this.utteranceChunks = [];
    this.utteranceBytes = 0;
    this.collecting = false;
    // Audio is handled one speech-detector frame at a time, so an end and the next start
    // never land in the same step; a partial frame waits for the next push.
    this.pendingAudio = Buffer.alloc(0);
    this.endedDuringFrame = false;
    this.canceledDuringFrame = false;

    this.vad = new AdaptiveVAD({
      sampleRate,
      ...vadOptions,
      onSpeechStart: () => this._beginUtterance(),
      onSpeechEnd: (durationMs, silenceMs) => this._requestUtteranceEnd(durationMs, silenceMs),
      onSpeechCancel: () => this._cancelUtterance(),
      onPause: () => { this.early = 'due'; },
      onResume: () => this._discardEarly()
    });
  }

  push(pcm) {
    const chunk = Buffer.from(pcm || []);
    if (chunk.length < PCM_BYTES_PER_SAMPLE) return;
    if (chunk.length % PCM_BYTES_PER_SAMPLE !== 0) {
      throw new Error('PCM chunks must contain complete 16-bit samples.');
    }

    const audio = Buffer.concat([this.pendingAudio, chunk]);
    const frameBytes = this.vad.frameSize * PCM_BYTES_PER_SAMPLE;
    let offset = 0;
    for (; offset + frameBytes <= audio.length; offset += frameBytes) {
      this._pushFrame(audio.subarray(offset, offset + frameBytes));
    }
    this.pendingAudio = Buffer.from(audio.subarray(offset));
  }

  _pushFrame(frame) {
    this.endedDuringFrame = false;
    this.canceledDuringFrame = false;
    const wasCollecting = this.collecting;

    if (!wasCollecting) this.ringBuffer.write(frame);
    this.vad.processChunk(frame);

    // A frame that triggered speech start is already present in the pre-roll.
    // A frame that triggered a cancel already had its utterance dropped.
    if (wasCollecting && !this.canceledDuringFrame) this._appendChunk(frame);
    if (this.early === 'due') this._handOverEarly();
    if (this.endedDuringFrame) this._finalizeUtterance();
  }

  stop() {
    if (this.collecting) this._finalizeUtterance();
    this.reset();
  }

  reset() {
    this.collecting = false;
    this.pendingAudio = Buffer.alloc(0);
    this.endedDuringFrame = false;
    this.canceledDuringFrame = false;
    this.early = 'none';
    this.utteranceChunks = [];
    this.utteranceBytes = 0;
    this.ringBuffer.clear();
    this.vad.reset();
  }

  _beginUtterance() {
    this.collecting = true;
    const preRoll = this.ringBuffer.read();
    this.utteranceChunks = preRoll.length ? [Buffer.from(preRoll)] : [];
    this.utteranceBytes = preRoll.length;
    this.ringBuffer.clear();
    this.onSpeechState(this.channel, true);
  }

  _requestUtteranceEnd(durationMs, silenceMs) {
    this.endedDuringFrame = true;
    this.onSpeechState(this.channel, false, durationMs, silenceMs);
  }

  // A burst too short to count as speech: drop the partial utterance without emitting it.
  _cancelUtterance() {
    this.collecting = false;
    this.endedDuringFrame = false;
    this.canceledDuringFrame = true;
    this.utteranceChunks = [];
    this.utteranceBytes = 0;
    this.ringBuffer.clear();
    this.onSpeechState(this.channel, false, 0);
  }

  // The speaker paused: transcribe what they said so far, before the end is confirmed.
  _handOverEarly() {
    this.early = 'sent';
    this.onEarlyUtterance(this.channel, Buffer.concat(this.utteranceChunks, this.utteranceBytes));
  }

  _discardEarly() {
    if (this.early === 'sent') this.onEarlyDiscard(this.channel);
    this.early = 'none';
  }

  // Time O(n), space O(n) at each 25-second boundary; regular pushes are O(1).
  _appendChunk(chunk) {
    this.utteranceChunks.push(chunk);
    this.utteranceBytes += chunk.length;

    while (this.utteranceBytes >= this.maximumBytes) {
      this._discardEarly();
      const combined = Buffer.concat(this.utteranceChunks, this.utteranceBytes);
      this._emit(combined.subarray(0, this.maximumBytes));
      const nextStart = Math.max(0, this.maximumBytes - this.overlapBytes);
      const remainder = Buffer.from(combined.subarray(nextStart));
      this.utteranceChunks = remainder.length ? [remainder] : [];
      this.utteranceBytes = remainder.length;
    }
  }

  _finalizeUtterance() {
    if (!this.collecting) return;
    const utterance = Buffer.concat(this.utteranceChunks, this.utteranceBytes);
    // Only silence followed the early copy, so it holds the same speech.
    const sameAsEarly = this.early === 'sent';
    this.early = 'none';
    if (utterance.length >= this.minimumBytes) this._emit(utterance, sameAsEarly);
    this.collecting = false;
    this.endedDuringFrame = false;
    this.utteranceChunks = [];
    this.utteranceBytes = 0;
    this.ringBuffer.clear();
  }

  _emit(pcm, sameAsEarly = false) {
    this.onUtterance(this.channel, Buffer.from(pcm), { sameAsEarly });
  }

  _millisecondsToBytes(durationMs) {
    return Math.floor(this.sampleRate * PCM_BYTES_PER_SAMPLE * durationMs / 1000);
  }
}

module.exports = {
  UtteranceSegmenter,
  DEFAULT_SAMPLE_RATE,
  DEFAULT_PRE_ROLL_MS,
  DEFAULT_MIN_UTTERANCE_MS,
  DEFAULT_MAX_UTTERANCE_MS,
  DEFAULT_OVERLAP_MS
};
