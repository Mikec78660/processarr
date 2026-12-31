import { compilePlugin, validateFlow } from '@processarr/core';

export const PLUGIN_FORMAT = 'processarr-plugin';
export const PLUGIN_BUNDLE_FORMAT = 'processarr-plugins';
export const FLOW_FORMAT = 'processarr-flow';
export const FLOW_BUNDLE_FORMAT = 'processarr-flows';

function normalizeCollisionMode(value) {
  const mode = String(value || 'rename').toLowerCase();
  return mode === 'overwrite' ? 'overwrite' : 'rename';
}

function uniqueName(base, usedNames) {
  const trimmed = String(base || '').trim() || 'Unnamed';
  if (!usedNames.has(trimmed.toLowerCase())) return trimmed;
  for (let i = 1; i < 10000; i += 1) {
    const candidate = `${trimmed} (${i})`;
    if (!usedNames.has(candidate.toLowerCase())) return candidate;
  }
  return `${trimmed} (${Date.now()})`;
}

/**
 * Accept a single object, an array, a per-item wrapper or a bundle payload.
 */
export function collectImportItems(body, kind) {
  const singleKey = kind === 'plugins' ? 'plugin' : 'flow';
  const pluralKey = kind === 'plugins' ? 'plugins' : 'flows';
  const out = [];
  const visit = (value) => {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) { for (const entry of value) visit(entry); return; }
    if (typeof value !== 'object') return;
    if (Array.isArray(value[pluralKey])) { visit(value[pluralKey]); return; }
    if (value[singleKey] && typeof value[singleKey] === 'object') { visit(value[singleKey]); return; }
    if (Array.isArray(value.items)) { visit(value.items); return; }
    if (kind === 'plugins' && typeof value.code === 'string') { out.push(value); return; }
    if (kind === 'flows' && Array.isArray(value.steps)) { out.push(value); return; }
    // A wrapper may carry an object whose fields are the item.
    if (kind === 'flows' && value.definition && typeof value.definition === 'object') { visit(value.definition); return; }
  };
  visit(body);
  return out;
}

export function exportPluginPayload(plugin) {
  return {
    format: PLUGIN_FORMAT,
    version: 1,
    plugin: {
      name: plugin.name,
      description: plugin.description || '',
      category: plugin.category || 'Utility',
      kind: plugin.kind || 'step',
      slug: plugin.slug || '',
      code: plugin.code || ''
    }
  };
}

export function exportPluginsBundlePayload(plugins) {
  return {
    format: PLUGIN_BUNDLE_FORMAT,
    version: 1,
    plugins: plugins.map((plugin) => exportPluginPayload(plugin).plugin)
  };
}

export function exportFlowPayload(store, flow) {
  const def = flow.definition || { name: flow.name, description: flow.description, steps: [], layout: {} };
  const steps = (def.steps || []).map((step) => ({
    id: step.id,
    pluginId: step.pluginId,
    pluginName: store.getPlugin(step.pluginId)?.name || '',
    inputs: step.inputs || {},
    note: step.note || ''
  }));
  return {
    format: FLOW_FORMAT,
    version: 1,
    flow: {
      name: flow.name || def.name || 'Unnamed Flow',
      description: def.description || flow.description || '',
      steps,
      layout: def.layout || {},
      connections: def.connections || []
    }
  };
}

export function exportFlowsBundlePayload(store, flows) {
  return {
    format: FLOW_BUNDLE_FORMAT,
    version: 1,
    flows: flows.map((flow) => exportFlowPayload(store, flow).flow)
  };
}

/**
 * Import one or many plugin JSON objects. Matching is by display name.
 * collisionMode: 'rename' (default) appends " (1)", " (2)" …; 'overwrite'
 * updates existing local plugins with the same name. Built-ins are never overwritten.
 */
export function importPlugins(store, items, collisionMode = 'rename') {
  const mode = normalizeCollisionMode(collisionMode);
  const results = [];
  for (const raw of items) {
    const record = raw && raw.plugin && typeof raw.plugin === 'object' ? raw.plugin : raw;
    let meta = null;
    const originalName = String(record?.name || '').trim();
    try {
      if (!record || typeof record !== 'object') throw new Error('Plugin import item must be an object');
      const code = String(record.code || '');
      if (!code.trim()) throw new Error('Plugin code is empty');
      meta = compilePlugin(code);
      const baseName = originalName || meta.name || 'Unnamed Plugin';
      const plugins = store.listPlugins();
      const existing = plugins.find((p) => String(p.name || '').trim().toLowerCase() === baseName.toLowerCase());
      if (existing && mode === 'overwrite' && existing.builtin) {
        const used = new Set(plugins.map((p) => String(p.name || '').trim().toLowerCase()));
        const newName = uniqueName(baseName, used);
        const saved = store.saveLocalPlugin({ name: newName, description: record.description ?? meta.description, code, slug: record.slug || '' });
        results.push({ ok: true, status: 'renamed', name: saved.name, originalName: baseName, id: saved.id, note: 'Built-in plugins cannot be overwritten; imported copy was suffixed.' });
        continue;
      }
      if (existing && mode === 'overwrite') {
        const saved = store.saveLocalPlugin({
          id: existing.id,
          name: baseName,
          description: record.description ?? meta.description,
          code,
          slug: record.slug || existing.slug || ''
        });
        results.push({ ok: true, status: 'overwritten', name: saved.name, originalName: baseName, id: saved.id });
        continue;
      }
      let targetName = baseName;
      if (existing) {
        const used = new Set(plugins.map((p) => String(p.name || '').trim().toLowerCase()));
        targetName = uniqueName(baseName, used);
      }
      const saved = store.saveLocalPlugin({
        name: targetName,
        description: record.description ?? meta.description,
        code,
        slug: record.slug || ''
      });
      results.push({ ok: true, status: existing ? 'renamed' : 'created', name: saved.name, originalName: baseName, id: saved.id });
    } catch (e) {
      results.push({ ok: false, status: 'error', name: originalName || meta?.name || 'Unknown plugin', originalName, error: e.message });
    }
  }
  return { collisionMode: mode, results, imported: results.filter((r) => r.ok).length, errors: results.filter((r) => !r.ok).length };
}

function remapFlowPluginIds(store, definition) {
  const plugins = store.listPlugins();
  const byName = new Map(plugins.map((p) => [String(p.name || '').trim().toLowerCase(), p]));
  const steps = (definition?.steps || []).map((step) => {
    const copy = { ...step };
    const pluginId = String(copy.pluginId || '');
    const existing = pluginId ? store.getPlugin(pluginId) : null;
    if (!existing) {
      const wantedName = String(copy.pluginName || copy.plugin_name || copy.plugin || '').trim().toLowerCase();
      if (wantedName && byName.has(wantedName)) copy.pluginId = byName.get(wantedName).id;
    }
    delete copy.pluginName;
    delete copy.plugin_name;
    delete copy.plugin;
    return copy;
  });
  return { ...(definition || {}), steps };
}

/**
 * Import one or many flow JSON objects. Matching is by flow name.
 * Steps referencing an unknown local pluginId are remapped by pluginName when possible.
 */
export function importFlows(store, items, collisionMode = 'rename') {
  const mode = normalizeCollisionMode(collisionMode);
  const results = [];
  for (const raw of items) {
    const record = raw && raw.flow && typeof raw.flow === 'object' ? raw.flow : raw;
    const originalName = String(record?.name || '').trim() || 'Unnamed Flow';
    try {
      if (!record || typeof record !== 'object') throw new Error('Flow import item must be an object');
      const remapped = remapFlowPluginIds(store, record);
      const validation = validateFlow(remapped, store.listPlugins());
      if (!validation.valid) {
        const problems = validation.problems || ['Flow is invalid'];
        results.push({ ok: false, status: 'error', name: originalName, originalName, error: problems.join('; ') });
        continue;
      }
      const flows = store.listFlows();
      const existing = flows.find((f) => String(f.name || '').trim().toLowerCase() === originalName.toLowerCase());
      let saved;
      let status;
      if (existing && mode === 'overwrite') {
        saved = store.saveFlow(existing.id, { ...validation.flow, name: originalName });
        status = 'overwritten';
      } else {
        const used = new Set(flows.map((f) => String(f.name || '').trim().toLowerCase()));
        const targetName = existing ? uniqueName(originalName, used) : originalName;
        saved = store.saveFlow(null, { ...validation.flow, name: targetName });
        status = existing ? 'renamed' : 'created';
      }
      results.push({ ok: true, status, name: saved.name, originalName, id: saved.id });
    } catch (e) {
      results.push({ ok: false, status: 'error', name: originalName, originalName, error: e.message });
    }
  }
  return { collisionMode: mode, results, imported: results.filter((r) => r.ok).length, errors: results.filter((r) => !r.ok).length };
}
