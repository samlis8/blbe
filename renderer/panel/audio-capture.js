// Microphone ("you") and meeting audio ("them") capture, both as 16 kHz Int16 PCM.

const WORKLET_URL = '../audio-worklet-processor.js';

async function openPcmPipeline(stream, onPcm, log) {
  const context = new AudioContext({ sampleRate: 16000 });
  const source = context.createMediaStreamSource(stream);
  try {
    await context.audioWorklet.addModule(WORKLET_URL);
    const node = new AudioWorkletNode(context, 'blbe-audio-processor');
    node.port.onmessage = (event) => onPcm(event.data);
    source.connect(node);
    return { close: () => { node.disconnect(); context.close(); } };
  } catch (error) {
    log('AudioWorklet failed, falling back to ScriptProcessor: ' + error.message);
    const processor = context.createScriptProcessor(1024, 1, 1);
    const sink = context.createGain();
    sink.gain.value = 0;
    source.connect(processor);
    processor.connect(sink);
    sink.connect(context.destination);
    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      const output = new Int16Array(input.length);
      for (let i = 0; i < input.length; i++) {
        const s = Math.max(-1, Math.min(1, input[i]));
        output[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      onPcm(output.buffer);
    };
    return {
      close: () => {
        processor.onaudioprocess = null;
        processor.disconnect();
        source.disconnect();
        sink.disconnect();
        context.close();
      }
    };
  }
}

function micErrorMessage(error, platform) {
  const name = error && error.name;
  // DOMException.name is the reliable signal; the message text varies by Chromium version.
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '没有找到麦克风。请接入麦克风，或在系统声音设置中选择默认输入设备。';
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return platform === 'win32'
      ? '麦克风权限被拒绝。请前往「设置 → 隐私和安全性 → 麦克风」允许 blbe 使用。'
      : '麦克风权限被拒绝。请前往「系统设置 → 隐私与安全性 → 麦克风」允许 blbe 使用。';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '麦克风无法启动，可能正被其他应用独占。';
  }
  return '无法开始采集麦克风声音，请检查麦克风权限。';
}

export function createAudioCapture({ platform, onMicPcm, onSystemPcm, onError, log }) {
  const streams = { mic: null, system: null };
  const pipelines = { mic: null, system: null };
  let starting = null;
  let generation = 0;
  let activeSessionId = null;

  function current(mine) { return mine === generation; }

  async function startMic(mine, sessionId) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, sampleRate: 16000 }
    });
    if (!stream.getAudioTracks().length) {
      stream.getTracks().forEach((track) => track.stop());
      throw Object.assign(new Error('no microphone track'), { name: 'NotFoundError' });
    }
    if (!current(mine)) { stream.getTracks().forEach((track) => track.stop()); return; }
    streams.mic = stream;
    try {
      const pipeline = await openPcmPipeline(stream, (pcm) => { if (current(mine)) onMicPcm(pcm, sessionId); }, log);
      if (!current(mine)) {
        pipeline.close();
        stream.getTracks().forEach((track) => track.stop());
        if (streams.mic === stream) streams.mic = null;
        return;
      }
      pipelines.mic = pipeline;
    } catch (error) {
      if (streams.mic === stream) streams.mic = null;
      stream.getTracks().forEach((track) => track.stop());
      throw error;
    }
  }

  async function startSystem(mine, sessionId) {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      if (current(mine)) onError('当前设备不支持采集会议声音。', sessionId);
      return;
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    if (!current(mine)) { stream.getTracks().forEach((track) => track.stop()); return; }
    stream.getVideoTracks().forEach((track) => track.stop());
    const tracks = stream.getAudioTracks();
    if (!tracks.length) {
      stream.getTracks().forEach((track) => track.stop());
      if (current(mine)) onError(platform === 'win32'
        ? '没有拿到会议声音。请确认音频设备没有处于独占模式。'
        : '没有拿到会议声音。采集会议声音需要 macOS 14.4 或更高版本。', sessionId);
      return;
    }
    streams.system = stream;
    try {
      const pipeline = await openPcmPipeline(new MediaStream(tracks), (pcm) => { if (current(mine)) onSystemPcm(pcm, sessionId); }, log);
      if (!current(mine)) {
        pipeline.close();
        stream.getTracks().forEach((track) => track.stop());
        if (streams.system === stream) streams.system = null;
        return;
      }
      pipelines.system = pipeline;
    } catch (error) {
      if (streams.system === stream) streams.system = null;
      stream.getTracks().forEach((track) => track.stop());
      throw error;
    }
  }

  function stopOne(key) {
    if (pipelines[key]) { pipelines[key].close(); pipelines[key] = null; }
    if (streams[key]) { streams[key].getTracks().forEach((track) => track.stop()); streams[key] = null; }
  }

  return {
    start(sessionId) {
      if (activeSessionId === sessionId && (starting || streams.mic || streams.system)) return starting || Promise.resolve();
      const mine = ++generation;
      activeSessionId = sessionId;
      stopOne('mic');
      stopOne('system');
      const run = Promise.all([
        startMic(mine, sessionId).catch((error) => { if (current(mine)) { log('mic error: ' + (error && error.name)); onError(micErrorMessage(error, platform), sessionId); } }),
        startSystem(mine, sessionId).catch((error) => { if (current(mine)) { log('system audio error: ' + (error && error.message)); onError('无法采集会议声音。请在系统设置里给 blbe 打开「录屏与系统录音」权限。', sessionId); } })
      ]);
      starting = run;
      return run.finally(() => { if (starting === run) starting = null; });
    },
    stop() {
      generation += 1;
      activeSessionId = null;
      stopOne('mic');
      stopOne('system');
    }
  };
}
