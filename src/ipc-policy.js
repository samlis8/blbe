// Shared window capabilities. Main-process sender checks remain authoritative.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { PROVIDER_IDS, API_KEY_PROVIDER_IDS, STT_PROVIDER_IDS } = require('./provider-config');

const CAPABILITIES = {
  'settings:get': ['settingsGet', 'panel', 'settings'],
  'settings:set': ['settingsSet', 'settings'],
  'app:state': ['appState', 'panel', 'settings'],
  'settings:open': ['openSettings', 'panel'],
  'panel:toggle-pause': ['togglePause', 'panel'],
  'panel:hide': ['hidePanel', 'panel'],
  'health:get': ['healthGet', 'settings'],
  'health:start': ['healthStart', 'settings'],
  'health:stop': ['healthStop', 'settings'],
  'health:open-sample': ['healthOpenSample', 'settings'],
  'health:device-changed': ['healthDeviceChanged', 'panel', 'settings'],
  'health:pcm': ['healthPcm', 'settings'],
  ask: ['ask', 'panel'],
  'mock-interview:start': ['mockInterviewStart', 'panel'],
  'mock-interview:next': ['mockInterviewNext', 'panel'],
  'mock-interview:retry': ['mockInterviewRetry', 'panel'],
  'mock-interview:cancel': ['mockInterviewCancel', 'panel'],
  'answer:stop': ['stopAnswer', 'panel'],
  'answer:revise': ['reviseAnswer', 'panel'],
  'session:save': ['saveSession', 'panel'],
  'session:list': ['listSessions', 'panel'],
  'session:get': ['getSession', 'panel'],
  'session:restore': ['restoreSession', 'panel'],
  'session:export': ['exportSession', 'panel'],
  'session:delete': ['deleteSession', 'panel'],
  'mic:pcm': ['micPcm', 'panel'],
  'system:pcm': ['systemPcm', 'panel'],
  'capture:error': ['reportCaptureError', 'panel'],
  'mouse:ignore': ['setIgnoreMouse', 'panel'],
  'window:interaction': ['setWindowInteraction', 'panel'],
  'window:drag': ['dragWindow', 'panel'],
  'window:resize': ['resizeWindow', 'panel'],
  'profile:pickDocument': ['pickProfileDocument', 'settings'],
  'whisper:models': ['whisperModels', 'settings'],
  'whisper:model-download': ['whisperModelDownload', 'settings'],
  'whisper:model-cancel': ['whisperModelCancel', 'settings'],
  'whisper:model-delete': ['whisperModelDelete', 'settings'],
  'whisper:model-import': ['whisperModelImport', 'settings'],
  'applink:state': ['appLinkState', 'settings'],
  'applink:revoke': ['appLinkRevoke', 'settings'],
  'applink:consent-response': ['appLinkConsentRespond', 'panel'],
  'permissions:check': ['permissionsCheck', 'permissions'],
  'permissions:request': ['permissionsRequest', 'permissions'],
  'permissions:continue': ['permissionsContinue', 'permissions'],
  'app:quit': ['quit', 'permissions'],
  'open-pane': ['openPane', 'permissions'],
  log: ['log', 'panel', 'settings', 'permissions']
};
const EVENTS = {
  panel: ['panel:notice', 'app:state', 'capture:state', 'llm:start', 'llm:token', 'llm:done', 'llm:error',
    'llm:output-start', 'llm:output-done', 'llm:output-error', 'llm:stopped', 'transcript', 'vad:state', 'stt:status', 'answer:now',
    'settings:changed', 'applink:consent-request', 'window:fixed-size', 'session:reset', 'session:restored',
    'mock-interview:state', 'mock-interview:token', 'panel:shortcut'],
  settings: ['app:state', 'whisper:download-progress', 'whisper:models-changed', 'health:state',
    'health:capture-request', 'health:capture-stop', 'health:sample-error'],
  permissions: []
};
function allowedMethod(role, method) {
  return Object.values(CAPABILITIES).some(([name, ...roles]) => name === method && roles.includes(role));
}
function allowedEvent(role, event) { return EVENTS[role]?.includes(event) || false; }
function trustedFrame(event, window, expectedUrl) {
  return !!(window && !window.isDestroyed() && event?.sender === window.webContents &&
    event.senderFrame && event.senderFrame === window.webContents.mainFrame && event.senderFrame.url === expectedUrl);
}
function createIpcBoundary(ipcMain, getWindows, root) {
  const urls = Object.fromEntries(Object.keys(EVENTS).map(role => [role, pathToFileURL(path.join(root,
    role === 'permissions' ? 'renderer/permissions.html' : `renderer/${role}/index.html`)).href]));
  function roleOf(event) {
    return Object.entries(getWindows()).find(([role, window]) => trustedFrame(event, window, urls[role]))?.[0];
  }
  function permitted(channel, event) {
    const role = roleOf(event);
    return !!role && (CAPABILITIES[channel]?.slice(1).includes(role) || false);
  }
  return {
    roleOf,
    handle(channel, handler) {
      ipcMain.handle(channel, (event, ...args) => {
        if (!permitted(channel, event)) throw new Error('IPC 请求来源无权限。');
        return handler(event, ...args);
      });
    },
    on(channel, handler) {
      ipcMain.on(channel, (event, ...args) => {
        if (permitted(channel, event)) return handler(event, ...args);
      });
    }
  };
}
function panelSettings(settings) {
  return Object.fromEntries(['autoAnswer', 'translationEnabled', 'answerEnabled', 'englishAnswerEnabled', 'fontSize', 'windowWidth', 'windowHeight']
    .map(key => [key, settings[key]]));
}
function allowedExternalUrl(url) {
  return ['x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'].includes(url);
}

const ENUMS = {
  provider: PROVIDER_IDS, sttProvider: STT_PROVIDER_IDS,
  sttLanguage: ['zh', 'en', 'auto'], answerLength: ['short', 'standard', 'detailed', 'auto'],
  contextMode: ['quality', 'balanced', 'fast'],
  fontSize: ['small', 'medium', 'large'], englishStyle: ['simple', 'natural'], minimaxRegion: ['global_en', 'cn_zh']
};
const TEXT_FIELDS = ['baseUrl', 'azureEndpoint', 'resumeText', 'jobDescription', 'profileNotes', 'aiRules', 'sttModel'];
function plainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}
function validateSettingsPatch(patch) {
  const fail = () => { throw new Error('设置字段或类型无效。'); };
  if (!plainObject(patch)) fail();
  for (const [key, value] of Object.entries(patch)) {
    if (Object.hasOwn(ENUMS, key)) { if (!ENUMS[key].includes(value)) fail(); }
    else if (['recallEarlierTurns', 'autoAnswer', 'translationEnabled', 'answerEnabled', 'englishAnswerEnabled'].includes(key)) { if (typeof value !== 'boolean') fail(); }
    else if (TEXT_FIELDS.includes(key)) { if (typeof value !== 'string') fail(); }
    else if (['apiKeys', 'models', 'translationModels', 'englishModels', 'mockModels'].includes(key)) {
      if (!plainObject(value)) fail();
      for (const [provider, text] of Object.entries(value)) {
        if (!(key === 'apiKeys' ? API_KEY_PROVIDER_IDS : PROVIDER_IDS).includes(provider) || typeof text !== 'string') fail();
      }
    } else if (key === 'localWhisper') {
      if (!plainObject(value)) fail();
      for (const [field, setting] of Object.entries(value)) {
        if (field === 'modelId') {
          if (typeof setting !== 'string') fail();
          require('./whisper-model-catalog').requireWhisperModel(setting);
        } else if (field === 'threads') { if (!Number.isInteger(setting) || setting < 0 || setting > 256) fail(); }
        else fail();
      }
    } else fail();
  }
  return patch;
}
module.exports = { createIpcBoundary, trustedFrame, panelSettings, validateSettingsPatch, allowedMethod, allowedEvent, allowedExternalUrl };
