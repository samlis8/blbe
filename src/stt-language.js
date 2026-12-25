// The single transcription-language setting that every speech-to-text provider follows.

const STT_LANGUAGES = ['zh', 'en', 'auto'];
const DEFAULT_STT_LANGUAGE = 'zh';

// Whisper-family models copy the script of their prompt, so a Simplified Chinese
// lead-in keeps Mandarin output in 简体 instead of drifting into 繁體.
const SIMPLIFIED_CHINESE_LEAD_IN = '以下是普通话对话，使用简体中文。';

function resolveSttLanguage(settings) {
  const value = settings && settings.sttLanguage;
  return STT_LANGUAGES.includes(value) ? value : DEFAULT_STT_LANGUAGE;
}

// ISO-639-1 code for providers that accept one; undefined lets the provider auto-detect.
function isoLanguageCode(language) {
  return language === 'auto' ? undefined : language;
}

function transcriptionLeadIn(language) {
  return language === 'zh' ? SIMPLIFIED_CHINESE_LEAD_IN : '';
}

// Deepgram has no streaming auto-detect; `multi` is its code-switching mode.
function deepgramLanguage(language) {
  return language === 'auto' ? 'multi' : language;
}

function geminiLanguageHint(language) {
  if (language === 'zh') return ' Write Chinese speech in Simplified Chinese characters.';
  if (language === 'en') return ' The speech is in English.';
  return '';
}

module.exports = {
  STT_LANGUAGES,
  DEFAULT_STT_LANGUAGE,
  resolveSttLanguage,
  isoLanguageCode,
  transcriptionLeadIn,
  deepgramLanguage,
  geminiLanguageHint
};
