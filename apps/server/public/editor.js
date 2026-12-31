'use strict';

const CATEGORY_ORDER = ['Flow', 'File', 'Utility', 'FFmpeg', 'Audio', 'Video', 'Subtitles', 'HandBrake'];
const CATEGORY_COLORS = {
  Flow: '#7c9ec6', File: '#39b37a', Utility: '#8d7ae6', FFmpeg: '#e0a43a',
  Audio: '#3b9ddb', Video: '#4f86bd', Subtitles: '#df7d8b', HandBrake: '#6fcf97'
};
const OUTPUT_COLORS = { 1: '#4f9ad9', 2: '#e0a43a', 3: '#a18aef', 4: '#df7d8b', 5: '#6fcf97' };
const NODE_W = 230;
const DEFAULT_NODE_H = 96;
const MIN_ZOOM = 0.35;
const MAX_ZOOM = 2.1;

const edState = {
  flowId: '',
  flow: null,
  def: null,
  plugins: [],
  selectedStepId: null,
  selectedConnectionId: null,
  previewPluginId: null,
  pendingConnect: null,
  tempCursor: null,
  zoom: 1,
  panX: 30,
  panY: 30,
  paletteFilter: '',
  collapsedCategories: new Set(),
  validationSeq: 0,
  validateTimer: null
};

const viewportEl = document.getElementById('edViewport');
const stageEl = document.getElementById('edStage');
const linksEl = document.getElementById('edLinks');
const nodesEl = document.getElementById('edNodes');
const paletteEl = document.getElementById('edPalette');
const paletteSearchEl = document.getElementById('edPaletteSearch');
const inspectorEl = document.getElementById('edInspector');
const problemsEl = document.getElementById('edProblems');
const hintEl = document.getElementById('edCanvasHint');
const zoomLabelEl = document.getElementById('edZoomLabel');
const validationPillEl = document.getElementById('edValidationPill');
const nameInput = document.getElementById('edName');
const descInput = document.getElementById('edDesc');
const toastEl = document.getElementById('edToast');

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function attr(value) { return esc(value); }
function cssEscape(value) {
  if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(String(value));
  return String(value).replace(/["\\]/g, '\\$&');
}
function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }

let toastTimer = null;
function showToast(message, kind = 'ok') {
  toastEl.textContent = String(message || '');
  toastEl.className = `toast ${kind === 'error' ? 'error' : 'ok'} show`;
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

function pluginById(id) { return edState.plugins.find((p) => p.id === id); }
function stepById(id) { return edState.def.steps.find((s) => s.id === id); }
function connectionById(id) { return edState.def.connections.find((c) => c.id === id); }
function categoryOrder(cat) {
  const i = CATEGORY_ORDER.indexOf(cat);
  return i === -1 ? CATEGORY_ORDER.length : i;
}
function sortedCategories(plugins) {
  const cats = [...new Set(plugins.map((p) => p.category || 'Utility'))];
  cats.sort((a, b) => categoryOrder(a) - categoryOrder(b) || a.localeCompare(b));
  return cats;
}

function defaultsForPlugin(plugin) {
  const inputs = {};
  for (const def of plugin?.inputs || []) {
    if (def.default !== undefined) inputs[def.name] = def.default;
    else if (def.type === 'checkbox') inputs[def.name] = false;
    else if (def.type === 'select' && (def.options || []).length) {
      const first = def.options[0];
      inputs[def.name] = typeof first === 'string' ? first : first.value;
    } else inputs[def.name] = '';
  }
  return inputs;
}

function newFlowDefinition() {
  return {
    name: 'New Flow',
    description: '',
    steps: [
      { id: 'step-start', pluginId: 'builtin-start', inputs: { label: '' }, note: '' },
      { id: 'step-end', pluginId: 'builtin-end', inputs: {}, note: '' }
    ],
    layout: {
      'step-start': { x: 80, y: 110 },
      'step-end': { x: 400, y: 110 }
    },
    connections: [
      { id: 'conn-new-1', from: { stepId: 'step-start', output: 1 }, to: { stepId: 'step-end' } }
    ]
  };
}

function prepareDefinition(raw) {
  const def = raw ? JSON.parse(JSON.stringify(raw)) : newFlowDefinition();
  def.name = String(def.name || 'Unnamed Flow');
  def.description = String(def.description || '');
  def.steps = Array.isArray(def.steps) ? def.steps : [];
  def.steps = def.steps.filter((s) => s && typeof s === 'object').map((s, i) => ({
    id: String(s.id || `step-${i + 1}`),
    pluginId: String(s.pluginId || ''),
    inputs: s.inputs && typeof s.inputs === 'object' ? { ...s.inputs } : {},
    note: String(s.note || '')
  }));
  // Unique step ids (avoid React-style duplicate keys from malformed imports).
  const seenStepIds = new Set();
  for (const step of def.steps) {
    let id = step.id;
    let n = 1;
    while (seenStepIds.has(id)) { id = `${step.id}-${n}`; n += 1; }
    step.id = id;
    seenStepIds.add(id);
  }
  if (!def.layout || typeof def.layout !== 'object') def.layout = {};
  for (const step of def.steps) {
    const pos = def.layout[step.id];
    if (pos && Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y))) {
      def.layout[step.id] = { x: Math.round(Number(pos.x)), y: Math.round(Number(pos.y)) };
    }
  }
  for (const key of Object.keys(def.layout)) {
    if (!def.steps.some((s) => s.id === key)) delete def.layout[key];
  }
  // A layout position for every step, laid out in a clean chain if absent.
  def.steps.forEach((step, i) => {
    if (def.layout[step.id]) return;
    const prev = i > 0 ? def.layout[def.steps[i - 1].id] : null;
    let candidate = prev ? { x: prev.x + NODE_W + 70, y: prev.y } : { x: 80, y: 110 };
    for (let tries = 0; tries < 16; tries += 1) {
      const overlap = Object.entries(def.layout).some(([id, p]) => id !== step.id
        && Math.abs(p.x - candidate.x) < NODE_W + 18
        && Math.abs(p.y - candidate.y) < DEFAULT_NODE_H + 20);
      if (!overlap) break;
      candidate = { x: candidate.x, y: candidate.y + DEFAULT_NODE_H + 36 };
    }
    def.layout[step.id] = { x: Math.round(candidate.x), y: Math.round(candidate.y) };
  });

  if (!Array.isArray(def.connections)) {
    // Backwards-compatible linear chain for flows saved before connections existed.
    def.connections = [];
    for (let i = 0; i < def.steps.length - 1; i += 1) {
      def.connections.push({
        id: `conn-${i + 1}`,
        from: { stepId: def.steps[i].id, output: 1 },
        to: { stepId: def.steps[i + 1].id }
      });
    }
  }
  const seenEdgeKeys = new Set();
  const seenConnIds = new Set();
  const normalizedConns = [];
  for (const [i, rawConn] of def.connections.entries()) {
    if (!rawConn || typeof rawConn !== 'object') continue;
    const fromStepId = String(rawConn.from?.stepId ?? rawConn.fromStepId ?? '').trim();
    const toStepId = String(rawConn.to?.stepId ?? rawConn.toStepId ?? '').trim();
    const output = Number(rawConn.from?.output ?? rawConn.output ?? rawConn.fromOutput ?? 1);
    if (!fromStepId || !toStepId || !Number.isFinite(output) || output < 1) continue;
    const key = `${fromStepId}|${Math.round(output)}|${toStepId}`;
    if (seenEdgeKeys.has(key)) continue;
    seenEdgeKeys.add(key);
    let id = String(rawConn.id || `conn-${i + 1}`);
    let suffix = 1;
    while (seenConnIds.has(id)) { id = `${rawConn.id || `conn-${i + 1}`}-${suffix}`; suffix += 1; }
    seenConnIds.add(id);
    normalizedConns.push({ id, from: { stepId: fromStepId, output: Math.round(output) }, to: { stepId: toStepId } });
  }
  def.connections = normalizedConns;
  return def;
}

function nextStepId() {
  let n = edState.def.steps.length + 1;
  let id = `step-${Date.now().toString(36)}-${n}`;
  while (edState.def.steps.some((s) => s.id === id)) { n += 1; id = `step-${Date.now().toString(36)}-${n}`; }
  return id;
}
function nextConnectionId() {
  let n = edState.def.connections.length + 1;
  let id = `conn-${Date.now().toString(36)}-${n}`;
  while (edState.def.connections.some((c) => c.id === id)) { n += 1; id = `conn-${Date.now().toString(36)}-${n}`; }
  return id;
}

// ---------- Geometry / zoom / pan ----------
function stageBounds() {
  const width = Math.max(1800, ...Object.values(edState.def.layout).map((p) => Number(p.x) + NODE_W + 700));
  const height = Math.max(1200, ...Object.values(edState.def.layout).map((p) => Number(p.y) + DEFAULT_NODE_H + 520));
  return { width, height };
}
function applyTransform() {
  stageEl.style.transform = `translate(${edState.panX}px, ${edState.panY}px) scale(${edState.zoom})`;
  zoomLabelEl.textContent = `${Math.round(edState.zoom * 100)}%`;
  viewportEl.style.backgroundSize = `${22 * edState.zoom}px ${22 * edState.zoom}px`;
  viewportEl.style.backgroundPosition = `${edState.panX}px ${edState.panY}px`;
}
function zoomAtPoint(clientX, clientY, nextZoom) {
  const rect = viewportEl.getBoundingClientRect();
  const localX = clientX - rect.left;
  const localY = clientY - rect.top;
  const newZoom = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
  const worldX = (localX - edState.panX) / edState.zoom;
  const worldY = (localY - edState.panY) / edState.zoom;
  edState.panX = localX - worldX * newZoom;
  edState.panY = localY - worldY * newZoom;
  edState.zoom = newZoom;
  applyTransform();
}
function zoomBy(factor) {
  const rect = viewportEl.getBoundingClientRect();
  zoomAtPoint(rect.left + rect.width / 2, rect.top + rect.height / 2, edState.zoom * factor);
}
function fitCanvas() {
  const rect = viewportEl.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const positions = Object.values(edState.def.layout);
  if (!positions.length) {
    edState.zoom = 1; edState.panX = 30; edState.panY = 30; applyTransform(); return;
  }
  const minX = Math.min(...positions.map((p) => Number(p.x)));
  const minY = Math.min(...positions.map((p) => Number(p.y)));
  const maxX = Math.max(...positions.map((p) => Number(p.x) + NODE_W));
  const maxY = Math.max(...positions.map((p) => Number(p.y) + DEFAULT_NODE_H + 22));
  const bw = Math.max(220, maxX - minX);
  const bh = Math.max(140, maxY - minY);
  const scale = clamp(Math.min((rect.width - 70) / bw, (rect.height - 74) / bh), MIN_ZOOM, 1.7);
  edState.zoom = scale;
  edState.panX = (rect.width - bw * scale) / 2 - minX * scale;
  edState.panY = (rect.height - bh * scale) / 2 - minY * scale;
  applyTransform();
}
function clientToWorld(clientX, clientY) {
  const rect = stageEl.getBoundingClientRect();
  return { x: (clientX - rect.left) / edState.zoom, y: (clientY - rect.top) / edState.zoom };
}
function connectionPath(a, b) {
  // Inputs live on the top edge and outputs on the bottom edge, so links run vertically.
  const dy = Math.max(46, Math.abs(b.y - a.y) * 0.55);
  const r = (n) => Math.round(n * 10) / 10;
  return `M ${r(a.x)} ${r(a.y)} C ${r(a.x)} ${r(a.y + dy)}, ${r(b.x)} ${r(b.y - dy)}, ${r(b.x)} ${r(b.y)}`;
}
function portCenter(portEl) {
  if (!portEl) return null;
  const r = portEl.getBoundingClientRect();
  const sr = stageEl.getBoundingClientRect();
  return {
    x: (r.left + r.width / 2 - sr.left) / edState.zoom,
    y: (r.top + r.height / 2 - sr.top) / edState.zoom
  };
}

// ---------- Palette ----------
function paletteItemHtml(plugin) {
  const description = plugin.description || plugin.category || '';
  return `<div class="palette-item ${edState.previewPluginId === plugin.id ? 'previewing' : ''}" draggable="true" data-palette-plugin="${attr(plugin.id)}" title="${attr(description)}">
    <span class="palette-name">${esc(plugin.name)}</span>
  </div>`;
}

function renderPaletteItems() {
  const q = String(edState.paletteFilter || '').trim().toLowerCase();
  const filtered = edState.plugins.filter((p) => {
    if (!q) return true;
    return [p.name, p.description, p.category, p.slug, p.id, p.kind].join(' ').toLowerCase().includes(q);
  });
  if (!filtered.length) {
    paletteEl.innerHTML = `<div class="empty">${edState.plugins.length ? 'No plugins match that filter.' : 'No plugins available.'}</div>`;
    return;
  }
  const cats = sortedCategories(filtered);
  paletteEl.innerHTML = cats.map((cat) => {
    const items = filtered.filter((p) => (p.category || 'Utility') === cat)
      .sort((a, b) => Number(b.builtin) - Number(a.builtin) || String(a.name).localeCompare(String(b.name)));
    const collapsed = edState.collapsedCategories.has(cat);
    const color = CATEGORY_COLORS[cat] || '#3b9ddb';
    return `<div class="palette-cat ${collapsed ? 'collapsed' : ''}" data-category="${attr(cat)}" style="--cat-color:${color}">
      <button class="palette-cat-head" type="button" data-cat-toggle="${attr(cat)}">
        <span>${collapsed ? '▸' : '▾'} ${esc(cat)}</span>
        <span class="cat-count">${items.length}</span>
      </button>
      <div class="palette-items">${items.map(paletteItemHtml).join('')}</div>
    </div>`;
  }).join('');

  paletteEl.querySelectorAll('[data-cat-toggle]').forEach((btn) => btn.addEventListener('click', () => {
    const cat = btn.dataset.catToggle;
    if (edState.collapsedCategories.has(cat)) edState.collapsedCategories.delete(cat);
    else edState.collapsedCategories.add(cat);
    renderPaletteItems();
  }));
  paletteEl.querySelectorAll('[data-palette-plugin]').forEach((item) => {
    item.addEventListener('dragstart', (e) => {
      const pluginId = item.dataset.palettePlugin;
      try {
        e.dataTransfer.setData('application/x-processarr-plugin', pluginId);
        e.dataTransfer.setData('text/plain', pluginId);
        e.dataTransfer.effectAllowed = 'copy';
      } catch (err) {}
      item.classList.add('dragging');
    });
    item.addEventListener('dragend', () => item.classList.remove('dragging'));
    item.addEventListener('click', () => selectPreviewPlugin(item.dataset.palettePlugin));
    item.addEventListener('dblclick', () => {
      const pluginId = item.dataset.palettePlugin;
      const rect = stageEl.getBoundingClientRect();
      const vp = viewportEl.getBoundingClientRect();
      const worldX = (vp.left + vp.width / 2 - rect.left) / edState.zoom - NODE_W / 2;
      const worldY = (vp.top + vp.height / 2 - rect.top) / edState.zoom - DEFAULT_NODE_H / 2;
      addStepAt(pluginId, worldX, worldY);
    });
  });
}

// ---------- Canvas nodes and links ----------
function nodeMetaText(step, index, plugin) {
  const parts = [`Step ${index + 1}`];
  if (step.note) parts.push(String(step.note).slice(0, 36));
  if (plugin?.outputs?.length) parts.push(`out ${plugin.outputs.map((o) => o.number).join('/')}`);
  return parts.join(' · ');
}
function nodeHtml(step, index) {
  const plugin = pluginById(step.pluginId);
  const outputs = plugin?.outputs?.length ? plugin.outputs : [{ number: 1, label: 'Continue' }];
  const kind = plugin?.kind || 'step';
  const selected = edState.selectedStepId === step.id;
  const pos = edState.def.layout[step.id] || { x: 80, y: 110 };
  const showInput = plugin?.kind !== 'start';
  const showOutputs = plugin?.kind !== 'end';
  const desc = plugin ? (plugin.description || '') : 'Plugin not found — choose a plugin in the inspector.';
  return `<div class="ed-node ${selected ? 'selected' : ''} ${plugin ? '' : 'invalid'}" data-step-id="${attr(step.id)}" style="left:${pos.x}px;top:${pos.y}px">
    ${showInput ? `<span class="ed-port in" data-port="in" data-step-id="${attr(step.id)}" title="Input — drop a connection from an output port here"></span>` : ''}
    <div class="ed-node-head"><span class="ed-node-title">${esc(plugin?.name || step.pluginId || 'Unknown plugin')}</span><span class="ed-node-kind ${esc(kind)}">${esc(kind)}</span></div>
    <div class="ed-node-desc" title="${attr(desc)}">${esc(desc.slice(0, 120))}</div>
    <div class="ed-node-meta" title="${attr(step.note || '')}">${esc(nodeMetaText(step, index, plugin))}</div>
    <div class="ed-node-outputs">${showOutputs ? outputs.map((o) => `<span class="ed-port out out-${esc(o.number)}" data-port="out" data-output="${esc(o.number)}" data-step-id="${attr(step.id)}" title="Output ${esc(o.number)}: ${esc(o.label || '')}">${esc(o.number)}</span>`).join('') : ''}</div>
  </div>`;
}

function renderCanvas() {
  const bounds = stageBounds();
  stageEl.style.width = `${bounds.width}px`;
  stageEl.style.height = `${bounds.height}px`;
  linksEl.setAttribute('width', String(bounds.width));
  linksEl.setAttribute('height', String(bounds.height));
  linksEl.setAttribute('viewBox', `0 0 ${bounds.width} ${bounds.height}`);
  if (!edState.def.steps.length) {
    nodesEl.innerHTML = '<div class="ed-empty">Drag plugins from the library onto the canvas to build a flow.</div>';
  } else {
    nodesEl.innerHTML = edState.def.steps.map(nodeHtml).join('');
  }
  nodesEl.querySelectorAll('.ed-node').forEach((node) => {
    node.addEventListener('pointerdown', onNodePointerDown);
  });
  nodesEl.querySelectorAll('.ed-port').forEach((port) => {
    port.addEventListener('pointerdown', onPortPointerDown);
    port.addEventListener('click', (e) => e.stopPropagation());
  });
  applyTransform();
  refreshPendingHighlight();
  renderLinks();
  updateHint();
}

function tempPathD() {
  if (!edState.pendingConnect || !edState.tempCursor) return '';
  const p = edState.pendingConnect;
  const portSel = p.mode === 'out'
    ? `.ed-port.out[data-step-id="${cssEscape(p.stepId)}"][data-output="${cssEscape(p.output)}"]`
    : `.ed-port.in[data-step-id="${cssEscape(p.stepId)}"]`;
  const portEl = stageEl.querySelector(portSel);
  const pc = portCenter(portEl);
  if (!pc) return '';
  return p.mode === 'out' ? connectionPath(pc, edState.tempCursor) : connectionPath(edState.tempCursor, pc);
}
function updateTempPathOnly() {
  const temp = linksEl.querySelector('.ed-temp-link');
  if (temp) temp.setAttribute('d', tempPathD());
}

function renderLinks() {
  const markerColors = { ...OUTPUT_COLORS, default: '#b6c5da' };
  let html = '<defs>' + Object.entries(markerColors).map(([key, color]) => `<marker id="arrow-out-${key}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto"><path d="M 0 0 L 8 4 L 0 8 z" fill="${color}"/></marker>`).join('') + '</defs>';
  for (const conn of edState.def.connections) {
    if (!stepById(conn.from.stepId) || !stepById(conn.to.stepId)) continue;
    const srcPort = stageEl.querySelector(`.ed-port.out[data-step-id="${cssEscape(conn.from.stepId)}"][data-output="${cssEscape(conn.from.output)}"]`);
    const dstPort = stageEl.querySelector(`.ed-port.in[data-step-id="${cssEscape(conn.to.stepId)}"]`);
    const a = portCenter(srcPort);
    const b = portCenter(dstPort);
    if (!a || !b) continue;
    const outNum = Number(conn.from.output);
    const key = OUTPUT_COLORS[outNum] ? String(outNum) : 'default';
    const d = connectionPath(a, b);
    const selected = edState.selectedConnectionId === conn.id ? ' selected' : '';
    html += `<g class="link-group${selected}" data-link-id="${attr(conn.id)}">
      <path class="ed-link-hit" data-link-id="${attr(conn.id)}" d="${d}"/>
      <path class="ed-link out-${esc(outNum)}" marker-end="url(#arrow-out-${key})" d="${d}"/>
    </g>`;
  }
  html += `<path class="ed-temp-link" d="${tempPathD()}"/>`;
  linksEl.innerHTML = html;
  linksEl.querySelectorAll('.ed-link-hit').forEach((hit) => {
    hit.addEventListener('pointerdown', (e) => e.stopPropagation());
    hit.addEventListener('click', (e) => {
      e.stopPropagation();
      edState.selectedStepId = null;
      edState.selectedConnectionId = hit.dataset.linkId;
      edState.previewPluginId = null;
      edState.pendingConnect = null;
      edState.tempCursor = null;
      refreshPendingHighlight();
      applySelectionClasses();
      renderInspector();
      updateHint();
      updateTempPathOnly();
    });
  });
}

function applySelectionClasses() {
  nodesEl.querySelectorAll('.ed-node').forEach((n) => {
    n.classList.toggle('selected', n.dataset.stepId === edState.selectedStepId);
  });
  linksEl.querySelectorAll('.link-group').forEach((g) => {
    g.classList.toggle('selected', g.dataset.linkId === edState.selectedConnectionId);
  });
  paletteEl.querySelectorAll('.palette-item').forEach((item) => {
    item.classList.toggle('previewing', item.dataset.palettePlugin === edState.previewPluginId);
  });
}
function selectPreviewPlugin(pluginId) {
  edState.previewPluginId = pluginId;
  edState.selectedStepId = null;
  edState.selectedConnectionId = null;
  edState.pendingConnect = null;
  edState.tempCursor = null;
  refreshPendingHighlight();
  applySelectionClasses();
  renderInspector();
  updateTempPathOnly();
  updateHint();
}
function selectStep(stepId) {
  edState.selectedStepId = stepId;
  edState.selectedConnectionId = null;
  edState.previewPluginId = null;
  edState.pendingConnect = null;
  edState.tempCursor = null;
  refreshPendingHighlight();
  applySelectionClasses();
  renderInspector();
  updateTempPathOnly();
  updateHint();
}
function selectConnection(connId) {
  edState.selectedStepId = null;
  edState.selectedConnectionId = connId;
  edState.previewPluginId = null;
  edState.pendingConnect = null;
  edState.tempCursor = null;
  refreshPendingHighlight();
  applySelectionClasses();
  renderInspector();
  updateTempPathOnly();
  updateHint();
}
function clearSelection() {
  edState.selectedStepId = null;
  edState.selectedConnectionId = null;
  edState.previewPluginId = null;
  applySelectionClasses();
  renderInspector();
}

// ---------- Dragging nodes ----------
function onNodePointerDown(e) {
  if (e.button !== 0 || e.target.closest('[data-port]')) return;
  const node = e.currentTarget;
  const stepId = node.dataset.stepId;
  const pos = edState.def.layout[stepId];
  if (!pos) return;
  e.preventDefault();
  selectStep(stepId);
  const start = { x: e.clientX, y: e.clientY, px: Number(pos.x), py: Number(pos.y) };
  let moved = false;
  try { node.setPointerCapture(e.pointerId); } catch (err) {}
  const onMove = (ev) => {
    if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 2) moved = true;
    if (!moved) return;
    pos.x = Math.max(10, Math.round(start.px + (ev.clientX - start.x) / edState.zoom));
    pos.y = Math.max(10, Math.round(start.py + (ev.clientY - start.y) / edState.zoom));
    node.style.left = `${pos.x}px`;
    node.style.top = `${pos.y}px`;
    renderLinks();
  };
  const finish = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', finish);
    if (moved) scheduleValidate();
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
}

// ---------- Panning / zooming the canvas ----------
function bindViewportInteractions() {
  viewportEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0014);
    zoomAtPoint(e.clientX, e.clientY, edState.zoom * factor);
  }, { passive: false });

  viewportEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('.ed-node') || e.target.closest('.ed-port') || e.target.closest('.ed-link-hit')) return;
    // Blank canvas: pan and clear selection/pending connection.
    clearPendingConnection();
    clearSelection();
    const start = { x: e.clientX, y: e.clientY, px: edState.panX, py: edState.panY };
    viewportEl.classList.add('panning');
    try { viewportEl.setPointerCapture(e.pointerId); } catch (err) {}
    const onMove = (ev) => {
      edState.panX = start.px + (ev.clientX - start.x);
      edState.panY = start.py + (ev.clientY - start.y);
      applyTransform();
    };
    const finish = () => {
      viewportEl.classList.remove('panning');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  });

  viewportEl.addEventListener('dragover', (e) => {
    const types = e.dataTransfer?.types || [];
    if (Array.from(types).includes('application/x-processarr-plugin') || Array.from(types).includes('text/plain')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  viewportEl.addEventListener('drop', (e) => {
    e.preventDefault();
    const rawId = e.dataTransfer?.getData('application/x-processarr-plugin') || e.dataTransfer?.getData('text/plain');
    if (!rawId) return;
    const plugin = pluginById(rawId.trim());
    if (!plugin) { showToast('That plugin is no longer available — refresh the library', 'error'); return; }
    const world = clientToWorld(e.clientX, e.clientY);
    addStepAt(plugin.id, world.x - NODE_W / 2, world.y - DEFAULT_NODE_H / 2);
  });
}

function addStepAt(pluginId, worldX, worldY) {
  const plugin = pluginById(pluginId);
  if (!plugin) { showToast('Plugin not found', 'error'); return; }
  const step = {
    id: nextStepId(),
    pluginId: plugin.id,
    inputs: defaultsForPlugin(plugin),
    note: ''
  };
  edState.def.steps.push(step);
  edState.def.layout[step.id] = { x: Math.round(Math.max(10, worldX)), y: Math.round(Math.max(10, worldY)) };
  edState.selectedStepId = step.id;
  edState.selectedConnectionId = null;
  edState.previewPluginId = null;
  edState.pendingConnect = null;
  edState.tempCursor = null;
  renderCanvas();
  renderInspector();
  scheduleValidate();
  showToast(`Added ${plugin.name} — drag from its ports to connect it`);
}
function removeStep(stepId) {
  const idx = edState.def.steps.findIndex((s) => s.id === stepId);
  if (idx < 0) return;
  const step = edState.def.steps[idx];
  const plugin = pluginById(step.pluginId);
  edState.def.steps.splice(idx, 1);
  delete edState.def.layout[stepId];
  edState.def.connections = edState.def.connections.filter((c) => c.from.stepId !== stepId && c.to.stepId !== stepId);
  edState.selectedStepId = null;
  edState.selectedConnectionId = null;
  edState.previewPluginId = null;
  edState.pendingConnect = null;
  edState.tempCursor = null;
  renderCanvas();
  renderInspector();
  scheduleValidate();
  showToast(`Removed ${plugin?.name || step.id} and its connections`);
}
function removeConnection(connId) {
  const idx = edState.def.connections.findIndex((c) => c.id === connId);
  if (idx < 0) return;
  edState.def.connections.splice(idx, 1);
  if (edState.selectedConnectionId === connId) edState.selectedConnectionId = null;
  edState.pendingConnect = null;
  edState.tempCursor = null;
  renderCanvas();
  renderInspector();
  scheduleValidate();
  showToast('Connection removed');
}

// ---------- Connecting ports (drag or click-click) ----------
function addConnection(fromStepId, fromOutput, toStepId) {
  const src = stepById(fromStepId);
  const dst = stepById(toStepId);
  if (!src || !dst) { showToast('Connection endpoint no longer exists', 'error'); return null; }
  if (src.id === dst.id) { showToast('A plugin cannot connect to itself', 'error'); return null; }
  const srcPlugin = pluginById(src.pluginId);
  const dstPlugin = pluginById(dst.pluginId);
  if (!srcPlugin) { showToast('Source plugin is missing — choose a plugin for that node first', 'error'); return null; }
  if (!dstPlugin) { showToast('Target plugin is missing — choose a plugin for that node first', 'error'); return null; }
  if (srcPlugin.kind === 'end') { showToast('End plugins have no outputs', 'error'); return null; }
  if (dstPlugin.kind === 'start') { showToast('Start plugins cannot accept inputs', 'error'); return null; }
  const outputs = srcPlugin.outputs?.length ? srcPlugin.outputs : [{ number: 1, label: 'Continue' }];
  const outNum = Number(fromOutput);
  if (!outputs.some((o) => Number(o.number) === outNum)) { showToast(`That plugin does not declare output ${outNum}`, 'error'); return null; }
  const existing = edState.def.connections.find((c) => c.from.stepId === src.id && Number(c.from.output) === outNum && c.to.stepId === dst.id);
  if (existing) { showToast('That connection already exists'); return existing; }
  const conn = { id: nextConnectionId(), from: { stepId: src.id, output: outNum }, to: { stepId: dst.id } };
  edState.def.connections.push(conn);
  return conn;
}

function completeConnection(fromStepId, fromOutput, toStepId) {
  const conn = addConnection(fromStepId, fromOutput, toStepId);
  if (!conn) {
    edState.pendingConnect = null;
    edState.tempCursor = null;
    refreshPendingHighlight();
    updateTempPathOnly();
    updateHint();
    return false;
  }
  edState.selectedStepId = null;
  edState.selectedConnectionId = conn.id;
  edState.pendingConnect = null;
  edState.tempCursor = null;
  renderCanvas();
  renderInspector();
  scheduleValidate();
  return true;
}

function refreshPendingHighlight() {
  stageEl.querySelectorAll('.ed-port.pending').forEach((p) => p.classList.remove('pending'));
  const pending = edState.pendingConnect;
  if (!pending) { updateHint(); return; }
  const sel = pending.mode === 'out'
    ? `.ed-port.out[data-step-id="${cssEscape(pending.stepId)}"][data-output="${cssEscape(pending.output)}"]`
    : `.ed-port.in[data-step-id="${cssEscape(pending.stepId)}"]`;
  const port = stageEl.querySelector(sel);
  if (port) port.classList.add('pending');
  updateHint();
}
function clearPendingConnection() {
  edState.pendingConnect = null;
  edState.tempCursor = null;
  refreshPendingHighlight();
  updateTempPathOnly();
  updateHint();
}
function updateHint() {
  if (!hintEl) return;
  if (edState.pendingConnect) {
    hintEl.classList.add('pending');
    const src = stepById(edState.pendingConnect.stepId);
    const p = pluginById(src?.pluginId);
    hintEl.textContent = edState.pendingConnect.mode === 'out'
      ? `Connecting from “${p?.name || 'plugin'}” output ${edState.pendingConnect.output} — click or drop on an input port (Esc cancels)`
      : `Waiting for an output port to connect into “${p?.name || 'plugin'}” — click or drop on an output port (Esc cancels)`;
  } else {
    hintEl.classList.remove('pending');
    hintEl.textContent = 'Drag nodes to move · drag output port → input port to connect · click a port then another port · wheel to zoom · drag blank canvas to pan';
  }
}

function onPortPointerDown(e) {
  if (e.button !== 0) return;
  e.stopPropagation();
  e.preventDefault();
  const port = e.currentTarget;
  const mode = port.dataset.port;
  const portStepId = port.dataset.stepId;
  const output = mode === 'out' ? Number(port.dataset.output) : null;

  const existing = edState.pendingConnect;
  if (existing) {
    if (existing.mode === 'out' && mode === 'in') {
      completeConnection(existing.stepId, existing.output, portStepId);
      return;
    }
    if (existing.mode === 'in' && mode === 'out') {
      completeConnection(portStepId, output, existing.stepId);
      return;
    }
    // Same port kind (or incompatible): start a fresh pending connection from this port.
  }

  edState.pendingConnect = { mode, stepId: portStepId, output };
  edState.tempCursor = null;
  refreshPendingHighlight();
  updateTempPathOnly();

  const start = { x: e.clientX, y: e.clientY };
  let moved = false;
  const onMove = (ev) => {
    if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 4) moved = true;
    if (!moved) return;
    edState.tempCursor = clientToWorld(ev.clientX, ev.clientY);
    updateTempPathOnly();
  };
  const onUp = (ev) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    const pending = edState.pendingConnect;
    if (!pending) return;
    if (moved) {
      const target = document.elementFromPoint(ev.clientX, ev.clientY);
      const targetPort = target?.closest?.('[data-port]');
      const targetNode = target?.closest?.('.ed-node');
      let done = false;
      if (pending.mode === 'out') {
        let targetStepId = null;
        if (targetPort?.dataset.port === 'in') targetStepId = targetPort.dataset.stepId;
        else if (targetNode && targetNode.dataset.stepId !== pending.stepId) targetStepId = targetNode.dataset.stepId;
        if (targetStepId) done = completeConnection(pending.stepId, pending.output, targetStepId);
      } else {
        let sourceStepId = null; let sourceOut = null;
        if (targetPort?.dataset.port === 'out') {
          sourceStepId = targetPort.dataset.stepId;
          sourceOut = Number(targetPort.dataset.output);
        } else if (targetNode && targetNode.dataset.stepId !== pending.stepId) {
          sourceStepId = targetNode.dataset.stepId;
          const sp = pluginById(stepById(sourceStepId)?.pluginId);
          sourceOut = Number(sp?.outputs?.[0]?.number ?? 1);
        }
        if (sourceStepId && sourceOut) done = completeConnection(sourceStepId, sourceOut, pending.stepId);
      }
      if (!done) clearPendingConnection();
    } else {
      // Click-to-connect: leave pending active, wait for the next port click.
      edState.tempCursor = null;
      updateTempPathOnly();
      refreshPendingHighlight();
    }
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

// ---------- Inspector ----------
function resolveInputOptions(def) {
  if (def.optionsSource === 'flows') {
    const flows = (edState.flows || []).filter((f) => f.id !== edState.flowId);
    return [{ value: '', label: '— Select flow —' }, ...flows.map((f) => ({ value: f.id, label: f.name || f.id }))];
  }
  return (def.options || []).map((o) => typeof o === 'string' ? { value: o, label: o } : o);
}

function inputFieldHtml(def, value) {
  const val = value !== undefined ? value : def.default;
  if (def.type === 'checkbox') {
    return `<div class="field"><label class="check-row"><input type="checkbox" data-input="${attr(def.name)}" ${val === true || val === 'true' || val === 'on' ? 'checked' : ''}> <span>${esc(def.label || def.name)}</span></label>${def.help ? `<div class="help">${esc(def.help)}</div>` : ''}</div>`;
  }
  if (def.type === 'select') {
    const options = resolveInputOptions(def);
    return `<div class="field"><label>${esc(def.label || def.name)}${def.required ? '<span class="req">*</span>' : ''}</label><select data-input="${attr(def.name)}">${options.map((o) => `<option value="${attr(o.value)}" ${String(val) === String(o.value) ? 'selected' : ''}>${esc(o.label || o.value)}</option>`).join('')}</select>${def.help ? `<div class="help">${esc(def.help)}</div>` : ''}</div>`;
  }
  if (def.type === 'textarea') {
    return `<div class="field"><label>${esc(def.label || def.name)}${def.required ? '<span class="req">*</span>' : ''}</label><textarea data-input="${attr(def.name)}" rows="3">${esc(val ?? '')}</textarea>${def.help ? `<div class="help">${esc(def.help)}</div>` : ''}</div>`;
  }
  const type = def.type === 'number' ? 'number' : 'text';
  return `<div class="field"><label>${esc(def.label || def.name)}${def.required ? '<span class="req">*</span>' : ''}</label><input type="${type}" data-input="${attr(def.name)}" value="${attr(val ?? '')}">${def.help ? `<div class="help">${esc(def.help)}</div>` : ''}</div>`;
}

function pluginOptionsHtml(selectedId) {
  const categories = sortedCategories(edState.plugins);
  let html = '';
  for (const cat of categories) {
    const items = edState.plugins.filter((p) => (p.category || 'Utility') === cat)
      .sort((a, b) => Number(b.builtin) - Number(a.builtin) || String(a.name).localeCompare(String(b.name)));
    html += `<optgroup label="${attr(cat)}">${items.map((p) => `<option value="${attr(p.id)}" ${p.id === selectedId ? 'selected' : ''}>${esc(p.name)} · ${esc(p.kind)}${p.builtin ? ' · built-in' : ' · local'}</option>`).join('')}</optgroup>`;
  }
  return html;
}

function pluginLabel(plugin) { return plugin?.name || 'Unknown plugin'; }
function outputLabel(plugin, output) {
  const outputDef = (plugin?.outputs || []).find((o) => Number(o.number) === Number(output));
  return outputDef?.label || `Output ${output}`;
}

function connectionRowHtml(conn, direction) {
  const srcStep = stepById(conn.from.stepId);
  const dstStep = stepById(conn.to.stepId);
  const srcPlugin = pluginById(srcStep?.pluginId);
  const dstPlugin = pluginById(dstStep?.pluginId);
  const label = direction === 'out'
    ? `${pluginLabel(dstPlugin)} ← ${outputLabel(srcPlugin, conn.from.output)}`
    : `${pluginLabel(srcPlugin)} · ${outputLabel(srcPlugin, conn.from.output)} →`;
  const outNum = Number(conn.from.output);
  return `<div class="conn-row ${edState.selectedConnectionId === conn.id ? 'selected' : ''}" data-select-conn="${attr(conn.id)}">
    <span class="conn-label" title="Click to edit this connection">${esc(label)} <span class="muted">(${esc(outputLabel(srcPlugin, outNum))})</span></span>
    <span class="out-pill out-${esc(outNum)}">out ${esc(outNum)}</span>
    <button class="btn small danger" type="button" data-remove-conn="${attr(conn.id)}" title="Remove connection">×</button>
  </div>`;
}

function renderInspector() {
  if (!inspectorEl) return;
  const def = edState.def;
  if (edState.selectedConnectionId) {
    const conn = connectionById(edState.selectedConnectionId);
    if (conn) { renderConnectionInspector(conn); return; }
    edState.selectedConnectionId = null;
  }
  if (edState.selectedStepId) {
    const idx = def.steps.findIndex((s) => s.id === edState.selectedStepId);
    if (idx >= 0) { renderStepInspector(def.steps[idx], idx); return; }
    edState.selectedStepId = null;
  }
  if (edState.previewPluginId) {
    const plugin = pluginById(edState.previewPluginId);
    if (plugin) { renderPluginInspector(plugin); return; }
    edState.previewPluginId = null;
  }
  renderCanvasInspector();
}

function renderPluginInspector(plugin) {
  const inputs = plugin.inputs || [];
  const outputs = plugin.outputs?.length ? plugin.outputs : [{ number: 1, label: 'Continue' }];
  inspectorEl.innerHTML = `<div class="inspector-section">
      <div><h3>Plugin</h3><div class="inspector-sub">${esc(plugin.name)}</div></div>
    </div>
    <div class="hint-box"><strong>${esc(plugin.name)}</strong> · ${esc(plugin.category || 'Utility')}<br>${esc(plugin.description || 'No description')}</div>
    <div class="inspector-section">
      <h3>Settings (${inputs.length})</h3>
      ${inputs.length ? `<div class="conn-list">${inputs.map((i) => `<div class="conn-row"><span class="conn-label"><strong>${esc(i.label || i.name)}</strong><br><span class="muted small">default: ${esc(String(i.default ?? ''))}</span><br><span class="muted small">${esc(i.help || '')}</span></span></div>`).join('')}</div>` : '<div class="muted small">This plugin has no inputs.</div>'}
    </div>
    <div class="inspector-section">
      <h3>Outputs</h3>
      <div class="conn-list">${outputs.map((o) => `<div class="conn-row"><span class="conn-label">${esc(outputLabel(plugin, o.number))}</span><span class="out-pill out-${esc(o.number)}">out ${esc(o.number)}</span></div>`).join('')}</div>
    </div>
    <div class="inspector-section">
      <div class="hint-box">Drag this plugin from the left list onto the canvas, or double-click it to add a node.</div>
    </div>`;
}

function renderCanvasInspector() {
  const nodeCount = edState.def.steps.length;
  const connCount = edState.def.connections.length;
  inspectorEl.innerHTML = `<div class="inspector-section">
      <h3>Flow canvas</h3>
      <div class="inspector-sub">${esc(edState.def.name || 'Unnamed Flow')}</div>
    </div>
    <div class="inspector-section">
      <div class="hint-box">Click a node or a connection line to edit it. Drag from an output port to an input port to connect — one output can fan out to several nodes, and one node can receive connections from several plugins.</div>
      <ul class="small-list">
        <li>Click a plugin in the left list to preview its description, settings and outputs here.</li>
        <li>Drag a plugin from the left library onto the canvas to add a node, or double-click it.</li>
        <li>Drag a node header to move it around the canvas.</li>
        <li>Drag output port → input port to add a connection.</li>
        <li>Or click an output port, then click an input port (Esc cancels).</li>
        <li>Click a connection line to change its output/target or remove it.</li>
        <li>Mouse wheel zooms around the pointer; − / + / Fit also adjust zoom.</li>
        <li>Drag empty canvas to pan.</li>
        <li>Delete removes the selected node or connection.</li>
      </ul>
    </div>
    <div class="inspector-section">
      <h3>Summary</h3>
      <div class="conn-list">
        <div class="conn-row"><span class="conn-label">Nodes</span><span class="out-pill">${nodeCount}</span></div>
        <div class="conn-row"><span class="conn-label">Connections</span><span class="out-pill">${connCount}</span></div>
      </div>
    </div>`;
}

function renderStepInspector(step, idx) {
  const plugin = pluginById(step.pluginId);
  const fields = plugin ? (plugin.inputs || []).map((d) => inputFieldHtml(d, step.inputs?.[d.name])).join('') : '';
  const incoming = edState.def.connections.filter((c) => c.to.stepId === step.id);
  const outgoing = edState.def.connections.filter((c) => c.from.stepId === step.id);
  inspectorEl.innerHTML = `<div class="inspector-section">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
        <div><h3>Node · step ${idx + 1}</h3><div class="inspector-sub mono">${esc(step.id)}</div></div>
        <button class="btn small danger" id="insRemoveNode" type="button">Remove</button>
      </div>
    </div>
    <div class="field" style="margin-bottom:10px"><label>Plugin</label><select id="insPlugin">${pluginOptionsHtml(step.pluginId)}</select></div>
    ${plugin ? `<div class="hint-box"><strong>${esc(plugin.name)}</strong> · ${esc(plugin.category || 'Utility')}<br>${esc(plugin.description || '')}</div>` : '<div class="hint-box warn">Unknown plugin — choose a plugin for this node.</div>'}
    <div class="inspector-section">
      ${plugin && (plugin.inputs || []).length ? `<div class="subgrid">${fields}</div>` : '<div class="muted small" style="margin-bottom:8px">This plugin has no inputs.</div>'}
      <div class="field"><label>Node note</label><input type="text" id="insNote" value="${attr(step.note || '')}" placeholder="Why this node is here"></div>
    </div>
    <div class="inspector-section">
      <h3>Incoming (${incoming.length})</h3>
      <div class="conn-list">${incoming.length ? incoming.map((c) => connectionRowHtml(c, 'in')).join('') : '<div class="muted small">No connections into this node.</div>'}</div>
      <h3 style="margin-top:12px">Outgoing (${outgoing.length})</h3>
      <div class="conn-list">${outgoing.length ? outgoing.map((c) => connectionRowHtml(c, 'out')).join('') : '<div class="muted small">No connections out of this node.</div>'}</div>
    </div>
    ${plugin ? `<div class="inspector-section">
      <h3>Outputs</h3>
      <div class="conn-list">${(plugin.outputs?.length ? plugin.outputs : [{ number: 1, label: 'Continue' }]).map((o) => `<div class="conn-row"><span class="conn-label">${esc(outputLabel(plugin, o.number))}</span><span class="out-pill out-${esc(o.number)}">out ${esc(o.number)}</span></div>`).join('')}</div>
    </div>` : ''}`;

  inspectorEl.querySelector('#insPlugin')?.addEventListener('change', (e) => {
    step.pluginId = e.target.value;
    step.inputs = defaultsForPlugin(pluginById(step.pluginId));
    renderCanvas();
    renderInspector();
    scheduleValidate();
  });
  inspectorEl.querySelectorAll('[data-input]').forEach((inp) => {
    const handler = () => {
      step.inputs = step.inputs || {};
      step.inputs[inp.dataset.input] = inp.type === 'checkbox' ? inp.checked : inp.value;
      scheduleValidate();
    };
    inp.addEventListener('input', handler);
    inp.addEventListener('change', handler);
  });
  inspectorEl.querySelector('#insNote')?.addEventListener('input', (e) => {
    step.note = e.target.value;
    const node = nodesEl.querySelector(`.ed-node[data-step-id="${cssEscape(step.id)}"] .ed-node-meta`);
    if (node) node.textContent = nodeMetaText(step, idx, plugin);
  });
  inspectorEl.querySelector('#insRemoveNode')?.addEventListener('click', () => removeStep(step.id));
  bindConnectionRows();
}

function renderConnectionInspector(conn) {
  const srcStep = stepById(conn.from.stepId);
  const dstStep = stepById(conn.to.stepId);
  const srcPlugin = pluginById(srcStep?.pluginId);
  const dstPlugin = pluginById(dstStep?.pluginId);
  const outputs = srcPlugin?.outputs?.length ? srcPlugin.outputs : [{ number: 1, label: 'Continue' }];
  const targetOptions = edState.def.steps
    .filter((s) => s.id !== conn.from.stepId)
    .sort((a, b) => categoryOrder(pluginById(a.pluginId)?.category || 'Utility') - categoryOrder(pluginById(b.pluginId)?.category || 'Utility') || String(pluginLabel(pluginById(a.pluginId))).localeCompare(String(pluginLabel(pluginById(b.pluginId)))))
    .map((s) => {
      const p = pluginById(s.pluginId);
      return `<option value="${attr(s.id)}" ${s.id === conn.to.stepId ? 'selected' : ''}>${esc(pluginLabel(p))}${p?.kind === 'start' ? ' (Start — cannot have inputs)' : ''}</option>`;
    }).join('');
  inspectorEl.innerHTML = `<div class="inspector-section">
      <h3>Connection</h3>
      <div class="inspector-sub mono">${esc(conn.id)}</div>
    </div>
    <div class="hint-box">Edit this link by choosing a different output on the source plugin or a different target node. Drag between ports on the canvas to add more links; one output can have several lines and a node can join several inputs.</div>
    <div class="field"><label>Source node</label><div class="conn-row"><span class="conn-label">${esc(pluginLabel(srcPlugin))}</span><span class="muted small mono">${esc(conn.from.stepId)}</span></div></div>
    <div class="field"><label>Source output</label><select id="connOutput">${outputs.map((o) => `<option value="${esc(o.number)}" ${Number(o.number) === Number(conn.from.output) ? 'selected' : ''}>Output ${esc(o.number)} · ${esc(o.label || '')}</option>`).join('')}</select></div>
    <div class="field"><label>Target node</label><select id="connTarget">${targetOptions}</select></div>
    <div class="inspector-actions"><button class="btn small danger" id="insRemoveConn" type="button">Remove connection</button></div>`;

  inspectorEl.querySelector('#connOutput')?.addEventListener('change', (e) => {
    const nextOut = Number(e.target.value);
    const duplicate = edState.def.connections.find((c) => c.id !== conn.id && c.from.stepId === conn.from.stepId && Number(c.from.output) === nextOut && c.to.stepId === conn.to.stepId);
    if (duplicate) { showToast('That connection already exists'); e.target.value = String(conn.from.output); return; }
    conn.from.output = nextOut;
    renderCanvas();
    renderInspector();
    scheduleValidate();
  });
  inspectorEl.querySelector('#connTarget')?.addEventListener('change', (e) => {
    const nextTarget = e.target.value;
    if (nextTarget === conn.from.stepId) { showToast('A plugin cannot connect to itself', 'error'); e.target.value = conn.to.stepId; return; }
    const targetPlugin = pluginById(stepById(nextTarget)?.pluginId);
    if (targetPlugin?.kind === 'start') { showToast('Start plugins cannot accept inputs', 'error'); e.target.value = conn.to.stepId; return; }
    const duplicate = edState.def.connections.find((c) => c.id !== conn.id && c.from.stepId === conn.from.stepId && Number(c.from.output) === Number(conn.from.output) && c.to.stepId === nextTarget);
    if (duplicate) { showToast('That connection already exists'); e.target.value = conn.to.stepId; return; }
    conn.to.stepId = nextTarget;
    renderCanvas();
    renderInspector();
    scheduleValidate();
  });
  inspectorEl.querySelector('#insRemoveConn')?.addEventListener('click', () => removeConnection(conn.id));
}

function bindConnectionRows() {
  inspectorEl.querySelectorAll('[data-select-conn]').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      selectConnection(row.dataset.selectConn);
    });
  });
  inspectorEl.querySelectorAll('[data-remove-conn]').forEach((btn) => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); removeConnection(btn.dataset.removeConn); });
  });
}

// ---------- Validation / save / export ----------
function snapshotDef() {
  return {
    name: String(nameInput.value || edState.def.name || 'Unnamed Flow').trim() || 'Unnamed Flow',
    description: String(descInput.value || edState.def.description || ''),
    steps: edState.def.steps.map((s) => ({ id: s.id, pluginId: s.pluginId, inputs: { ...(s.inputs || {}) }, note: s.note || '' })),
    layout: { ...edState.def.layout },
    connections: edState.def.connections.map((c) => ({ id: c.id, from: { ...c.from }, to: { ...c.to } }))
  };
}
function scheduleValidate() {
  clearTimeout(edState.validateTimer);
  edState.validateTimer = setTimeout(validateNow, 220);
}
async function validateNow() {
  const seq = ++edState.validationSeq;
  const def = snapshotDef();
  try {
    const res = await api('/api/flows/validate', { method: 'POST', body: { definition: def } });
    if (seq !== edState.validationSeq) return;
    const problems = res.problems || [];
    renderProblems(problems, res.valid !== false);
  } catch (e) {
    if (seq !== edState.validationSeq) return;
    renderProblems([e.message], false);
  }
}
function renderProblems(problems, valid) {
  const bad = !valid || problems.length > 0;
  validationPillEl.textContent = bad ? `${problems.length || 1} flow problem${(problems.length || 1) === 1 ? '' : 's'}` : 'Valid flow';
  validationPillEl.classList.toggle('valid', !bad);
  validationPillEl.classList.toggle('invalid', bad);
  problemsEl.classList.toggle('valid', !bad);
  problemsEl.classList.toggle('invalid', bad);
  if (!bad) {
    problemsEl.textContent = `Flow is valid — ${edState.def.steps.length} node${edState.def.steps.length === 1 ? '' : 's'}, ${edState.def.connections.length} connection${edState.def.connections.length === 1 ? '' : 's'}. Save to push the new definition to nodes.`;
  } else {
    problemsEl.textContent = `Flow is not valid yet: ${problems.join(' · ')}`;
  }
}

async function saveFlow() {
  const btn = document.getElementById('edSaveBtn');
  const def = snapshotDef();
  edState.def.name = def.name;
  edState.def.description = def.description;
  if (btn) btn.disabled = true;
  try {
    const res = edState.flowId
      ? await api(`/api/flows/${encodeURIComponent(edState.flowId)}`, { method: 'PUT', body: { definition: def } })
      : await api('/api/flows', { method: 'POST', body: { definition: def } });
    if (res.flow?.id) {
      edState.flowId = res.flow.id;
      edState.flow = res.flow;
      history.replaceState(null, '', `/editor.html?flowId=${encodeURIComponent(edState.flowId)}`);
      edState.def = prepareDefinition(res.flow.definition || def);
      nameInput.value = edState.def.name;
      descInput.value = edState.def.description;
      document.title = `${edState.def.name} · ProcessArr Flow Editor`;
      renderCanvas();
      renderInspector();
      await validateNow();
    }
    showToast('Flow saved — server definition revision bumped, nodes update automatically');
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage({ type: 'processarr-flow-saved', flowId: edState.flowId }, location.origin);
      }
    } catch (e) {}
  } catch (e) {
    if (e.data?.problems?.length) renderProblems(e.data.problems, false);
    showToast(e.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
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
function safeFilename(name) {
  const base = String(name || '').trim().replace(/\.[^.]+$/, '').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '');
  return `${(base || 'flow').slice(0, 80)}.json`;
}
function exportCurrentFlow() {
  const def = snapshotDef();
  const payload = {
    format: 'processarr-flow',
    version: 1,
    flow: {
      name: def.name,
      description: def.description,
      steps: def.steps.map((s) => ({
        id: s.id, pluginId: s.pluginId, pluginName: pluginById(s.pluginId)?.name || '',
        inputs: s.inputs || {}, note: s.note || ''
      })),
      layout: def.layout || {},
      connections: def.connections || []
    }
  };
  downloadJson(safeFilename(def.name), payload);
  showToast(`Exported flow ${def.name} as JSON`);
}

async function refreshPlugins() {
  try {
    const res = await api('/api/plugins');
    edState.plugins = res.plugins || [];
    renderPaletteItems();
    renderCanvas();
    renderInspector();
    showToast(`Reloaded ${edState.plugins.length} plugins`);
  } catch (e) { showToast(e.message, 'error'); }
}

// ---------- Boot and global bindings ----------
function bindStaticControls() {
  nameInput.addEventListener('input', () => {
    edState.def.name = nameInput.value;
    document.title = `${edState.def.name || 'Flow'} · ProcessArr Flow Editor`;
    scheduleValidate();
  });
  descInput.addEventListener('input', () => {
    edState.def.description = descInput.value;
    scheduleValidate();
  });
  paletteSearchEl.addEventListener('input', () => {
    edState.paletteFilter = paletteSearchEl.value;
    renderPaletteItems();
  });
  document.getElementById('edPaletteRefresh')?.addEventListener('click', refreshPlugins);
  document.getElementById('edZoomIn')?.addEventListener('click', () => zoomBy(1.15));
  document.getElementById('edZoomOut')?.addEventListener('click', () => zoomBy(1 / 1.15));
  document.getElementById('edZoomFit')?.addEventListener('click', fitCanvas);
  document.getElementById('edSaveBtn')?.addEventListener('click', saveFlow);
  document.getElementById('edExportBtn')?.addEventListener('click', exportCurrentFlow);

  window.addEventListener('resize', () => { applyTransform(); renderLinks(); });

  window.addEventListener('keydown', (e) => {
    const tag = String(e.target?.tagName || '').toLowerCase();
    const editing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 's') {
      e.preventDefault();
      saveFlow();
      return;
    }
    if (editing) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (edState.selectedConnectionId) { e.preventDefault(); removeConnection(edState.selectedConnectionId); }
      else if (edState.selectedStepId) { e.preventDefault(); removeStep(edState.selectedStepId); }
      return;
    }
    if (e.key === 'Escape') {
      clearPendingConnection();
      clearSelection();
      updateHint();
      return;
    }
    if (e.key === '+' || e.key === '=') { zoomBy(1.15); return; }
    if (e.key === '-') { zoomBy(1 / 1.15); }
  });
}

async function boot() {
  bindStaticControls();
  bindViewportInteractions();
  const params = new URLSearchParams(location.search);
  edState.flowId = params.get('flowId') || '';
  try {
    const pluginsRes = await api('/api/plugins');
    edState.plugins = pluginsRes.plugins || [];
    const flowsRes = await api('/api/flows');
    edState.flows = flowsRes.flows || [];
    if (edState.flowId) {
      const res = await api(`/api/flows/${encodeURIComponent(edState.flowId)}`);
      edState.flow = res.flow;
      edState.def = prepareDefinition(res.flow.definition);
    } else {
      edState.def = prepareDefinition(newFlowDefinition());
    }
  } catch (e) {
    showToast(e.message, 'error');
    if (!edState.def) edState.def = prepareDefinition(newFlowDefinition());
  }
  nameInput.value = edState.def.name;
  descInput.value = edState.def.description;
  document.title = `${edState.def.name || 'New Flow'} · ProcessArr Flow Editor`;
  renderPaletteItems();
  renderCanvas();
  renderInspector();
  await validateNow();
  requestAnimationFrame(() => { fitCanvas(); renderLinks(); });
  // CSS layout can settle slightly after boot in a freshly opened window.
  setTimeout(() => { fitCanvas(); renderLinks(); }, 80);
}

boot();
