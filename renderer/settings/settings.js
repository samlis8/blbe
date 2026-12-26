// Settings window: every edit is saved immediately through window.blbe.settingsSet.

import { icon } from '../icons.js';
import { PROVIDERS, STT_PROVIDERS, SUGGESTED_MODELS, answerToggleValue, buildPatch, canSetReferenceAnswer, readPath, providerFields, sttKeyProvider } from './settings-fields.js';
import { createWhisperSection } from './whisper-section.js';
import { createHealthSection } from './health-section.js';

const blbe = window.blbe;
const TEXT_SAVE_DELAY_MS = 400;
const $ = (selector) => document.querySelector(selector);
let settings = await blbe.settingsGet();

function applySettings(next) {
  if ((next.revision ?? 0) >= (settings.revision ?? 0)) settings = next;
}

let healthSection;
const failedSaves = new Set();
const PROVIDER_HINTS = {
  openrouter: '一个 OpenRouter 密钥就能同时搞定回答和听写。',
  replicate: '用于文字翻译和回答，建议选择下方推荐的文本模型。填写 API Token，模型格式为 owner/model。听写需要另选。',
  anthropic: 'Anthropic 没有听写，请在下面的「听写」里另选一个。',
  ollama: 'Ollama 在本机运行，不需要密钥；听写需要另选。',
  custom: '兼容 OpenAI 接口的服务；听写需要另选。'
};

async function save(path, value) {
  try {
    applySettings(await blbe.settingsSet(buildPatch(path, value)));
    failedSaves.delete(path);
    if (!failedSaves.size) $('#save-error').hidden = true;
    await healthSection?.refresh().catch(() => {});
    if (path === 'baseUrl') $('#baseUrl-error').textContent = '';
    return true;
  } catch (error) {
    failedSaves.add(path);
    $('#save-error').textContent = '设置未保存：' + error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    $('#save-error').hidden = false;
    if (path === 'baseUrl') $('#baseUrl-error').textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    return false;
  }
}

function debounced(fn) {
  const pending = new Map(); // key -> { timer, args }
  const inFlight = new Set();
  const run = (key, args) => {
    const save = Promise.resolve(fn(key, ...args));
    inFlight.add(save);
    save.finally(() => inFlight.delete(save));
    return save;
  };
  return {
    schedule(key, ...args) {
      clearTimeout(pending.get(key)?.timer);
      const timer = setTimeout(() => {
        pending.delete(key);
        run(key, args);
      }, TEXT_SAVE_DELAY_MS);
      pending.set(key, { timer, args });
    },
    flush() {
      const entries = [...pending];
      pending.clear();
      for (const [key, { timer, args }] of entries) {
        clearTimeout(timer);
        run(key, args);
      }
      return Promise.all([...inFlight]);
    }
  };
}
const saveLater = debounced(save);
// Closing the window within the debounce delay would drop the last edit. The IPC
// message leaves synchronously inside blbe.settingsSet, so main still receives it.
window.addEventListener('beforeunload', () => { saveLater.flush(); });

// Icons on nav items and buttons.
for (const node of document.querySelectorAll('[data-icon]')) {
  node.insertAdjacentHTML('afterbegin', icon(node.dataset.icon, { size: node.classList.contains('nav-item') ? 16 : 13, stroke: 1.8 }));
}

// Navigation.
function showPage(page) {
  for (const item of document.querySelectorAll('.nav-item')) {
    if (item.dataset.page === page) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  for (const section of document.querySelectorAll('.page')) section.hidden = section.dataset.page !== page;
}
for (const item of document.querySelectorAll('.nav-item')) item.addEventListener('click', () => showPage(item.dataset.page));
showPage('connect');

// Options for the two provider selects.
$('#provider').innerHTML = PROVIDERS.map((p) => `<option value="${p.id}">${p.label}</option>`).join('');
$('#stt-provider').innerHTML = STT_PROVIDERS.map((p) => `<option value="${p.id}">${p.label}</option>`).join('');

const REFERENCE_ANSWER_PATHS = new Set(['answerEnabled', 'englishAnswerEnabled']);

function renderReferenceAnswerToggles() {
  for (const path of REFERENCE_ANSWER_PATHS) {
    const field = document.querySelector(`input[data-setting="${path}"]`);
    field.checked = answerToggleValue(settings, path);
  }
}

function setReferenceAnswerError(message = '') {
  const error = $('#answer-settings-error');
  error.textContent = message;
  error.hidden = !message;
}

async function saveReferenceAnswerToggle(path, enabled) {
  if (!canSetReferenceAnswer(settings, path, enabled)) {
    renderReferenceAnswerToggles();
    setReferenceAnswerError('中文和英文参考回答至少要开启一项。');
    return;
  }
  for (const answerPath of REFERENCE_ANSWER_PATHS) {
    document.querySelector(`input[data-setting="${answerPath}"]`).disabled = true;
  }
  setReferenceAnswerError();
  try {
    await save(path, enabled);
  } finally {
    renderReferenceAnswerToggles();
    for (const answerPath of REFERENCE_ANSWER_PATHS) {
      document.querySelector(`input[data-setting="${answerPath}"]`).disabled = false;
    }
  }
}

// Generic bindings for fields whose settings path is fixed.
for (const field of document.querySelectorAll('input[data-setting], textarea[data-setting], select[data-setting]')) {
  const path = field.dataset.setting;
  if (REFERENCE_ANSWER_PATHS.has(path)) continue;
  if (field.type === 'checkbox') {
    field.checked = readPath(settings, path) !== false;
    field.addEventListener('change', () => save(path, field.checked));
  } else if (field.tagName === 'SELECT') {
    field.value = readPath(settings, path);
    field.addEventListener('change', async () => { await save(path, field.value); refreshConnect(); });
  } else {
    field.value = readPath(settings, path);
    field.addEventListener('input', () => saveLater.schedule(path, field.value.trim()));
  }
}
for (const path of REFERENCE_ANSWER_PATHS) {
  const field = document.querySelector(`input[data-setting="${path}"]`);
  field.addEventListener('change', () => saveReferenceAnswerToggle(path, field.checked));
}
renderReferenceAnswerToggles();
for (const group of document.querySelectorAll('.segmented[data-setting]')) {
  const path = group.dataset.setting;
  for (const radio of group.querySelectorAll('input[type="radio"]')) {
    radio.checked = radio.value === readPath(settings, path);
    radio.addEventListener('change', () => { if (radio.checked) save(path, radio.value); });
  }
}

// Fields whose settings path depends on the chosen provider.
function bindDynamic(input, pathOf) {
  input.addEventListener('input', () => saveLater.schedule(pathOf(), input.value.trim()));
}
bindDynamic($('#provider-key'), () => `apiKeys.${settings.provider}`);
const modelFields = { model: 'models', translationModel: 'translationModels', englishModel: 'englishModels', mockModel: 'mockModels' };
for (const [id, path] of Object.entries(modelFields)) {
  bindDynamic($('#' + id), () => `${path}.${settings.provider}`);
}
bindDynamic($('#stt-key'), () => `apiKeys.${sttKeyProvider(settings)}`);

const whisper = createWhisperSection($('#whisper-section'), {
  blbe,
  getModelId: () => readPath(settings, 'localWhisper.modelId') || 'base.en',
  saveModelId: (modelId) => save('localWhisper.modelId', modelId)
});

function refreshConnect() {
  const provider = PROVIDERS.find((p) => p.id === settings.provider) || PROVIDERS[0];
  const fields = providerFields(provider.id);
  for (const row of document.querySelectorAll('[data-field]')) row.hidden = !fields.includes(row.dataset.field);
  $('#provider-hint').textContent = PROVIDER_HINTS[provider.id] || '';
  $('#provider-key').placeholder = provider.keyPlaceholder;
  $('#provider-key').value = readPath(settings, `apiKeys.${provider.id}`);
  for (const [id, path] of Object.entries(modelFields)) {
    $('#' + id).value = readPath(settings, `${path}.${provider.id}`) || '';
  }
  $('#model-suggestions').innerHTML = (SUGGESTED_MODELS[provider.id] || []).map((id) => `<option value="${id}"></option>`).join('');

  const sttKey = sttKeyProvider(settings);
  $('#stt-key-row').hidden = !sttKey;
  if (sttKey) {
    $('#stt-key-label').textContent = `${STT_PROVIDERS.find((p) => p.id === sttKey).label} 密钥`;
    $('#stt-key').value = readPath(settings, `apiKeys.${sttKey}`);
  }
  const local = settings.sttProvider === 'local';
  $('#whisper-row').hidden = !local;
  if (local) whisper.refresh();
}
refreshConnect();

// Callers that asked to talk to blbe (hidden until something has asked).
async function refreshCallers() {
  const state = await blbe.appLinkState().catch(() => null);
  const callers = Object.entries((state && state.callers) || {});
  $('#callers-row').hidden = !callers.length;
  const host = $('#callers');
  host.innerHTML = '';
  for (const [id, scopes] of callers) {
    const allowed = Object.entries(scopes).filter(([, record]) => record && record.decision === 'granted').map(([scope]) => (scope === 'action' ? '控制' : '读取'));
    const name = (scopes.read && scopes.read.callerName) || (scopes.action && scopes.action.callerName) || id;
    const row = document.createElement('span');
    row.className = 'caller';
    row.innerHTML = '<span></span><button type="button" class="button">移除</button>';
    row.firstChild.textContent = `${name} — ${allowed.length ? allowed.join(' + ') : '已拒绝'}`;
    row.lastChild.addEventListener('click', async () => { await blbe.appLinkRevoke(id); refreshCallers(); });
    host.appendChild(row);
  }
}
refreshCallers();

// Résumé import.
$('#import-resume').addEventListener('click', async () => {
  const result = await blbe.pickProfileDocument();
  if (!result || result.canceled) return;
  if (result.error) { $('#import-status').textContent = `导入失败：${result.error}`; return; }
  const textarea = document.querySelector('[data-setting="resumeText"]');
  textarea.value = result.text || '';
  await save('resumeText', textarea.value.trim());
  $('#import-status').textContent = `已导入 ${result.fileName}`;
});

healthSection = await createHealthSection({
  blbe,
  async beforeStart() {
    const saved = await saveLater.flush();
    if (failedSaves.size || saved.some(ok => ok === false)) throw new Error('设置尚未保存，请检查输入后重试。');
  }
});
