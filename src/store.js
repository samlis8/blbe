// Simple JSON-file settings store (avoids native modules so `npm install` stays clean).
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');
const { app, safeStorage } = require('electron');
const { normalizeBaseUrl } = require('./openai-compatible');
const { DEFAULT_STT_LANGUAGE } = require('./stt-language');
const { API_KEY_PROVIDER_IDS, DEFAULT_MODELS } = require('./provider-config');

const FILE = path.join(app.getPath('userData'), 'blbe-data.json');

// Cap on the user's custom response rules. Generous but bounded: anything longer
// should live in a real prompt file, not in a settings field.
const MAX_AI_RULES_CHARS = 2000;

const DEFAULTS = {
  provider: 'openrouter',
  sttProvider: 'auto',
  sttLanguage: DEFAULT_STT_LANGUAGE,
  localWhisper: {
    modelId: 'base.en',
    threads: 0
  },
  // Answer the interviewer's finished question without a keypress.
  autoAnswer: true,
  recallEarlierTurns: false,
  translationEnabled: true,
  answerEnabled: true,
  englishAnswerEnabled: false,
  englishStyle: 'simple',
  answerLength: 'standard',   // 'short' | 'standard' | 'detailed' — see ANSWER_LENGTHS in prompts.js
  fontSize: 'medium',         // 'small' | 'medium' | 'large' — panel answer text
  baseUrl: '',
  minimaxRegion: 'global_en',
  apiKeys: Object.fromEntries(API_KEY_PROVIDER_IDS.map((provider) => [provider, ''])),
  azureEndpoint: '',
  // Candidate profile, injected into every answer by interview-context.js.
  resumeText: '',
  jobDescription: '',
  profileNotes: '',
  // How the user wants answers written ("口语一点", "少用术语"). Applied to every answer.
  aiRules: '',
  // Panel position, remembered after the user drags it.
  windowX: null,
  windowY: null,
  // Null means the card still follows its content height. A resize stores the outer window size.
  windowWidth: null,
  windowHeight: null,
  // Safe health-check summary only: never raw provider responses, media, keys, or transcript.
  healthCheck: null,
  // One answer model per provider.
  translationModels: {}, englishModels: {}, mockModels: {},
  models: { ...DEFAULT_MODELS }
};

let data = null;

function deepMerge(base, over) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const k of Object.keys(over || {})) {
    if (['__proto__', 'constructor', 'prototype'].includes(k)) continue;
    if (over[k] && typeof over[k] === 'object' && !Array.isArray(over[k]) && typeof base[k] === 'object') {
      out[k] = deepMerge(base[k], over[k]);
    } else {
      if (k === 'aiRules' && typeof over[k] === 'string') {
        out[k] = over[k].slice(0, MAX_AI_RULES_CHARS);
      } else {
        out[k] = over[k];
      }
    }
  }
  return out;
}

let loadWarning = null;
let writeBlocked = false;

function requireSecureStorage() {
  if (!safeStorage?.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new Error('Secure storage unavailable');
  }
}

function serialize(settings) {
  const { apiKeys, encryptedApiKeys, ...plain } = settings;
  const { ollama, ...keys } = apiKeys;
  plain.apiKeys = { ollama };
  if (Object.values(keys).some(Boolean)) {
    try {
      requireSecureStorage();
      plain.encryptedApiKeys = safeStorage.encryptString(JSON.stringify(keys)).toString('base64');
    } catch {
      throw new Error('无法加密保存 API 密钥。请解锁或配置系统密钥环后重试。');
    }
  }
  return JSON.stringify(plain, null, 2);
}

function load() {
  if (data) return data;
  let saved;
  try {
    saved = fs.readFileSync(FILE, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      writeBlocked = true;
      loadWarning = '无法读取设置文件，已禁止覆盖原配置。请检查文件权限后重启 Blbe。';
    }
    data = deepMerge(DEFAULTS, {});
    return data;
  }
  try {
    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid settings');
    const hasPlaintextKeys = Object.entries(parsed.apiKeys || {}).some(([id, value]) => id !== 'ollama' && value);
    if (Object.hasOwn(parsed, 'encryptedApiKeys')) {
      try {
        requireSecureStorage();
        const keys = JSON.parse(safeStorage.decryptString(Buffer.from(parsed.encryptedApiKeys, 'base64')));
        if (!keys || typeof keys !== 'object' || Array.isArray(keys)) throw new Error('Invalid keys');
        parsed.apiKeys = { ...parsed.apiKeys, ...keys };
        delete parsed.encryptedApiKeys;
      } catch {
        writeBlocked = true;
        loadWarning = '无法解密 API 密钥，已禁止覆盖设置。请使用原系统账户解锁密钥环后重启 Blbe。';
        data = deepMerge(DEFAULTS, {});
        return data;
      }
    }
    data = deepMerge(DEFAULTS, parsed);
    // Older versions allowed translation-only mode. Keep one answer language enabled.
    if (data.answerEnabled === false && data.englishAnswerEnabled !== true) data.answerEnabled = true;
    if (hasPlaintextKeys) {
      try {
        save(data);
      } catch (error) {
        loadWarning = '设置迁移失败，原文件可能仍含明文密钥。' + error.message;
      }
    }
  } catch {
    const backup = `${FILE}.corrupt-${Date.now()}-${randomUUID()}`;
    try {
      fs.renameSync(FILE, backup);
      loadWarning = `设置文件已损坏，原文件已保留在 ${backup}。本次使用默认设置，请重新配置。`;
    } catch {
      writeBlocked = true;
      loadWarning = '设置文件已损坏且无法备份，已禁止覆盖原配置。请检查文件权限后重启 Blbe。';
    }
    data = deepMerge(DEFAULTS, {});
  }
  return data;
}

function save(next) {
  if (writeBlocked) throw new Error(loadWarning);
  const serialized = serialize(next);
  const temporary = `${FILE}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, serialized, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, FILE);
  } catch (error) {
    throw new Error(`设置保存失败（${error.code || 'IO_ERROR'}），请检查磁盘空间和文件权限后重试。`);
  } finally {
    try { fs.unlinkSync(temporary); } catch (_) { }
  }
}

module.exports = {
  MAX_AI_RULES_CHARS,
  getSettings() { return load(); },
  getLoadWarning() { load(); return loadWarning; },
  setSettings(patch) {
    load();
    const nextSettings = deepMerge(data, patch || {});
    if (nextSettings.answerEnabled === false && nextSettings.englishAnswerEnabled !== true) {
      throw new Error('中文参考回答和英文参考回答至少开启一种。');
    }
    nextSettings.baseUrl = normalizeBaseUrl(nextSettings.baseUrl);
    save(nextSettings);
    data = nextSettings;
    return data;
  }
};
