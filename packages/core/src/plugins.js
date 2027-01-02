import { createRequire } from 'node:module';
import { TDARR_PLUGINS } from './tdarr-plugins.js';

const require = createRequire(import.meta.url);

export const PLUGIN_CATEGORIES = ['Flow', 'File', 'Utility', 'FFmpeg', 'Audio', 'Video', 'Subtitles', 'HandBrake'];

function normalizeCategory(raw, kind) {
  const value = String(raw || '').trim();
  if (value) {
    const match = PLUGIN_CATEGORIES.find((c) => c.toLowerCase() === value.toLowerCase());
    if (match) return match;
    return value.slice(0, 40);
  }
  return kind === 'start' || kind === 'end' ? 'Flow' : 'Utility';
}

export const BUILTIN_START_CODE = `return {
  name: 'Start',
  description: 'Starts a flow and makes the source media file available to the next plugin.',
  category: 'Flow',
  kind: 'start',
  inputs: [
    { name: 'label', label: 'Label', type: 'text', default: '', required: false, help: 'Optional label shown in job logs.' }
  ],
  outputs: [{ number: 1, label: 'Continue' }],
  async run(ctx, inputs) {
    ctx.workingFile = ctx.filePath;
    ctx.log('Start: ' + ctx.filePath);
    if (inputs.label) ctx.log('Flow label: ' + inputs.label);
    return { output: 1 };
  }
};`;

export const BUILTIN_COPY_CODE = `return {
  name: 'Copy File To Folder',
  description: 'Copies, moves, or hardlinks the working media file into a folder so an Arr app can import it.',
  category: 'File',
  kind: 'step',
  inputs: [
    { name: 'destFolder', label: 'Destination folder', type: 'text', default: '{{library.importPath}}', required: true, help: 'Folder where finished files are placed (the Arr black-hole watch folder). Use {{library.importPath}} to take the value from the library settings.' },
    { name: 'mode', label: 'Mode', type: 'select', default: 'copy', options: [
      { value: 'copy', label: 'Copy' },
      { value: 'move', label: 'Move' },
      { value: 'hardlink', label: 'Hardlink (fallback to copy)' }
    ] },
    { name: 'overwrite', label: 'Overwrite existing file', type: 'checkbox', default: true },
    { name: 'preserveSubfolders', label: 'Preserve relative subfolders', type: 'checkbox', default: false }
  ],
  outputs: [{ number: 1, label: 'File copied' }],
  async run(ctx, inputs) {
    const fs = require('fs');
    const path = require('path');
    const src = ctx.workingFile || ctx.filePath;
    let destValue = String(inputs.destFolder || '');
    if (!destValue || destValue === '@libraryImportPath') destValue = ctx.libraryImportPath || '';
    destValue = destValue.replace(/\{\{library\.importPath\}\}/g, ctx.libraryImportPath || '').trim();
    if (!destValue) throw new Error('Copy plugin needs a destination folder or a library import path');
    const destRoot = path.resolve(destValue);
    fs.mkdirSync(destRoot, { recursive: true });
    let relative = path.basename(src);
    if (inputs.preserveSubfolders && ctx.librarySourcePath) {
      const rel = path.relative(ctx.librarySourcePath, src);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) relative = rel;
    }
      const dest = path.join(destRoot, relative);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(dest) && !inputs.overwrite) throw new Error('Destination already exists: ' + dest);
    const mode = String(inputs.mode || 'copy');
    if (mode === 'move') {
      try { fs.renameSync(src, dest); }
      catch (e) { fs.copyFileSync(src, dest); fs.unlinkSync(src); }
    } else if (mode === 'hardlink') {
      try { fs.linkSync(src, dest); }
      catch (e) { fs.copyFileSync(src, dest); }
    } else {
      fs.copyFileSync(src, dest);
    }
    ctx.workingFile = dest;
    ctx.variables.stagedPath = dest;
    ctx.progress(90);
    ctx.log('Copied to ' + dest + ' (' + fs.statSync(dest).size + ' bytes)');
    return { output: 1 };
  }
};`;

export const BUILTIN_END_CODE = `return {
  name: 'End',
  description: 'Marks the flow complete. The server then records the job and notifies the Arr app if configured.',
  category: 'Flow',
  kind: 'end',
  inputs: [],
  outputs: [{ number: 1, label: 'Done' }],
  async run(ctx) {
    ctx.log('Flow complete: ' + (ctx.workingFile || ctx.filePath));
    return { output: 1 };
  }
};`;

export const BUILTIN_ARR_IDENTITY_CODE = `return {
  name: 'Arr Media Identity',
  description: 'Looks up the media file in Radarr/Sonarr, then exposes original language, title and year as flow variables. Replaces the old custom JS parse block.',
  category: 'Flow',
  kind: 'step',
  inputs: [],
  outputs: [
    { number: 1, label: 'Matched in Arr' },
    { number: 2, label: 'Not matched' }
  ],
  async run(ctx) {
    return await ctx.processarrPlugin('processarr/arrResolveMediaIdentity', {});
  }
};`;

export const BUILTIN_UVI_NOTIFY_CODE = `return {
  name: 'Uvi Notify',
  description: 'Sends a notification to the Uvi avatar API so Uvi can announce or act on this point in the flow. Place it on any connection — e.g. after Arr Media Identity for a titled start announcement, or on a review/error branch. Configure the Uvi URLs and token in Settings → Notifications.',
  category: 'Flow',
  kind: 'step',
  inputs: [
    { name: 'target', label: 'Uvi target', type: 'select', default: 'default', options: [
      { value: 'default', label: 'Default Uvi (announcer)' },
      { value: 'work', label: 'Uvi work instance (monitor)' }
    ] },
    { name: 'event', label: 'Event label', type: 'text', default: 'info', help: 'Short label for the event (e.g. started, completed, review, health-check-failed).' },
    { name: 'message', label: 'Message template', type: 'text', default: '[ProcessArr] {{event}} — {{title}} (job {{jobId}}).', help: '{{variable}} placeholders are replaced from flow variables, plus title, library, file, jobId and event.' },
    { name: 'speak', label: 'Speak aloud (TTS)', type: 'checkbox', default: true }
  ],
  outputs: [
    { number: 1, label: 'Continue to next plugin' }
  ],
  async run(ctx, inputs) {
    return await ctx.processarrPlugin('processarr/uviNotify', inputs);
  }
};`;

export const BUILTIN_KEEP_STREAMS_CODE = `return {
  name: 'Keep Streams By Language (FFmpeg command)',
  description: 'Marks audio or subtitle streams for removal when their language is not allowed. Can also keep the media native language from origLang and remove commentary tracks. Pairs with FFmpeg Command Set Subtitle/Audio Streams and Execute.',
  category: 'FFmpeg',
  kind: 'step',
  inputs: [
    { name: 'codecType', label: 'Stream type', type: 'select', default: 'subtitle', options: [
      { value: 'audio', label: 'Audio' },
      { value: 'subtitle', label: 'Subtitle' }
    ] },
    { name: 'allowedLanguages', label: 'Allowed languages', type: 'text', default: 'eng', help: 'ISO 639-2 language codes, comma separated (e.g. eng,fra).' },
    { name: 'includeNative', label: 'Also keep the media native language', type: 'checkbox', default: false, help: 'Adds the origLang flow variable to the allowed list.' },
    { name: 'removeCommentary', label: 'Remove commentary tracks', type: 'checkbox', default: false, help: 'Drops streams whose title contains commentary/commentary.' },
    { name: 'keepUntagged', label: 'Keep untagged streams', type: 'checkbox', default: true, help: 'When off, streams with no language tag are marked for removal too.' }
  ],
  outputs: [{ number: 1, label: 'Continue' }],
  async run(ctx, inputs) {
    return await ctx.processarrPlugin('processarr/ffmpegKeepStreamsByLanguage', inputs);
  }
};`;

export const BUILTIN_LIDARR_QUALITY_CODE = `return {
  name: 'Lidarr Quality Profile Check',
  description: 'Looks up the file artist in Lidarr, reads the quality profile assigned to that artist, and compares the file audio stream with the profile cutoff target. Output 1 means the audio exceeds the profile target and must be downsampled; output 2 means the profile target matches or is higher quality than the file so it passes through; output 3 means the artist, profile, or audio stream could not be resolved and the flow should fail to the error list.',
  category: 'Audio',
  kind: 'step',
  inputs: [],
  outputs: [
    { number: 1, label: 'Downsample needed' },
    { number: 2, label: 'Profile matches or higher (pass through)' },
    { number: 3, label: 'Artist/profile unresolved' }
  ],
  async run(ctx) {
    return await ctx.processarrPlugin('processarr/lidarrQualityProfileCheck', {});
  }
};`;

export const BUILTIN_CONVERT_AUDIO_PROFILE_CODE = `return {
  name: 'Convert Audio To Lidarr Profile Target',
  description: 'Transcodes the working file audio to the Lidarr profile target format and bitrate prepared by the Lidarr Quality Profile Check plugin (for example FLAC to MP3 320 kbps). Leaves the original file in place and makes the converted temp file the working file.',
  category: 'Audio',
  kind: 'step',
  inputs: [],
  outputs: [{ number: 1, label: 'Audio converted' }],
  async run(ctx) {
    return await ctx.processarrPlugin('processarr/convertAudioProfileTarget', {});
  }
};`;

export const BUILTIN_NOTIFY_LIDARR_CODE = `return {
  name: 'Notify Lidarr (Refresh Artist)',
  description: 'Asks Lidarr to refresh the artist that owns the original file name so the imported file is picked up. Uses the Lidarr app linked to the library.',
  category: 'Utility',
  kind: 'step',
  inputs: [],
  outputs: [
    { number: 1, label: 'Lidarr artist refreshed' },
    { number: 2, label: 'Lidarr did not know this file' }
  ],
  async run(ctx) {
    return await ctx.processarrPlugin('tools/notifyRadarrOrSonarr', {});
  }
};`;

export const BUILTIN_PLUGINS = [
  { id: 'builtin-start', slug: 'start', pluginName: 'start', code: BUILTIN_START_CODE },
  { id: 'builtin-copy', slug: 'copy-to-folder', pluginName: 'copyToFolder', code: BUILTIN_COPY_CODE },
  { id: 'builtin-end', slug: 'end', pluginName: 'end', code: BUILTIN_END_CODE },
  { id: 'builtin-pa-arr-media-identity', slug: 'pa-arr-media-identity', pluginName: 'arrMediaIdentity', code: BUILTIN_ARR_IDENTITY_CODE },
  { id: 'builtin-pa-uvi-notify', slug: 'pa-uvi-notify', pluginName: 'uviNotify', code: BUILTIN_UVI_NOTIFY_CODE },
  { id: 'builtin-pa-keep-streams-by-language', slug: 'pa-keep-streams-by-language', pluginName: 'keepStreamsByLanguage', code: BUILTIN_KEEP_STREAMS_CODE },
  { id: 'builtin-pa-lidarr-quality-profile', slug: 'pa-lidarr-quality-profile', pluginName: 'lidarrQualityProfileCheck', code: BUILTIN_LIDARR_QUALITY_CODE },
  { id: 'builtin-pa-convert-audio-profile', slug: 'pa-convert-audio-profile', pluginName: 'convertAudioProfileTarget', code: BUILTIN_CONVERT_AUDIO_PROFILE_CODE },
  { id: 'builtin-pa-notify-lidarr', slug: 'pa-notify-lidarr', pluginName: 'notifyLidarr', code: BUILTIN_NOTIFY_LIDARR_CODE }
];

const LIBRARY_PLUGIN_DEFS = TDARR_PLUGINS;

const ALL_BUILTIN_PLUGINS = [...BUILTIN_PLUGINS, ...LIBRARY_PLUGIN_DEFS];


export function createPluginStubContext() {
  return {
    filePath: '',
    workingFile: '',
    librarySourcePath: '',
    variables: {},
    logs: [],
    log() {},
    progress() {}
  };
}

function normalizeInput(raw, index) {
  if (!raw || typeof raw !== 'object') throw new Error(`Input definition ${index + 1} must be an object`);
  const name = String(raw.name || raw.key || '').trim();
  if (!name) throw new Error(`Input definition ${index + 1} needs a name`);
  const type = String(raw.type || 'text');
  const input = {
    name,
    label: String(raw.label || name),
    type,
    default: raw.default !== undefined ? raw.default : '',
    required: raw.required === true,
    help: raw.help ? String(raw.help) : ''
  };
  if (raw.options) {
    input.options = Array.isArray(raw.options)
      ? raw.options.map((o) => (typeof o === 'string' ? { value: o, label: o } : { value: String(o.value ?? o.name ?? ''), label: String(o.label ?? o.value ?? o.name ?? '') }))
      : raw.options;
  }
  if (raw.optionsSource) input.optionsSource = String(raw.optionsSource);
  return input;
}

function normalizeOutput(raw, index) {
  if (typeof raw === 'number') return { number: raw, label: `Output ${raw}` };
  if (!raw || typeof raw !== 'object') return { number: index + 1, label: `Output ${index + 1}` };
  return {
    number: Number(raw.number || index + 1),
    label: String(raw.label || raw.tooltip || `Output ${raw.number || index + 1}`)
  };
}

export function normalizePluginMetadata(meta) {
  if (!meta || typeof meta !== 'object') throw new Error('Plugin code must return an object, or set module.exports to an object');
  const run = meta.run || meta.process || meta.execute;
  if (typeof run !== 'function') throw new Error('Plugin object must include a run(ctx, inputs) function');
  const rawInputs = meta.inputs || meta.settings || [];
  if (!Array.isArray(rawInputs)) throw new Error('Plugin inputs/settings must be an array');
  const inputs = rawInputs.map(normalizeInput);
  const seen = new Set();
  for (const input of inputs) {
    if (seen.has(input.name)) throw new Error(`Duplicate input name: ${input.name}`);
    seen.add(input.name);
  }
  const rawOutputs = meta.outputs || [{ number: 1, label: 'Continue' }];
  if (!Array.isArray(rawOutputs)) throw new Error('Plugin outputs must be an array');
  const outputs = rawOutputs.map(normalizeOutput);
  const outNums = new Set();
  for (const output of outputs) {
    if (!Number.isFinite(output.number) || output.number < 1) throw new Error('Output numbers must be positive integers');
    if (outNums.has(output.number)) throw new Error(`Duplicate output number: ${output.number}`);
    outNums.add(output.number);
  }
  const kind = ['start', 'end', 'step'].includes(meta.kind) ? meta.kind : 'step';
  return {
    name: String(meta.name || 'Unnamed Plugin').trim() || 'Unnamed Plugin',
    description: String(meta.description || ''),
    category: normalizeCategory(meta.category, kind),
    kind,
    inputs,
    outputs,
    run,
    meta
  };
}

/**
 * Compile pasted plugin code. The code body must return an object (or assign module.exports)
 * containing name, inputs/settings, outputs and a run(ctx, inputs) function.
 */
export function compilePlugin(code) {
  if (typeof code !== 'string' || !code.trim()) throw new Error('Plugin code is empty');
  const moduleObj = { exports: {} };
  const exportsObj = moduleObj.exports;
  let factory;
  try {
    factory = new Function('require', 'module', 'exports', 'ctx', 'inputs', `'use strict';\n${code}\n`);
  } catch (e) {
    throw new Error(`Plugin syntax error: ${e.message}`);
  }
  let returned;
  try {
    returned = factory(require, moduleObj, exportsObj, createPluginStubContext(), {});
  } catch (e) {
    // Code may call helpers during load; surface a useful validation error.
    if (e && /require is not defined/.test(String(e.message))) {
      throw new Error(`Plugin load error: ${e.message}`);
    }
    throw new Error(`Plugin load error: ${e.message}`);
  }
  const candidate = returned && typeof returned === 'object' && (typeof returned.run === 'function' || typeof returned.process === 'function' || typeof returned.execute === 'function' || returned.name)
    ? returned
    : moduleObj.exports;
  return normalizePluginMetadata(candidate);
}

export function pluginSummary(plugin) {
  return {
    name: plugin.name,
    description: plugin.description || '',
    category: plugin.category || 'Utility',
    kind: plugin.kind || 'step',
    inputs: plugin.inputs || [],
    outputs: plugin.outputs || []
  };
}

export function resolveInputs(inputDefs, provided) {
  const values = {};
  const providedObj = provided && typeof provided === 'object' ? provided : {};
  for (const def of inputDefs || []) {
    let value = Object.prototype.hasOwnProperty.call(providedObj, def.name) ? providedObj[def.name] : def.default;
    if (def.type === 'checkbox') value = value === true || value === 'true' || value === 'on' || value === 1;
    if (def.type === 'number') {
      const n = Number(value);
      value = Number.isFinite(n) ? n : Number(def.default) || 0;
    }
    if (def.required && (value === '' || value === undefined || value === null)) {
      throw new Error(`Plugin "${def.label || def.name}" requires input "${def.name}"`);
    }
    values[def.name] = value;
  }
  for (const [key, value] of Object.entries(providedObj)) {
    if (!Object.prototype.hasOwnProperty.call(values, key)) values[key] = value;
  }
  return values;
}

export function getBuiltinPlugins() {
  return ALL_BUILTIN_PLUGINS.map((b) => {
    const meta = compilePlugin(b.code);
    return {
      id: b.id,
      slug: b.slug,
      pluginName: b.pluginName,
      category: b.category || meta.category,
      builtin: true,
      code: b.code,
      ...pluginSummary(meta)
    };
  });
}