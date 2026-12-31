import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compilePlugin, getBuiltinPlugins, resolveInputs, validateFlow, runFlow, languageStripFlowDefinition, tvFlowDefinition, moviesFlowDefinition, musicQualityFlowDefinition, lidarrTargetFromProfile, decideMusicProfileFit, audioEncoderSpec, audioEncoderArgs } from '@processarr/core';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'processarr-core-'));
}

test('built-in plugins compile with expected metadata', () => {
  const plugins = getBuiltinPlugins();
  assert.deepEqual(plugins.slice(0, 3).map((p) => p.id), ['builtin-start', 'builtin-copy', 'builtin-end']);
  assert.equal(plugins[0].kind, 'start');
  assert.equal(plugins[1].kind, 'step');
  assert.equal(plugins[1].inputs.find((i) => i.name === 'destFolder').default, '{{library.importPath}}');
  assert.equal(plugins[1].inputs.find((i) => i.name === 'mode').options.length, 3);
  assert.equal(plugins[2].kind, 'end');
  assert.ok(plugins.length >= 20, 'includes Tdarr-style plugin library');
  for (const p of plugins) {
    assert.ok(['Flow', 'File', 'Utility', 'FFmpeg', 'Audio', 'Video', 'Subtitles', 'HandBrake'].includes(p.category), `${p.name} has category`);
    assert.ok(Array.isArray(p.outputs) && p.outputs.length >= 1, `${p.name} declares outputs`);
  }
  assert.equal(plugins[0].category, 'Flow');
  assert.equal(plugins[1].category, 'File');
  assert.ok(plugins.some((p) => p.category === 'FFmpeg'));
  assert.ok(plugins.some((p) => p.category === 'Audio'));
  assert.ok(plugins.some((p) => p.category === 'Video'));
  assert.ok(plugins.some((p) => p.category === 'Subtitles'));
});

test('Tdarr catalog and language-strip flow template are complete and valid', () => {
  const plugins = getBuiltinPlugins();
  const tdarr = plugins.filter((p) => /^builtin-tdarr-/.test(p.id));
  assert.equal(tdarr.length, 104);
  assert.ok(!plugins.some((p) => /deprecated/i.test(p.id) || /deprecated/i.test(p.name)), 'deprecated Tdarr plugins removed');
  const categories = new Set(tdarr.map((p) => p.category));
  assert.deepEqual([...categories].sort(), ['Audio', 'FFmpeg', 'File', 'Flow', 'HandBrake', 'Subtitles', 'Utility', 'Video']);
  assert.ok(!plugins.some((p) => p.id === 'builtin-tdarr-ai-dubbing'), 'AI-Dubbing removed');
  const health = plugins.find((p) => p.id === 'builtin-tdarr-run-health-check');
  assert.equal(health.inputs.find((i) => i.name === 'type').type, 'select');
  assert.deepEqual(health.inputs.find((i) => i.name === 'type').options.map((o) => o.value), ['quick', 'full', 'thorough']);
  const classicFilter = plugins.find((p) => p.id === 'builtin-tdarr-run-classic-filter-plugin');
  assert.match(classicFilter.inputs[0].help, /Community:Tdarr_Plugin_/);
  assert.equal(classicFilter.inputs[0].type, 'select');
  assert.ok(classicFilter.inputs[0].options.length >= 10);
  const classicTranscode = plugins.find((p) => p.id === 'builtin-tdarr-run-classic-transcode-plugin');
  assert.equal(classicTranscode.inputs[0].type, 'select');
  assert.ok(classicTranscode.inputs[0].options.length >= 90);
  const streamsCount = plugins.find((p) => p.id === 'builtin-tdarr-check-streams-count');
  assert.equal(streamsCount.inputs.find((i) => i.name === 'streamType').type, 'select');
  assert.deepEqual(streamsCount.inputs.find((i) => i.name === 'streamType').options.map((o) => o.value), ['video', 'audio', 'subtitle', 'attachment', 'data']);
  const fileSize = plugins.find((p) => p.id === 'builtin-tdarr-check-file-size');
  assert.equal(fileSize.inputs.find((i) => i.name === 'unit').type, 'select');
  assert.deepEqual(fileSize.inputs.find((i) => i.name === 'unit').options.map((o) => o.value), ['B', 'KB', 'MB', 'GB']);
  const handbrake = plugins.find((p) => p.id === 'builtin-tdarr-handbrake-custom-arguments');
  assert.equal(handbrake.inputs.find((i) => i.name === 'container').type, 'select');
  assert.deepEqual(handbrake.inputs.find((i) => i.name === 'container').options.map((o) => o.value), ['original', 'mkv', 'mp4', 'm4v', 'avi', 'mov', 'mpg', 'mpeg']);
  const encoder = plugins.find((p) => p.id === 'builtin-tdarr-ffmpeg-command-set-video-encoder');
  assert.equal(encoder.inputs.find((i) => i.name === 'outputCodec').type, 'select');
  assert.deepEqual(encoder.inputs.find((i) => i.name === 'outputCodec').options.map((o) => o.value), ['hevc', 'h264', 'av1']);
  assert.deepEqual(encoder.inputs.find((i) => i.name === 'hardwareType').options.map((o) => o.value), ['auto', 'nvenc', 'rkmpp', 'qsv', 'vaapi', 'videotoolbox']);
  assert.equal(encoder.inputs.find((i) => i.name === 'ffmpegPreset').options.length, 9);
  const goToFlow = plugins.find((p) => p.id === 'builtin-tdarr-go-to-flow');
  assert.equal(goToFlow.inputs.find((i) => i.name === 'flowId').type, 'select');
  assert.equal(goToFlow.inputs.find((i) => i.name === 'flowId').optionsSource, 'flows');
  const def = languageStripFlowDefinition();
  const v = validateFlow(def, plugins);
  assert.equal(v.valid, true, v.problems.join('; '));
  assert.ok(def.steps.some((s) => s.pluginId === 'builtin-tdarr-processed-check'));
  assert.ok(!def.steps.some((s) => s.pluginId === 'builtin-tdarr-custom-function'), 'language flow uses no inline custom JS');
  const resolve = def.steps.find((s) => s.id === 'step-resolve');
  assert.equal(resolve.pluginId, 'builtin-pa-arr-media-identity');
  const audio = def.steps.find((s) => s.id === 'step-remove-audio');
  assert.equal(audio.pluginId, 'builtin-pa-keep-streams-by-language');
  assert.equal(audio.inputs.codecType, 'audio');
  assert.equal(audio.inputs.allowedLanguages, 'eng');
  const subs = def.steps.find((s) => s.id === 'step-remove-subs-en');
  assert.equal(subs.pluginId, 'builtin-pa-keep-streams-by-language');
  assert.equal(subs.inputs.codecType, 'subtitle');
  assert.equal(subs.inputs.includeNative, true);
  assert.equal(subs.inputs.removeCommentary, true);
  const healthIn = def.steps.find((s) => s.id === 'step-health-in');
  assert.equal(healthIn.pluginId, 'builtin-tdarr-run-health-check');
  assert.equal(healthIn.inputs.type, 'quick');
  const healthWork = def.steps.find((s) => s.id === 'step-health-work');
  assert.equal(healthWork.pluginId, 'builtin-tdarr-run-health-check');
  assert.equal(healthWork.inputs.type, 'full');
  const codecCheck = def.steps.find((s) => s.id === 'step-check-codec');
  assert.equal(codecCheck.pluginId, 'builtin-tdarr-check-video-codec');
  assert.equal(codecCheck.inputs.codec, 'h264');
  const resCheck = def.steps.find((s) => s.id === 'step-check-res');
  assert.equal(resCheck.pluginId, 'builtin-tdarr-check-video-resolution');
  const bitrate1080 = def.steps.find((s) => s.id === 'step-bitrate-1080');
  assert.equal(bitrate1080.pluginId, 'builtin-tdarr-check-overall-bitrate');
  assert.equal(bitrate1080.inputs.unit, 'kbps');
  assert.equal(bitrate1080.inputs.greaterThan, 5000);
  assert.equal(bitrate1080.inputs.lessThan, 1000000);
  const bitrate4k = def.steps.find((s) => s.id === 'step-bitrate-4k');
  assert.equal(bitrate4k.pluginId, 'builtin-tdarr-check-overall-bitrate');
  assert.equal(bitrate4k.inputs.unit, 'kbps');
  assert.equal(bitrate4k.inputs.greaterThan, 10000);
  const encoderStep = def.steps.find((s) => s.id === 'step-set-encoder');
  assert.equal(encoderStep.pluginId, 'builtin-tdarr-ffmpeg-command-set-video-encoder');
  assert.equal(encoderStep.inputs.outputCodec, 'hevc');
  assert.equal(encoderStep.inputs.ffmpegQuality, 25);
  const edges = def.connections.map((c) => `${c.from.stepId}:${c.from.output}->${c.to.stepId}`);
  assert.ok(edges.includes('step-skip:1->step-health-in'));
  assert.ok(edges.includes('step-health-in:1->step-resolve'));
  assert.ok(edges.includes('step-replace:1->step-health-work'));
  assert.ok(edges.includes('step-replace:2->step-health-work'));
  assert.ok(edges.includes('step-health-work:1->step-copy'));
  assert.ok(edges.includes('step-remove-subs-en:1->step-check-codec'));
  assert.ok(edges.includes('step-remove-subs-other:1->step-check-codec'));
  assert.ok(edges.includes('step-check-codec:1->step-check-res'));
  assert.ok(edges.includes('step-check-codec:2->step-execute'));
  assert.ok(edges.includes('step-check-res:4->step-bitrate-1080'));
  assert.ok(edges.includes('step-check-res:6->step-bitrate-4k'));
  for (const out of [1, 2, 3, 5, 7, 8, 9]) assert.ok(edges.includes(`step-check-res:${out}->step-execute`));
  assert.ok(edges.includes('step-bitrate-1080:1->step-set-encoder'));
  assert.ok(edges.includes('step-bitrate-1080:2->step-execute'));
  assert.ok(edges.includes('step-bitrate-4k:1->step-set-encoder'));
  assert.ok(edges.includes('step-bitrate-4k:2->step-execute'));
  assert.ok(edges.includes('step-set-encoder:1->step-execute'));
  assert.equal(def.steps.length, 24);
  assert.equal(def.connections.length, 39);
});

test('compilePlugin rejects bad syntax and missing run()', () => {
  assert.throws(() => compilePlugin('return {'), /syntax error/i);
  assert.throws(() => compilePlugin('return { name: "No Run", inputs: [], outputs: [] };'), /run\(ctx, inputs\)/);
  const meta = compilePlugin('return { name: "Custom", description: "d", kind: "step", settings: [{ name: "x", label: "X", type: "number", default: 2 }], outputs: [1, 2], async run(ctx, inputs) { return { output: inputs.x }; } };');
  assert.equal(meta.name, 'Custom');
  assert.equal(meta.inputs[0].name, 'x');
  assert.equal(meta.inputs[0].type, 'number');
  assert.equal(meta.outputs.length, 2);
});

test('module.exports plugins and duplicate input validation', () => {
  const meta = compilePlugin('module.exports = { name: "Exports", kind: "step", inputs: [], outputs: [{ number: 1, label: "Go" }], async run() { return { output: 1 }; } };');
  assert.equal(meta.name, 'Exports');
  assert.throws(() => compilePlugin('return { name: "Dup", inputs: [{ name: "a" }, { name: "a" }], outputs: [1], async run() { return { output: 1 }; } };'), /Duplicate input/);
});

test('flow validation enforces start and end and known plugins', () => {
  const plugins = getBuiltinPlugins();
  const flow = { name: 'f', description: '', steps: [
    { id: 's', pluginId: 'builtin-start', inputs: { label: 'x' } },
    { id: 'c', pluginId: 'builtin-copy', inputs: { destFolder: '{{library.importPath}}', mode: 'copy', overwrite: true, preserveSubfolders: false } },
    { id: 'e', pluginId: 'builtin-end', inputs: {} }
  ] };
  const v = validateFlow(flow, plugins);
  assert.equal(v.valid, true);
  assert.equal(v.problems.length, 0);
  const bad = validateFlow({ name: 'bad', steps: [{ id: 'c', pluginId: 'builtin-copy', inputs: {} }] }, plugins);
  assert.equal(bad.valid, false);
  assert.ok(bad.problems.some((p) => /Start plugin/.test(p)));
  const unknown = validateFlow({ name: 'u', steps: [{ id: 'x', pluginId: 'nope', inputs: {} }] }, plugins);
  assert.equal(unknown.valid, false);
});

test('runFlow copies to library import path, logs steps, and reports sizes', async () => {
  const dir = tmpDir();
  try {
    const srcDir = path.join(dir, 'src');
    const destDir = path.join(dir, 'import');
    fs.mkdirSync(srcDir);
    const source = path.join(srcDir, 'movie.mkv');
    fs.writeFileSync(source, 'media-bytes');
    const plugins = getBuiltinPlugins();
    const flow = { name: 'copy', description: '', steps: [
      { id: 's', pluginId: 'builtin-start', inputs: {} },
      { id: 'c', pluginId: 'builtin-copy', inputs: { destFolder: '{{library.importPath}}', mode: 'copy', overwrite: true, preserveSubfolders: false } },
      { id: 'e', pluginId: 'builtin-end', inputs: {} }
    ] };
    const progress = [];
    const logs = [];
    const result = await runFlow({
      flow, plugins, filePath: source, libraryImportPath: destDir,
      variables: { hello: 'world' }, onProgress: (p) => progress.push(p), onLog: (l) => logs.push(l)
    });
    assert.equal(result.status, 'success');
    assert.equal(result.finalPath, path.join(destDir, 'movie.mkv'));
    assert.equal(fs.readFileSync(result.finalPath, 'utf8'), 'media-bytes');
    assert.equal(fs.readFileSync(source, 'utf8'), 'media-bytes', 'copy mode keeps the source');
    assert.equal(result.originalSize, 11);
    assert.equal(result.finalSize, 11);
    assert.equal(result.variables.stagedPath, result.finalPath);
    assert.equal(result.variables.hello, 'world');
    assert.ok(logs.some((l) => l.includes('Step 2/3')));
    assert.deepEqual(result.executed.map((e) => e.plugin), ['Start', 'Copy File To Folder', 'End']);
    assert.equal(progress.at(-1), 100);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('runFlow handles output 2 as a clean skip and uses plugin defaults', async () => {
  const dir = tmpDir();
  try {
    const source = path.join(dir, 'file.mkv');
    fs.writeFileSync(source, 'abc');
    const plugins = [...getBuiltinPlugins(), {
      id: 'plg-skip', code: `return {
        name: 'Skip Rule', description: 'Skips matching files', kind: 'step',
        inputs: [{ name: 'reason', label: 'Reason', type: 'text', default: 'test skip' }],
        outputs: [{ number: 1, label: 'Continue' }, { number: 2, label: 'Skip' }],
        async run(ctx, inputs) { return { output: 2, message: inputs.reason }; }
      }`
    }];
    const flow = { name: 'skip', description: '', steps: [
      { id: 's', pluginId: 'builtin-start', inputs: {} },
      { id: 'k', pluginId: 'plg-skip', inputs: {} },
      { id: 'e', pluginId: 'builtin-end', inputs: {} }
    ] };
    const result = await runFlow({ flow, plugins, filePath: source, libraryImportPath: path.join(dir, 'out') });
    assert.equal(result.status, 'skipped');
    assert.equal(result.message, 'test skip');
    assert.equal(result.finalPath, source);
    assert.equal(result.bytesSaved, 0);
    assert.deepEqual(result.executed.map((e) => e.plugin), ['Start', 'Skip Rule']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('flow connections route branching outputs and join multiple inputs once', async () => {
  const dir = tmpDir();
  try {
    const source = path.join(dir, 'show.mkv');
    fs.writeFileSync(source, 'video');
    const plugins = [...getBuiltinPlugins(), {
      id: 'plg-branch', code: `return { name: 'Route By Flag', kind: 'step', inputs: [{ name: 'route', label: 'Route', type: 'number', default: 1 }], outputs: [{ number: 1, label: 'A' }, { number: 2, label: 'B' }], async run(ctx, inputs) { return { output: inputs.route }; } }`
    }, {
      id: 'plg-a', code: `return { name: 'Path A', kind: 'step', inputs: [], outputs: [{ number: 1, label: 'Continue' }], async run(ctx) { (ctx.variables.path||(ctx.variables.path=[])).push('A'); return { output: 1 }; } }`
    }, {
      id: 'plg-b', code: `return { name: 'Path B', kind: 'step', inputs: [], outputs: [{ number: 1, label: 'Continue' }], async run(ctx) { (ctx.variables.path||(ctx.variables.path=[])).push('B'); return { output: 1 }; } }`
    }, {
      id: 'plg-join', code: `return { name: 'Join Paths', kind: 'step', inputs: [], outputs: [{ number: 1, label: 'Continue' }], async run(ctx) { ctx.variables.joinCount = Number(ctx.variables.joinCount || 0) + 1; return { output: 1 }; } }`
    }];
    const steps = [
      { id: 's', pluginId: 'builtin-start', inputs: {} },
      { id: 'br', pluginId: 'plg-branch', inputs: { route: 2 } },
      { id: 'a', pluginId: 'plg-a', inputs: {} },
      { id: 'b', pluginId: 'plg-b', inputs: {} },
      { id: 'j', pluginId: 'plg-join', inputs: {} },
      { id: 'e', pluginId: 'builtin-end', inputs: {} }
    ];
    const branchFlow = { name: 'branch', steps, connections: [
      { id: 'c1', from: { stepId: 's', output: 1 }, to: { stepId: 'br' } },
      { id: 'c2', from: { stepId: 'br', output: 1 }, to: { stepId: 'a' } },
      { id: 'c3', from: { stepId: 'br', output: 2 }, to: { stepId: 'b' } },
      { id: 'c4', from: { stepId: 'a', output: 1 }, to: { stepId: 'j' } },
      { id: 'c5', from: { stepId: 'b', output: 1 }, to: { stepId: 'j' } },
      { id: 'c6', from: { stepId: 'j', output: 1 }, to: { stepId: 'e' } }
    ] };
    assert.equal(validateFlow(branchFlow, plugins).valid, true);
    const branchResult = await runFlow({ flow: branchFlow, plugins, filePath: source, libraryImportPath: path.join(dir, 'out') });
    assert.equal(branchResult.status, 'success');
    assert.deepEqual(branchResult.variables.path, ['B']);
    assert.equal(branchResult.variables.joinCount, 1);
    assert.deepEqual(branchResult.executed.map((e) => e.plugin), ['Start', 'Route By Flag', 'Path B', 'Join Paths', 'End']);

    // Fan-out from one output into two steps, then a two-input join.
    const fanSteps = steps.filter((s) => s.id !== 'br');
    const fanFlow = { name: 'fanout', steps: fanSteps, connections: [
      { id: 'f1', from: { stepId: 's', output: 1 }, to: { stepId: 'a' } },
      { id: 'f2', from: { stepId: 's', output: 1 }, to: { stepId: 'b' } },
      { id: 'f3', from: { stepId: 'a', output: 1 }, to: { stepId: 'j' } },
      { id: 'f4', from: { stepId: 'b', output: 1 }, to: { stepId: 'j' } },
      { id: 'f5', from: { stepId: 'j', output: 1 }, to: { stepId: 'e' } }
    ] };
    assert.equal(validateFlow(fanFlow, plugins).valid, true);
    const fanResult = await runFlow({ flow: fanFlow, plugins, filePath: source, libraryImportPath: path.join(dir, 'out') });
    assert.equal(fanResult.status, 'success');
    assert.deepEqual(fanResult.variables.path, ['A', 'B']);
    assert.equal(fanResult.variables.joinCount, 1);
    assert.deepEqual(fanResult.executed.map((e) => e.plugin), ['Start', 'Path A', 'Path B', 'Join Paths', 'End']);

    const cycleFlow = { ...fanFlow, connections: [
      ...fanFlow.connections,
      { id: 'cyc', from: { stepId: 'j', output: 1 }, to: { stepId: 'a' } }
    ] };
    const cycleCheck = validateFlow(cycleFlow, plugins);
    assert.equal(cycleCheck.valid, false);
    assert.ok(cycleCheck.problems.some((p) => /cycle/i.test(p)));

    const unknownOutput = validateFlow({ ...branchFlow, connections: [
      { id: 'bad', from: { stepId: 'br', output: 3 }, to: { stepId: 'a' } }
    ] }, plugins);
    assert.equal(unknownOutput.valid, false);
    assert.ok(unknownOutput.problems.some((p) => /does not declare|needs at least one|cycle/i.test(p)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('resolveInputs coerces types and enforces required inputs', () => {
  const inputs = [
    { name: 'dest', label: 'Dest', type: 'text', default: 'x', required: true },
    { name: 'n', label: 'N', type: 'number', default: 3 },
    { name: 'flag', label: 'Flag', type: 'checkbox', default: false }
  ];
  assert.deepEqual(resolveInputs(inputs, { dest: '/tmp/a', n: '7', flag: true }), { dest: '/tmp/a', n: 7, flag: true });
  assert.deepEqual(resolveInputs(inputs, {}), { dest: 'x', n: 3, flag: false });
  assert.throws(() => resolveInputs([{ name: 'req', type: 'text', required: true, default: '' }], {}), /requires input/);
});

test('per-library flows and Lidarr quality-profile music decisions', () => {
  const plugins = getBuiltinPlugins();
  const tv = tvFlowDefinition();
  const movies = moviesFlowDefinition();
  const music = musicQualityFlowDefinition();
  assert.equal(validateFlow(tv, plugins).valid, true);
  assert.equal(validateFlow(movies, plugins).valid, true);
  const mv = validateFlow(music, plugins);
  assert.equal(mv.valid, true, mv.problems.join('; '));
  assert.equal(tv.steps.length, 24);
  assert.equal(tv.connections.length, 39);
  assert.equal(movies.steps.length, 24);
  assert.equal(music.steps.length, 13);
  assert.equal(music.connections.length, 16);
  assert.ok(music.name.startsWith('Music'));
  assert.ok(tv.name.startsWith('TV'));
  assert.ok(movies.name.startsWith('Movies'));
  assert.ok(!music.steps.some((s) => s.pluginId === 'builtin-tdarr-custom-function'));
  assert.ok(music.steps.some((s) => s.id === 'step-profile' && s.pluginId === 'builtin-pa-lidarr-quality-profile'));
  assert.ok(music.steps.some((s) => s.id === 'step-convert' && s.pluginId === 'builtin-pa-convert-audio-profile'));
  assert.ok(music.steps.some((s) => s.id === 'step-notify' && s.pluginId === 'builtin-pa-notify-lidarr'));
  const edges = music.connections.map((c) => `${c.from.stepId}:${c.from.output}->${c.to.stepId}`);
  assert.ok(edges.includes('step-profile:1->step-convert'));
  assert.ok(edges.includes('step-profile:2->step-health-pass'));
  assert.ok(edges.includes('step-profile:3->step-fail'));
  assert.ok(edges.includes('step-convert:1->step-health-converted'));
  assert.ok(edges.includes('step-health-converted:1->step-move-converted'));
  assert.ok(edges.includes('step-move-converted:1->step-rename'));
  assert.ok(edges.includes('step-copy-pass:1->step-rename'));
  assert.ok(edges.includes('step-notify:1->step-end'));

  const profile = { id: 3, name: 'Standard', cutoff: 1004, items: [
    { id: 1004, quality: null, items: [
      { quality: { id: 4, name: 'MP3-320' } },
      { quality: { id: 11, name: 'AAC-320' } },
      { quality: { id: 2, name: 'MP3-VBR-V0' } }
    ] },
    { id: 1005, quality: null, items: [{ quality: { id: 6, name: 'FLAC' } }] }
  ] };
  const target = lidarrTargetFromProfile(profile);
  assert.equal(target.format, 'mp3');
  assert.equal(target.bitrateKbps, 320);
  assert.equal(decideMusicProfileFit({ format: 'flac', bitrateKbps: 887, quality: 'FLAC' }, target).action, 'downsample');
  assert.equal(decideMusicProfileFit({ format: 'mp3', bitrateKbps: 320, quality: 'MP3' }, target).action, 'pass');
  assert.equal(decideMusicProfileFit({ format: 'mp3', bitrateKbps: 128, quality: 'MP3' }, target).action, 'pass');
  assert.equal(decideMusicProfileFit({ format: 'mp3', bitrateKbps: 400, quality: 'MP3' }, target).action, 'downsample');
  const losslessTarget = lidarrTargetFromProfile({ id: 4, name: 'Flac', cutoff: 1005, items: [{ id: 1005, quality: null, items: [{ quality: { id: 6, name: 'FLAC' } }] }] });
  assert.equal(losslessTarget.format, 'flac');
  assert.equal(decideMusicProfileFit({ format: 'flac', bitrateKbps: 887, quality: 'FLAC' }, losslessTarget).action, 'pass');
  assert.equal(decideMusicProfileFit({ format: 'mp3', bitrateKbps: 320, quality: 'MP3' }, losslessTarget).action, 'pass');
  assert.equal(lidarrTargetFromProfile({ id: 1, name: 'Any', cutoff: 0, items: [] }), null);
  assert.equal(decideMusicProfileFit({ format: 'flac', bitrateKbps: 887, quality: 'FLAC' }, null).action, 'pass');
  assert.equal(decideMusicProfileFit({ format: '', bitrateKbps: 0 }, target).action, 'unresolved');
  const spec = audioEncoderSpec('mp3');
  assert.equal(spec.encoder, 'libmp3lame');
  assert.equal(spec.container, 'mp3');
  assert.deepEqual(audioEncoderArgs(spec, 320, 'MP3-320'), ['-c:a', 'libmp3lame', '-b:a', '320k']);
});
