const { UtteranceSegmenter, DEFAULT_SAMPLE_RATE } = require('./utterance-segmenter');
const { looksLikeHallucination } = require('./stt');

const CHANNELS = Object.freeze(['you', 'them']);
const DEFAULT_DRAIN_TIMEOUT_MS = 15000;
const DEFAULT_MAX_PENDING_JOBS = 32;
const DEFAULT_MAX_PENDING_PCM_BYTES = 16 * 1024 * 1024;
const DEFAULT_TRANSIENT_BACKOFF_MS = 5000;
const EARLY_PAUSE_FRAMES = 8;
const EARLY_MAX_BYTES = 15 * DEFAULT_SAMPLE_RATE * 2;

function classifyError(error) {
  const status = Number(error?.status || error?.statusCode || error?.response?.status) || null;
  const code = String(error?.code || error?.error?.code || '').toUpperCase();
  const message = String(error?.message || '转写失败');
  const fatal = status === 401 || status === 403 || status === 404 || [
    'CONFIGURATION', 'LOCAL_MODEL', 'LOCAL_LANGUAGE', 'MISSING_API_KEY', 'MODEL_NOT_FOUND'
  ].includes(code);
  return { kind: fatal ? 'fatal' : 'temporary', fatal, temporary: !fatal, status, code, message };
}

function annotateError(error, details) {
  const annotated = error instanceof Error ? error : new Error(String(error || '转写失败'));
  annotated.transcription = details;
  annotated.fatal = details.fatal;
  annotated.temporary = details.temporary;
  return annotated;
}

class SegmentedTranscriber {
  /** Cut two PCM channels into utterances and schedule their transcription. */
  constructor({
    sessionOptions,
    sessionFactory,
    segmenterFactory = (options) => new UtteranceSegmenter(options),
    drainTimeoutMs = DEFAULT_DRAIN_TIMEOUT_MS,
    maxPendingJobs = DEFAULT_MAX_PENDING_JOBS,
    maxPendingPcmBytes = DEFAULT_MAX_PENDING_PCM_BYTES,
    transientBackoffMs = DEFAULT_TRANSIENT_BACKOFF_MS,
    now = () => Date.now(),
    onTranscript = () => {},
    onSpeechState = () => {},
    onStatus = () => {},
    onError = () => {}
  }) {
    this.session = sessionFactory({ ...sessionOptions, onState: onStatus });
    this.segmenterFactory = segmenterFactory;
    this.drainTimeoutMs = drainTimeoutMs;
    this.maxPendingJobs = maxPendingJobs;
    this.maxPendingPcmBytes = maxPendingPcmBytes;
    this.transientBackoffMs = transientBackoffMs;
    this.now = now;
    this.onTranscript = onTranscript;
    this.onSpeechState = onSpeechState;
    this.onStatus = onStatus;
    this.onError = onError;
    this.concurrent = this.session.concurrent === true;
    this.segmenters = new Map();
    this.early = new Map();
    this.queues = new Map();
    this.jobs = new Set();
    this.pendingJobs = 0;
    this.pendingPcmBytes = 0;
    this.acceptingAudio = false;
    this.draining = false;
    this.fatalError = null;
    this.cooldownUntil = 0;
    this.runId = 0;
  }

  async start() {
    const runId = ++this.runId;
    this._resetRunState();
    await this.session.start();
    if (runId !== this.runId) {
      await this.session.stop({ force: true });
      return;
    }
    for (const channel of CHANNELS) {
      const isRemoteAudio = channel === 'them';
      this.segmenters.set(channel, this.segmenterFactory({
        channel,
        vadOptions: {
          onsetThreshold: isRemoteAudio ? 200 : 220,
          offsetThreshold: isRemoteAudio ? 120 : 130,
          silenceFrames: isRemoteAudio ? 20 : 18,
          pauseFrames: this.concurrent && isRemoteAudio ? EARLY_PAUSE_FRAMES : undefined
        },
        onSpeechState: (speechChannel, speaking, durationMs) => this.onSpeechState(speechChannel, speaking, durationMs),
        onUtterance: (utteranceChannel, pcm, meta) => this._enqueue(utteranceChannel, pcm, meta),
        onEarlyUtterance: (earlyChannel, pcm) => this._transcribeEarly(earlyChannel, pcm),
        onEarlyDiscard: (earlyChannel) => this._discardEarly(earlyChannel)
      }));
    }
    this.acceptingAudio = true;
  }

  push(channel, pcm) {
    if (!this.acceptingAudio || this.fatalError) return;
    if (this._inCooldown()) {
      this._reportCooldown();
      return;
    }
    this.cooldownUntil = 0;
    const segmenter = this.segmenters.get(channel);
    if (!segmenter) throw new Error(`Unknown transcription channel: ${channel}`);
    segmenter.push(pcm);
  }

  async stop() {
    this.acceptingAudio = false;
    this.draining = true;
    for (const segmenter of this.segmenters.values()) segmenter.stop();
    const drained = await this._drainQueue();
    if (!drained) {
      this._cancelAllJobs();
      this.session.abortInferences();
    }
    await this.session.stop({ force: !drained });
    this.segmenters.clear();
    this._clearEarly();
    this.draining = false;
    this._invalidateRun();
    this.onStatus({ status: 'off', message: '转写已停止。' });
  }

  async forceStop() {
    this.acceptingAudio = false;
    this.draining = false;
    this._resetSegmenters();
    this._clearEarly();
    this._cancelAllJobs();
    this.session.abortInferences();
    this.segmenters.clear();
    this._invalidateRun();
    await this.session.stop({ force: true });
  }

  idle() {
    return Promise.all([...this.jobs].map((job) => job.done));
  }

  _transcribeEarly(channel, pcm) {
    if (pcm.length > EARLY_MAX_BYTES) return;
    const job = this._acceptJob({ channel, pcm, lane: `early:${channel}`, type: 'early' });
    if (job) this.early.set(channel, job);
  }

  _discardEarly(channel) {
    const job = this.early.get(channel);
    if (!job) return;
    this.early.delete(channel);
    this._cancelJob(job);
  }

  _enqueue(channel, pcm, { sameAsEarly = false } = {}) {
    const early = sameAsEarly ? this.early.get(channel) : null;
    this.early.delete(channel);
    return this._acceptJob({
      channel,
      pcm,
      lane: this.concurrent ? channel : 'shared',
      type: 'final',
      early
    });
  }

  _acceptJob({ channel, pcm, lane, type, early = null }) {
    const audio = Buffer.from(pcm);
    if (!this._canAccept(audio.length)) return null;
    let resolveDone;
    let resolveEarly;
    const job = {
      channel,
      pcm: audio,
      pcmBytes: audio.length,
      lane,
      type,
      early,
      runId: this.runId,
      controller: new AbortController(),
      cancelled: false,
      released: false,
      done: new Promise((resolve) => { resolveDone = resolve; }),
      resolveDone,
      earlyResult: type === 'early' ? new Promise((resolve) => { resolveEarly = resolve; }) : null,
      resolveEarly
    };
    this.jobs.add(job);
    this.pendingJobs += 1;
    this.pendingPcmBytes += job.pcmBytes;
    const queue = this.queues.get(lane) || { pending: [], active: null };
    this.queues.set(lane, queue);
    queue.pending.push(job);
    this.onStatus({ status: 'transcribing', channel, pending: this.pendingJobs, pendingPcmBytes: this.pendingPcmBytes });
    this._runNext(lane);
    return job;
  }

  _runNext(lane) {
    const queue = this.queues.get(lane);
    if (!queue || queue.active) return;
    let job = queue.pending.shift();
    while (job?.cancelled) job = queue.pending.shift();
    if (!job) return;
    queue.active = job;
    Promise.resolve(this._runJob(job))
      .catch((error) => this._handleJobFailure(job, error))
      .finally(() => {
        if (queue.active === job) queue.active = null;
        this._finishJob(job);
        this._runNext(lane);
      });
  }

  async _runJob(job) {
    if (!this._canRun(job)) return;
    if (job.type === 'early') {
      try {
        const text = await this.session.transcribe(job.pcm, { signal: job.controller.signal });
        job.resolveEarly?.(text);
      } catch (error) {
        job.resolveEarly?.(null);
        throw error;
      }
      return;
    }
    let text = null;
    if (job.early) text = await job.early.earlyResult;
    if (!this._canRun(job)) return;
    if (text === null) text = await this.session.transcribe(job.pcm, { signal: job.controller.signal });
    if (this._canEmit(job) && text && !looksLikeHallucination(text)) this.onTranscript(job.channel, text);
  }

  _handleJobFailure(job, error) {
    job.resolveEarly?.(null);
    if (job.cancelled || job.runId !== this.runId) return;
    const details = classifyError(error);
    if (details.fatal) {
      if (this.fatalError) return;
      this.fatalError = details;
      this.acceptingAudio = false;
      this.cooldownUntil = 0;
      this._resetSegmenters();
      this._clearEarly();
      this._cancelAllJobs();
      this.session.abortInferences();
      this.onStatus({ status: 'error', ...details, message: '转写配置或权限错误，已停止接收新的音频。' });
      this.onError(annotateError(error, details));
      return;
    }
    // A normal stop drains already accepted work, but it must not let one
    // transient failure advance the rest of that queue or start a retry loop.
    if (this.draining) {
      this._cancelAllJobs();
      this.session.abortInferences();
      return;
    }
    // An early copy only improves latency. If it has a transient failure, the
    // complete utterance still gets its normal one-shot transcription request.
    if (job.type === 'early') return;
    if (this._inCooldown()) return;
    this.cooldownUntil = this.now() + this.transientBackoffMs;
    this._resetSegmenters();
    this._clearEarly();
    this._dropQueuedJobs();
    const annotated = annotateError(error, { ...details, retryAt: this.cooldownUntil });
    this.onStatus({ status: 'backoff', ...annotated.transcription, message: '转写暂时失败，已跳过未发送的音频片段，稍后会自动恢复。' });
    this.onError(annotated);
  }

  _canAccept(bytes) {
    if (this.fatalError || (!this.acceptingAudio && !this.draining)) return false;
    if (this._inCooldown()) {
      this._reportCooldown();
      return false;
    }
    if (this.pendingJobs >= this.maxPendingJobs || this.pendingPcmBytes + bytes > this.maxPendingPcmBytes) {
      this.onStatus({
        status: 'backpressure',
        code: 'TRANSCRIPTION_QUEUE_FULL',
        pending: this.pendingJobs,
        pendingPcmBytes: this.pendingPcmBytes,
        maxPendingJobs: this.maxPendingJobs,
        maxPendingPcmBytes: this.maxPendingPcmBytes,
        message: '转写队列已满，已跳过新的音频片段。'
      });
      return false;
    }
    return true;
  }

  _canRun(job) {
    return !job.cancelled && job.runId === this.runId && !this.fatalError && !this._inCooldown();
  }

  _canEmit(job) {
    return !job.cancelled && job.runId === this.runId && !this.fatalError;
  }

  _inCooldown() {
    return this.cooldownUntil > this.now();
  }

  _reportCooldown() {
    this.onStatus({ status: 'backoff', retryAt: this.cooldownUntil, message: '转写正在短暂退避，已跳过新的音频片段。' });
  }

  _dropQueuedJobs() {
    for (const queue of this.queues.values()) {
      for (const job of queue.pending.splice(0)) this._cancelJob(job);
    }
  }

  _cancelAllJobs() {
    for (const job of [...this.jobs]) this._cancelJob(job);
  }

  _cancelJob(job) {
    if (job.cancelled) return;
    job.cancelled = true;
    job.controller.abort();
    job.resolveEarly?.(null);
    const queue = this.queues.get(job.lane);
    if (queue) {
      const index = queue.pending.indexOf(job);
      if (index >= 0) queue.pending.splice(index, 1);
    }
    this._finishJob(job);
  }

  _finishJob(job) {
    if (job.released) return;
    job.released = true;
    if (job.runId === this.runId) {
      this.jobs.delete(job);
      this.pendingJobs -= 1;
      this.pendingPcmBytes -= job.pcmBytes;
      if (this.pendingJobs === 0 && this.acceptingAudio && !this._inCooldown()) {
        this.onStatus({ status: 'ready', message: '转写已就绪。' });
      }
    }
    job.pcm = null;
    job.resolveDone();
  }

  _clearEarly() {
    for (const channel of [...this.early.keys()]) this._discardEarly(channel);
  }

  _resetSegmenters() {
    for (const segmenter of this.segmenters.values()) segmenter.reset?.();
  }

  _resetRunState() {
    this.segmenters.clear();
    this.early.clear();
    this.queues.clear();
    this.jobs.clear();
    this.pendingJobs = 0;
    this.pendingPcmBytes = 0;
    this.draining = false;
    this.fatalError = null;
    this.cooldownUntil = 0;
  }

  _invalidateRun() {
    this.runId += 1;
    this._resetRunState();
  }

  async _drainQueue() {
    let timeout = null;
    try {
      return await Promise.race([
        this.idle().then(() => true),
        new Promise((resolve) => { timeout = setTimeout(() => resolve(false), this.drainTimeoutMs); })
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}

module.exports = {
  SegmentedTranscriber,
  CHANNELS,
  DEFAULT_DRAIN_TIMEOUT_MS,
  DEFAULT_MAX_PENDING_JOBS,
  DEFAULT_MAX_PENDING_PCM_BYTES,
  DEFAULT_TRANSIENT_BACKOFF_MS,
  classifyError
};
