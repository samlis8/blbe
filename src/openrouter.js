// OpenRouter: one key for both chat (OpenAI-compatible) and speech-to-text.
const { Agent, fetch: undiciFetch } = require('undici');
const { pcmToWav } = require('./wav');
const { isoLanguageCode } = require('./stt-language');

const OPENROUTER_API_BASE = 'https://openrouter.ai/api/v1';
// Measured 2026-09-16 on Mandarin interview questions with English terms: steady 0.7–1.3 s and
// accurate. (qwen3-asr-1.7b was as accurate but its only provider stalled for 5–40 s at a time.)
const OPENROUTER_STT_MODEL = 'openai/gpt-4o-transcribe';
// Another provider answers when the first is slow or fails: the most accurate on mixed
// Mandarin/English, 0.9–3 s.
const OPENROUTER_STT_BACKUP_MODEL = 'qwen/qwen3-asr-flash-2026-02-10';
const BACKUP_AFTER_MS = 1500;
// Longer audio takes longer to transcribe; without this every long utterance would be sent twice.
const BACKUP_DELAY_PER_AUDIO_SECOND_MS = 60;
const PCM_BYTES_PER_SECOND = 16000 * 2;
const TRANSCRIPTION_TIMEOUT_MS = 10000;

// Speech and answers share one pooled connection, kept open between questions: a fresh
// TLS handshake cost 0.5–1 s per request, and every utterance keeps the pool warm (measured 2026-09-16).
const keepAlive = new Agent({ keepAliveTimeout: 60000, keepAliveMaxTimeout: 600000 });

function openRouterFetch(url, init) {
  return undiciFetch(url, { ...init, dispatcher: keepAlive });
}

class OpenRouterTranscriptionSession {
  /** Same contract as WhisperServerSession, so SegmentedTranscriber can drive either. */
  constructor({
    apiKey,
    language,
    model = OPENROUTER_STT_MODEL,
    backupModel = OPENROUTER_STT_BACKUP_MODEL,
    backupAfterMs = BACKUP_AFTER_MS,
    fetchImpl = openRouterFetch,
    onState = () => {}
  }) {
    this.apiKey = apiKey;
    this.language = language;
    this.model = model;
    this.backupModel = backupModel;
    this.backupAfterMs = backupAfterMs;
    this.fetchImpl = fetchImpl;
    this.onState = onState;
    this.abortController = new AbortController();
    // Independent HTTP requests: both channels, and early copies, can be transcribed at once.
    this.concurrent = true;
  }

  async start() {
    if (!this.apiKey) throw new Error('还没填写 OpenRouter 的 API 密钥，请在设置的「连接」页填写。');
    this.abortController = new AbortController();
    this.onState({ status: 'ready', message: 'OpenRouter 转写已就绪。' });
  }

  // The first model to answer wins; the other request is cancelled. `signal` cancels just this call.
  async transcribe(pcm, { signal: cancel } = {}) {
    const audio = pcmToWav(pcm, 16000, 1).toString('base64');
    if (!this.backupModel) {
      return this._request(this.model, audio, AbortSignal.any([this.abortController.signal, ...(cancel ? [cancel] : [])]));
    }
    const finished = new AbortController();
    const signal = AbortSignal.any([this.abortController.signal, finished.signal, ...(cancel ? [cancel] : [])]);
    let backupTimer = null;
    let backupStarted = false;
    let startBackup;
    const backup = new Promise((resolve, reject) => {
      startBackup = () => {
        if (backupStarted) return;
        backupStarted = true;
        clearTimeout(backupTimer);
        if (signal.aborted) reject(signal.reason);
        else this._request(this.backupModel, audio, signal).then(resolve, reject);
      };
    });
    const primary = this._request(this.model, audio, signal);
    primary.catch(startBackup);
    const audioSeconds = pcm.length / PCM_BYTES_PER_SECOND;
    backupTimer = setTimeout(startBackup, this.backupAfterMs + audioSeconds * BACKUP_DELAY_PER_AUDIO_SECOND_MS);
    try {
      return await Promise.any([primary, backup]);
    } catch (error) {
      throw error.errors[0];
    } finally {
      clearTimeout(backupTimer);
      finished.abort();
    }
  }

  async _request(model, audio, signal) {
    const response = await this.fetchImpl(`${OPENROUTER_API_BASE}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        input_audio: { data: audio, format: 'wav' },
        language: isoLanguageCode(this.language),
        temperature: 0
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TRANSCRIPTION_TIMEOUT_MS)])
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      const error = new Error(`OpenRouter 转写请求失败（HTTP ${response.status}）：${detail}`);
      error.status = response.status;
      throw error;
    }
    const body = await response.json();
    return (body.text || '').trim();
  }

  abortInferences() {
    this.abortController.abort();
    this.abortController = new AbortController();
  }

  async stop() {
    this.abortInferences();
  }
}

module.exports = {
  OPENROUTER_API_BASE,
  OPENROUTER_STT_MODEL,
  OPENROUTER_STT_BACKUP_MODEL,
  OpenRouterTranscriptionSession,
  openRouterFetch
};
