const { contextBridge, ipcRenderer } = require('electron');

const { allowedMethod, allowedEvent } = require('./src/ipc-policy');
const role = process.isMainFrame === false ? '' : process.argv.find(arg => arg.startsWith('--blbe-window='))?.split('=')[1];

const api = {
  platform: process.platform,
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSet: (patch) => ipcRenderer.invoke('settings:set', patch),
  openSettings: () => ipcRenderer.send('settings:open'),
  togglePause: () => ipcRenderer.send('panel:toggle-pause'),
  hidePanel: () => ipcRenderer.send('panel:hide'),
  appState: () => ipcRenderer.invoke('app:state'),
  healthGet: () => ipcRenderer.invoke('health:get'),
  healthStart: () => ipcRenderer.invoke('health:start'),
  healthStop: () => ipcRenderer.send('health:stop'),
  healthOpenSample: () => ipcRenderer.invoke('health:open-sample'),
  healthDeviceChanged: () => ipcRenderer.send('health:device-changed'),
  healthPcm: (payload) => ipcRenderer.send('health:pcm', payload),
  ask: (payload, sessionId) => ipcRenderer.send('ask', { ...payload, sessionId }),
  mockInterviewStart: (sessionId) => ipcRenderer.invoke('mock-interview:start', { sessionId }),
  mockInterviewNext: (payload, sessionId) => ipcRenderer.invoke('mock-interview:next', { ...payload, sessionId }),
  mockInterviewRetry: (sessionId) => ipcRenderer.invoke('mock-interview:retry', { sessionId }),
  mockInterviewCancel: (sessionId) => ipcRenderer.invoke('mock-interview:cancel', { sessionId }),
  stopAnswer: (sessionId) => ipcRenderer.send('answer:stop', { sessionId }),
  reviseAnswer: (payload, sessionId) => ipcRenderer.send('answer:revise', { ...payload, sessionId }),
  saveSession: (payload, sessionId) => ipcRenderer.invoke('session:save', { ...payload, sessionId }),
  listSessions: (payload = {}) => ipcRenderer.invoke('session:list', { ...payload }),
  getSession: (id) => ipcRenderer.invoke('session:get', { id }),
  restoreSession: (id, sessionId) => ipcRenderer.invoke('session:restore', { id, sessionId }),
  exportSession: (id) => ipcRenderer.invoke('session:export', { id }),
  deleteSession: (id) => ipcRenderer.invoke('session:delete', { id }),
  micPcm: (arrayBuffer, sessionId) => ipcRenderer.send('mic:pcm', { arrayBuffer, sessionId }),
  systemPcm: (arrayBuffer, sessionId) => ipcRenderer.send('system:pcm', { arrayBuffer, sessionId }),
  reportCaptureError: (message, sessionId) => ipcRenderer.send('capture:error', { message, sessionId }),
  setIgnoreMouse: (value) => ipcRenderer.send('mouse:ignore', value),
  setWindowInteraction: (value) => ipcRenderer.send('window:interaction', value),
  dragWindow: (phase) => ipcRenderer.send('window:drag', phase),
  resizeWindow: (phase, payload) => ipcRenderer.send('window:resize', phase, payload),
  pickProfileDocument: () => ipcRenderer.invoke('profile:pickDocument'),
  whisperModels: () => ipcRenderer.invoke('whisper:models'),
  whisperModelDownload: (modelId) => ipcRenderer.invoke('whisper:model-download', modelId),
  whisperModelCancel: (modelId) => ipcRenderer.invoke('whisper:model-cancel', modelId),
  whisperModelDelete: (modelId) => ipcRenderer.invoke('whisper:model-delete', modelId),
  whisperModelImport: (modelId) => ipcRenderer.invoke('whisper:model-import', modelId),
  appLinkState: () => ipcRenderer.invoke('applink:state'),
  appLinkRevoke: (callerId) => ipcRenderer.invoke('applink:revoke', callerId),
  appLinkConsentRespond: (id, allowed) => ipcRenderer.send('applink:consent-response', { id, allowed }),
  permissionsCheck: () => ipcRenderer.invoke('permissions:check'),
  permissionsRequest: () => ipcRenderer.invoke('permissions:request'),
  permissionsContinue: () => ipcRenderer.send('permissions:continue'),
  quit: () => ipcRenderer.send('app:quit'),
  openPane: (url) => ipcRenderer.send('open-pane', url),
  log: (message) => ipcRenderer.send('log', message),
  on: (channel, callback) => {
    if (!allowedEvent(role, channel) || typeof callback !== 'function') return;
    const listener = (_event, data) => callback(data);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  }
};

contextBridge.exposeInMainWorld('blbe', Object.fromEntries(Object.entries(api)
  .filter(([name]) => ['platform', 'on'].includes(name) || allowedMethod(role, name))));
