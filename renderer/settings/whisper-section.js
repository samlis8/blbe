// Local whisper.cpp model management, shown only when listening uses the local model.

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const units = ['B', 'KB', 'MB', 'GB'];
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / (1024 ** unit);
  return `${value >= 10 || unit < 2 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

export function createWhisperSection(host, { blbe, getModelId, saveModelId }) {
  host.innerHTML = `
    <select id="whisper-model"></select>
    <span class="hint" id="whisper-detail"></span>
    <progress id="whisper-progress" max="100" value="0" hidden></progress>
    <span class="button-row">
      <button type="button" class="button" id="whisper-download">下载</button>
      <button type="button" class="button" id="whisper-cancel" hidden>取消</button>
      <button type="button" class="button" id="whisper-import">导入…</button>
      <button type="button" class="button danger" id="whisper-delete">删除</button>
    </span>
    <span class="hint" id="whisper-status"></span>`;
  const $ = (id) => host.querySelector('#' + id);
  let overview = null;

  const selected = () => (overview ? overview.models.find((model) => model.id === $('whisper-model').value) : null);

  function renderState() {
    const model = selected();
    if (!model) return;
    const language = model.englishOnly ? '仅英语' : '多语言，可识别中文';
    $('whisper-detail').textContent = `${formatBytes(model.bytes)} · ${language}${model.recommended ? ' · 推荐' : ''}`;
    $('whisper-progress').hidden = !model.downloading;
    $('whisper-progress').value = model.bytes > 0 ? Math.floor((model.partialBytes / model.bytes) * 100) : 0;
    $('whisper-download').disabled = model.installed || model.downloading;
    $('whisper-download').textContent = model.installed ? '已安装' : (model.partialBytes ? '继续下载' : '下载');
    $('whisper-cancel').hidden = !model.downloading;
    $('whisper-import').disabled = model.downloading;
    $('whisper-delete').disabled = (model.installedBytes === 0 && model.partialBytes === 0) || model.downloading;
  }

  async function refresh() {
    try {
      overview = await blbe.whisperModels();
      const select = $('whisper-model');
      select.innerHTML = '';
      for (const model of overview.models) {
        const option = document.createElement('option');
        option.value = model.id;
        option.textContent = `${model.label} — ${formatBytes(model.bytes)}${model.installed ? ' ✓' : ''}`;
        select.appendChild(option);
      }
      const current = getModelId();
      select.value = overview.models.some((model) => model.id === current) ? current : 'base.en';
      $('whisper-status').textContent = overview.runtime.available ? '' : overview.runtime.message;
      renderState();
    } catch (error) {
      $('whisper-status').textContent = `读取本地模型失败：${error.message}`;
    }
  }

  async function run(action, working, done) {
    const model = selected();
    if (!model) return;
    $('whisper-status').textContent = working(model);
    try {
      const result = await action(model);
      $('whisper-status').textContent = done(model, result);
    } catch (error) {
      $('whisper-status').textContent = error.message.includes('已取消') ? `${model.id} 已暂停下载，进度会保留。` : error.message;
    } finally {
      await refresh();
    }
  }

  $('whisper-model').addEventListener('change', () => { saveModelId($('whisper-model').value); renderState(); });
  $('whisper-download').addEventListener('click', () => {
    const model = selected();
    if (model) { model.downloading = true; renderState(); }
    run((m) => blbe.whisperModelDownload(m.id), (m) => `正在下载 ${m.id}，可以随时取消。`, (m) => `${m.id} 已下载并通过校验。`);
  });
  $('whisper-cancel').addEventListener('click', () => { const model = selected(); if (model) blbe.whisperModelCancel(model.id); });
  $('whisper-import').addEventListener('click', () => run(
    (m) => blbe.whisperModelImport(m.id),
    (m) => `正在校验导入的 ${m.id}…`,
    (m, result) => (result.cancelled ? '已取消导入。' : `${m.id} 已导入并通过校验。`)
  ));
  $('whisper-delete').addEventListener('click', () => run((m) => blbe.whisperModelDelete(m.id), (m) => `正在删除 ${m.id}…`, (m) => `${m.id} 已删除。`));

  blbe.on('whisper:download-progress', (progress) => {
    const model = overview && overview.models.find((m) => m.id === progress.modelId);
    if (!model) return;
    model.partialBytes = progress.receivedBytes;
    model.downloading = true;
    if ($('whisper-model').value === progress.modelId) renderState();
  });
  blbe.on('whisper:models-changed', refresh);

  return { refresh };
}
