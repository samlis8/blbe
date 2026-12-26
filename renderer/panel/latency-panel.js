const stages = {
  voiceToFirstMs: '停顿到首字',
  silenceMs: '静音确认',
  voiceToTextMs: '停顿到转写',
  dispatchMs: '转写到入队',
  queueMs: '排队',
  firstTokenMs: '任务到首字',
  renderMs: '首字渲染'
};

export function bindLatencyPanel(root, metrics) {
  const details = root.querySelector('#latency');
  const output = root.querySelector('#latency-output');
  const table = root.querySelector('#latency-table');
  const empty = root.querySelector('#latency-empty');
  function refresh() {
    if (!details.open) return;
    const rows = metrics.summary().filter(row => row.output === output.value);
    const body = table.tBodies[0];
    body.replaceChildren();
    for (const [key, label] of Object.entries(stages)) {
      const row = rows.find(item => item.stage === key);
      if (!row) continue;
      const tr = body.insertRow();
      for (const value of [label, row.latest, row.p50, row.p95, row.count]) {
        tr.insertCell().textContent = value;
      }
    }
    table.hidden = !body.rows.length;
    empty.hidden = !table.hidden;
  }
  details.addEventListener('toggle', refresh);
  output.addEventListener('change', refresh);
  root.querySelector('#latency-clear').addEventListener('click', metrics.clearSamples);
  return refresh;
}
