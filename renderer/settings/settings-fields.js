// Pure helpers describing the settings form: which fields each choice needs and how edits become patches.

export const PROVIDERS = [
  { id: 'openrouter', label: 'OpenRouter', keyPlaceholder: 'sk-or-...' },
  { id: 'replicate', label: 'Replicate', keyPlaceholder: 'r8_...' },
  { id: 'openai', label: 'OpenAI', keyPlaceholder: 'sk-...' },
  { id: 'anthropic', label: 'Anthropic', keyPlaceholder: 'sk-ant-...' },
  { id: 'gemini', label: 'Gemini', keyPlaceholder: 'AIza...' },
  { id: 'groq', label: 'Groq', keyPlaceholder: 'gsk_...' },
  { id: 'minimax', label: 'MiniMax', keyPlaceholder: 'MiniMax API 密钥' },
  { id: 'azure', label: 'Azure AI', keyPlaceholder: 'Azure 密钥或 Entra 令牌' },
  { id: 'ollama', label: 'Ollama（本机）', keyPlaceholder: '' },
  { id: 'custom', label: '自定义（兼容 OpenAI）', keyPlaceholder: '选填' }
];

export const STT_PROVIDERS = [
  { id: 'auto', label: '自动（按已填的密钥）' },
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'deepgram', label: 'Deepgram' },
  { id: 'groq', label: 'Groq' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'local', label: '本地 Whisper（不联网）' }
];

export const SUGGESTED_MODELS = {
  replicate: ['qwen/qwen3-7-plus', 'meta/meta-llama-3-8b-instruct', 'meta/meta-llama-3-70b-instruct'],
  openrouter: ['deepseek/deepseek-v4.1-flash', 'qwen/qwen3.8-flash', 'anthropic/claude-opus-5'],
  openai: ['gpt-4o-mini', 'gpt-4o'],
  anthropic: ['claude-3-5-haiku-latest', 'claude-3-5-sonnet-latest'],
  gemini: ['gemini-2.5-flash'],
  groq: ['llama-3.1-8b-instant', 'llama-3.3-70b-versatile'],
  minimax: ['MiniMax-M2.7', 'MiniMax-M3'],
  azure: ['gpt-4o-mini', 'gpt-4o'],
  ollama: ['llama3.2', 'llama3.3'],
  custom: []
};

const PROVIDER_FIELDS = {
  custom: ['baseUrl', 'key'],
  azure: ['key', 'azureEndpoint'],
  minimax: ['key', 'minimaxRegion'],
  ollama: ['ollamaUrl']
};

const KEYED_STT = new Set(['openrouter', 'openai', 'deepgram', 'groq', 'gemini']);

export function providerFields(provider) {
  return PROVIDER_FIELDS[provider] || ['key'];
}

export function sttKeyProvider({ provider, sttProvider }) {
  return KEYED_STT.has(sttProvider) && sttProvider !== provider ? sttProvider : null;
}

export function buildPatch(path, value) {
  return path.split('.').reduceRight((inner, key) => ({ [key]: inner }), value);
}

export function readPath(settings, path) {
  const value = path.split('.').reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), settings);
  return value ?? '';
}

const REFERENCE_ANSWER_PATHS = new Set(['answerEnabled', 'englishAnswerEnabled']);

export function answerToggleValue(settings, path) {
  return path === 'englishAnswerEnabled' ? settings[path] === true : settings[path] !== false;
}

export function canSetReferenceAnswer(settings, path, enabled) {
  if (!REFERENCE_ANSWER_PATHS.has(path) || enabled) return true;
  return [...REFERENCE_ANSWER_PATHS]
    .filter((otherPath) => otherPath !== path)
    .some((otherPath) => answerToggleValue(settings, otherPath));
}
