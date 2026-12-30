const state = {
  tab: 'dashboard',
  settingsTab: 'library',
  settings: {},
  flows: [],
  plugins: [],
  apps: [],
  libraries: [],
  nodes: [],
  jobs: [],
  dashboard: null,
  profileEvents: [],
  editingFlow: null,
  flowPreviewSeq: 0,
  pollTimer: null
};

const modalRoot = document.getElementById('modalRoot');
const view = document.getElementById('view');
const toastEl = document.getElementById('toast');

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function attr(value) { return esc(value); }
function fmtBytes(n) {
  const num = Number(n) || 0;
  if (num <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = num;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}
function fmtDuration(ms) {
  const n = Number(ms) || 0;
  if (n < 1000) return `${n} ms`;
  if (n < 60000) return `${(n / 1000).toFixed(1)} s`;
  return `${Math.floor(n / 60000)}m ${Math.round((n % 60000) / 1000)}s`;
}
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString();
}
function fmtAgo(iso) {
  if (!iso) return 'never';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return String(iso);
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
function labelStatus(s) { return String(s || '').replace(/_/g, ' '); }
function statusBadge(s) { return `<span class="badge ${esc(s)}">${esc(labelStatus(s))}</span>`; }
function typeBadge(t) { return `<span class="badge ${esc(t)}">${esc(t)}</span>`; }

let toastTimer = null;
function toast(message, kind = 'ok') {
  toastEl.textContent = String(message || '');
  toastEl.className = `toast ${kind === 'error' ? 'error' : kind === 'ok' ? 'ok' : ''} show`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.classList.remove('show'); }, 4200);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch (e) { json = null; }
  if (!res.ok || (json && json.ok === false)) {
    const problems = json?.problems?.length ? `: ${json.problems.join('; ')}` : '';
    const err = new Error(`${json?.error || `HTTP ${res.status}`}${problems}`);
    err.data = json;
    err.status = res.status;
    throw err;
  }
  return json;
}

async function refreshBase() {
  const [settings, flows, plugins, apps, libraries] = await Promise.all([
    api('/api/settings'), api('/api/flows'), api('/api/plugins'), api('/api/apps'), api('/api/libraries')
  ]);
  state.settings = settings.settings;
  state.flows = flows.flows;
  state.plugins = plugins.plugins;
  state.apps = apps.apps;
  state.libraries = libraries.libraries;
}
function pluginById(id) { return state.plugins.find((p) => p.id === id); }
function flowById(id) { return state.flows.find((f) => f.id === id); }
function appById(id) { return state.apps.find((a) => a.id === id); }
function libraryById(id) { return state.libraries.find((l) => l.id === id); }

function closeModal() {
  modalRoot.innerHTML = '';
  state.editingFlow = null;
}

function openJobModal(jobId) {
  api(`/api/jobs/${jobId}`).then(({ job }) => {
    modalRoot.innerHTML = `<div class="modal-overlay"><div class="modal"><div class="modal-head"><h2>Job ${esc(job.id)} ${statusBadge(job.status)}</h2><button class="close-x" data-close>×</button></div>
      <div class="modal-body">
        <div class="form-grid">
          <div class="field"><label>File</label><div class="mono path">${esc(job.file_path)}</div></div>
          <div class="field"><label>Library / Flow / Node</label><div>${esc(libraryById(job.library_id)?.name || '—')} · ${esc(flowById(job.flow_id)?.name || '—')} · ${esc(state.nodes.find((n) => n.id === job.node_id)?.name || '—')}</div></div>
          <div class="field"><label>Original / Final size</label><div>${fmtBytes(job.original_size)} → ${fmtBytes(job.final_size)} · saved ${fmtBytes(job.bytes_saved)}</div></div>
          <div class="field"><label>Created / Started / Completed</label><div>${fmtDate(job.created_at)} · ${fmtDate(job.started_at)} · ${fmtDate(job.completed_at)}</div></div>
          <div class="field full"><label>Final path</label><div class="mono path">${esc(job.final_path || '—')}</div></div>
          ${job.error ? `<div class="field full"><label>Error</label><div class="hint-box warn">${esc(job.error)}</div></div>` : ''}
          ${job.job_type === 'profile-conversion' ? `<div class="field full"><label>Profile conversion target</label><pre class="log-box">${esc(JSON.stringify({ target: job.target, variables: job.variables }, null, 2))}</pre></div>` : ''}
          <div class="field full"><label>Logs</label><pre class="log-box">${esc((job.logs || []).join('\n') || '(no logs)')}</pre></div>
        </div>
      </div>
      <div class="modal-foot"><button class="btn" data-close>Close</button></div></div></div>`;
    bindModalClose();
  }).catch((e) => toast(e.message, 'error'));
}

function bindModalClose() {
  modalRoot.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
  modalRoot.querySelector('.modal-overlay')?.addEventListener('click', (e) => { if (e.target.classList.contains('modal-overlay')) closeModal(); });
}

// ---------- Dashboard ----------
async function loadDashboard() {
  const data = await api('/api/dashboard');
  state.dashboard = data;
  state.nodes = data.nodes || data.nodes || [];
  state.profileEvents = data.profileEvents || [];
  const online = data.nodesOnline; const total = data.nodesTotal;
  const pill = document.getElementById('topStatus');
  pill.textContent = `${online}/${total} node${total === 1 ? '' : 's'} online · ${data.activeJobs} active job${data.activeJobs === 1 ? '' : 's'}`;
  pill.className = `pill ${online > 0 ? 'green' : total > 0 ? 'amber' : ''}`;
}

function renderDashboard() {
  const d = state.dashboard;
  if (!d) { view.innerHTML = '<div class="empty">Loading dashboard…</div>'; return; }
  const o = d.outcomes24h || { success: 0, failed: 0, skipped: 0, total: 0 };
  const pa = d.profileActions || {};
  const profileTotal = Object.values(pa).reduce((a, b) => a + Number(b || 0), 0);
  view.innerHTML = `
    <div class="page-head">
      <div><h1>Dashboard</h1><p>ProcessArr activity over the last 24 hours — real job outcomes, space savings and Arr profile feedback.</p></div>
      <div class="btn-row"><button class="btn" id="dashScan">Scan libraries now</button><button class="btn" id="dashReconcile">Run profile sync now</button></div>
    </div>
    <div class="cards">
      <div class="card"><div class="label">Job outcomes · 24h</div><div class="value">${o.total}</div>
        <div class="split"><span class="ok">✓ ${o.success} success</span><span class="fail">✕ ${o.failed} failed</span><span class="skip">↷ ${o.skipped} skipped</span></div>
      </div>
      <div class="card"><div class="label">Space savings · 24h</div><div class="value">${fmtBytes(d.spaceSaved24hBytes)}</div><div class="sub">from successful processed files</div></div>
      <div class="card"><div class="label">Queue</div><div class="value">${d.activeJobs}</div><div class="sub">${d.nodesOnline}/${d.nodesTotal} nodes online · ${d.libraries} libraries configured</div></div>
      <div class="card"><div class="label">Arr profile feedback</div><div class="value">${profileTotal}</div><div class="sub">${pa.queued ? `${pa.queued} queued conversion` : 'No pending conversions'}${pa.search_sent ? ` · ${pa.search_sent} upgrade searches sent` : ''}${pa.needs_local_access || pa.needs_library ? ` · ${(pa.needs_local_access || 0) + (pa.needs_library || 0)} need attention` : ''}</div></div>
    </div>
    <div class="panel"><div class="panel-head"><h2>Recent jobs</h2><button class="btn small ghost" data-goto="queue">View all queue →</button></div>
      <div class="panel-body tight">${jobsTableHtml(d.recentJobs || [], true, 10)}</div></div>
    <div class="panel"><div class="panel-head"><h2>Nodes</h2><button class="btn small ghost" data-goto="settings" data-settings-sub="pair">Node pairing →</button></div>
      <div class="panel-body tight">${nodesTableHtml(state.nodes, false)}</div></div>
    <div class="panel"><div class="panel-head"><h2>Arr profile feedback events</h2><span class="muted small">${(d.profileEvents || []).length} most recent</span></div>
      <div class="panel-body tight">${profileEventsTableHtml(d.profileEvents || [])}</div></div>
  `;
  document.getElementById('dashScan')?.addEventListener('click', async () => {
    try { const res = await api('/api/scan/run', { method: 'POST', body: {} }); toast(`Scan: ${res.summary.files} files, ${res.summary.queued} newly queued`); await loadDashboard(); renderDashboard(); } catch (e) { toast(e.message, 'error'); }
  });
  document.getElementById('dashReconcile')?.addEventListener('click', async () => {
    try { const res = await api('/api/profile/reconcile', { method: 'POST', body: {} }); const s = res.summary; toast(`Profile sync: ${s.conversions} conversion(s) queued, ${s.searches} upgrade search(es) sent${s.errors ? `, ${s.errors} error(s)` : ''}`); await loadDashboard(); renderDashboard(); } catch (e) { toast(e.message, 'error'); }
  });
  bindDataGoto();
}

function bindDataGoto() {
  view.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => {
    state.tab = b.dataset.goto;
    if (b.dataset.settingsSub) state.settingsTab = b.dataset.settingsSub;
    renderTab();
  }));
}

function jobsTableHtml(jobs, withLogs = true, limit = 0) {
  const list = limit ? jobs.slice(0, limit) : jobs;
  if (!list.length) return '<div class="empty">No jobs yet. Add a library, then Scan libraries now.</div>';
  return `<table><thead><tr><th>Status</th><th>Job</th><th>File</th><th>Library</th><th>Node</th><th>Progress</th><th>Saved</th><th>Duration</th><th>Created</th>${withLogs ? '<th></th>' : ''}</tr></thead><tbody>
  ${list.map((j) => `<tr>
    <td>${statusBadge(j.status)}${j.status === 'failed' && j.error ? `<div class="small muted" title="${attr(j.error)}">${esc(String(j.error).slice(0, 80))}</div>` : ''}</td>
    <td><span class="mono">${esc(j.id)}</span><div class="small muted">${esc(j.job_type)}</div></td>
    <td class="path mono">${esc(j.file_path)}</td>
    <td>${esc(libraryById(j.library_id)?.name || '—')}<div class="small muted">${esc(flowById(j.flow_id)?.name || '')}</div></td>
    <td>${esc(state.nodes.find((n) => n.id === j.node_id)?.name || '—')}</td>
    <td><div class="progress"><span style="width:${Number(j.progress) || 0}%"></span></div><span class="small muted">${Number(j.progress) || 0}%</span></td>
    <td>${fmtBytes(j.bytes_saved)}</td>
    <td>${fmtDuration(j.duration_ms)}</td>
    <td class="small muted">${fmtAgo(j.created_at)}</td>
    ${withLogs ? `<td><button class="btn small" data-job="${attr(j.id)}">Logs</button></td>` : ''}
  </tr>`).join('')}</tbody></table>`;
}
function bindJobButtons(root = view) {
  root.querySelectorAll('[data-job]').forEach((b) => b.addEventListener('click', () => openJobModal(b.dataset.job)));
}
function nodesTableHtml(nodes, withRemove = true) {
  if (!nodes || !nodes.length) return '<div class="empty">No nodes registered. The server starts with no nodes by default — open a ProcessArr node WebUI and enter this server URL and pair token.</div>';
  return `<table><thead><tr><th>Node</th><th>Status</th><th>GPU</th><th>Concurrency</th><th>FFmpeg</th><th>Last heartbeat</th><th>Current job</th><th>Stats</th>${withRemove ? '<th></th>' : ''}</tr></thead><tbody>
  ${nodes.map((n) => {
    let stats = {}; try { stats = typeof n.stats === 'string' ? JSON.parse(n.stats || '{}') : (n.stats || {}); } catch (e) {}
    return `<tr>
      <td><strong>${esc(n.name)}</strong><div class="small muted mono">${esc(n.id)}</div></td>
      <td>${statusBadge(n.paused ? 'paused' : (n.online ?? (Date.now() - Date.parse(n.last_heartbeat_at || 0) < 30000) ? 'online' : 'offline'))}</td>
      <td>${esc(n.gpu)}</td><td>${esc(n.concurrency)}</td><td class="small">${esc(String(n.ffmpeg_version || '').slice(0, 55))}</td>
      <td class="small muted">${fmtAgo(n.last_heartbeat_at)}</td><td class="mono small">${esc(n.current_job_id || '—')}</td>
      <td class="small">${stats.jobsCompleted ?? 0} done · ${stats.jobsFailed ?? 0} failed · saved ${fmtBytes(stats.bytesSavedToday || 0)}</td>
      ${withRemove ? `<td><button class="btn small danger" data-remove-node="${attr(n.id)}">Remove</button></td>` : ''}
    </tr>`;
  }).join('')}</tbody></table>`;
}
function profileEventsTableHtml(events) {
  if (!events || !events.length) return '<div class="empty">No Arr profile feedback events yet. Configure an app and a library with profile sync enabled.</div>';
  return `<table><thead><tr><th>Status</th><th>App</th><th>Item</th><th>File</th><th>Action</th><th>Current → target</th><th>Detail</th><th>Updated</th></tr></thead><tbody>
  ${events.map((ev) => `<tr>
    <td>${statusBadge(ev.status)}</td><td>${typeBadge(ev.app_type)}</td>
    <td>${esc(ev.item_title || '—')}</td><td class="path mono">${esc(ev.file_path || '—')}</td><td>${esc(ev.action)}</td>
    <td class="small mono">${esc(JSON.stringify(ev.current || {}))}<br>→ ${esc(JSON.stringify(ev.target || {}))}</td>
    <td class="small">${esc(ev.detail || '')}</td><td class="small muted">${fmtAgo(ev.updated_at)}</td>
  </tr>`).join('')}</tbody></table>`;
}

// ---------- Libraries ----------
async function renderLibrariesTab() {
  await refreshBase();
  view.innerHTML = `<div class="page-head"><div><h1>Libraries</h1><p>Folders ProcessArr watches and the import folders finished files go to.</p></div><button class="btn primary" id="libAdd">+ Add Library</button></div>
    ${librariesTableHtml(true)}`;
  bindLibraryActions();
}
function librariesTableHtml(withActions = true) {
  if (!state.libraries.length) return '<div class="panel"><div class="empty">No libraries configured yet. Settings → Library is where libraries are created, just like Sonarr/Radarr.</div></div>';
  return `<div class="panel"><div class="panel-body tight"><table><thead><tr><th>Name</th><th>Media type</th><th>Source folder</th><th>Arr library</th><th>Import folder</th><th>Flow</th><th>Arr app</th><th>Profile sync</th><th>Enabled</th>${withActions ? '<th></th>' : ''}</tr></thead><tbody>
  ${state.libraries.map((l) => `<tr>
    <td><strong>${esc(l.name)}</strong></td><td>${typeBadge(l.media_type)}</td>
    <td class="path mono">${esc(l.source_path)}</td><td class="path mono">${esc(l.arr_root_path || '—')}</td><td class="path mono">${esc(l.import_path || '—')}</td>
    <td>${esc(flowById(l.flow_id)?.name || '⚠ unknown flow')}</td>
    <td>${esc(appById(l.arr_app_id)?.name || '—')}</td>
    <td>${l.profile_sync ? 'on' : 'off'}</td><td>${l.enabled ? 'enabled' : 'disabled'}</td>
    ${withActions ? `<td><div class="btn-row"><button class="btn small" data-lib-edit="${attr(l.id)}">Edit</button><button class="btn small danger" data-lib-delete="${attr(l.id)}">Delete</button></div></td>` : ''}
  </tr>`).join('')}</tbody></table></div></div>`;
}
function bindLibraryActions(root = view) {
  root.querySelectorAll('[data-lib-edit]').forEach((b) => b.addEventListener('click', () => openLibraryModal(libraryById(b.dataset.libEdit))));
  root.querySelectorAll('[data-lib-delete]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Delete this library? Files already processed stay on disk.')) return;
    try { await api(`/api/libraries/${b.dataset.libDelete}`, { method: 'DELETE' }); toast('Library deleted'); await refreshBase(); renderTab(); } catch (e) { toast(e.message, 'error'); }
  }));
  document.getElementById('libAdd')?.addEventListener('click', () => openLibraryModal(null));
}
function openLibraryModal(lib) {
  const flowOpts = state.flows.map((f) => `<option value="${attr(f.id)}" ${lib?.flow_id === f.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('');
  const appOpts = `<option value="">(none)</option>` + state.apps.map((a) => `<option value="${attr(a.id)}" ${lib?.arr_app_id === a.id ? 'selected' : ''}>${esc(a.name)} (${esc(a.type)})</option>`).join('');
  modalRoot.innerHTML = `<div class="modal-overlay"><div class="modal"><div class="modal-head"><h2>${lib ? 'Edit Library' : 'Add Library'}</h2><button class="close-x" data-close>×</button></div>
    <form id="libForm"><div class="modal-body">
      <div class="hint-box">Library settings mirror the Arr apps: the <strong>source folder</strong> is watched for incoming media; the <strong>import folder</strong> is the Arr black-hole watch folder where finished files are placed; the <strong>flow</strong> decides what happens to each file.</div>
      <div class="form-grid">
        <div class="field"><label>Name <span class="req">*</span></label><input type="text" name="name" value="${attr(lib?.name || '')}" required placeholder="TV Shows"></div>
        <div class="field"><label>Media type</label><select name="mediaType">
          ${['tv', 'movies', 'music'].map((t) => `<option value="${t}" ${((lib?.media_type) || 'movies') === t ? 'selected' : ''}>${t}</option>`).join('')}
        </select></div>
        <div class="field full"><label>Source folder <span class="req">*</span></label><input type="text" name="sourcePath" value="${attr(lib?.source_path || '')}" required placeholder="/Media/TV"><div class="help">Folder ProcessArr watches for media files. Mount it read/write in the server container.</div></div>
        <div class="field full"><label>Import folder</label><input type="text" name="importPath" value="${attr(lib?.import_path || state.settings.importRoot || '')}" placeholder="/Media/processarr-import"><div class="help">Finished files are copied here. Point the Arr Torrent Blackhole watch folder at this folder.</div></div>
        <div class="field"><label>Flow <span class="req">*</span></label><select name="flowId" required>${flowOpts || '<option value="">No flows — create one first</option>'}</select></div>
        <div class="field"><label>Arr app</label><select name="arrAppId">${appOpts}</select></div>
        <div class="field"><label class="check-row"><input type="checkbox" name="profileSync" ${lib ? (lib.profile_sync ? 'checked' : '') : 'checked'}> <span>Arr profile feedback</span></label><div class="help">Watch this Arr app's quality profile and convert downgrades; upgrades are left to Arr's upgrade rules.</div></div>
        <div class="field"><label class="check-row"><input type="checkbox" name="enabled" ${lib ? (lib.enabled ? 'checked' : '') : 'checked'}> <span>Enabled</span></label></div>
      </div>
    </div><div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">Save Library</button></div></form></div></div>`;
  bindModalClose();
  document.getElementById('libForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api('/api/libraries', { method: 'POST', body: {
        id: lib?.id, name: f.get('name'), mediaType: f.get('mediaType'), sourcePath: f.get('sourcePath'),
        importPath: f.get('importPath'), flowId: f.get('flowId'), arrAppId: f.get('arrAppId'),
        profileSync: f.get('profileSync') === 'on', enabled: f.get('enabled') === 'on'
      } });
      closeModal(); toast('Library saved'); await refreshBase(); await renderTab();
    } catch (err) { toast(err.message, 'error'); }
  });
}

// ---------- Queue ----------
async function renderQueueTab() {
  await refreshBase();
  const res = await api('/api/jobs?limit=200');
  state.jobs = res.jobs;
  view.innerHTML = `<div class="page-head"><div><h1>Queue</h1><p>Processing jobs from the watch scan and from Arr profile feedback.</p></div>
    <div class="btn-row"><button class="btn" id="queueScan">Scan libraries now</button><button class="btn primary" id="queueRefresh">Refresh</button></div></div>
    <div class="panel"><div class="panel-body tight">${jobsTableHtml(state.jobs, true)}</div></div>`;
  bindJobButtons();
  document.getElementById('queueRefresh').addEventListener('click', () => renderTab());
  document.getElementById('queueScan').addEventListener('click', async () => {
    try { const res2 = await api('/api/scan/run', { method: 'POST', body: {} }); toast(`Scan: ${res2.summary.files} files, ${res2.summary.queued} queued`); await renderQueueTab(); } catch (e) { toast(e.message, 'error'); }
  });
}

// ---------- Plugins ----------
function safeFilename(name, fallback = 'export') {
  const base = String(name || '').trim().replace(/\.[^.]+$/, '').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '');
  return `${(base || fallback).slice(0, 80)}.json`;
}
function downloadJson(filename, payload) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function pluginCanvasNodeHtml(plugin) {
  const outputs = plugin.outputs?.length ? plugin.outputs : [{ number: 1, label: 'Continue' }];
  const inputs = plugin.inputs || [];
  const kind = plugin.kind || 'step';
  const badgeClass = kind === 'start' ? 'online' : kind === 'end' ? 'success' : 'running';
  return `<div class="plugin-canvas-preview">
    <div class="plugin-canvas-caption">Flow canvas preview</div>
    <div class="plugin-node-preview">
      <span class="node-port node-port-in" title="Input connection point"><span>IN</span></span>
      <div class="plugin-node-body">
        <div class="plugin-node-title">${esc(plugin.name || 'Plugin')} <span class="badge ${badgeClass}">${esc(kind)}</span></div>
        <div class="plugin-node-desc">${esc(String(plugin.description || 'No description').slice(0, 150))}</div>
        <div class="plugin-node-meta">${inputs.length} setting${inputs.length === 1 ? '' : 's'} · ${outputs.length} output${outputs.length === 1 ? '' : 's'}</div>
      </div>
      <div class="plugin-node-outputs">
        ${outputs.map((o, idx) => `<div class="plugin-out-row" style="top:${18 + idx * 24}px"><span class="node-port node-port-out" title="Output ${esc(o.number)}: ${esc(o.label || '')}"><b>${esc(o.number)}</b></span><span class="plugin-out-label">${esc(o.label || `Output ${o.number}`)}</span></div>`).join('')}
      </div>
    </div>
  </div>`;
}
function pluginPreviewHtml(plugin, includeCode = true) {
  const inputs = plugin.inputs || [];
  const outputs = plugin.outputs?.length ? plugin.outputs : [{ number: 1, label: 'Continue' }];
  const kind = plugin.kind || 'step';
  return `<div class="plugin-preview">
    <h4>${esc(plugin.name || 'Plugin')} <span class="badge ${kind === 'start' ? 'online' : kind === 'end' ? 'success' : 'running'}">${esc(kind)}</span></h4>
    <div class="pdesc">${esc(plugin.description || 'No description')}</div>
    ${pluginCanvasNodeHtml(plugin)}
    <div class="preview-grid">
      <div class="preview-col"><h5>Inputs / settings (${inputs.length})</h5>
        ${inputs.length ? inputs.map((i) => `<div class="preview-item"><span class="pname">${esc(i.label || i.name)}</span><span class="ptype">${esc(i.type || 'text')}${i.required ? ' · required' : ''}</span>
          <div class="small muted">key: <span class="mono">${esc(i.name)}</span>${i.default !== '' && i.default !== undefined ? ` · default: <span class="mono">${esc(String(i.default))}</span>` : ''}${i.options?.length ? ` · options: ${esc(i.options.map((o) => o.label || o.value).join(', '))}` : ''}</div>
          ${i.help ? `<div class="phelp">${esc(i.help)}</div>` : ''}</div>`).join('') : '<div class="muted small">No inputs — this plugin takes no settings.</div>'}
      </div>
      <div class="preview-col"><h5>Outputs (${outputs.length})</h5>
        ${outputs.map((o) => `<div class="preview-item"><span class="pname">Output ${esc(o.number)}</span><div class="phelp">${esc(o.label || '')}</div></div>`).join('')}
        <div class="preview-item"><span class="pname">Execution contract</span><div class="phelp">Output 1 continues the flow; output 2 cleanly skips the rest of the flow. Inputs are resolved from defaults and flow step settings before run(ctx, inputs) is called.</div></div>
      </div>
    </div>
    ${includeCode && plugin.code ? `<details><summary class="small muted" style="cursor:pointer;margin-top:8px">Plugin code</summary><pre class="code">${esc(plugin.code)}</pre></details>` : ''}
  </div>`;
}

async function exportPluginById(id) {
  try {
    const res = await api(`/api/plugins/${id}/export`);
    downloadJson(safeFilename(res.plugin?.name || 'plugin'), res);
    toast(`Exported plugin ${res.plugin?.name || ''}`);
  } catch (e) { toast(e.message, 'error'); }
}
async function exportAllPlugins() {
  try {
    const res = await api('/api/plugins/export-all');
    downloadJson('processarr-plugins.json', res);
    toast(`Exported ${res.plugins?.length || 0} plugins to JSON`);
  } catch (e) { toast(e.message, 'error'); }
}

// ---------- Import helpers ----------
function flattenImportItems(value, kind) {
  const singleKey = kind === 'plugins' ? 'plugin' : 'flow';
  const pluralKey = kind === 'plugins' ? 'plugins' : 'flows';
  const out = [];
  const visit = (v) => {
    if (v === null || v === undefined) return;
    if (Array.isArray(v)) { v.forEach(visit); return; }
    if (typeof v !== 'object') return;
    if (Array.isArray(v[pluralKey])) { visit(v[pluralKey]); return; }
    if (v[singleKey] && typeof v[singleKey] === 'object') { visit(v[singleKey]); return; }
    if (Array.isArray(v.items)) { visit(v.items); return; }
    if (kind === 'plugins' && typeof v.code === 'string') { out.push(v); return; }
    if (kind === 'flows' && Array.isArray(v.steps)) { out.push(v); return; }
    if (kind === 'flows' && v.definition && typeof v.definition === 'object') { visit(v.definition); return; }
  };
  visit(value);
  return out;
}
function parseImportPayloads(texts, kind) {
  const items = [];
  const errors = [];
  for (const text of texts) {
    if (!String(text || '').trim()) continue;
    try {
      const parsed = JSON.parse(text);
      items.push(...flattenImportItems(parsed, kind));
    } catch (e) { errors.push(`JSON parse error: ${e.message}`); }
  }
  return { items, errors };
}
function importItemName(item, kind) {
  return String(item?.name || (kind === 'plugins' ? 'Unnamed plugin' : 'Unnamed flow')).trim();
}
function openImportModal(kind) {
  const isPlugins = kind === 'plugins';
  const singular = isPlugins ? 'plugin' : 'flow';
  const plural = isPlugins ? 'plugins' : 'flows';
  modalRoot.innerHTML = `<div class="modal-overlay"><div class="modal import-modal">
    <div class="modal-head"><h2>Import ${plural} from JSON</h2><button class="close-x" data-close>×</button></div>
    <div class="modal-body">
      <div class="hint-box">Select one or more JSON files (or paste JSON below). Each file can contain a single ${singular}, an array, or an exported ProcessArr bundle. Name collisions with existing ${plural} can be renamed or overwritten below.${isPlugins ? '' : ' Import local plugins before flows that reference them by name.'}</div>
      <div class="form-grid">
        <div class="field full"><label>JSON files — multiple selection supported</label><input type="file" id="importFiles" accept=".json,application/json" multiple></div>
        <div class="field full"><label>Or paste JSON (single item, array, or bundle)</label><textarea id="importPaste" class="mono" style="min-height:110px" spellcheck="false" placeholder='{"format":"processarr-${singular}","version":1,...}'></textarea></div>
        <div class="field"><label>When a name already exists</label><select id="importCollision">
          <option value="rename">Append (1) to the imported name</option>
          <option value="overwrite">Overwrite the existing ${singular}</option>
        </select><div class="help">Rename keeps the current ${singular} and imports a suffixed copy, e.g. "Custom (1)". Overwrite updates existing local ${plural} with the imported content; built-in plugins are never overwritten.</div></div>
      </div>
      <div id="importPreview" class="import-preview"></div>
    </div>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="importSaveBtn">Import ${plural}</button></div></div></div>`;
  bindModalClose();
  let fileTexts = [];
  let parsed = { items: [], errors: [] };
  const fileInput = document.getElementById('importFiles');
  const pasteInput = document.getElementById('importPaste');
  const collision = document.getElementById('importCollision');
  const preview = document.getElementById('importPreview');
  const saveBtn = document.getElementById('importSaveBtn');

  const existingNames = new Set((isPlugins ? state.plugins : state.flows).map((x) => String(x.name || '').trim().toLowerCase()));
  const updatePreview = () => {
    const pasteText = pasteInput.value.trim();
    parsed = parseImportPayloads([...fileTexts, ...(pasteText ? [pasteText] : [])], kind);
    const names = parsed.items.map((it) => importItemName(it, kind));
    const conflicts = names.filter((n) => existingNames.has(n.toLowerCase()));
    if (!parsed.items.length && !parsed.errors.length) {
      preview.innerHTML = '<div class="muted small">No JSON loaded yet. Choose files or paste JSON to preview the import.</div>';
      saveBtn.disabled = true;
      return;
    }
    saveBtn.disabled = parsed.items.length === 0;
    const mode = collision.value;
    const conflictText = conflicts.length
      ? (mode === 'overwrite'
        ? `${conflicts.length} name collision${conflicts.length === 1 ? '' : 's'} will overwrite existing ${plural}: ${conflicts.map(esc).join(', ')}`
        : `${conflicts.length} name collision${conflicts.length === 1 ? '' : 's'} will be imported with suffixes (1), (2)…: ${conflicts.map(esc).join(', ')}`)
      : 'No name collisions with existing ' + plural + '.';
    const itemsHtml = parsed.items.map((it) => `<li><strong>${esc(importItemName(it, kind))}</strong>${existingNames.has(importItemName(it, kind).toLowerCase()) ? ` <span class="badge ${mode === 'overwrite' ? 'failed' : 'skipped'}">${mode === 'overwrite' ? 'overwrite' : 'rename'}</span>` : ''}</li>`).join('');
    preview.innerHTML = `<div class="hint-box" style="margin-bottom:8px">Parsed ${parsed.items.length} ${singular}${parsed.items.length === 1 ? '' : 's'}. ${esc(conflictText)}</div>
      ${parsed.errors.length ? `<div class="hint-box warn" style="margin-bottom:8px">${esc(parsed.errors.join('; '))}</div>` : ''}
      ${parsed.items.length ? `<ul class="import-list">${itemsHtml}</ul>` : ''}`;
  };
  fileInput.addEventListener('change', async () => {
    try { fileTexts = await Promise.all(Array.from(fileInput.files || []).map((f) => f.text())); }
    catch (e) { fileTexts = []; parsed.errors = [`Could not read file: ${e.message}`]; }
    updatePreview();
  });
  pasteInput.addEventListener('input', updatePreview);
  collision.addEventListener('change', updatePreview);
  updatePreview();
  saveBtn.addEventListener('click', async () => {
    if (!parsed.items.length) return;
    saveBtn.disabled = true;
    try {
      const res = await api(`/api/${kind}/import`, { method: 'POST', body: { [plural]: parsed.items, collisionMode: collision.value } });
      const results = res.results || [];
      const failures = results.filter((r) => !r.ok);
      const renamed = results.filter((r) => r.status === 'renamed').map((r) => r.name);
      const overwritten = results.filter((r) => r.status === 'overwritten').length;
      closeModal();
      await refreshBase();
      await renderTab();
      let message = `Imported ${res.imported} ${singular}${res.imported === 1 ? '' : 's'}`;
      if (renamed.length) message += ` · renamed: ${renamed.join(', ')}`;
      if (overwritten) message += ` · overwritten: ${overwritten}`;
      if (failures.length) message += ` · ${failures.length} failed: ${failures.slice(0, 3).map((r) => `${r.name}: ${r.error}`).join('; ')}`;
      toast(message, failures.length ? 'error' : 'ok');
    } catch (e) {
      preview.innerHTML = `<div class="hint-box warn">${esc(e.message)}</div>`;
      saveBtn.disabled = false;
      toast(e.message, 'error');
    }
  });
}

// ---------- Plugins tab ----------
async function renderPluginsTab() {
  await refreshBase();
  view.innerHTML = `<div class="page-head"><div><h1>Plugins</h1><p>ProcessArr plugins are plain JavaScript pasted in the flow editor — much simpler than Tdarr's folder layout. Export/import them as JSON; the canvas preview shows each plugin's input and output ports.</p></div>
    <div class="btn-row"><button class="btn" id="pluginImport">Import Plugins</button><button class="btn" id="pluginExportAll">Export All</button><button class="btn primary" id="pluginNew">+ New Local Plugin</button></div></div>
    ${state.plugins.map((p) => `<div class="flow-card">
      <div class="flow-card-head">
        <div><div class="flow-name">${esc(p.name)} <span class="badge ${p.builtin ? 'online' : 'running'}">${p.builtin ? 'built-in' : 'local'}</span> <span class="muted small">${esc(p.kind)} · ${esc(p.slug)}</span></div>
        <div class="flow-desc">${esc(p.description || '')}</div></div>
        <div class="btn-row"><button class="btn small" data-plugin-export="${attr(p.id)}">Export</button>${p.builtin ? '' : `<button class="btn small" data-plugin-edit="${attr(p.id)}">Edit</button><button class="btn small danger" data-plugin-delete="${attr(p.id)}">Delete</button>`}</div>
      </div>
      ${pluginPreviewHtml(p, true)}
    </div>`).join('')}`;
  document.getElementById('pluginImport').addEventListener('click', () => openImportModal('plugins'));
  document.getElementById('pluginExportAll').addEventListener('click', exportAllPlugins);
  document.getElementById('pluginNew').addEventListener('click', () => openPluginModal(null));
  view.querySelectorAll('[data-plugin-export]').forEach((b) => b.addEventListener('click', () => exportPluginById(b.dataset.pluginExport)));
  view.querySelectorAll('[data-plugin-edit]').forEach((b) => b.addEventListener('click', () => openPluginModal(pluginById(b.dataset.pluginEdit))));
  view.querySelectorAll('[data-plugin-delete]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Delete this local plugin?')) return;
    try { await api(`/api/plugins/${b.dataset.pluginDelete}`, { method: 'DELETE' }); toast('Plugin deleted'); await renderPluginsTab(); } catch (e) { toast(e.message, 'error'); }
  }));
}

function openPluginModal(plugin) {
  const defaultCode = `return {\n  name: 'Log File',\n  description: 'Logs the working file path and continues to the next step.',\n  kind: 'step',\n  inputs: [\n    { name: 'prefix', label: 'Log prefix', type: 'text', default: 'Processing', required: false, help: 'Text added before the file path in the job log.' }\n  ],\n  outputs: [{ number: 1, label: 'Continue' }],\n  async run(ctx, inputs) {\n    ctx.log(inputs.prefix + ': ' + (ctx.workingFile || ctx.filePath));\n    return { output: 1 };\n  }\n};`;
  modalRoot.innerHTML = `<div class="modal-overlay"><div class="modal"><div class="modal-head"><h2>${plugin ? 'Edit Local Plugin' : 'New Local Plugin'}</h2><button class="close-x" data-close>×</button></div>
    <div class="modal-body">
      <div class="form-grid one">
        <div class="field"><label>Plugin name (optional — code's name is used when empty)</label><input type="text" id="plugName" value="${attr(plugin?.name || '')}" placeholder="Log File"></div>
        <div class="field"><label>Plugin code</label><textarea id="plugCode" class="mono" style="min-height:260px" spellcheck="false">${esc(plugin?.code || defaultCode)}</textarea>
          <div class="help">Paste code that returns an object with name, description, inputs (or settings), outputs and async run(ctx, inputs). Use require('fs') / require('path') inside run if needed.</div></div>
      </div>
      <div class="btn-row" style="margin:12px 0"><button class="btn" id="plugPreviewBtn">Preview plugin</button><span class="muted small">Preview shows how the plugin appears on the flow canvas (rectangle with input and output connection points), plus its inputs, outputs and settings.</span></div>
      <div id="plugPreview"></div>
    </div>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="plugSaveBtn">${plugin ? 'Save Plugin' : 'Create Plugin'}</button></div></div></div>`;
  bindModalClose();
  const preview = async () => {
    const code = document.getElementById('plugCode').value;
    const box = document.getElementById('plugPreview');
    box.innerHTML = '<div class="muted small">Compiling…</div>';
    try {
      const res = await api('/api/plugins/preview', { method: 'POST', body: { code } });
      const previewPlugin = { ...res.plugin, code, name: document.getElementById('plugName').value.trim() || res.plugin.name };
      box.innerHTML = pluginPreviewHtml(previewPlugin, true);
    } catch (e) {
      box.innerHTML = `<div class="hint-box warn">${esc(e.message)}</div>`;
    }
  };
  document.getElementById('plugPreviewBtn').addEventListener('click', preview);
  document.getElementById('plugSaveBtn').addEventListener('click', async () => {
    const name = document.getElementById('plugName').value.trim();
    const code = document.getElementById('plugCode').value;
    try {
      if (plugin) await api(`/api/plugins/${plugin.id}`, { method: 'PUT', body: { name, code } });
      else await api('/api/plugins', { method: 'POST', body: { name, code } });
      closeModal(); toast('Plugin saved'); await renderPluginsTab();
    } catch (e) { toast(e.message, 'error'); document.getElementById('plugPreview').innerHTML = `<div class="hint-box warn">${esc(e.message)}</div>`; }
  });
  preview();
}

// ---------- Flows ----------
const FLOW_NODE_W = 210;
const FLOW_NODE_H = 82;
function defaultFlowDefinition() {
  return {
    name: 'New flow', description: '', layout: {},
    steps: [
      { id: 'step-start', pluginId: 'builtin-start', inputs: { label: '' }, note: '' },
      { id: 'step-copy', pluginId: 'builtin-copy', inputs: { destFolder: '{{library.importPath}}', mode: 'copy', overwrite: true, preserveSubfolders: false }, note: '' },
      { id: 'step-end', pluginId: 'builtin-end', inputs: {}, note: '' }
    ]
  };
}
function flowChips(def) {
  const steps = def.steps || [];
  return steps.map((s, i) => {
    const p = pluginById(s.pluginId);
    const chip = `<span class="flow-chip"><span class="num">${i + 1}</span>${esc(p?.name || s.pluginId || 'unknown')}</span>`;
    return i < steps.length - 1 ? `${chip}<span class="flow-arrow">→</span>` : chip;
  }).join('');
}
function ensureFlowLayout(def) {
  if (!def.layout || typeof def.layout !== 'object') def.layout = {};
  const steps = def.steps || [];
  steps.forEach((step, i) => {
    if (!step.id) step.id = `step-${Date.now().toString(36)}-${i}`;
    if (def.layout[step.id]) return;
    const prev = i > 0 ? def.layout[steps[i - 1].id] : null;
    let candidate = prev ? { x: prev.x + FLOW_NODE_W + 70, y: prev.y } : { x: 36, y: 80 };
    for (let tries = 0; tries < 12; tries += 1) {
      const overlaps = Object.entries(def.layout).some(([id, p]) => id !== step.id
        && Math.abs(Number(p.x) - candidate.x) < FLOW_NODE_W + 18
        && Math.abs(Number(p.y) - candidate.y) < FLOW_NODE_H + 18);
      if (!overlaps) break;
      candidate = { x: candidate.x, y: candidate.y + FLOW_NODE_H + 34 };
    }
    def.layout[step.id] = { x: Math.round(candidate.x), y: Math.round(candidate.y) };
  });
  for (const key of Object.keys(def.layout)) {
    if (!steps.some((s) => s.id === key)) delete def.layout[key];
  }
  return def.layout;
}
function flowNodePositions(def) {
  const steps = def.steps || [];
  const layout = def.layout && typeof def.layout === 'object' ? def.layout : {};
  return steps.map((step, i) => {
    const p = layout[step.id];
    const x = p && Number.isFinite(Number(p.x)) ? Number(p.x) : 36 + i * 280;
    const y = p && Number.isFinite(Number(p.y)) ? Number(p.y) : 80;
    return { step, i, x, y };
  });
}
function flowLinksInner(nodes) {
  let out = '';
  for (let i = 0; i < nodes.length - 1; i += 1) {
    const a = nodes[i]; const b = nodes[i + 1];
    const x1 = a.x + FLOW_NODE_W; const y1 = a.y + 28;
    const x2 = b.x; const y2 = b.y + 41;
    const dx = Math.max(45, Math.abs(x2 - x1) * 0.5);
    out += `<path class="flow-link" d="M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}"/>`;
  }
  return out;
}
function flowStageMetrics(nodes) {
  const maxX = nodes.length ? Math.max(...nodes.map((n) => n.x + FLOW_NODE_W)) : FLOW_NODE_W;
  const maxY = nodes.length ? Math.max(...nodes.map((n) => n.y + FLOW_NODE_H)) : FLOW_NODE_H;
  return { w: Math.max(760, maxX + 70), h: Math.max(340, maxY + 80) };
}
function flowThumbnailHtml(def) {
  const nodes = flowNodePositions(def);
  if (!nodes.length) return '<div class="empty">No steps yet.</div>';
  const minX = Math.min(...nodes.map((n) => n.x));
  const minY = Math.min(...nodes.map((n) => n.y));
  const maxX = Math.max(...nodes.map((n) => n.x + FLOW_NODE_W));
  const maxY = Math.max(...nodes.map((n) => n.y + FLOW_NODE_H));
  const width = Math.max(520, maxX - minX + 140);
  const height = Math.max(200, maxY - minY + 90);
  const nodeMarkup = nodes.map(({ step, i, x, y }) => {
    const p = pluginById(step.pluginId);
    const title = esc(String(p?.name || step.pluginId || 'Unknown').slice(0, 27));
    const kind = esc(p?.kind || 'step');
    return `<g class="thumb-node">
      <rect x="${x}" y="${y}" width="${FLOW_NODE_W}" height="${FLOW_NODE_H}" rx="9"/>
      <text x="${x + 14}" y="${y + 25}" class="thumb-title">${title}</text>
      <text x="${x + 14}" y="${y + 44}" class="thumb-kind">${kind}</text>
      <text x="${x + 14}" y="${y + 64}" class="thumb-meta">Step ${i + 1}</text>
      <circle cx="${x}" cy="${y + 41}" r="5" class="thumb-port"/>
      <circle cx="${x + FLOW_NODE_W}" cy="${y + 28}" r="5" class="thumb-port"/>
    </g>`;
  }).join('');
  return `<div class="flow-thumb"><svg viewBox="${minX - 24} ${minY - 18} ${width} ${height}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Flow layout canvas preview">${flowLinksInner(nodes)}${nodeMarkup}</svg></div>`;
}
function flowExportPayloadFromDef(def) {
  const steps = (def.steps || []).map((s) => ({
    id: s.id, pluginId: s.pluginId, pluginName: pluginById(s.pluginId)?.name || '',
    inputs: s.inputs || {}, note: s.note || ''
  }));
  return {
    format: 'processarr-flow', version: 1,
    flow: { name: String(def.name || 'Unnamed Flow'), description: String(def.description || ''), steps, layout: def.layout || {} }
  };
}
function exportFlowFileFromDef(def) {
  downloadJson(safeFilename(def.name || 'flow'), flowExportPayloadFromDef(def));
  toast(`Exported flow ${def.name || ''} as JSON`);
}
async function exportFlowById(id) {
  try {
    const res = await api(`/api/flows/${id}/export`);
    downloadJson(safeFilename(res.flow?.name || 'flow'), res);
    toast(`Exported flow ${res.flow?.name || ''}`);
  } catch (e) { toast(e.message, 'error'); }
}
async function exportAllFlows() {
  try {
    const res = await api('/api/flows/export-all');
    downloadJson('processarr-flows.json', res);
    toast(`Exported ${res.flows?.length || 0} flows to JSON`);
  } catch (e) { toast(e.message, 'error'); }
}

async function renderFlowsTab() {
  await refreshBase();
  view.innerHTML = `<div class="page-head"><div><h1>Flows</h1><p>Each library runs its own flow. Flows are laid out on a visual canvas like Tdarr: nodes are plugins, with input/output connection points and links between steps. Save, export and import flows as JSON.</p></div>
    <div class="btn-row"><button class="btn" id="flowImport">Import Flows</button><button class="btn" id="flowExportAll">Export All</button><button class="btn primary" id="flowNew">+ New Flow</button></div></div>
    ${state.flows.length ? state.flows.map((f) => `<div class="flow-card">
      <div class="flow-card-head">
        <div><div class="flow-name">${esc(f.name)} ${f.valid ? '<span class="badge success">valid</span>' : '<span class="badge failed">invalid</span>'}</div>
          <div class="flow-desc">${esc(f.description || '')}</div></div>
        <div class="btn-row"><button class="btn small" data-flow-edit="${attr(f.id)}">Edit</button><button class="btn small" data-flow-export="${attr(f.id)}">Export</button><button class="btn small danger" data-flow-delete="${attr(f.id)}">Delete</button></div>
      </div>
      ${flowThumbnailHtml(f.definition)}
      <div class="flow-steps">${flowChips(f.definition)}</div>
      ${f.valid ? '' : `<div class="hint-box warn">${esc((f.problems || []).join('; '))}</div>`}
      <div class="small muted">${esc((f.definition.steps || []).length)} steps · revision ${esc(f.revision)}</div>
    </div>`).join('') : '<div class="panel"><div class="empty">No flows yet. Create one starting with Start, Copy File To Folder and End, or import a flow JSON.</div></div>'}`;
  document.getElementById('flowImport').addEventListener('click', () => openImportModal('flows'));
  document.getElementById('flowExportAll').addEventListener('click', exportAllFlows);
  document.getElementById('flowNew').addEventListener('click', () => openFlowEditor(null));
  view.querySelectorAll('[data-flow-edit]').forEach((b) => b.addEventListener('click', () => openFlowEditor(flowById(b.dataset.flowEdit))));
  view.querySelectorAll('[data-flow-export]').forEach((b) => b.addEventListener('click', () => exportFlowById(b.dataset.flowExport)));
  view.querySelectorAll('[data-flow-delete]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Delete this flow?')) return;
    try { await api(`/api/flows/${b.dataset.flowDelete}`, { method: 'DELETE' }); toast('Flow deleted'); await renderFlowsTab(); } catch (e) { toast(e.message, 'error'); }
  }));
}

function flowCanvasNodeHtml(step, index, x, y) {
  const plugin = pluginById(step.pluginId);
  const outputs = plugin?.outputs?.length ? plugin.outputs : [{ number: 1, label: 'Continue' }];
  const selected = state.editingFlow?.selectedStepId === step.id;
  const kind = plugin?.kind || 'step';
  const badgeClass = kind === 'start' ? 'online' : kind === 'end' ? 'success' : 'running';
  return `<div class="flow-node ${selected ? 'selected' : ''} ${plugin ? '' : 'invalid'}" data-flow-node="${attr(step.id)}" style="left:${x}px;top:${y}px">
    <span class="flow-port flow-port-in" title="Input connection point"></span>
    <div class="flow-node-head"><span class="flow-node-title">${esc(plugin?.name || step.pluginId || 'Unknown plugin')}</span><span class="flow-node-kind ${badgeClass}">${esc(kind)}</span></div>
    <div class="flow-node-sub">${esc(String(plugin?.description || (plugin ? '' : 'Plugin not found — select a plugin in the inspector.')).slice(0, 105))}</div>
    <div class="flow-node-meta">Step ${index + 1}${step.note ? ` · ${esc(String(step.note).slice(0, 42))}` : ''}</div>
    <div class="flow-node-outputs">${outputs.map((o, idx) => `<span class="flow-port flow-port-out" style="top:${18 + idx * 20}px" title="Output ${esc(o.number)}: ${esc(o.label || '')}"><b>${esc(o.number)}</b></span>`).join('')}</div>
  </div>`;
}
function updateFlowCanvasGeometry() {
  if (!state.editingFlow) return;
  const nodes = flowNodePositions(state.editingFlow.def);
  const metrics = flowStageMetrics(nodes);
  const stage = document.getElementById('feCanvasStage');
  const svg = stage?.querySelector('svg.flow-links');
  if (stage) { stage.style.width = `${metrics.w}px`; stage.style.height = `${metrics.h}px`; }
  if (svg) {
    svg.setAttribute('width', String(metrics.w)); svg.setAttribute('height', String(metrics.h));
    svg.setAttribute('viewBox', `0 0 ${metrics.w} ${metrics.h}`);
    svg.innerHTML = flowLinksInner(nodes);
  }
}
function renderFlowCanvasEditor() {
  const container = document.getElementById('feCanvas');
  if (!container || !state.editingFlow) return;
  const def = state.editingFlow.def;
  ensureFlowLayout(def);
  const nodes = flowNodePositions(def);
  if (nodes.length && !nodes.some((n) => n.step.id === state.editingFlow.selectedStepId)) {
    state.editingFlow.selectedStepId = nodes[0].step.id;
  }
  const metrics = flowStageMetrics(nodes);
  container.innerHTML = `<div class="flow-canvas-stage" id="feCanvasStage" style="width:${metrics.w}px;height:${metrics.h}px">
    <svg class="flow-links" width="${metrics.w}" height="${metrics.h}" viewBox="0 0 ${metrics.w} ${metrics.h}" aria-hidden="true">${flowLinksInner(nodes)}</svg>
    ${nodes.map(({ step, i, x, y }) => flowCanvasNodeHtml(step, i, x, y)).join('')}
  </div>`;
  bindFlowCanvasDrag(container);
}
function selectFlowStep(id) {
  if (!state.editingFlow) return;
  state.editingFlow.selectedStepId = id;
  renderFlowCanvasEditor();
  renderFlowInspector();
}
function bindFlowCanvasDrag(container) {
  container.querySelectorAll('.flow-node').forEach((node) => {
    node.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const id = node.dataset.flowNode;
      const pos = state.editingFlow.def.layout[id];
      if (!pos) return;
      const start = { x: e.clientX, y: e.clientY, px: Number(pos.x), py: Number(pos.y) };
      let moved = false;
      try { node.setPointerCapture(e.pointerId); } catch (err) {}
      const onMove = (ev) => {
        moved = true;
        pos.x = Math.max(8, Math.round(start.px + ev.clientX - start.x));
        pos.y = Math.max(8, Math.round(start.py + ev.clientY - start.y));
        node.style.left = `${pos.x}px`;
        node.style.top = `${pos.y}px`;
        updateFlowCanvasGeometry();
      };
      const finish = () => {
        node.removeEventListener('pointermove', onMove);
        node.removeEventListener('pointerup', finish);
        node.removeEventListener('pointercancel', finish);
        if (moved) selectFlowStep(id);
      };
      node.addEventListener('pointermove', onMove);
      node.addEventListener('pointerup', finish);
      node.addEventListener('pointercancel', finish);
    });
    node.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      selectFlowStep(node.dataset.flowNode);
    });
  });
}
function renderFlowInspector() {
  const box = document.getElementById('feInspector');
  if (!box || !state.editingFlow) return;
  const steps = state.editingFlow.def.steps;
  if (!steps.length) {
    box.innerHTML = '<div class="empty">No steps yet. Add Start, steps, then End.</div>';
    return;
  }
  let idx = steps.findIndex((s) => s.id === state.editingFlow.selectedStepId);
  if (idx < 0) { idx = 0; state.editingFlow.selectedStepId = steps[0].id; }
  const step = steps[idx];
  const plugin = pluginById(step.pluginId);
  const options = [...state.plugins].sort((a, b) => ({ start: 0, step: 1, end: 2 }[a.kind] ?? 1) - ({ start: 0, step: 1, end: 2 }[b.kind] ?? 1) || Number(b.builtin) - Number(a.builtin) || a.name.localeCompare(b.name)).map((p) => `<option value="${attr(p.id)}" ${p.id === step.pluginId ? 'selected' : ''}>${esc(p.name)} · ${esc(p.kind)}${p.builtin ? ' · built-in' : ' · local'}</option>`).join('');
  const fields = plugin ? (plugin.inputs || []).map((def) => inputFieldHtml(def, step.inputs?.[def.name], idx)).join('') : '<div class="hint-box warn">Unknown plugin — select a plugin.</div>';
  box.innerHTML = `<div class="inspector-head"><div><strong>Step ${idx + 1}</strong><div class="small muted mono">${esc(step.id)}</div></div><div class="btn-row"><button class="btn small" id="feMoveUp" ${idx === 0 ? 'disabled' : ''}>↑</button><button class="btn small" id="feMoveDown" ${idx === steps.length - 1 ? 'disabled' : ''}>↓</button><button class="btn small danger" id="feRemoveStep">Remove</button></div></div>
    <div class="field" style="margin-bottom:10px"><label>Plugin</label><select id="feStepPlugin">${options}</select></div>
    ${plugin ? `<div class="hint-box" style="margin-bottom:10px">${esc(plugin.description || '')}</div>` : ''}
    <div class="subgrid">${fields || '<div class="muted small">This plugin has no inputs.</div>'}<div class="field full"><label>Step note</label><input type="text" id="feStepNote" value="${attr(step.note || '')}" placeholder="Why this step is here"></div></div>
    ${plugin ? `<details class="inspector-preview"><summary class="small muted" style="cursor:pointer">Plugin canvas node &amp; settings preview</summary>${pluginPreviewHtml(plugin, true)}</details>` : ''}`;
  document.getElementById('feStepPlugin').addEventListener('change', (e) => {
    step.pluginId = e.target.value;
    step.inputs = defaultsForPlugin(pluginById(step.pluginId));
    renderFlowCanvasEditor();
    renderFlowInspector();
    scheduleFlowPreview();
  });
  box.querySelectorAll('[data-input]').forEach((inp) => {
    const handler = () => {
      step.inputs = step.inputs || {};
      step.inputs[inp.dataset.input] = inp.type === 'checkbox' ? inp.checked : inp.value;
      scheduleFlowPreview();
    };
    inp.addEventListener('input', handler);
    inp.addEventListener('change', handler);
  });
  document.getElementById('feStepNote').addEventListener('input', (e) => {
    step.note = e.target.value;
    const node = document.querySelector(`.flow-node[data-flow-node="${CSS.escape(step.id)}"] .flow-node-meta`);
    if (node) node.textContent = `Step ${idx + 1}${step.note ? ` · ${step.note.slice(0, 42)}` : ''}`;
  });
  document.getElementById('feMoveUp').addEventListener('click', () => {
    if (idx <= 0) return;
    [steps[idx - 1], steps[idx]] = [steps[idx], steps[idx - 1]];
    renderFlowCanvasEditor(); renderFlowInspector(); scheduleFlowPreview();
  });
  document.getElementById('feMoveDown').addEventListener('click', () => {
    if (idx >= steps.length - 1) return;
    [steps[idx + 1], steps[idx]] = [steps[idx], steps[idx + 1]];
    renderFlowCanvasEditor(); renderFlowInspector(); scheduleFlowPreview();
  });
  document.getElementById('feRemoveStep').addEventListener('click', () => {
    steps.splice(idx, 1);
    state.editingFlow.selectedStepId = steps[Math.min(idx, steps.length - 1)]?.id || null;
    renderFlowCanvasEditor(); renderFlowInspector(); scheduleFlowPreview();
  });
}

function openFlowEditor(flow) {
  const def = flow?.definition ? JSON.parse(JSON.stringify(flow.definition)) : defaultFlowDefinition();
  ensureFlowLayout(def);
  state.editingFlow = { id: flow?.id || null, def, selectedStepId: def.steps[0]?.id || null };
  modalRoot.innerHTML = `<div class="modal-overlay"><div class="modal flow-editor-modal"><div class="modal-head"><h2>${flow ? `Edit Flow · ${esc(flow.name)}` : 'New Flow'}</h2><button class="close-x" data-close>×</button></div>
    <div class="modal-body">
      <div class="hint-box">Build the flow on the visual canvas like Tdarr: nodes are plugins with an input port on the left and output ports on the right, linked in order from <strong>Start → steps → End</strong>. Drag nodes to lay them out, click a node to edit its plugin settings below, or paste a local plugin inline. Save the flow or export it as JSON.</div>
      <div class="form-grid">
        <div class="field"><label>Flow name <span class="req">*</span></label><input type="text" id="feName" value="${attr(def.name || '')}"></div>
        <div class="field"><label>Description</label><input type="text" id="feDesc" value="${attr(def.description || '')}"></div>
      </div>
      <div class="flow-editor-toolbar">
        <select id="feAddSelect" style="max-width:340px"></select>
        <button class="btn" id="feAddStep">+ Add step</button>
        <button class="btn" id="feNewPlugin">New local plugin</button>
        <button class="btn" id="feExport">Export JSON</button>
      </div>
      <div id="fePluginCreator" class="step-editor" hidden>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><strong>Create a local plugin right in the flow editor</strong><button class="btn small ghost" id="feCreatorClose">Cancel</button></div>
        <div class="form-grid one">
          <div class="field"><label>Plugin name (optional if returned by code)</label><input type="text" id="fePlugName" placeholder="Log File"></div>
          <div class="field"><label>Plugin code</label><textarea id="fePlugCode" class="mono" style="min-height:220px" spellcheck="false">return {\n  name: 'Log File',\n  description: 'Logs the working file path and continues.',\n  kind: 'step',\n  inputs: [{ name: 'prefix', label: 'Prefix', type: 'text', default: 'Processing' }],\n  outputs: [{ number: 1, label: 'Continue' }],\n  async run(ctx, inputs) { ctx.log(inputs.prefix + ': ' + (ctx.workingFile || ctx.filePath)); return { output: 1 }; }\n};</textarea></div>
        </div>
        <div class="btn-row" style="margin:9px 0"><button class="btn" id="fePlugPreviewBtn">Preview plugin</button><button class="btn primary" id="fePlugSaveBtn">Save plugin</button></div>
        <div id="fePlugPreview"></div>
      </div>
      <div class="flow-editor-grid">
        <div class="flow-canvas-panel">
          <div class="canvas-toolbar"><span class="canvas-label">Flow layout canvas</span><span class="small muted">Drag nodes to arrange · click to inspect</span></div>
          <div id="feCanvas" class="flow-canvas"></div>
        </div>
        <div id="feInspector" class="flow-inspector"></div>
      </div>
      <div id="fePreviewErrors" style="margin-top:10px"></div>
    </div>
    <div class="modal-foot"><span id="feProblems" class="small" style="margin-right:auto;color:var(--red)"></span><button class="btn" data-close>Cancel</button><button class="btn" id="feExportFoot">Export JSON</button><button class="btn primary" id="feSave">Save Flow</button></div></div></div>`;
  bindModalClose();
  document.getElementById('feName').addEventListener('input', (e) => { state.editingFlow.def.name = e.target.value; });
  document.getElementById('feDesc').addEventListener('input', (e) => { state.editingFlow.def.description = e.target.value; });
  renderFlowAddSelect();
  renderFlowCanvasEditor();
  renderFlowInspector();
  scheduleFlowPreview();
  document.getElementById('feAddStep').addEventListener('click', () => {
    const pluginId = document.getElementById('feAddSelect').value;
    const plugin = pluginById(pluginId);
    if (!plugin) return toast('Choose a plugin first', 'error');
    const inputs = defaultsForPlugin(plugin);
    const step = { id: `step-${Date.now().toString(36)}-${state.editingFlow.def.steps.length}`, pluginId, inputs, note: '' };
    const steps = state.editingFlow.def.steps;
    if (plugin.kind === 'end') steps.push(step);
    else if (plugin.kind === 'start') steps.unshift(step);
    else {
      const endIdx = steps.findIndex((s) => pluginById(s.pluginId)?.kind === 'end');
      if (endIdx >= 0) steps.splice(endIdx, 0, step);
      else steps.push(step);
    }
    ensureFlowLayout(state.editingFlow.def);
    state.editingFlow.selectedStepId = step.id;
    renderFlowCanvasEditor();
    renderFlowInspector();
    scheduleFlowPreview();
  });
  const creator = document.getElementById('fePluginCreator');
  document.getElementById('feNewPlugin').addEventListener('click', () => { creator.hidden = !creator.hidden; });
  document.getElementById('feCreatorClose').addEventListener('click', () => { creator.hidden = true; });
  const previewCreator = async () => {
    const code = document.getElementById('fePlugCode').value;
    const box = document.getElementById('fePlugPreview');
    box.innerHTML = '<div class="muted small">Compiling…</div>';
    try {
      const res = await api('/api/plugins/preview', { method: 'POST', body: { code } });
      const previewPlugin = { ...res.plugin, code, name: document.getElementById('fePlugName').value.trim() || res.plugin.name };
      box.innerHTML = pluginPreviewHtml(previewPlugin, true);
    } catch (e) { box.innerHTML = `<div class="hint-box warn">${esc(e.message)}</div>`; }
  };
  document.getElementById('fePlugPreviewBtn').addEventListener('click', previewCreator);
  document.getElementById('fePlugSaveBtn').addEventListener('click', async () => {
    const name = document.getElementById('fePlugName').value.trim();
    const code = document.getElementById('fePlugCode').value;
    try {
      const res = await api('/api/plugins', { method: 'POST', body: { name, code } });
      await refreshBase();
      creator.hidden = true;
      toast(`Plugin "${res.plugin.name}" saved — add it as a step from the dropdown`);
      renderFlowAddSelect(res.plugin.id);
      renderFlowCanvasEditor(); renderFlowInspector(); scheduleFlowPreview();
    } catch (e) { toast(e.message, 'error'); document.getElementById('fePlugPreview').innerHTML = `<div class="hint-box warn">${esc(e.message)}</div>`; }
  });
  const exportCurrent = () => {
    const def = state.editingFlow.def;
    def.name = document.getElementById('feName').value.trim() || def.name;
    def.description = document.getElementById('feDesc').value.trim();
    exportFlowFileFromDef(def);
  };
  document.getElementById('feExport').addEventListener('click', exportCurrent);
  document.getElementById('feExportFoot').addEventListener('click', exportCurrent);
  document.getElementById('feSave').addEventListener('click', async () => {
    const def = state.editingFlow.def;
    def.name = document.getElementById('feName').value.trim();
    def.description = document.getElementById('feDesc').value.trim();
    const problemsEl = document.getElementById('feProblems');
    try {
      const payload = { definition: def };
      if (state.editingFlow.id) await api(`/api/flows/${state.editingFlow.id}`, { method: 'PUT', body: payload });
      else await api('/api/flows', { method: 'POST', body: payload });
      closeModal(); toast('Flow saved — server definition revision bumped, nodes update automatically'); await renderFlowsTab();
    } catch (e) {
      problemsEl.textContent = e.data?.problems ? e.data.problems.join('; ') : e.message;
      toast(e.message, 'error');
    }
  });
}
function defaultsForPlugin(plugin) {
  const inputs = {};
  for (const def of plugin?.inputs || []) inputs[def.name] = def.default !== undefined ? def.default : '';
  return inputs;
}
function renderFlowAddSelect(selectId) {
  const sel = document.getElementById('feAddSelect');
  if (!sel) return;
  const order = { start: 0, step: 1, end: 2 };
  const sorted = [...state.plugins].sort((a, b) => (order[a.kind] ?? 1) - (order[b.kind] ?? 1) || Number(b.builtin) - Number(a.builtin) || a.name.localeCompare(b.name));
  sel.innerHTML = sorted.map((p) => `<option value="${attr(p.id)}">${esc(p.name)} · ${esc(p.kind)}${p.builtin ? ' · built-in' : ' · local'}</option>`).join('');
  if (selectId) sel.value = selectId;
}
function inputFieldHtml(def, value, stepIndex) {
  const val = value !== undefined ? value : def.default;
  const data = `data-step="${stepIndex}" data-input="${attr(def.name)}"`;
  if (def.type === 'checkbox') {
    return `<div class="field"><label class="check-row"><input type="checkbox" ${data} ${val === true || val === 'true' || val === 'on' ? 'checked' : ''}> <span>${esc(def.label || def.name)}</span></label>${def.help ? `<div class="help">${esc(def.help)}</div>` : ''}</div>`;
  }
  if (def.type === 'select') {
    const options = (def.options || []).map((o) => typeof o === 'string' ? { value: o, label: o } : o);
    return `<div class="field ${def.name === 'destFolder' ? 'full' : ''}"><label>${esc(def.label || def.name)}${def.required ? '<span class="req">*</span>' : ''}</label><select ${data}>
      ${options.map((o) => `<option value="${attr(o.value)}" ${String(val) === String(o.value) ? 'selected' : ''}>${esc(o.label || o.value)}</option>`).join('')}
    </select>${def.help ? `<div class="help">${esc(def.help)}</div>` : ''}</div>`;
  }
  if (def.type === 'textarea') {
    return `<div class="field full"><label>${esc(def.label || def.name)}${def.required ? '<span class="req">*</span>' : ''}</label><textarea ${data} rows="3">${esc(val ?? '')}</textarea>${def.help ? `<div class="help">${esc(def.help)}</div>` : ''}</div>`;
  }
  const type = def.type === 'number' ? 'number' : 'text';
  return `<div class="field ${String(def.name).toLowerCase().includes('folder') || String(def.name).toLowerCase().includes('path') ? 'full' : ''}"><label>${esc(def.label || def.name)}${def.required ? '<span class="req">*</span>' : ''}</label><input type="${type}" ${data} value="${attr(val ?? '')}">${def.help ? `<div class="help">${esc(def.help)}</div>` : ''}</div>`;
}
let flowPreviewTimer = null;
function scheduleFlowPreview() {
  clearTimeout(flowPreviewTimer);
  flowPreviewTimer = setTimeout(refreshFlowPreview, 260);
}
async function refreshFlowPreview() {
  if (!state.editingFlow) return;
  const problemsEl = document.getElementById('feProblems');
  const errBox = document.getElementById('fePreviewErrors');
  if (!problemsEl && !errBox) return;
  const seq = ++state.flowPreviewSeq;
  try {
    const res = await api('/api/flows/preview', { method: 'POST', body: { definition: state.editingFlow.def } });
    if (seq !== state.flowPreviewSeq) return;
    const problems = res.problems || [];
    if (problemsEl) { problemsEl.textContent = problems.join('; '); problemsEl.style.color = problems.length ? 'var(--red)' : 'var(--green)'; }
    if (errBox) {
      errBox.innerHTML = res.valid
        ? `<div class="hint-box" style="margin-bottom:0"><strong>Valid flow.</strong> ${esc(res.flow?.name || state.editingFlow.def.name)} — ${res.flow?.steps?.length || 0} steps. ${esc(res.flow?.description || '')}</div>`
        : `<div class="hint-box warn" style="margin-bottom:0"><strong>Flow is not valid yet:</strong> ${esc(problems.join('; '))}</div>`;
    }
  } catch (e) {
    if (seq !== state.flowPreviewSeq) return;
    if (errBox) errBox.innerHTML = `<div class="hint-box warn" style="margin-bottom:0">${esc(e.message)}</div>`;
  }
}

// ---------- Settings ----------
async function renderTab() {
  if (state.tab === 'dashboard') { await loadDashboard(); renderDashboard(); return; }
  if (state.tab === 'libraries') return renderLibrariesTab();
  if (state.tab === 'queue') return renderQueueTab();
  if (state.tab === 'plugins') return renderPluginsTab();
  if (state.tab === 'flows') return renderFlowsTab();
  if (state.tab === 'settings') return renderSettingsTab();
}
function setNavActive() {
  document.querySelectorAll('#mainNav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
}

async function renderSettingsTab() {
  await refreshBase();
  const tabs = [['library', 'Library'], ['media', 'Media Management'], ['apps', 'Apps'], ['pair', 'Node Pairing'], ['system', 'System']];
  let body = '';
  if (state.settingsTab === 'library') body = settingsLibraryHtml();
  else if (state.settingsTab === 'media') body = settingsMediaHtml();
  else if (state.settingsTab === 'apps') body = settingsAppsHtml();
  else if (state.settingsTab === 'pair') body = settingsPairHtml();
  else body = settingsSystemHtml();
  view.innerHTML = `<div class="page-head"><div><h1>Settings</h1><p>ProcessArr follows the Arr apps' layout — Library first, then Media Management for libraries and flows.</p></div></div>
    <div class="settings-tabs">${tabs.map(([id, label]) => `<button data-settings-tab="${id}" class="${state.settingsTab === id ? 'active' : ''}">${label}</button>`).join('')}</div>
    ${body}`;
  view.querySelectorAll('[data-settings-tab]').forEach((b) => b.addEventListener('click', () => { state.settingsTab = b.dataset.settingsTab; renderSettingsTab(); }));
  bindSettingsHandlers();
}

function settingsLibraryHtml() {
  return `<div class="hint-box">Settings → <strong>Library</strong> is where you add media libraries: which folder ProcessArr watches, where finished files are placed for Arr to import, which flow to run, and which Arr app is linked.</div>
    <div class="btn-row" style="margin-bottom:12px"><button class="btn primary" id="setLibAdd">+ Add Library</button></div>
    ${librariesTableHtml(true)}`;
}
function settingsMediaHtml() {
  return `<div class="hint-box">Settings → <strong>Media Management</strong>: tell ProcessArr which libraries to process, which flow each library uses, and whether Arr profile changes should trigger conversions. Each library is like an Arr root folder, but with its own flow.</div>
    <div class="btn-row" style="margin-bottom:12px"><button class="btn primary" id="setMediaAdd">+ Add Library</button><button class="btn" id="setReconcile">Run profile sync now</button></div>
    ${state.libraries.length ? `<div class="panel"><div class="panel-body tight"><table><thead><tr><th>Library</th><th>Type</th><th>Flow (per-library)</th><th>Source → Import</th><th>Arr app</th><th>Profile sync</th><th>Enabled</th><th></th></tr></thead><tbody>
      ${state.libraries.map((l) => `<tr>
        <td><strong>${esc(l.name)}</strong></td><td>${typeBadge(l.media_type)}</td>
        <td><select data-media-flow="${attr(l.id)}" style="min-width:210px">${state.flows.map((f) => `<option value="${attr(f.id)}" ${f.id === l.flow_id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></td>
        <td class="path mono small">${esc(l.source_path)}<br>→ ${esc(l.import_path || '—')}${l.arr_root_path ? `<br>Arr ${esc(l.arr_root_path)}` : ''}</td>
        <td>${esc(appById(l.arr_app_id)?.name || '—')}</td>
        <td><label class="check-row"><input type="checkbox" data-media-profile="${attr(l.id)}" ${l.profile_sync ? 'checked' : ''}><span class="small">convert downgrades</span></label></td>
        <td><label class="check-row"><input type="checkbox" data-media-enabled="${attr(l.id)}" ${l.enabled ? 'checked' : ''}><span class="small">enabled</span></label></td>
        <td><button class="btn small" data-lib-edit="${attr(l.id)}">Edit</button></td>
      </tr>`).join('')}</tbody></table></div></div>` : '<div class="panel"><div class="empty">No libraries mapped yet. Add a library and pick the flow that will process it.</div></div>'}`;
}
function settingsAppsHtml() {
  return `<div class="hint-box">Connect Sonarr, Radarr and Lidarr. Adding an app automatically reads its <strong>root folders</strong>, discovers the download client's folder, adds a linked ProcessArr library, creates the import and blackhole folders, provisions a <code>TorrentBlackhole</code> download client, and adds the Arr Remote Path Mapping from downloads to ProcessArr's output folder. <strong>Set up &amp; Provision</strong> re-runs that setup after an edit.</div>
    <div class="btn-row" style="margin-bottom:12px"><button class="btn primary" id="setAppAdd">+ Add App</button></div>
    ${state.apps.length ? `<div class="panel"><div class="panel-body tight"><table><thead><tr><th>App</th><th>Base URL</th><th>Import folder (blackhole watch)</th><th>Torrent folder</th><th>Read only</th><th>Status</th><th>Enabled</th><th></th></tr></thead><tbody>
      ${state.apps.map((a) => `<tr>
        <td>${typeBadge(a.type)} <strong>${esc(a.name)}</strong></td>
        <td class="mono small">${esc(a.base_url)}</td>
        <td class="path mono">${esc(a.import_path || state.settings.importRoot || '—')}</td>
        <td class="path mono small">${esc(a.torrent_folder || `${state.settings.arrBlackholeRoot}/torrents/${a.type}`)}</td>
        <td>${a.read_only ? 'yes' : 'no'}</td>
        <td class="small muted">${esc(a.last_status || 'not tested')}${a.last_tested_at ? `<br>${fmtAgo(a.last_tested_at)}` : ''}</td>
        <td>${a.enabled ? 'enabled' : 'disabled'}</td>
        <td><div class="btn-row"><button class="btn small" data-app-test="${attr(a.id)}">Test</button><button class="btn small" data-app-provision="${attr(a.id)}">Set up &amp; Provision</button><button class="btn small" data-app-edit="${attr(a.id)}">Edit</button><button class="btn small danger" data-app-delete="${attr(a.id)}">Delete</button></div></td>
      </tr>`).join('')}</tbody></table></div></div>` : '<div class="panel"><div class="empty">No Arr apps connected yet. Add Sonarr, Radarr or Lidarr to enable black-hole import and profile feedback.</div></div>'}`;
}
function settingsPairHtml() {
  const origin = window.location.origin;
  return `<div class="hint-box">The server starts with <strong>no nodes</strong> by default. Run a ProcessArr node, open its WebUI, and enter this server URL and pair token. The node registers itself, then the server pushes flow/plugin/library updates whenever the definition revision changes.</div>
    <div class="panel"><div class="panel-head"><h2>Connect a node</h2><button class="btn small" id="rotateToken">Rotate pair token</button></div><div class="panel-body">
      <div class="form-grid">
        <div class="field full"><label>Server URL</label><div class="token-row"><input type="text" readonly value="${attr(origin)}"><button class="btn small" data-copy="${attr(origin)}">Copy</button></div></div>
        <div class="field full"><label>Pair token</label><div class="token-row"><input type="text" readonly id="pairToken" value="${attr(state.settings.nodePairToken || '')}"><button class="btn small" data-copy-token>Copy</button></div>
          <div class="help">Enter this URL and token in the ProcessArr node WebUI → Settings. If you rotate the token, update each node's WebUI connection settings.</div></div>
      </div>
      <div class="small muted" style="margin-top:10px">Node WebUI settings include GPU selection, concurrent file limit, pause/resume, server connection, current work, node stats and logs — everything that used to live in the node YAML file.</div>
    </div></div>
    <div class="panel"><div class="panel-head"><h2>Nodes</h2><span class="muted small">revision ${esc(state.settings.definitionRevision)}</span></div><div class="panel-body tight">${nodesTableHtml(state.nodes, true)}</div></div>`;
}
function settingsSystemHtml() {
  const s = state.settings;
  return `<div class="hint-box">System settings control watch scanning, Arr profile reconciliation, folder roots, and the pair token. Saved values are persisted in the server database.</div>
    <div class="panel"><div class="panel-head"><h2>System</h2></div><div class="panel-body"><form id="systemForm">
      <div class="form-grid">
        <div class="field"><label>Server name</label><input type="text" name="serverName" value="${attr(s.serverName || 'processarr')}"></div>
        <div class="field"><label class="check-row"><input type="checkbox" name="profileSyncEnabled" ${s.profileSyncEnabled ? 'checked' : ''}> <span>Arr profile feedback enabled</span></label><div class="help">Poll Sonarr/Radarr/Lidarr profiles and reconcile quality targets.</div></div>
        <div class="field"><label>Watch scan interval (seconds)</label><input type="number" name="scanIntervalSec" min="5" value="${attr(s.scanIntervalSec || 30)}"></div>
        <div class="field"><label>Profile reconcile interval (seconds)</label><input type="number" name="reconcileIntervalSec" min="30" value="${attr(s.reconcileIntervalSec || 300)}"></div>
        <div class="field full"><label>Default import root</label><input type="text" name="importRoot" value="${attr(s.importRoot || '/Media/processarr-import')}"><div class="help">Default import folder for libraries; mount it where Arr can see it as the blackhole watch folder.</div></div>
        <div class="field full"><label>Arr blackhole root</label><input type="text" name="arrBlackholeRoot" value="${attr(s.arrBlackholeRoot || '/Media/arr-blackhole')}"><div class="help">Base folder for TorrentBlackhole torrent files created when provisioning Arr apps.</div></div>
      </div>
      <div class="btn-row" style="margin-top:14px"><button type="submit" class="btn primary">Save System Settings</button></div>
    </form></div></div>`;
}
function bindSettingsHandlers() {
  document.getElementById('setLibAdd')?.addEventListener('click', () => openLibraryModal(null));
  document.getElementById('setMediaAdd')?.addEventListener('click', () => openLibraryModal(null));
  document.getElementById('setReconcile')?.addEventListener('click', async () => {
    try { const res = await api('/api/profile/reconcile', { method: 'POST', body: {} }); const s = res.summary; toast(`Profile sync: ${s.conversions} conversion(s), ${s.searches} upgrade search(es)${s.errors ? `, ${s.errors} error(s)` : ''}`); await renderSettingsTab(); } catch (e) { toast(e.message, 'error'); }
  });
  bindLibraryActions();
  view.querySelectorAll('[data-media-flow]').forEach((sel) => sel.addEventListener('change', async () => {
    const lib = libraryById(sel.dataset.mediaFlow); if (!lib) return;
    try { await api('/api/libraries', { method: 'POST', body: { id: lib.id, name: lib.name, mediaType: lib.media_type, sourcePath: lib.source_path, importPath: lib.import_path, flowId: sel.value, arrAppId: lib.arr_app_id, profileSync: !!lib.profile_sync, enabled: !!lib.enabled } }); toast('Library flow updated'); await refreshBase(); await renderSettingsTab(); } catch (e) { toast(e.message, 'error'); }
  }));
  view.querySelectorAll('[data-media-profile]').forEach((chk) => chk.addEventListener('change', async () => {
    const lib = libraryById(chk.dataset.mediaProfile); if (!lib) return;
    try { await api('/api/libraries', { method: 'POST', body: { id: lib.id, name: lib.name, mediaType: lib.media_type, sourcePath: lib.source_path, importPath: lib.import_path, flowId: lib.flow_id, arrAppId: lib.arr_app_id, profileSync: chk.checked, enabled: !!lib.enabled } }); toast('Profile sync updated'); await refreshBase(); } catch (e) { toast(e.message, 'error'); }
  }));
  view.querySelectorAll('[data-media-enabled]').forEach((chk) => chk.addEventListener('change', async () => {
    const lib = libraryById(chk.dataset.mediaEnabled); if (!lib) return;
    try { await api('/api/libraries', { method: 'POST', body: { id: lib.id, name: lib.name, mediaType: lib.media_type, sourcePath: lib.source_path, importPath: lib.import_path, flowId: lib.flow_id, arrAppId: lib.arr_app_id, profileSync: !!lib.profile_sync, enabled: chk.checked } }); toast('Library updated'); await refreshBase(); } catch (e) { toast(e.message, 'error'); }
  }));
  document.getElementById('setAppAdd')?.addEventListener('click', () => openAppModal(null));
  view.querySelectorAll('[data-app-edit]').forEach((b) => b.addEventListener('click', () => openAppModal(appById(b.dataset.appEdit))));
  view.querySelectorAll('[data-app-delete]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Delete this Arr app connection?')) return;
    try { await api(`/api/apps/${b.dataset.appDelete}`, { method: 'DELETE' }); toast('App deleted'); await renderSettingsTab(); } catch (e) { toast(e.message, 'error'); }
  }));
  view.querySelectorAll('[data-app-test]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try { const res = await api(`/api/apps/${b.dataset.appTest}/test`, { method: 'POST', body: {} }); toast(`Connected: ${res.result.appName} ${res.result.version}`, 'ok'); await refreshBase(); await renderSettingsTab(); } catch (e) { toast(e.message, 'error'); await refreshBase(); await renderSettingsTab(); }
  }));
  view.querySelectorAll('[data-app-provision]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      const res = await api(`/api/apps/${b.dataset.appProvision}/provision-blackhole`, { method: 'POST', body: {} });
      const r = res.result;
      const map = r.remoteMapping?.status ? `, mapping ${r.remoteMapping.status}` : '';
      toast(`Set up: library ${r.libraryId} → ${esc(r.importPath)}${map}`, 'ok');
      await refreshBase(); await renderSettingsTab();
    } catch (e) { toast(e.message, 'error'); await refreshBase(); await renderSettingsTab(); }
  }));
  view.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));
  view.querySelectorAll('[data-copy-token]').forEach((b) => b.addEventListener('click', () => copyText(state.settings.nodePairToken || '')));
  view.querySelectorAll('[data-remove-node]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Remove this node from the server? Its WebUI can reconnect with the current pair token.')) return;
    try { await api(`/api/nodes/${b.dataset.removeNode}`, { method: 'DELETE' }); toast('Node removed'); await renderSettingsTab(); } catch (e) { toast(e.message, 'error'); }
  }));
  document.getElementById('rotateToken')?.addEventListener('click', async () => {
    if (!confirm('Rotate the pair token? Every node will need the new token entered in its WebUI connection settings.')) return;
    try { const res = await api('/api/settings/rotate-node-token', { method: 'POST', body: {} }); state.settings = res.settings; toast('Pair token rotated'); await renderSettingsTab(); } catch (e) { toast(e.message, 'error'); }
  });
  document.getElementById('systemForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const res = await api('/api/settings', { method: 'PATCH', body: {
        serverName: f.get('serverName'), profileSyncEnabled: f.get('profileSyncEnabled') === 'on',
        scanIntervalSec: Number(f.get('scanIntervalSec')), reconcileIntervalSec: Number(f.get('reconcileIntervalSec')),
        importRoot: f.get('importRoot'), arrBlackholeRoot: f.get('arrBlackholeRoot')
      } });
      state.settings = res.settings; toast('System settings saved'); await refreshBase(); await renderSettingsTab();
    } catch (e2) { toast(e2.message, 'error'); }
  });
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(String(text || '')); toast('Copied to clipboard'); }
  catch (e) { toast('Could not access clipboard — select and copy the field manually.', 'error'); }
}
function openAppModal(app) {
  modalRoot.innerHTML = `<div class="modal-overlay"><div class="modal"><div class="modal-head"><h2>${app ? 'Edit Arr App' : 'Add Arr App'}</h2><button class="close-x" data-close>×</button></div>
    <form id="appForm"><div class="modal-body">
      <div class="hint-box">Add the Sonarr, Radarr or Lidarr web UI base URL and API key (Settings → General → Security → API Key in the Arr app). Saving a new app runs full setup: reads its root folder, finds the download client folder, adds a ProcessArr library, creates the import/blackhole folders, provisions the Torrent Blackhole download client and sets the Arr Remote Path Mapping.</div>
      <div class="form-grid">
        <div class="field"><label>Name <span class="req">*</span></label><input type="text" name="name" value="${attr(app?.name || '')}" required placeholder="Radarr"></div>
        <div class="field"><label>Type</label><select name="type">${['sonarr', 'radarr', 'lidarr'].map((t) => `<option value="${t}" ${(app?.type || 'radarr') === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
        <div class="field full"><label>Base URL <span class="req">*</span></label><input type="text" name="baseUrl" value="${attr(app?.base_url || '')}" required placeholder="http://radarr:7878"><div class="help">Include scheme and port; ProcessArr appends /api/v3 (or /api/v1 for Lidarr).</div></div>
        <div class="field full"><label>API key <span class="req">*</span></label><input type="password" name="apiKey" value="${attr(app?.api_key || '')}" required><div class="help">Stored in the server database; sent as X-Api-Key to the Arr API.</div></div>
        <div class="field full"><label>Import folder (blackhole watch folder)</label><input type="text" name="importPath" value="${attr(app?.import_path || '')}" placeholder="${attr(`${state.settings.importRoot || '/Media/processarr-import'}/tv`)}"><div class="help">Leave blank on a new app and setup picks the default import root + media folder (tv/movies/music). Torrent Blackhole's Watch Folder must match this folder.</div></div>
        <div class="field full"><label>Torrent folder</label><input type="text" name="torrentFolder" value="${attr(app?.torrent_folder || '')}" placeholder="${attr(`${state.settings.arrBlackholeRoot || '/Media/arr-blackhole'}/torrents/sonarr`)}"><div class="help">Leave blank on a new app and setup picks the Arr blackhole root + torrents/&lt;type&gt;. Created automatically.</div></div>
        <div class="field"><label class="check-row"><input type="checkbox" name="readOnly" ${app ? (app.read_only ? 'checked' : '') : ''}> <span>Read-only blackhole</span></label></div>
        <div class="field"><label class="check-row"><input type="checkbox" name="enabled" ${app ? (app.enabled ? 'checked' : '') : 'checked'}> <span>Enabled for profile feedback</span></label></div>
      </div>
    </div><div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">Save App</button></div></form></div></div>`;
  bindModalClose();
  document.getElementById('appForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const res = await api('/api/apps', { method: 'POST', body: {
        id: app?.id, name: f.get('name'), type: f.get('type'), baseUrl: f.get('baseUrl'), apiKey: f.get('apiKey'),
        importPath: f.get('importPath'), torrentFolder: f.get('torrentFolder'),
        readOnly: f.get('readOnly') === 'on', enabled: f.get('enabled') === 'on'
      } });
      closeModal();
      if (res.setup?.ok) toast(`App saved and set up: library ${res.setup.libraryId} → ${res.setup.importPath}`, 'ok');
      else if (res.setup && res.setup.ok === false) toast(`App saved, but setup needs attention: ${res.setup.error}`, 'error');
      else toast('Arr app saved');
      await refreshBase(); await renderSettingsTab();
    } catch (err) { toast(err.message, 'error'); }
  });
}

// ---------- Boot ----------
async function refreshCurrent() {
  if (modalRoot.firstChild) return;
  try {
    if (state.tab === 'dashboard') { await loadDashboard(); renderDashboard(); }
    else if (state.tab === 'queue' && !state.editingFlow) { await refreshBase(); await renderQueueTab(); }
    else if (state.tab === 'settings' && state.settingsTab === 'pair') {
      const res = await api('/api/nodes'); state.nodes = res.nodes; await refreshBase(); await renderSettingsTab();
    }
  } catch (e) { /* keep current view; polling failure should not spam the toast */ }
}
async function boot() {
  await refreshBase();
  await loadDashboard().catch(() => {});
  setNavActive();
  await renderTab();
  document.querySelectorAll('#mainNav button').forEach((b) => b.addEventListener('click', async () => {
    state.tab = b.dataset.tab; setNavActive(); await renderTab();
  }));
  state.pollTimer = setInterval(refreshCurrent, 5000);
}
boot().catch((e) => {
  view.innerHTML = `<div class="hint-box warn">Startup error: ${esc(e.message)}</div>`;
});
