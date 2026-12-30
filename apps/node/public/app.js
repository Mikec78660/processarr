const state = { tab: 'overview', status: null, pollTimer: null };
const view = document.getElementById('view');
const toastEl = document.getElementById('toast');

function esc(value) { return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function attr(value) { return esc(value); }
function fmtBytes(n) { const num = Number(n) || 0; if (num <= 0) return '0 B'; const units = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let v = num; while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; } return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`; }
function fmtAgo(iso) { if (!iso) return 'never'; const t = Date.parse(iso); if (!Number.isFinite(t)) return String(iso); const s = Math.max(0, Math.round((Date.now() - t) / 1000)); if (s < 60) return `${s}s ago`; if (s < 3600) return `${Math.floor(s / 60)}m ago`; if (s < 86400) return `${Math.floor(s / 3600)}h ago`; return `${Math.floor(s / 86400)}d ago`; }
let toastTimer = null;
function toast(message, kind = 'ok') { toastEl.textContent = message; toastEl.className = `toast ${kind === 'error' ? 'error' : kind === 'ok' ? 'ok' : ''} show`; clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3800); }
async function api(path, options = {}) {
  const res = await fetch(path, { method: options.method || 'GET', headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: options.body !== undefined ? JSON.stringify(options.body) : undefined });
  let json = null; try { json = await res.json(); } catch (e) {}
  if (!res.ok || (json && json.ok === false)) throw new Error(json?.error || `HTTP ${res.status}`);
  return json;
}

async function loadStatus() {
  const s = await api('/api/node/status');
  state.status = s;
  const pill = document.getElementById('nodeStatusPill');
  const label = !s.serverUrl || !s.token ? 'unpaired' : s.paused ? 'paused' : s.connected ? 'online' : s.connectionState;
  pill.textContent = label;
  pill.className = `pill ${label === 'online' ? 'green' : label === 'paused' || label === 'unpaired' ? 'amber' : 'red'}`;
  document.getElementById('nodeNameTag').textContent = s.name;
  return s;
}

function render() {
  const s = state.status;
  if (!s) return;
  if (state.tab === 'settings') return renderSettings(s);
  return renderOverview(s);
}

function renderOverview(s) {
  const stats = s.stats || {};
  const active = s.activeJobs || [];
  const paused = s.paused;
  view.innerHTML = `
    <div class="page-head">
      <div><h1>Node overview</h1><p>Stats, status, current work and pause control for <strong>${esc(s.name)}</strong>.</p></div>
      <div class="btn-row"><button class="btn ${paused ? 'primary' : 'danger'}" id="pauseBtn">${paused ? '▶ Resume node' : '⏸ Pause node'}</button><button class="btn" id="refreshBtn">Refresh</button></div>
    </div>
    ${!s.serverUrl || !s.token ? `<div class="hint-box warn">This node is not connected to a server yet. Open <strong>Settings</strong> and enter the ProcessArr server URL and pair token from the server's Settings → Node Pairing page.</div>` : ''}
    ${s.connected ? '' : `<div class="hint-box warn">Connection state: <strong>${esc(s.connectionState)}</strong>${s.lastError ? ` — ${esc(s.lastError)}` : ''}. Check server URL and pair token in Settings.</div>`}
    ${s.paused ? `<div class="hint-box">Node is paused. It will not claim new jobs until resumed; a job already running finishes normally.</div>` : ''}
    <div class="cards">
      <div class="card"><div class="label">Node status</div><div class="value" style="font-size:22px">${s.connected ? (paused ? 'Paused' : 'Online') : esc(s.connectionState)}</div><div class="sub">${esc(s.serverName || 'no server')} · ${esc(s.serverUrl || 'not paired')}</div></div>
      <div class="card"><div class="label">Jobs completed · today</div><div class="value">${stats.jobsCompleted ?? 0}</div><div class="sub">${stats.jobsToday ?? 0} today · ${stats.jobsFailed ?? 0} failed total</div></div>
      <div class="card"><div class="label">Space saved · today</div><div class="value">${fmtBytes(stats.bytesSavedToday || 0)}</div><div class="sub">from jobs run by this node</div></div>
      <div class="card"><div class="label">Current work</div><div class="value">${active.length} / ${s.concurrency}</div><div class="sub">GPU mode: ${esc(s.gpu)} · revision ${esc(s.revision)}</div></div>
    </div>
    <div class="panel"><div class="panel-head"><h2>Currently working on</h2><span class="muted small">${active.length} active job${active.length === 1 ? '' : 's'}</span></div>
      <div class="panel-body">${active.length ? active.map((j) => `<div class="flow-card" style="margin-bottom:10px">
        <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><div><strong class="mono">${esc(j.jobId)}</strong> <span class="small muted">${esc(j.jobType)}</span><div class="path mono small">${esc(j.filePath)}</div></div><span class="small muted">started ${fmtAgo(j.startedAt)}</span></div>
        <div style="margin:9px 0"><div class="progress"><span style="width:${Number(j.progress) || 0}%"></span></div><span class="small muted">${Number(j.progress) || 0}%${j.step ? ` · ${esc(j.step)}` : ''}</span></div>
        <pre class="log-box">${esc((j.logs || []).join('\n') || '(waiting for plugin logs)')}</pre>
      </div>`).join('') : `<div class="empty">No active job. ${paused ? 'Node is paused.' : s.connected ? 'Waiting for the server to queue work.' : 'Connect to a server in Settings.'}</div>`}</div></div>
    <div class="panel"><div class="panel-head"><h2>Node details</h2></div><div class="panel-body">
      <div class="form-grid">
        <div class="field"><label>Server</label><div>${esc(s.serverName || '—')} <span class="mono small muted">${esc(s.serverUrl || '')}</span></div></div>
        <div class="field"><label>Node id / definition revision</label><div class="mono small">${esc(s.nodeId || '—')} · rev ${esc(s.revision)}</div></div>
        <div class="field"><label>FFmpeg</label><div class="small">${esc(s.ffmpeg?.version || 'unknown')}<div class="mono muted">${esc(s.ffmpeg?.path || 'ffmpeg')}</div></div></div>
        <div class="field"><label>Node version</label><div>${esc(s.version)}</div></div>
        <div class="field"><label>GPU selection</label><div>${esc(s.gpu)}</div></div>
        <div class="field"><label>Concurrent files</label><div>${esc(s.concurrency)}</div></div>
      </div>
    </div></div>
    <div class="panel"><div class="panel-head"><h2>Recent jobs on this node</h2></div><div class="panel-body">${(s.recentJobs || []).length ? (s.recentJobs || []).map((j) => `<div class="flow-card" style="margin-bottom:8px">
      <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><strong class="mono">${esc(j.jobId)}</strong><span class="badge ${esc(j.status)}">${esc(j.status)}</span></div>
      <div class="path mono small">${esc(j.filePath)}</div>
      ${j.error ? `<div class="hint-box warn" style="margin:7px 0 0">${esc(j.error)}</div>` : ''}
      <details style="margin-top:7px"><summary class="small muted" style="cursor:pointer">Logs</summary><pre class="log-box">${esc((j.logs || []).join('\n') || '(no logs)')}</pre></details>
    </div>`).join('') : '<div class="empty">No jobs run by this node yet.</div>'}</div></div>
  `;
  document.getElementById('pauseBtn').addEventListener('click', async () => {
    try { const res = await api('/api/node/pause', { method: 'POST', body: { paused: !s.paused } }); state.status = res; render(); toast(res.paused ? 'Node paused' : 'Node resumed'); } catch (e) { toast(e.message, 'error'); }
  });
  document.getElementById('refreshBtn').addEventListener('click', async () => { try { state.status = await loadStatus(); render(); toast('Refreshed'); } catch (e) { toast(e.message, 'error'); } });
}

function renderSettings(s) {
  const gpuOpts = (s.gpuOptions || []).map((g) => `<option value="${attr(g.value)}" ${s.gpu === g.value ? 'selected' : ''}>${esc(g.label)}</option>`).join('');
  view.innerHTML = `
    <div class="page-head"><div><h1>Node settings</h1><p>Everything that used to be edited in the node YAML file lives here in the node WebUI.</p></div></div>
    <div class="hint-box">Enter the ProcessArr server URL and pair token from the server's <strong>Settings → Node Pairing</strong> page. GPU selection and concurrent-file limit are stored on this node and sent to the server on each heartbeat.</div>
    <div class="panel"><div class="panel-head"><h2>Connection to ProcessArr server</h2></div><div class="panel-body">
      <form id="nodeSettingsForm"><div class="form-grid">
        <div class="field full"><label>Server URL</label><input type="text" name="serverUrl" value="${attr(s.serverUrl || '')}" placeholder="http://192.168.0.166:8787"><div class="help">Base URL of the ProcessArr server, including port. No trailing slash needed.</div></div>
        <div class="field full"><label>Pair token</label><input type="text" name="token" value="${attr(s.token || '')}" placeholder="Paste the pair token from the server"><div class="help">Found on the server under Settings → Node Pairing. Used to register, fetch flow definitions and claim jobs.</div></div>
        <div class="field"><label>Node name</label><input type="text" name="name" value="${attr(s.name || '')}" required></div>
        <div class="field"><label>GPU selection</label><select name="gpu">${gpuOpts}</select><div class="help">Which hardware encoder path this node should use when running encode plugins.</div></div>
        <div class="field"><label>Concurrent files</label><input type="number" name="concurrency" min="1" max="32" value="${attr(s.concurrency || 1)}"><div class="help">How many files this node processes at the same time.</div></div>
        <div class="field"><label>FFmpeg detected on this node</label><div class="small">${esc(s.ffmpeg?.version || 'unknown')}<div class="mono muted">${esc(s.ffmpeg?.path || 'ffmpeg')}</div></div><div class="help">ProcessArr uses Jellyfin's ffmpeg build on the node, same as Tdarr.</div></div>
      </div>
      <div class="btn-row" style="margin-top:14px"><button type="submit" class="btn primary">Save & connect</button><button type="button" class="btn" id="nodeRefresh">Refresh status</button></div>
      </form>
    </div></div>
    <div class="panel"><div class="panel-head"><h2>Status</h2></div><div class="panel-body"><div class="form-grid">
      <div class="field"><label>Connection</label><div><span class="badge ${s.connected ? 'online' : esc(s.connectionState)}">${s.connected ? (s.paused ? 'paused' : 'online') : esc(s.connectionState)}</span></div></div>
      <div class="field"><label>Node id</label><div class="mono small">${esc(s.nodeId || 'not registered')}</div></div>
      <div class="field"><label>Server name</label><div>${esc(s.serverName || '—')}</div></div>
      <div class="field"><label>Definition revision</label><div>${esc(s.revision)}</div></div>
      ${s.lastError ? `<div class="field full"><label>Last error</label><div class="hint-box warn">${esc(s.lastError)}</div></div>` : ''}
    </div></div></div>
  `;
  document.getElementById('nodeSettingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const res = await api('/api/node/config', { method: 'POST', body: {
        serverUrl: f.get('serverUrl'), token: f.get('token'), name: f.get('name'),
        gpu: f.get('gpu'), concurrency: Number(f.get('concurrency'))
      } });
      state.status = res; toast('Node settings saved — connecting to server'); render();
    } catch (err) { toast(err.message, 'error'); }
  });
  document.getElementById('nodeRefresh').addEventListener('click', async () => { try { state.status = await loadStatus(); render(); toast('Status refreshed'); } catch (e) { toast(e.message, 'error'); } });
}

async function poll() {
  const activeEl = document.activeElement;
  const editing = state.tab === 'settings' && view.querySelector('#nodeSettingsForm') && activeEl && ['INPUT', 'SELECT', 'TEXTAREA'].includes(activeEl.tagName);
  try {
    const s = await loadStatus();
    if (!editing) render();
  } catch (e) { /* polling errors are ignored */ }
}

async function boot() {
  await loadStatus();
  render();
  document.querySelectorAll('#nodeNav button').forEach((b) => b.addEventListener('click', async () => {
    state.tab = b.dataset.tab;
    document.querySelectorAll('#nodeNav button').forEach((x) => x.classList.toggle('active', x === b));
    render();
  }));
  state.pollTimer = setInterval(poll, 2000);
}
boot().catch((e) => { view.innerHTML = `<div class="hint-box warn">Startup error: ${esc(e.message)}</div>`; });
