import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export const PLUGIN_CATEGORIES = ['Flow', 'File', 'Utility', 'FFmpeg', 'Audio', 'Video', 'Subtitles', 'Metadata'];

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

export const BUILTIN_PLUGINS = [
  { id: 'builtin-start', slug: 'start', pluginName: 'start', code: BUILTIN_START_CODE },
  { id: 'builtin-copy', slug: 'copy-to-folder', pluginName: 'copyToFolder', code: BUILTIN_COPY_CODE },
  { id: 'builtin-end', slug: 'end', pluginName: 'end', code: BUILTIN_END_CODE }
];

const LIBRARY_PLUGIN_DEFS = [
  {
    id: 'builtin-log', slug: 'log-message', pluginName: 'logMessage',
    code: `return {
  name: 'Log Message',
  description: 'Writes a message to the job log, optionally including the current working file path.',
  category: 'Utility',
  kind: 'step',
  inputs: [
    { name: 'message', label: 'Message', type: 'text', default: 'Processing file', required: false },
    { name: 'includePath', label: 'Include working file path', type: 'checkbox', default: true }
  ],
  outputs: [{ number: 1, label: 'Continue' }],
  async run(ctx, inputs) {
    ctx.log(String(inputs.message || '') + (inputs.includePath ? ': ' + (ctx.workingFile || ctx.filePath) : ''));
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-wait', slug: 'wait', pluginName: 'wait',
    code: `return {
  name: 'Wait',
  description: 'Pauses the flow for a configurable number of milliseconds.',
  category: 'Utility',
  kind: 'step',
  inputs: [{ name: 'ms', label: 'Wait (ms)', type: 'number', default: 1000, required: false }],
  outputs: [{ number: 1, label: 'Continue' }],
  async run(ctx, inputs) {
    const ms = Math.max(0, Math.min(600000, Number(inputs.ms) || 0));
    ctx.log('Waiting ' + ms + ' ms');
    await new Promise((resolve) => setTimeout(resolve, ms));
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-fail', slug: 'fail-flow', pluginName: 'failFlow',
    code: `return {
  name: 'Fail Flow',
  description: 'Stops the flow with an error message; useful for testing failure branches.',
  category: 'Utility',
  kind: 'step',
  inputs: [{ name: 'message', label: 'Failure message', type: 'text', default: 'Flow failed', required: false }],
  outputs: [{ number: 1, label: 'Continue' }],
  async run(ctx, inputs) {
    ctx.log('Failing flow: ' + (inputs.message || 'Flow failed'));
    throw new Error(String(inputs.message || 'Flow failed'));
  }
};`
  },
  {
    id: 'builtin-set-variable', slug: 'set-variable', pluginName: 'setVariable',
    code: `return {
  name: 'Set Variable',
  description: 'Stores a value in the job variables so later plugins can read it.',
  category: 'Utility',
  kind: 'step',
  inputs: [
    { name: 'name', label: 'Variable name', type: 'text', default: 'value', required: true },
    { name: 'value', label: 'Value', type: 'text', default: '', required: false },
    { name: 'asNumber', label: 'Store as number', type: 'checkbox', default: false }
  ],
  outputs: [{ number: 1, label: 'Continue' }],
  async run(ctx, inputs) {
    const key = String(inputs.name || 'value');
    ctx.variables[key] = inputs.asNumber ? (Number(inputs.value) || 0) : String(inputs.value || '');
    ctx.log('Set variable ' + key + ' = ' + ctx.variables[key]);
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-check-filename', slug: 'check-filename', pluginName: 'checkFilename',
    code: `return {
  name: 'Check Filename Contains',
  description: 'Routes on whether the working filename contains a text string (case-insensitive).',
  category: 'Utility',
  kind: 'step',
  inputs: [{ name: 'text', label: 'Contains text', type: 'text', default: 'sample', required: true }],
  outputs: [{ number: 1, label: 'Matched' }, { number: 2, label: 'Not matched' }],
  async run(ctx, inputs) {
    const path = require('path');
    const name = path.basename(String(ctx.workingFile || ctx.filePath || '')).toLowerCase();
    const needle = String(inputs.text || '').toLowerCase();
    const match = needle.length > 0 && name.includes(needle);
    ctx.log('Filename ' + name + (match ? ' contains ' : ' does not contain ') + needle);
    return { output: match ? 1 : 2, message: match ? 'Filename matched' : 'Filename did not match' };
  }
};`
  },
  {
    id: 'builtin-check-extension', slug: 'check-extension', pluginName: 'checkExtension',
    code: `return {
  name: 'Check File Extension',
  description: 'Routes on whether the working file extension is in a configured list.',
  category: 'Utility',
  kind: 'step',
  inputs: [{ name: 'extensions', label: 'Allowed extensions', type: 'text', default: 'mkv,mp4', required: true, help: 'Comma-separated, with or without dots.' }],
  outputs: [{ number: 1, label: 'Matches extension' }, { number: 2, label: 'Different extension' }],
  async run(ctx, inputs) {
    const path = require('path');
    const ext = path.extname(String(ctx.workingFile || ctx.filePath || '')).toLowerCase().replace(/^\\./, '');
    const allowed = String(inputs.extensions || '').split(',').map((e) => e.trim().toLowerCase().replace(/^\\./, '')).filter(Boolean);
    const match = allowed.includes(ext);
    ctx.log('Extension .' + ext + (match ? ' is allowed' : ' is not in ' + allowed.join(',')));
    return { output: match ? 1 : 2, message: match ? 'Extension matched' : 'Extension did not match' };
  }
};`
  },
  {
    id: 'builtin-check-exists', slug: 'check-file-exists', pluginName: 'checkFileExists',
    code: `return {
  name: 'Check Working File Exists',
  description: 'Routes on whether the current working file exists on disk.',
  category: 'File',
  kind: 'step',
  inputs: [],
  outputs: [{ number: 1, label: 'Exists' }, { number: 2, label: 'Missing' }],
  async run(ctx) {
    const fs = require('fs');
    const file = String(ctx.workingFile || ctx.filePath || '');
    const exists = !!file && fs.existsSync(file);
    ctx.log('Working file ' + file + (exists ? ' exists' : ' is missing'));
    return { output: exists ? 1 : 2, message: exists ? 'Working file exists' : 'Working file missing' };
  }
};`
  },
  {
    id: 'builtin-reset-original', slug: 'reset-original-file', pluginName: 'resetOriginalFile',
    code: `return {
  name: 'Reset To Original File',
  description: 'Resets the working file back to the original source file path.',
  category: 'File',
  kind: 'step',
  inputs: [],
  outputs: [{ number: 1, label: 'Continue' }],
  async run(ctx) {
    ctx.workingFile = ctx.filePath;
    ctx.log('Working file reset to original: ' + ctx.filePath);
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-rename', slug: 'rename-working-file', pluginName: 'renameWorkingFile',
    code: `return {
  name: 'Rename Working File',
  description: 'Renames the working file using a prefix and/or suffix while keeping its extension.',
  category: 'File',
  kind: 'step',
  inputs: [
    { name: 'prefix', label: 'Prefix', type: 'text', default: '', required: false },
    { name: 'suffix', label: 'Suffix', type: 'text', default: '', required: false },
    { name: 'overwrite', label: 'Overwrite existing', type: 'checkbox', default: true }
  ],
  outputs: [{ number: 1, label: 'Continue' }],
  async run(ctx, inputs) {
    const fs = require('fs');
    const path = require('path');
    const src = String(ctx.workingFile || ctx.filePath);
    const ext = path.extname(src);
    const stem = path.basename(src, ext);
    const target = path.join(path.dirname(src), String(inputs.prefix || '') + stem + String(inputs.suffix || '') + ext);
    if (target === src) { ctx.log('Rename skipped: name unchanged'); return { output: 1 }; }
    if (fs.existsSync(target) && !inputs.overwrite) throw new Error('Rename target exists: ' + target);
    fs.renameSync(src, target);
    ctx.workingFile = target;
    ctx.log('Renamed file to ' + target);
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-move', slug: 'move-file-to-folder', pluginName: 'moveFileToFolder',
    code: `return {
  name: 'Move File To Folder',
  description: 'Moves the working file into a folder (for example the Arr import folder).',
  category: 'File',
  kind: 'step',
  inputs: [
    { name: 'destFolder', label: 'Destination folder', type: 'text', default: '{{library.importPath}}', required: true },
    { name: 'overwrite', label: 'Overwrite existing file', type: 'checkbox', default: true },
    { name: 'preserveSubfolders', label: 'Preserve relative subfolders', type: 'checkbox', default: false }
  ],
  outputs: [{ number: 1, label: 'File moved' }],
  async run(ctx, inputs) {
    const fs = require('fs');
    const path = require('path');
    const src = String(ctx.workingFile || ctx.filePath);
    let destValue = String(inputs.destFolder || '').replace(/\\{\\{library\\.importPath\\}\\}/g, ctx.libraryImportPath || '').trim();
    if (!destValue) throw new Error('Move File To Folder needs a destination folder');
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
    try { fs.renameSync(src, dest); } catch (e) { fs.copyFileSync(src, dest); fs.unlinkSync(src); }
    ctx.workingFile = dest;
    ctx.variables.stagedPath = dest;
    ctx.log('Moved file to ' + dest);
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-ffmpeg-remux', slug: 'ffmpeg-remux', pluginName: 'ffmpegRemux',
    code: `return {
  name: 'FFmpeg Remux (Stream Copy)',
  description: 'Remuxes the working file into a new container with stream copy; no video or audio re-encode.',
  category: 'FFmpeg',
  kind: 'step',
  inputs: [
    { name: 'container', label: 'Container', type: 'select', default: 'mkv', options: [{ value: 'mkv', label: 'Matroska (mkv)' }, { value: 'mp4', label: 'MP4 (mp4)' }, { value: 'mov', label: 'MOV (mov)' }] },
    { name: 'extraArgs', label: 'Extra FFmpeg arguments', type: 'text', default: '', required: false, help: 'Placed before the output path, e.g. -map_metadata -1.' }
  ],
  outputs: [{ number: 1, label: 'Remuxed' }],
  async run(ctx, inputs) {
    const { spawnSync } = require('child_process');
    const path = require('path');
    const src = String(ctx.workingFile || ctx.filePath);
    const ffmpeg = ctx.ffmpegPath || 'ffmpeg';
    const container = String(inputs.container || 'mkv');
    const out = path.join(path.dirname(src), path.basename(src, path.extname(src)) + '.remux.' + container);
    const extra = String(inputs.extraArgs || '').trim().split(/\\s+/).filter(Boolean);
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', '0', '-c', 'copy', ...extra, out];
    ctx.log('FFmpeg remux: ' + ffmpeg + ' ' + args.join(' '));
    const r = spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('FFmpeg remux failed: ' + String((r.stderr || r.stdout || '').trim() || ('exit ' + r.status)));
    ctx.workingFile = out;
    ctx.log('Remuxed to ' + out);
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-ffmpeg-transcode', slug: 'ffmpeg-transcode', pluginName: 'ffmpegTranscode',
    code: `return {
  name: 'FFmpeg Transcode',
  description: 'Transcodes video to H.264, HEVC or AV1 with CRF quality and optional audio re-encode.',
  category: 'FFmpeg',
  kind: 'step',
  inputs: [
    { name: 'videoCodec', label: 'Video codec', type: 'select', default: 'h264', options: [{ value: 'copy', label: 'Copy (no re-encode)' }, { value: 'h264', label: 'H.264 (libx264)' }, { value: 'hevc', label: 'HEVC (libx265)' }, { value: 'av1', label: 'AV1 (libsvtav1)' }] },
    { name: 'crf', label: 'CRF quality', type: 'number', default: 25, required: false, help: 'Lower is better quality; 18-28 typical.' },
    { name: 'preset', label: 'Preset', type: 'select', default: 'medium', options: [{ value: 'ultrafast', label: 'ultrafast' }, { value: 'veryfast', label: 'veryfast' }, { value: 'fast', label: 'fast' }, { value: 'medium', label: 'medium' }, { value: 'slow', label: 'slow' }, { value: 'slower', label: 'slower' }, { value: 'veryslow', label: 'veryslow' }] },
    { name: 'audioCodec', label: 'Audio codec', type: 'select', default: 'copy', options: [{ value: 'copy', label: 'Copy' }, { value: 'aac', label: 'AAC' }] },
    { name: 'container', label: 'Output container', type: 'select', default: 'mkv', options: [{ value: 'mkv', label: 'mkv' }, { value: 'mp4', label: 'mp4' }] },
    { name: 'extraArgs', label: 'Extra FFmpeg arguments', type: 'text', default: '', required: false }
  ],
  outputs: [{ number: 1, label: 'Transcoded' }],
  async run(ctx, inputs) {
    const { spawnSync } = require('child_process');
    const path = require('path');
    const src = String(ctx.workingFile || ctx.filePath);
    const ffmpeg = ctx.ffmpegPath || 'ffmpeg';
    const codec = String(inputs.videoCodec || 'h264');
    const container = String(inputs.container || 'mkv');
    const crf = String(Number(inputs.crf) || 25);
    const preset = String(inputs.preset || 'medium');
    const out = path.join(path.dirname(src), path.basename(src, path.extname(src)) + '.transcode.' + container);
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', '0:v?', '-map', '0:a?', '-map', '0:s?'];
    if (codec === 'h264') args.push('-c:v', 'libx264', '-crf', crf, '-preset', preset);
    else if (codec === 'hevc') args.push('-c:v', 'libx265', '-crf', crf, '-preset', preset, '-tag:v', 'hvc1');
    else if (codec === 'av1') args.push('-c:v', 'libsvtav1', '-crf', crf, '-preset', preset);
    else args.push('-c:v', 'copy');
    if (String(inputs.audioCodec || 'copy') === 'aac') args.push('-c:a', 'aac', '-b:a', '192k');
    else args.push('-c:a', 'copy');
    args.push('-c:s', 'copy');
    const extra = String(inputs.extraArgs || '').trim().split(/\\s+/).filter(Boolean);
    args.push(...extra, out);
    ctx.log('FFmpeg transcode: ' + ffmpeg + ' ' + args.join(' '));
    const r = spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('FFmpeg transcode failed: ' + String((r.stderr || r.stdout || '').trim() || ('exit ' + r.status)));
    ctx.workingFile = out;
    ctx.log('Transcoded to ' + out);
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-ffmpeg-exec', slug: 'ffmpeg-custom-command', pluginName: 'ffmpegCustomCommand',
    code: `return {
  name: 'Execute Custom FFmpeg Command',
  description: 'Runs an arbitrary FFmpeg argument template using {input} and {output} placeholders.',
  category: 'FFmpeg',
  kind: 'step',
  inputs: [
    { name: 'arguments', label: 'FFmpeg arguments', type: 'textarea', default: '-i {input} -map 0 -c copy {output}', required: true, help: 'Use {input} for the working file and {output} for the generated output path.' },
    { name: 'extension', label: 'Output extension', type: 'text', default: 'mkv', required: false }
  ],
  outputs: [{ number: 1, label: 'Command finished' }],
  async run(ctx, inputs) {
    const { spawnSync } = require('child_process');
    const path = require('path');
    const src = String(ctx.workingFile || ctx.filePath);
    const ffmpeg = ctx.ffmpegPath || 'ffmpeg';
    const ext = String(inputs.extension || 'mkv').replace(/^\\./, '') || 'mkv';
    const out = path.join(path.dirname(src), path.basename(src, path.extname(src)) + '.custom.' + ext);
    const template = String(inputs.arguments || '').trim();
    if (!template) throw new Error('Custom FFmpeg arguments are empty');
    const tokens = (template.match(/(?:[^\\s"']+|"[^"]*"|'[^']*')+/g) || []).map((t) => t.replace(/^["']|["']$/g, ''));
    const args = tokens.map((t) => t.replace(/\\{input\\}/g, src).replace(/\\{output\\}/g, out));
    if (!tokens.some((t) => t.includes('{input}')) && !args.includes('-i')) args.unshift('-i', src);
    if (!tokens.some((t) => t.includes('{output}'))) args.push(out);
    const full = ['-y', '-hide_banner', '-loglevel', 'error', ...args];
    ctx.log('Custom FFmpeg: ' + ffmpeg + ' ' + full.join(' '));
    const r = spawnSync(ffmpeg, full, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('Custom FFmpeg failed: ' + String((r.stderr || r.stdout || '').trim() || ('exit ' + r.status)));
    ctx.workingFile = out;
    ctx.log('Custom FFmpeg output: ' + out);
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-remove-audio', slug: 'remove-audio-streams', pluginName: 'removeAudioStreams',
    code: `return {
  name: 'Remove Audio Streams',
  description: 'Removes every audio stream from the working file while copying video and subtitles.',
  category: 'Audio',
  kind: 'step',
  inputs: [{ name: 'container', label: 'Output container', type: 'select', default: 'mkv', options: [{ value: 'mkv', label: 'mkv' }, { value: 'mp4', label: 'mp4' }] }],
  outputs: [{ number: 1, label: 'Audio removed' }],
  async run(ctx, inputs) {
    const { spawnSync } = require('child_process');
    const path = require('path');
    const src = String(ctx.workingFile || ctx.filePath);
    const ffmpeg = ctx.ffmpegPath || 'ffmpeg';
    const container = String(inputs.container || 'mkv');
    const out = path.join(path.dirname(src), path.basename(src, path.extname(src)) + '.noaudio.' + container);
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', '0:v?', '-map', '0:s?', '-c', 'copy', '-an', out];
    const r = spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('Remove audio failed: ' + String((r.stderr || r.stdout || '').trim() || ('exit ' + r.status)));
    ctx.workingFile = out;
    ctx.log('Removed audio streams: ' + out);
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-transcode-audio', slug: 'transcode-audio', pluginName: 'transcodeAudio',
    code: `return {
  name: 'Transcode Audio',
  description: 'Re-encodes audio streams to AAC, MP3 or Opus at a chosen bitrate while copying video.',
  category: 'Audio',
  kind: 'step',
  inputs: [
    { name: 'audioCodec', label: 'Audio codec', type: 'select', default: 'aac', options: [{ value: 'aac', label: 'AAC' }, { value: 'libmp3lame', label: 'MP3' }, { value: 'libopus', label: 'Opus' }] },
    { name: 'bitrateKbps', label: 'Bitrate (kbps)', type: 'number', default: 192, required: false },
    { name: 'container', label: 'Output container', type: 'select', default: 'mkv', options: [{ value: 'mkv', label: 'mkv' }, { value: 'mp4', label: 'mp4' }] }
  ],
  outputs: [{ number: 1, label: 'Audio transcoded' }],
  async run(ctx, inputs) {
    const { spawnSync } = require('child_process');
    const path = require('path');
    const src = String(ctx.workingFile || ctx.filePath);
    const ffmpeg = ctx.ffmpegPath || 'ffmpeg';
    const container = String(inputs.container || 'mkv');
    const bitrate = Math.max(32, Number(inputs.bitrateKbps) || 192);
    const out = path.join(path.dirname(src), path.basename(src, path.extname(src)) + '.audio.' + container);
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', '0:v?', '-map', '0:a?', '-map', '0:s?', '-c:v', 'copy', '-c:s', 'copy', '-c:a', String(inputs.audioCodec || 'aac'), '-b:a', String(bitrate) + 'k', out];
    const r = spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('Transcode audio failed: ' + String((r.stderr || r.stdout || '').trim() || ('exit ' + r.status)));
    ctx.workingFile = out;
    ctx.log('Audio transcoded to ' + out + ' (' + bitrate + ' kbps)');
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-extract-audio', slug: 'extract-audio', pluginName: 'extractAudio',
    code: `return {
  name: 'Extract Audio',
  description: 'Extracts the audio track into a standalone M4A, MP3 or FLAC file.',
  category: 'Audio',
  kind: 'step',
  inputs: [
    { name: 'format', label: 'Audio format', type: 'select', default: 'm4a', options: [{ value: 'm4a', label: 'M4A (AAC)' }, { value: 'mp3', label: 'MP3' }, { value: 'flac', label: 'FLAC' }] },
    { name: 'bitrateKbps', label: 'Bitrate (kbps)', type: 'number', default: 192, required: false }
  ],
  outputs: [{ number: 1, label: 'Audio extracted' }],
  async run(ctx, inputs) {
    const { spawnSync } = require('child_process');
    const path = require('path');
    const src = String(ctx.workingFile || ctx.filePath);
    const ffmpeg = ctx.ffmpegPath || 'ffmpeg';
    const format = String(inputs.format || 'm4a');
    const bitrate = Math.max(32, Number(inputs.bitrateKbps) || 192);
    const out = path.join(path.dirname(src), path.basename(src, path.extname(src)) + '.audio.' + format);
    let args;
    if (format === 'flac') args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-vn', '-sn', '-dn', '-map', '0:a:0', '-c:a', 'flac', out];
    else args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-vn', '-sn', '-dn', '-map', '0:a:0', '-c:a', format === 'mp3' ? 'libmp3lame' : 'aac', '-b:a', String(bitrate) + 'k', out];
    const r = spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('Extract audio failed: ' + String((r.stderr || r.stdout || '').trim() || ('exit ' + r.status)));
    ctx.workingFile = out;
    ctx.log('Extracted audio to ' + out);
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-check-hdr', slug: 'check-hdr', pluginName: 'checkHdr',
    code: `return {
  name: 'Check HDR',
  description: 'Probes the video stream and routes on HDR (PQ/HLG/Dolby Vision/mastering metadata) vs SDR.',
  category: 'Video',
  kind: 'step',
  inputs: [],
  outputs: [{ number: 1, label: 'HDR' }, { number: 2, label: 'SDR' }],
  async run(ctx) {
    const { spawnSync } = require('child_process');
    const src = String(ctx.workingFile || ctx.filePath);
    const ffmpegPath = ctx.ffmpegPath || 'ffmpeg';
    const ffprobe = ctx.ffprobePath || ffmpegPath.replace(/ffmpeg$/, 'ffprobe') || 'ffprobe';
    const r = spawnSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-show_format', '-of', 'json', src], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('ffprobe failed: ' + String((r.stderr || r.stdout || '').trim() || ('exit ' + r.status)));
    const info = JSON.parse(String(r.stdout || '{}'));
    const stream = (info.streams || []).find((s) => s.codec_type === 'video') || {};
    const transfer = String(stream.color_transfer || '').toLowerCase();
    const side = (stream.side_data_list || []).map((s) => String(s.side_data_type || s.type || '').toLowerCase());
    const hdr = transfer === 'smpte2084' || transfer === 'arib-std-b67' || side.some((s) => s.includes('dovi') || s.includes('dolby') || s.includes('mastering'));
    ctx.variables.isHdr = hdr;
    ctx.variables.colorTransfer = transfer;
    ctx.log('HDR check: ' + (hdr ? 'HDR' : 'SDR') + ' (transfer=' + (transfer || 'unknown') + ', side=' + side.join(',') + ')');
    return { output: hdr ? 1 : 2, message: hdr ? 'HDR detected' : 'SDR detected' };
  }
};`
  },
  {
    id: 'builtin-remove-video', slug: 'remove-video-streams', pluginName: 'removeVideoStreams',
    code: `return {
  name: 'Remove Video Streams',
  description: 'Removes every video stream, keeping audio and subtitles (audio-only output).',
  category: 'Video',
  kind: 'step',
  inputs: [],
  outputs: [{ number: 1, label: 'Video removed' }],
  async run(ctx) {
    const { spawnSync } = require('child_process');
    const path = require('path');
    const src = String(ctx.workingFile || ctx.filePath);
    const ffmpeg = ctx.ffmpegPath || 'ffmpeg';
    const out = path.join(path.dirname(src), path.basename(src, path.extname(src)) + '.novideo.mkv');
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', '0:a?', '-map', '0:s?', '-c', 'copy', '-vn', out];
    const r = spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('Remove video failed: ' + String((r.stderr || r.stdout || '').trim() || ('exit ' + r.status)));
    ctx.workingFile = out;
    ctx.log('Removed video streams: ' + out);
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-remove-subtitles', slug: 'remove-subtitle-streams', pluginName: 'removeSubtitleStreams',
    code: `return {
  name: 'Remove Subtitle Streams',
  description: 'Removes all subtitle streams while copying video and audio.',
  category: 'Subtitles',
  kind: 'step',
  inputs: [{ name: 'container', label: 'Output container', type: 'select', default: 'mkv', options: [{ value: 'mkv', label: 'mkv' }, { value: 'mp4', label: 'mp4' }] }],
  outputs: [{ number: 1, label: 'Subtitles removed' }],
  async run(ctx, inputs) {
    const { spawnSync } = require('child_process');
    const path = require('path');
    const src = String(ctx.workingFile || ctx.filePath);
    const ffmpeg = ctx.ffmpegPath || 'ffmpeg';
    const container = String(inputs.container || 'mkv');
    const out = path.join(path.dirname(src), path.basename(src, path.extname(src)) + '.nosubs.' + container);
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-sn', out];
    const r = spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('Remove subtitles failed: ' + String((r.stderr || r.stdout || '').trim() || ('exit ' + r.status)));
    ctx.workingFile = out;
    ctx.log('Removed subtitle streams: ' + out);
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-subtitle-languages', slug: 'filter-subtitles-by-language', pluginName: 'filterSubtitlesByLanguage',
    code: `return {
  name: 'Filter Subtitles by Language',
  description: 'Keeps only subtitle streams whose language tag is in a configured list; optionally drops commentary tracks.',
  category: 'Subtitles',
  kind: 'step',
  inputs: [
    { name: 'languages', label: 'Allowed languages', type: 'text', default: 'eng', required: true, help: 'Comma-separated ISO codes, e.g. eng,fre.' },
    { name: 'removeCommentary', label: 'Remove commentary subtitles', type: 'checkbox', default: true }
  ],
  outputs: [{ number: 1, label: 'Subtitles filtered' }],
  async run(ctx, inputs) {
    const { spawnSync } = require('child_process');
    const path = require('path');
    const src = String(ctx.workingFile || ctx.filePath);
    const ffmpegPath = ctx.ffmpegPath || 'ffmpeg';
    const ffprobe = ctx.ffprobePath || ffmpegPath.replace(/ffmpeg$/, 'ffprobe') || 'ffprobe';
    const r = spawnSync(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', src], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('ffprobe failed: ' + String((r.stderr || r.stdout || '').trim() || ('exit ' + r.status)));
    const streams = JSON.parse(String(r.stdout || '{}')).streams || [];
    const allowed = String(inputs.languages || 'eng').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    const kept = [];
    streams.forEach((s, index) => {
      if (s.codec_type !== 'subtitle') return;
      const tags = s.tags || {};
      const lang = String(tags.language || tags.LANGUAGE || '').toLowerCase();
      const title = String(tags.title || tags.handler_name || '').toLowerCase();
      const commentary = title.includes('commentary') || title.includes('sdh') || title.includes('hearing impaired');
      if (allowed.includes(lang) && !(inputs.removeCommentary && commentary)) kept.push(index);
    });
    const out = path.join(path.dirname(src), path.basename(src, path.extname(src)) + '.subs.mkv');
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', '0:v?', '-map', '0:a?'];
    for (const index of kept) args.push('-map', '0:' + index);
    args.push('-c', 'copy', '-map_metadata', '0', out);
    ctx.log('Keeping subtitle streams [' + kept.join(',') + '] for languages ' + allowed.join(','));
    const w = spawnSync(ffmpegPath, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (w.status !== 0) throw new Error('Subtitle filter failed: ' + String((w.stderr || w.stdout || '').trim() || ('exit ' + w.status)));
    ctx.workingFile = out;
    ctx.log('Filtered subtitles: ' + out);
    return { output: 1 };
  }
};`
  },
  {
    id: 'builtin-strip-metadata', slug: 'strip-metadata', pluginName: 'stripMetadata',
    code: `return {
  name: 'Strip Metadata',
  description: 'Removes container-level metadata tags while copying all streams.',
  category: 'Metadata',
  kind: 'step',
  inputs: [{ name: 'container', label: 'Output container', type: 'select', default: 'mkv', options: [{ value: 'mkv', label: 'mkv' }, { value: 'mp4', label: 'mp4' }] }],
  outputs: [{ number: 1, label: 'Metadata stripped' }],
  async run(ctx, inputs) {
    const { spawnSync } = require('child_process');
    const path = require('path');
    const src = String(ctx.workingFile || ctx.filePath);
    const ffmpeg = ctx.ffmpegPath || 'ffmpeg';
    const container = String(inputs.container || 'mkv');
    const out = path.join(path.dirname(src), path.basename(src, path.extname(src)) + '.clean.' + container);
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', '0', '-c', 'copy', '-map_metadata', '-1', out];
    const r = spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('Strip metadata failed: ' + String((r.stderr || r.stdout || '').trim() || ('exit ' + r.status)));
    ctx.workingFile = out;
    ctx.log('Stripped metadata tags: ' + out);
    return { output: 1 };
  }
};`
  }
];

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
