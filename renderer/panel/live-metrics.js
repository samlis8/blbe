// Local, bounded diagnostics. Only timestamps, output names and durations enter here.
export function createLiveMetrics(now = Date.now, onChange = () => {}) {
  const active = new Map();
  const samples = new Map();
  const pending = [];
  let speechEnd, transcript, silenceMs;

  function reset() {
    active.clear();
    pending.length = 0;
    samples.clear();
    speechEnd = transcript = silenceMs = undefined;
    onChange();
  }

  function rendered() {
    const end = now();
    for (const { output, start, token } of pending) {
      if (!(start.enqueuedAt <= start.startedAt && start.startedAt <= token && token <= end)) continue;
      const row = { queueMs: start.startedAt - start.enqueuedAt,
        firstTokenMs: token - start.startedAt, renderMs: end - token };
      if (start.transcriptAt <= start.enqueuedAt) {
        row.dispatchMs = start.enqueuedAt - start.transcriptAt;
        // A streaming transcript can arrive before VAD confirms the pause.
        if (start.speechEndAt <= start.enqueuedAt && start.silenceMs > 0) {
          row.silenceMs = start.silenceMs;
          row.voiceToTextMs = Math.max(0, start.transcriptAt - start.speechEndAt + start.silenceMs);
          row.voiceToFirstMs = end - start.speechEndAt + start.silenceMs;
        }
        if (start.speechEndAt <= start.transcriptAt) {
          row.transcriptionMs = start.transcriptAt - start.speechEndAt;
          row.totalMs = end - start.speechEndAt;
        }
      }
      if (!samples.has(output)) samples.set(output, []);
      const rows = samples.get(output);
      rows.push(row);
      if (rows.length > 100) rows.shift();
    }
    if (pending.length) {
      pending.length = 0;
      onChange();
    }
  }

  function summary() {
    const result = [];
    for (const [output, rows] of samples) {
      for (const stage of new Set(rows.flatMap(Object.keys))) {
        const values = rows.map(row => row[stage]).filter(Number.isFinite).sort((a, b) => a - b);
        if (values.length) result.push({ output, stage, count: values.length, latest: rows.findLast(row => Number.isFinite(row[stage]))[stage],
          p50: values[Math.ceil(values.length * .5) - 1], p95: values[Math.ceil(values.length * .95) - 1] });
      }
    }
    return result;
  }

  return {
    reset, rendered, summary,
    clearSamples() { samples.clear(); onChange(); },
    speechStarted() { speechEnd = transcript = silenceMs = undefined; },
    speechEnded(quietMs = 0) { speechEnd = now(); silenceMs = quietMs; },
    transcribed() { transcript = now(); },
    timing: () => ({ speechEndAt: speechEnd, silenceMs, transcriptAt: transcript }),
    start(id, timing) { active.set(id, { ...timing, seen: new Set() }); },
    token(id, output) {
      const start = active.get(id);
      if (!start || start.seen.has(output)) return;
      start.seen.add(output);
      pending.push({ output, start, token: now() });
    },
    finish(id) { active.delete(id); }
  };
}
