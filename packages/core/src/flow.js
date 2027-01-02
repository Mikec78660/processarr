import fs from 'node:fs';
import { compilePlugin, resolveInputs, pluginSummary } from './plugins.js';
import { runTdarrPlugin } from './tdarr-runtime.js';

function normalizeConnection(edge, index) {
  if (!edge || typeof edge !== 'object') return null;
  const fromObj = edge.from && typeof edge.from === 'object' ? edge.from : null;
  const toObj = edge.to && typeof edge.to === 'object' ? edge.to : null;
  const fromStepId = String(fromObj?.stepId ?? edge.fromStepId ?? edge.from ?? '').trim();
  const toStepId = String(toObj?.stepId ?? edge.toStepId ?? edge.to ?? '').trim();
  const rawOutput = fromObj?.output ?? edge.output ?? edge.fromOutput ?? 1;
  const output = Number(rawOutput);
  if (!fromStepId || !toStepId || !Number.isFinite(output) || output < 1) return null;
  return { id: String(edge.id || `conn-${index + 1}`), from: { stepId: fromStepId, output: Math.round(output) }, to: { stepId: toStepId } };
}

function legacyConnections(steps) {
  const connections = [];
  for (let i = 0; i < steps.length - 1; i += 1) {
    connections.push({ id: `conn-${i + 1}`, from: { stepId: steps[i].id, output: 1 }, to: { stepId: steps[i + 1].id } });
  }
  return connections;
}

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
  let connections;
  if (Array.isArray(definition.connections)) {
    const seenEdges = new Set();
    const seenIds = new Set();
    connections = [];
    definition.connections.forEach((rawEdge, index) => {
      const edge = normalizeConnection(rawEdge, index);
      if (!edge) return;
      const key = `${edge.from.stepId}|${edge.from.output}|${edge.to.stepId}`;
      if (seenEdges.has(key)) return;
      seenEdges.add(key);
      let id = edge.id;
      let suffix = 1;
      while (seenIds.has(id)) { id = `${edge.id}-${suffix}`; suffix += 1; }
      seenIds.add(id);
      connections.push({ ...edge, id });
    });
  } else {
    // Backwards compatibility: flows saved before explicit connections were linear chains.
    connections = legacyConnections(steps);
  }
  return {
    name: String(definition.name || 'Unnamed Flow').trim() || 'Unnamed Flow',
    description: String(definition.description || ''),
    steps,
    layout,
    connections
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
 * Validate a flow graph against a plugin store/lookup. Returns {valid, problems, flow}.
 * Steps form a DAG: one Start, one or more End plugins, and editable connections
 * (output N of a step can feed zero, one or many target steps; a target may have
 * multiple incoming connections and runs as a join when its inputs resolve).
 */
export function validateFlow(definition, plugins) {
  const problems = [];
  let flow;
  try {
    flow = normalizeFlowDefinition(definition);
  } catch (e) {
    return { valid: false, problems: [e.message], flow: null };
  }
  if (flow.steps.length === 0) return { valid: false, problems: ['Flow needs at least one step'], flow };

  const lookup = pluginLookupFn(plugins);
  const stepById = new Map();
  const metaById = new Map();
  for (const [index, step] of flow.steps.entries()) {
    if (stepById.has(step.id)) { problems.push(`Duplicate step id: ${step.id}`); continue; }
    stepById.set(step.id, { ...step, index });
    const record = lookup(step.pluginId);
    if (!record) {
      problems.push(`Step ${index + 1} references unknown plugin "${step.pluginId}"`);
      continue;
    }
    try {
      const meta = toCompiledPlugin(record);
      if (!meta) throw new Error('Plugin has no code');
      metaById.set(step.id, meta);
    } catch (e) {
      problems.push(`Step ${index + 1} plugin "${record.name || step.pluginId}" is invalid: ${e.message}`);
    }
  }

  const starts = flow.steps.filter((s) => metaById.get(s.id)?.kind === 'start');
  const ends = flow.steps.filter((s) => metaById.get(s.id)?.kind === 'end');
  if (starts.length === 0) problems.push('Flow must begin with a Start plugin');
  else if (starts.length > 1) problems.push('Flow can only have one Start plugin');
  if (ends.length === 0) problems.push('Flow must end with an End plugin');

  const outgoing = new Map(flow.steps.map((s) => [s.id, []]));
  const incoming = new Map(flow.steps.map((s) => [s.id, []]));
  for (const edge of flow.connections) {
    const fromStep = stepById.get(edge.from.stepId);
    const toStep = stepById.get(edge.to.stepId);
    if (!fromStep) { problems.push(`Connection "${edge.id}" starts at unknown step "${edge.from.stepId}"`); continue; }
    if (!toStep) { problems.push(`Connection "${edge.id}" targets unknown step "${edge.to.stepId}"`); continue; }
    const fromMeta = metaById.get(fromStep.id);
    const toMeta = metaById.get(toStep.id);
    if (fromMeta) {
      const outputNumbers = new Set((fromMeta.outputs || []).map((o) => Number(o.number)));
      if (!outputNumbers.has(edge.from.output)) {
        problems.push(`Connection "${edge.id}" uses output ${edge.from.output} which plugin "${fromMeta.name}" does not declare`);
      }
    }
    if (fromMeta?.kind === 'end') problems.push(`End plugin step "${fromStep.id}" cannot have outgoing connections`);
    if (toMeta?.kind === 'start') problems.push(`Start plugin step "${toStep.id}" cannot have incoming connections`);
    outgoing.get(fromStep.id).push(edge);
    incoming.get(toStep.id).push(edge);
  }

  for (const step of flow.steps) {
    const meta = metaById.get(step.id);
    if (!meta) continue;
    const idx = stepById.get(step.id)?.index ?? 0;
    const ins = incoming.get(step.id).length;
    const outs = outgoing.get(step.id).length;
    if (meta.kind === 'start' && ins > 0) problems.push(`Start plugin step "${step.id}" cannot have incoming connections`);
    if (meta.kind === 'end' && outs > 0) problems.push(`End plugin step "${step.id}" cannot have outgoing connections`);
    if (meta.kind !== 'end' && outs === 0) problems.push(`Step "${meta.name}" (step ${idx + 1}) needs at least one outgoing connection`);
    if (meta.kind !== 'start' && ins === 0) problems.push(`Step "${meta.name}" (step ${idx + 1}) has no incoming connection (unreachable from Start)`);
  }

  // Reachability from the Start plugin (if one exists).
  if (starts.length === 1) {
    const reachable = new Set([starts[0].id]);
    const queue = [starts[0].id];
    while (queue.length) {
      const id = queue.shift();
      for (const edge of outgoing.get(id) || []) {
        if (!reachable.has(edge.to.stepId) && stepById.has(edge.to.stepId)) {
          reachable.add(edge.to.stepId);
          queue.push(edge.to.stepId);
        }
      }
    }
    for (const step of flow.steps) {
      if (stepById.has(step.id) && !reachable.has(step.id) && !metaById.get(step.id)?.kind?.startsWith('start')) {
        // Missing-plugin steps are already reported; don't double-report them as unreachable.
        if (metaById.has(step.id)) problems.push(`Step "${metaById.get(step.id).name}" (step ${(stepById.get(step.id)?.index ?? 0) + 1}) is unreachable from Start`);
      }
    }
  }

  // Detect directed cycles across known steps.
  const color = new Map();
  const visit = (id, stack) => {
    color.set(id, 1);
    for (const edge of outgoing.get(id) || []) {
      if (!stepById.has(edge.to.stepId)) continue;
      const c = color.get(edge.to.stepId) || 0;
      if (c === 1) {
        problems.push(`Flow contains a cycle through step "${edge.to.stepId}"`);
        return;
      }
      if (c === 0) visit(edge.to.stepId, stack.concat(edge.to.stepId));
    }
    color.set(id, 2);
  };
  for (const step of flow.steps) {
    if ((color.get(step.id) || 0) === 0) visit(step.id, [step.id]);
  }

  const uniqueProblems = [...new Set(problems)];
  return { valid: uniqueProblems.length === 0, problems: uniqueProblems, flow };
}

/**
 * Run a flow graph. A plugin returns its selected output number (default 1).
 * Output N fires every connection attached to that output; other outgoing
 * connections for that step are marked inactive. A step with several incoming
 * connections runs once after all of its branches resolve, provided at least
 * one connection fired. An unconnected output (for example output 2 with no
 * outgoing edge) cleanly skips the job.
 */
export async function runFlow({ flow: definition, plugins, filePath, librarySourcePath = '', libraryImportPath = '', library = null, app = null, variables = {}, ffmpegPath = '', ffprobePath = '', jobId = '', notify = null, onProgress = () => {}, onLog = () => {} }) {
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
    app,
    ffmpegPath: ffmpegPath || process.env.PROCESSARR_FFMPEG || 'ffmpeg',
    ffprobePath: ffprobePath || process.env.PROCESSARR_FFPROBE || (ffmpegPath ? String(ffmpegPath).replace(/ffmpeg$/, 'ffprobe') : (process.env.PROCESSARR_FFMPEG ? String(process.env.PROCESSARR_FFMPEG).replace(/ffmpeg$/, 'ffprobe') : 'ffprobe')),
    variables: { ...(variables || {}) },
    jobId,
    notify,
    logs,
    tdarrPlugin: (key, inputs) => runTdarrPlugin(key, ctx, inputs),
    processarrPlugin: (key, inputs) => runTdarrPlugin(key, ctx, inputs),
    log: emitLog,
    progress: (pct) => onProgress(Math.max(0, Math.min(100, Number(pct) || 0)))
  };
  let originalSize = 0;
  try { originalSize = fs.statSync(filePath).size; } catch (e) { throw new Error(`Source file not accessible: ${filePath}`); }

  const stepById = new Map(flow.steps.map((s, index) => [s.id, { ...s, index }]));
  const metaById = new Map();
  for (const step of flow.steps) metaById.set(step.id, toCompiledPlugin(lookup(step.pluginId)));
  const outgoing = new Map(flow.steps.map((s) => [s.id, []]));
  const incoming = new Map(flow.steps.map((s) => [s.id, []]));
  for (const edge of flow.connections) {
    outgoing.get(edge.from.stepId)?.push(edge);
    incoming.get(edge.to.stepId)?.push(edge);
  }
  const state = new Map(flow.steps.map((s, index) => [s.id, {
    index,
    pending: incoming.get(s.id).length,
    fired: 0,
    ready: false,
    executed: false,
    skipped: false
  }]));
  const startStep = flow.steps.find((s) => metaById.get(s.id)?.kind === 'start');
  if (!startStep) throw new Error('Invalid flow: no Start plugin');
  state.get(startStep.id).ready = true;

  const executed = [];
  let endReached = false;
  let skipMessage = '';
  let ranCount = 0;

  const markSkipped = (stepId) => {
    const st = state.get(stepId);
    if (!st || st.executed || st.skipped) return;
    st.skipped = true;
    st.ready = false;
    for (const edge of outgoing.get(stepId) || []) {
      resolveIncoming(edge.to.stepId, false, edge);
    }
  };

  const resolveIncoming = (targetId, fired, edge) => {
    if (!state.has(targetId)) return;
    const target = state.get(targetId);
    if (fired) target.fired += 1;
    target.pending -= 1;
    if (target.pending > 0) return;
    if (target.fired > 0) target.ready = true;
    else markSkipped(targetId);
  };

  while (true) {
    // Deterministic execution order: lowest step index among ready steps.
    let step = null;
    for (const candidate of flow.steps) {
      const st = state.get(candidate.id);
      if (st.ready && !st.executed && !st.skipped) { step = candidate; break; }
    }
    if (!step) break;
    const st = state.get(step.id);
    st.ready = false;
    const meta = metaById.get(step.id);
    const inEdges = incoming.get(step.id) || [];
    if (inEdges.length > 0 && st.fired === 0) { markSkipped(step.id); continue; }

    const inputs = resolveInputs(meta.inputs, step.inputs);
    const label = `Step ${st.index + 1}/${flow.steps.length}: ${meta.name}`;
    emitLog(label);
    onProgress(Math.round((ranCount / flow.steps.length) * 100));
    let result;
    try {
      result = await meta.run(ctx, inputs);
    } catch (e) {
      const error = new Error(`Step ${st.index + 1} (${meta.name}) failed: ${e.message}`);
      error.logs = logs;
      throw error;
    }
    ranCount += 1;
    st.executed = true;
    const output = result && result.output !== undefined ? Number(result.output) : 1;
    if (!Number.isFinite(output) || output < 1) throw new Error(`Step ${st.index + 1} (${meta.name}) returned an invalid output number`);
    executed.push({ stepId: step.id, plugin: meta.name, output });
    if (result && result.variables && typeof result.variables === 'object') Object.assign(ctx.variables, result.variables);
    emitLog(`${label} -> output ${output}`);

    const outs = outgoing.get(step.id) || [];
    if (meta.kind === 'end') endReached = true;
    if (outs.length === 0) {
      if (meta.kind !== 'end') {
        if (output !== 1 || !result?.message) skipMessage = result?.message || `Flow stopped at step ${st.index + 1} (${meta.name}) with no outgoing connection`;
        else skipMessage = `Flow stopped at step ${st.index + 1} (${meta.name}) with no outgoing connection`;
      }
      continue;
    }
    const selected = outs.filter((edge) => edge.from.output === output);
    if (selected.length === 0) {
      skipMessage = (result && result.message) || `Step ${st.index + 1} (${meta.name}) completed with output ${output} but no connection uses that output`;
      for (const edge of outs) resolveIncoming(edge.to.stepId, false, edge);
      continue;
    }
    for (const edge of outs) resolveIncoming(edge.to.stepId, edge.from.output === output, edge);
  }

  const finalPath = ctx.workingFile;
  if (endReached) {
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
  const finalSize = fs.existsSync(finalPath) ? fs.statSync(finalPath).size : 0;
  return {
    status: 'skipped',
    message: skipMessage || 'Flow skipped (no active path reached End)',
    finalPath,
    originalSize,
    finalSize,
    bytesSaved: 0,
    logs,
    variables: ctx.variables,
    executed
  };
}

export { pluginSummary };