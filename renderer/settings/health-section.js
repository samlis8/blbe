import { icon } from '../icons.js';
import { createHealthAudioCapture } from './health-audio.js';

// Owns diagnostic state and interactions; saving connection fields stays in settings.js.
export async function createHealthSection({ blbe, beforeStart, root = document }) {
  const $ = selector => root.querySelector(selector);
  let health = await blbe.healthGet().catch(() => null);
  // Persisted run numbers belong to the previous process, not this renderer's live stream.
  let healthLiveRunId = health?.running ? health.runId : 0;
  let appState = await blbe.appState().catch(() => ({ paused: false, capturing: false }));
  const healthHost = $('#health-items');
  const healthList = $('#health-list');
  const healthSummary = $('#health-summary');
  const healthAction = $('#health-action');
  const healthDetailsToggle = $('#health-details-toggle');
  const healthSampleButton = $('#health-open-sample');
  if (blbe.platform === 'darwin') {
    healthSampleButton.textContent = '播放测试音源';
    $('#health-system-confirm').parentElement.lastChild.textContent = ' 已听到测试片段，系统输出未静音';
  }
  const healthSystemConfirm = $('#health-system-confirm');
  const healthMicStart = $('#health-mic-start');
  const healthMicHelp = $('#health-mic-help');
  const healthSystemHelp = $('#health-system-help');
  const healthSystemRetry = $('#health-system-retry');
  let healthDetailsOpen = false;
  let healthExpandedRunId = 0;
  let healthManualRequest = null;
  let healthSampleOpenedAt = 0;
  let pendingSystemCapture = null;
  let pendingSystemRetry = null;
  let pendingMicCapture = null;
  let systemWaitTimer = null;
  let startingHealth = false;
  function startSystemCaptureIfReady() {
    if (!pendingSystemCapture || !healthSystemConfirm.checked || Date.now() - healthSampleOpenedAt > 10 * 60 * 1000) return;
    const request = pendingSystemCapture;
    pendingSystemCapture = null;
    clearTimeout(systemWaitTimer);
    captureHealthAudio(request);
  }
  function elapsed(ms) { return Number.isFinite(ms) ? `${(ms / 1000).toFixed(ms < 1000 ? 1 : 0)} 秒` : ''; }
  function relativeTime(time) {
    if (!time) return '';
    const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
    if (seconds < 10) return '刚刚';
    if (seconds < 60) return `${seconds} 秒前`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
    return `${Math.floor(seconds / 3600)} 小时前`;
  }
  function renderHealth() {
    const items = health?.items || [];
    const running = Boolean(health?.running);
    const issues = items.filter((entry) => entry.status === 'failed').length;
    const unverified = items.filter((entry) => entry.status === 'unverified').length;
    const blocked = !running && !appState.paused;
    const blockedHint = $('#health-blocked');
    blockedHint.hidden = !blocked;
    const pauseShortcut = blbe.platform === 'darwin' ? '⌥⌘P' : 'Ctrl+Alt+P';
    blockedHint.textContent = blocked ? `当前正在监听中，请先停止监听（${pauseShortcut}）后再测试。` : '';
    healthMicStart.hidden = !running || !pendingMicCapture;
    const answerTiming = items.find((entry) => entry.id === 'answer')?.detail || '';
    healthAction.disabled = startingHealth || (!running && Boolean(appState.capturing || !appState.paused));
    healthAction.title = blocked ? '先暂停收听再检测' : '会调用当前服务，可能产生费用；仅使用脱敏资料。';
    healthSampleButton.disabled = Boolean(appState.capturing || !appState.paused);
    healthAction.textContent = running ? '停止' : health?.completedAt ? '重新检测' : '开始检测';
    if (running && !healthDetailsOpen && healthManualRequest?.runId === health.runId) {
      healthSummary.textContent = '需人工操作，请展开信息';
    } else if (running) {
      const applicable = items.filter((entry) => entry.status !== 'skipped');
      const done = applicable.filter((entry) => !['pending', 'running'].includes(entry.status) && !(pendingMicCapture && entry.id === 'microphone') && !(pendingSystemRetry && entry.id === 'system-audio')).length;
      healthSummary.textContent = `正在检测 ${Math.min(done + 1, applicable.length)}/${applicable.length}：${items.find((entry) => entry.status === 'running' || (pendingMicCapture && entry.id === 'microphone') || (pendingSystemRetry && entry.id === 'system-audio'))?.label || '准备中'}`;
    } else if (health?.cancelled) healthSummary.textContent = `检测已停止，仍有项目尚未验证${health.completedAt ? ` · 上次检测：${relativeTime(health.completedAt)}` : ''}`;
    else if (!health?.completedAt) healthSummary.textContent = '还没检测过，面试前建议测一下';
    else if (health.stale) healthSummary.textContent = `${health.staleReason === 'age' ? '上次检测已超过 24 小时' : health.staleReason === 'device' ? '音频设备已改变' : '配置已改变'}，建议重新检测`;
    else if (issues) healthSummary.textContent = `有 ${issues} 项需要处理 · 上次检测：${relativeTime(health.completedAt)}`;
    else if (unverified) healthSummary.textContent = `有 ${unverified} 项尚未验证 · 上次检测：${relativeTime(health.completedAt)}`;
    else healthSummary.textContent = `一切正常${answerTiming ? ` · ${answerTiming}` : ''} · 上次检测：${relativeTime(health.completedAt)}`;
    const allPassed = Boolean(health?.completedAt) && !health?.cancelled && items.length > 0
      && items.every((entry) => ['ok', 'skipped'].includes(entry.status));
    const status = running || startingHealth ? 'running' : issues ? 'failed'
      : allPassed ? (health.stale ? 'stale' : 'passed') : items.length ? 'incomplete' : 'idle';
    $('#health-status').setAttribute('data-state', status);
    healthDetailsToggle.disabled = !items.length;
    healthDetailsToggle.title = items.length ? (healthDetailsOpen ? '收起检测详情' : '展开检测详情') : '';
    $('#health-chevron').hidden = !items.length;
    $('#health-chevron').innerHTML = icon('chevron-down', { size: 14 });
    healthDetailsToggle.setAttribute('aria-expanded', String(healthDetailsOpen));
    healthHost.hidden = !healthDetailsOpen || !items.length;
    $('#health-check').classList.toggle('stale', Boolean(health?.stale));
    healthList.replaceChildren(...items.map((entry) => {
      const row = document.createElement('div');
      row.className = `health-item ${['ok', 'failed', 'unverified', 'running', 'skipped'].includes(entry.status) ? entry.status : 'pending'}${entry.slow ? ' slow' : ''}`;
      const mark = document.createElement('span'); mark.className = 'health-mark';
      mark.textContent = entry.status === 'ok' ? '✓' : entry.status === 'failed' ? '✗' : entry.status === 'unverified' ? '!' : entry.status === 'running' ? '…' : '–';
      const description = document.createElement('span');
      description.textContent = `${entry.label}${entry.detail ? ` · ${entry.detail}` : ''}${entry.slow ? ' · 较慢' : ''}`;
      if (entry.conditions) description.textContent += ` · 蓝牙输出：${entry.conditions.bluetooth === 'yes' ? '是' : entry.conditions.bluetooth === 'no' ? '否' : '未知'} · ${entry.conditions.muted === false ? '已确认输出未静音' : '输出静音状态未知'}`;
      const duration = document.createElement('span'); duration.textContent = elapsed(entry.elapsedMs);
      row.append(mark, description, duration);
      if (entry.id === 'microphone') {
        healthMicHelp.hidden = !running || !['running', 'failed', 'unverified'].includes(entry.status);
        row.append(healthMicHelp);
      }
      if (entry.id === 'system-audio') {
        healthSystemHelp.hidden = entry.status === 'ok' || Boolean(pendingSystemRetry);
        healthSystemRetry.hidden = !pendingSystemRetry || !running;
        row.append(healthSystemHelp, healthSystemRetry);
      }
      return row;
    }));
  }
  healthDetailsToggle.addEventListener('click', () => { if (!health?.items?.length) return; healthDetailsOpen = !healthDetailsOpen; renderHealth(); });
  healthSampleButton.addEventListener('click', async () => {
    try {
      const playback = await blbe.healthOpenSample();
      healthSampleOpenedAt = Date.now();
      $('#health-system-note').textContent = playback?.mode === 'playing'
        ? '测试片段正在重复播放（最多 20 秒）。听到声音后勾选确认，随后回采 6 秒；检测结束会自动停止。'
        : '已打开测试片段。请在外部播放器开始或循环播放，再勾选确认；随后回采 6 秒。';
      startSystemCaptureIfReady();
    } catch { healthSampleOpenedAt = 0; $('#health-system-note').textContent = '无法播放测试音源，请检查系统输出设备和音量后重试。'; }
  });
  healthSystemConfirm.addEventListener('change', startSystemCaptureIfReady);
  healthSystemRetry.addEventListener('click', () => {
    const request = pendingSystemRetry;
    if (!request || !health?.running || request.runId !== health.runId) return;
    pendingSystemRetry = null;
    const item = health.items.find((entry) => entry.id === 'system-audio');
    if (item) { item.status = 'running'; item.detail = ''; }
    prepareSystemCapture(request);
  });
  function prepareSystemCapture(request) {
    healthSystemConfirm.checked = false;
    healthSampleOpenedAt = 0;
    pendingSystemCapture = request;
    clearTimeout(systemWaitTimer);
    systemWaitTimer = setTimeout(() => {
      pendingSystemCapture = null;
      clearHealthManualRequest(request);
      blbe.healthPcm({ ...request, arrayBuffer: new ArrayBuffer(0), sourceConfirmed: false, bluetooth: $('input[name="health-bluetooth"]:checked').value });
    }, 60000);
    renderHealth();
  }
  healthMicStart.addEventListener('click', () => {
    const request = pendingMicCapture;
    if (!request || !health?.running || request.runId !== health.runId) return;
    pendingMicCapture = null;
    const item = health.items.find((entry) => entry.id === 'microphone');
    if (item) { item.status = 'running'; item.detail = '请说话，最多检测 10 秒，说完停顿后自动结束。'; }
    $('#health-mic-note').textContent = '请对着麦克风说一句话，系统会自动检测(等待10秒)；';
    renderHealth();
    captureHealthAudio(request);
  });
  healthAction.addEventListener('click', async () => {
    if (health?.running) { blbe.healthStop(); return; }
    if (startingHealth) return;
    startingHealth = true;
    healthSystemConfirm.checked = false;
    healthSampleOpenedAt = 0;
    $('#health-note').textContent = '检测会调用当前服务，可能产生费用；仅发送固定测试资料和测试音频。';
    renderHealth();
    try {
      await beforeStart();
      const next = await blbe.healthStart();
      updateHealth(next);
    } catch (error) { $('#health-note').textContent = error.message.replace(/^Error invoking remote method '[^']+': /, ''); }
    finally { startingHealth = false; renderHealth(); }
  });
  const healthCaptureStops = new Map();
  async function captureHealthAudio(request) {
    const { runId, channel } = request;
    if (!health?.running || runId !== health.runId) return;
    const capture = createHealthAudioCapture({ mediaDevices: navigator.mediaDevices, AudioContext, MediaStream });
    const key = `${runId}:${channel}`;
    if (channel === 'them') clearHealthManualRequest(request);
    let countdownTimer;
    healthCaptureStops.set(key, () => { clearInterval(countdownTimer); capture.stop(); });
    const result = await capture.capture(channel, channel === 'them' ? 6000 : 10000, () => {
      if (channel !== 'you') return;
      const deadline = Date.now() + 10000;
      const updateCountdown = () => {
        const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        $('#health-mic-note').textContent = `请对着麦克风说一句话，系统会自动检测(等待${seconds}秒)；`;
      };
      updateCountdown();
      countdownTimer = setInterval(updateCountdown, 250);
    });
    clearInterval(countdownTimer);
    healthCaptureStops.delete(key);
    clearHealthManualRequest(request);
    if (result.cancelled || !health?.running || runId !== health.runId) return;
    blbe.healthPcm({ ...result, runId, channel,
      sourceConfirmed: channel === 'them' && healthSystemConfirm.checked && healthSampleOpenedAt > 0,
      bluetooth: $('input[name="health-bluetooth"]:checked').value });
  }
  function clearHealthManualRequest({ runId, channel }) {
    if (healthManualRequest?.runId !== runId || healthManualRequest.channel !== channel) return;
    healthManualRequest = null;
    renderHealth();
  }
  function stopHealthCapture({ runId, channel }) {
    if (pendingMicCapture?.runId === runId && channel === 'you') { pendingMicCapture = null; }
    if (pendingSystemRetry?.runId === runId && channel === 'them') pendingSystemRetry = null;
    clearHealthManualRequest({ runId, channel });
    healthCaptureStops.get(`${runId}:${channel}`)?.();
    if (pendingSystemCapture?.runId === runId) { pendingSystemCapture = null; clearTimeout(systemWaitTimer); }
  }
  blbe.on('health:capture-stop', stopHealthCapture);
  blbe.on('health:sample-error', ({ message }) => { healthSampleOpenedAt = 0; healthSystemConfirm.checked = false; $('#health-system-note').textContent = message; });
  function updateHealth(next) {
    if (next.runId < healthLiveRunId) return;
    if (next.runId === healthLiveRunId && health?.runId === next.runId && !health.running && next.running) return;
    if (next.running && next.runId > healthExpandedRunId) {
      healthExpandedRunId = next.runId;
      healthDetailsOpen = true;
      $('#health-mic-note').textContent = '请对着麦克风说一句话，系统会自动检测(等待10秒)；';
      $('#health-system-note').textContent = '播放测试音源，听到声音后勾选确认，系统将回采 6 秒并验证转写。';
    }
    if (!next.running || next.runId !== health?.runId) {
      healthManualRequest = null;
      pendingMicCapture = null;
      pendingSystemRetry = null;
    }
    healthLiveRunId = next.runId;
    health = next;
    if (!next.running) { pendingSystemCapture = null; clearTimeout(systemWaitTimer); }
    for (const [key, stop] of healthCaptureStops) if (!next.running || !key.startsWith(`${next.runId}:`)) stop();
    renderHealth();
  }
  blbe.on('health:state', updateHealth);
  blbe.on('health:capture-request', (request) => {
    if (!health?.running || request.runId !== health.runId) return;
    healthManualRequest = request;
    $(request.channel === 'you' ? '#health-mic-note' : '#health-system-note').textContent = request.channel === 'you'
      ? (request.retry ? '未检测到有效讲话，请点击「重新检测麦克风」。' : '请对着麦克风说一句话，系统会自动检测(等待10秒)；')
      : blbe.platform === 'darwin'
        ? '点击播放测试音源，听到片段后勾选确认。最多等待 60 秒，然后回采 6 秒。'
        : '请打开测试音源，在外部播放器开始或循环播放，再勾选未静音确认。最多等待 60 秒，然后回采 6 秒。';
    renderHealth();
    if (request.channel === 'them') {
      if (request.retry) {
        pendingSystemRetry = request;
        renderHealth();
      } else prepareSystemCapture(request);
    } else if (request.retry) {
      pendingMicCapture = request;
      renderHealth();
    } else captureHealthAudio(request);
  });
  window.addEventListener('beforeunload', () => {
    clearTimeout(systemWaitTimer);
    for (const stop of healthCaptureStops.values()) stop();
    blbe.healthStop();
  });
  const healthClock = setInterval(() => {
    if (health?.completedAt && Date.now() - health.completedAt > 86400000 && !health.stale) health = { ...health, stale: true, staleReason: 'age' };
    renderHealth();
  }, 30000);
  window.addEventListener('beforeunload', () => clearInterval(healthClock));
  function updateAppState(next) {
    if ((next.revision ?? 0) < (appState.revision ?? 0)) return;
    appState = next;
    renderHealth();
  }
  function refreshAppState() {
    return blbe.appState().then(updateAppState).catch(() => {});
  }
  blbe.on('app:state', updateAppState);
  // Recover missed events while inactive, and close the initial snapshot/subscription gap.
  window.addEventListener('focus', refreshAppState);
  refreshAppState();
  navigator.mediaDevices?.addEventListener('devicechange', () => blbe.healthDeviceChanged());
  renderHealth();

  async function refresh() {
    const next = await blbe.healthGet();
    updateHealth(next);
  }
  await refresh();
  return { refresh };
}
