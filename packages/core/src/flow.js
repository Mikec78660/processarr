import fs from 'node:fs';
import { compilePlugin, resolveInputs, pluginSummary } from './plugins.js';

export function normalizeFlowDefinition(definition) {
  if (!definition || typeof definition !== 'object') throw new Error('Flow definition must be an object');
  if (!Array.isArray(definition.steps)) throw new Error('Flow definition must include a steps array');
  const steps = definition.steps.map((step, index) => {
    if (!step || typeof step !== 'object') throw new Error(`Step ${index + 1} must be an object`);
    return {
      id: String(step.id || `step-${index + 1}`),
      pluginId: String(step.pluginId || ''),
      inputs: step.inputs && typeof step.inputs === 'object' ? step.inputs : {},
      note: step.note ? String(step.note) : ''
    };
  });
  const rawLayout = definition.layout && typeof definition.layout === 'object' ? definition.layout : {};
  const layout = {};
  for (const [stepId, pos] of Object.entries(rawLayout)) {
    if (!pos || typeof pos !== 'object') continue;
    const x = Number(pos.x);
    const y = Number(pos.y);
    if (Number.isFinite(x) && Number.isFinite(y)) layout[String(stepId)] = { x: Math.round(x), y: Math.round(y) };
  }
  return {
    name: String(definition.name || 'Unnamed Flow').trim() || 'Unnamed Flow',
    description: String(definition.description || ''),
    steps,
    layout
  };
}

function pluginLookupFn(plugins) {
  if (typeof plugins === 'function') return plugins;
  if (Array.isArray(plugins)) {
    const map = new Map(plugins.map((p) => [p.id, p]));
    return (id) => map.get(id);
  }
  if (plugins instanceof Map) return (id) => plugins.get(id);
  if (plugins && typeof plugins === 'object') return (id) => plugins[id];
  return () => undefined;
}

function toCompiledPlugin(record) {
  if (!record) return null;
  if (typeof record.run === 'function') return record;
  if (record.code) {
    const compiled = compilePlugin(record.code);
    return { ...record, ...compiled };
  }
  return null;
}

/**
 * Validate a flow against a plugin store/lookup. Returns {valid, problems, flow}.
 */
export function validateFlow(definition, plugins) {
  const problems = [];
  let flow;
  try {
    flow = normalizeFlowDefinition(definition);
  } catch (e) {
    return { valid: false, problems: [e.message], flow: null };
  }
  if (flow.steps.length === 0) problems.push('Flow needs at least one step');
  const lookup = pluginLookupFn(plugins);
  const stepIds = new Set();
  for (const [index, step] of flow.steps.entries()) {
    if (stepIds.has(step.id)) problems.push(`Duplicate step id: ${step.id}`);
    stepIds.add(step.id);
    const record = lookup(step.pluginId);
    if (!record) {
      problems.push(`Step ${index + 1} references unknown plugin "${step.pluginId}"`);
      continue;
    }
    let meta;
    try {
      meta = toCompiledPlugin(record);
      if (!meta) throw new Error('Plugin has no code');
    } catch (e) {
      problems.push(`Step ${index + 1} plugin "${record.name || step.pluginId}" is invalid: ${e.message}`);
      continue;
    }
    if (index === 0 && meta.kind !== 'start') problems.push('Flow must begin with a Start plugin');
    if (index === flow.steps.length - 1 && meta.kind !== 'end') problems.push('Flow must end with an End plugin');
    if (index !== 0 && meta.kind === 'start') problems.push(`Only the first flow step can be a Start plugin (step ${index + 1})`);
    if (index !== flow.steps.length - 1 && meta.kind === 'end') problems.push(`End plugin must be last (step ${index + 1})`);
  }
  if (flow.steps.length > 0) {
    const first = lookup(flow.steps[0].pluginId);
    const last = lookup(flow.steps[flow.steps.length - 1].pluginId);
    try {
      if (first && toCompiledPlugin(first).kind !== 'start') problems.push('Flow must begin with a Start plugin');
      if (last && toCompiledPlugin(last).kind !== 'end') problems.push('Flow must end with an End plugin');
    } catch (e) {
      // Already reported above.
    }
  }
  return { valid: problems.length === 0, problems, flow };
}

/**
 * Run a linear flow. A plugin may return output 1 (continue) or output 2 (clean skip).
 * Other outputs are rejected in the basic linear flow runner.
 */
export async function runFlow({ flow: definition, plugins, filePath, librarySourcePath = '', libraryImportPath = '', library = null, variables = {}, onProgress = () => {}, onLog = () => {} }) {
  const validation = validateFlow(definition, plugins);
  if (!validation.valid) throw new Error(`Invalid flow: ${validation.problems.join('; ')}`);
  const flow = validation.flow;
  const lookup = pluginLookupFn(plugins);
  const logs = [];
  const emitLog = (message) => {
    const line = String(message);
    logs.push(line);
    onLog(line);
  };
  const ctx = {
    filePath,
    workingFile: filePath,
    librarySourcePath,
    libraryImportPath,
    library,
    variables: { ...(variables || {}) },
    logs,
    log: emitLog,
    progress: (pct) => onProgress(Math.max(0, Math.min(100, Number(pct) || 0)))
  };
  let originalSize = 0;
  try { originalSize = fs.statSync(filePath).size; } catch (e) { throw new Error(`Source file not accessible: ${filePath}`); }
  const executed = [];
  for (const [index, step] of flow.steps.entries()) {
    const meta = toCompiledPlugin(lookup(step.pluginId));
    const inputs = resolveInputs(meta.inputs, step.inputs);
    emitLog(`Step ${index + 1}/${flow.steps.length}: ${meta.name}`);
    onProgress(Math.round((index / flow.steps.length) * 100));
    let result;
    try {
      result = await meta.run(ctx, inputs);
    } catch (e) {
      const error = new Error(`Step ${index + 1} (${meta.name}) failed: ${e.message}`);
      error.logs = logs;
      throw error;
    }
    const output = result && result.output !== undefined ? Number(result.output) : 1;
    executed.push({ stepId: step.id, plugin: meta.name, output });
    if (result && result.variables && typeof result.variables === 'object') Object.assign(ctx.variables, result.variables);
    emitLog(`Step ${index + 1}/${flow.steps.length}: ${meta.name} -> output ${output}`);
    if (output === 2) {
      return {
        status: 'skipped',
        message: (result && result.message) || 'Flow skipped by plugin output 2',
        finalPath: ctx.workingFile,
        originalSize,
        finalSize: fs.existsSync(ctx.workingFile) ? fs.statSync(ctx.workingFile).size : 0,
        bytesSaved: 0,
        logs,
        variables: ctx.variables,
        executed
      };
    }
    if (output !== 1) throw new Error(`Step ${index + 1} (${meta.name}) returned unsupported output ${output}; basic linear flows support outputs 1 and 2`);
  }
  const finalPath = ctx.workingFile;
  if (!fs.existsSync(finalPath)) throw new Error(`Flow finished but final file does not exist: ${finalPath}`);
  const finalSize = fs.statSync(finalPath).size;
  onProgress(100);
  return {
    status: 'success',
    finalPath,
    originalSize,
    finalSize,
    bytesSaved: Math.max(0, originalSize - finalSize),
    logs,
    variables: ctx.variables,
    executed
  };
}

export { pluginSummary };
