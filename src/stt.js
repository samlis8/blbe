// Speech-to-text factory. Decoupled from the LLM provider because Anthropic has
// no audio API — we transcribe with whatever audio-capable key is available, and
// fall back across providers. Returns { text, provider } or { text:'', error }.
const { pcmToWav } = require('./wav');
const { formatProviderErrorMessage, isQuotaError, CURRENT_GEMINI_DEFAULT } = require('./llm');
const { resolveSttLanguage, isoLanguageCode, transcriptionLeadIn, geminiLanguageHint } = require('./stt-language');

const BASE_VOCAB = 'CI/CD, Docker, Kubernetes, Terraform, Jenkins, AWS, Azure, GCP, ' +
  'CodeCommit, CodePipeline, CodeBuild, CodeDeploy, DevOps, SRE, microservices, deployment, ' +
  'pipeline, container, orchestration, Ansible, Prometheus, Grafana, Helm, EKS, ECS, Lambda, ' +
  'S3, EC2, IAM, GitHub Actions, GitLab, Kafka, PostgreSQL, Redis, MongoDB, REST API, gRPC';

function looksLikeHallucination(raw) {
  const trimmed = (raw || '').trim();
  if (!trimmed) return true;
  if (/^[\p{Emoji_Presentation}\p{Extended_Pictographic}\s]+$/u.test(trimmed)) return true;
  const t = trimmed.replace(/[.,!?…。，！？]+$/g, '').trim().toLowerCase();
  const artifacts = new Set([
    'thank you', 'thank you very much', 'thank you for watching', 'thanks for watching',
    'please subscribe', 'like and subscribe', 'bye-bye', 'bye bye', 'bye', 'you', 'okay',
    // Whisper's usual output for silent Mandarin audio (video-subtitle training data).
    '谢谢观看', '谢谢大家', '感谢观看', '请不吝点赞 订阅 转发 打赏支持明镜与点点栏目', '字幕由amara.org社区提供'
  ]);
  return artifacts.has(t);
}

function buildVocabPrompt(settings) {
  const s = settings || {};
  const text = (s.resumeText || '') + ' ' + (s.jobDescription || '');
  const proper = Array.from(new Set(text.match(/\b([A-Z][a-zA-Z0-9+.#]{2,}|[A-Z]{2,6})\b/g) || []));
  let prompt = transcriptionLeadIn(resolveSttLanguage(s)) + BASE_VOCAB + (proper.length ? ', ' + proper.slice(0, 60).join(', ') : '');
  if (prompt.length > 850) prompt = prompt.slice(0, 850);
  return prompt;
}

async function transcribeOpenAI(apiKey, wav, model, baseURL, prompt, language, signal) {
  const OpenAI = require('openai');
  const toFile = OpenAI.toFile || require('openai/uploads').toFile;
  const client = new OpenAI({ apiKey, baseURL });
  const file = await toFile(wav, 'audio.wav', { type: 'audio/wav' });
  const res = await client.audio.transcriptions.create({
    file,
    model: model || 'whisper-1',
    language: isoLanguageCode(language),
    temperature: 0,
    prompt: prompt || ''
  }, { signal });
  return (res.text || '').trim();
}

async function transcribeGemini(apiKey, wav, language, signal) {
  const { GoogleGenAI } = require('@google/genai');
  const ai = new GoogleGenAI({ apiKey });
  const res = await ai.models.generateContent({
    model: CURRENT_GEMINI_DEFAULT,
    contents: [{ role: 'user', parts: [
      { text: 'Transcribe this audio verbatim. Return only the spoken words with no commentary. If there is no clear speech, return an empty response.' + geminiLanguageHint(language) },
      { inlineData: { mimeType: 'audio/wav', data: wav.toString('base64') } }
    ] }], config: { abortSignal: signal }
  });
  return ((res && res.text) || '').trim();
}

function createSTT(settings, { onlyProvider } = {}) {
  const keys = settings.apiKeys || {};
  const selectedProvider = settings.sttProvider || 'auto';
  let vocabPrompt = buildVocabPrompt(settings);
  const language = resolveSttLanguage(settings);
  const chain = [];
  if ((selectedProvider === 'auto' || selectedProvider === 'openai') && keys.openai) {
    chain.push({ p: 'openai', fn: (wav, signal) => transcribeOpenAI(keys.openai, wav, settings.sttModel, undefined, vocabPrompt, language, signal) });
  }
  if ((selectedProvider === 'auto' || selectedProvider === 'groq') && keys.groq) {
    chain.push({ p: 'groq', fn: (wav, signal) => transcribeOpenAI(keys.groq, wav, 'whisper-large-v3-turbo', 'https://api.groq.com/openai/v1', vocabPrompt, language, signal) });
  }
  if ((selectedProvider === 'auto' || selectedProvider === 'gemini') && keys.gemini) {
    chain.push({ p: 'gemini', fn: (wav, signal) => transcribeGemini(keys.gemini, wav, language, signal) });
  }
  if (keys.openai && chain.length > 1) chain.unshift(chain.splice(chain.findIndex((c) => c.p === 'openai'), 1)[0]);
  const providers = onlyProvider ? chain.filter((entry) => entry.p === onlyProvider) : chain;

  const cooldowns = new Map();

  return {
    updateVocabulary(currentSettings) { vocabPrompt = buildVocabPrompt(currentSettings); },
    available: providers.length > 0,
    providers: providers.map((c) => c.p),
    async transcribe(pcm, { signal } = {}) {
      signal?.throwIfAborted();
      if (!providers.length || !pcm || pcm.length < 3200) return { text: '' };
      const now = Date.now();
      const wav = pcmToWav(pcm, 16000, 1);
      let lastErr = null;
      for (const c of providers) {
        signal?.throwIfAborted();
        const cooldownUntil = cooldowns.get(c.p);
        if (cooldownUntil && now < cooldownUntil) {
          lastErr = {
            status: 429,
            code: 'STT_COOLDOWN',
            message: `暂时触发了 ${c.p} 的额度或频率限制，30 秒后再重试。`,
            provider: c.p,
            temporary: true
          };
          continue;
        }
        cooldowns.delete(c.p);
        try {
          const text = await c.fn(wav, signal);
          if (looksLikeHallucination(text)) return { text: '', provider: c.p };
          return { text, provider: c.p };
        } catch (e) {
          if (signal?.aborted) throw signal.reason;
          // Shares detection/wording with the LLM error path (src/llm.js) so a
          // 404 (dead/misspelled model) or 429 (quota) reads the same whether it
          // came from a chat request or a transcription request.
          const quota = isQuotaError(e);
          const message = formatProviderErrorMessage(e, c.p);
          lastErr = { status: e && e.status, code: e && e.code, message, provider: c.p };
          if (quota) {
            cooldowns.set(c.p, now + 30000);
            lastErr.temporary = true;
          }
        }
      }
      return { text: '', error: lastErr };
    }
  };
}

// Providers that SegmentedTranscriber drives utterance by utterance instead of the
// streaming/batch chains above. 'auto' only lands on OpenRouter when it is the
// sole speech-capable key, so existing setups keep their provider.
function selectSegmentedProvider(settings) {
  const selected = settings.sttProvider || 'auto';
  if (selected === 'local' || selected === 'openrouter') return selected;
  const keys = settings.apiKeys || {};
  const hasOtherSpeechKey = !!(keys.deepgram || keys.openai || keys.groq || keys.gemini);
  return selected === 'auto' && keys.openrouter && !hasOtherSpeechKey ? 'openrouter' : null;
}

// Everything createSTT / createStreamingSTT / selectSegmentedProvider / the segmented
// sessions read from settings. A running capture session only needs to restart when
// this changes — an unrelated save (LLM provider/key, résumé, UI prefs) must not.
function speechSettingsKey(settings) {
  const s = settings || {};
  const keys = s.apiKeys || {};
  return JSON.stringify({
    sttProvider: s.sttProvider,
    sttLanguage: s.sttLanguage,
    localWhisper: s.localWhisper,
    sttModel: s.sttModel,
    apiKeys: {
      openai: keys.openai,
      deepgram: keys.deepgram,
      gemini: keys.gemini,
      groq: keys.groq,
      openrouter: keys.openrouter
    }
  });
}

module.exports = { createSTT, looksLikeHallucination, buildVocabPrompt, selectSegmentedProvider, speechSettingsKey };
