import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compilePlugin, getBuiltinPlugins, resolveInputs, validateFlow, runFlow } from '@processarr/core';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'processarr-core-'));
}

test('built-in plugins compile with expected metadata', () => {
  const plugins = getBuiltinPlugins();
  assert.deepEqual(plugins.map((p) => p.id), ['builtin-start', 'builtin-copy', 'builtin-end']);
  assert.equal(plugins[0].kind, 'start');
  assert.equal(plugins[1].kind, 'step');
  assert.equal(plugins[1].inputs.find((i) => i.name === 'destFolder').default, '{{library.importPath}}');
  assert.equal(plugins[1].inputs.find((i) => i.name === 'mode').options.length, 3);
  assert.equal(plugins[2].kind, 'end');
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
