const PROVIDER_IDS = Object.freeze([
  'openrouter', 'replicate', 'openai', 'anthropic', 'gemini', 'groq', 'minimax', 'azure', 'ollama', 'custom'
]);
// `ollama` keeps the legacy local-server URL in apiKeys.ollama; it is not a credential.
const API_KEY_PROVIDER_IDS = Object.freeze([...PROVIDER_IDS, 'deepgram']);
const STT_PROVIDER_IDS = Object.freeze(['auto', 'openrouter', 'openai', 'deepgram', 'groq', 'gemini', 'local']);
const PROVIDER_LABELS = Object.freeze({
  azure: 'Azure AI Foundry', openai: 'OpenAI', minimax: 'MiniMax', openrouter: 'OpenRouter', replicate: 'Replicate'
});

const DEFAULT_MODELS = Object.freeze({
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-latest',
  gemini: 'gemini-2.5-flash',
  ollama: 'llama3.2',
  groq: 'llama-3.1-8b-instant',
  minimax: 'MiniMax-M2.7',
  azure: 'gpt-4o-mini',
  openrouter: 'deepseek/deepseek-v4.1-flash',
  replicate: 'qwen/qwen3-7-plus',
  custom: ''
});
const OPENROUTER_BACKUP_MODELS = Object.freeze(['qwen/qwen3.8-flash']);

module.exports = {
  PROVIDER_IDS,
  API_KEY_PROVIDER_IDS,
  STT_PROVIDER_IDS,
  PROVIDER_LABELS,
  DEFAULT_MODELS,
  OPENROUTER_BACKUP_MODELS
};
