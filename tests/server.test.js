import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../apps/server/src/index.js';
import { reconcileProfileFeedback } from '../apps/server/src/reconciler.js';
import { scanLibraries } from '../apps/server/src/scanner.js';

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'processarr-server-')); }
async function start(runtime) {
  if (!runtime.server.listening) await new Promise((resolve) => runtime.server.once('listening', resolve));
  const port = runtime.server.address().port;
  return `http://127.0.0.1:${port}`;
}
async function stop(runtime) { await runtime.close(); }
async function req(base, endpoint, options = {}) {
  const res = await fetch(`${base}${endpoint}`, { method: options.method || 'GET', headers: options.body !== undefined ? { 'Content-Type': 'application/json', ...(options.headers || {}) } : options.headers, body: options.body !== undefined ? JSON.stringify(options.body) : undefined });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
}

test('server boots with the built-in plugin library, per-library flows, and zero nodes', async () => {
  const dir = tmpDir();
  const runtime = startServer({ dataDir: dir, port: 0, scheduler: false, configPath: '' });
  try {
    const url = await start(runtime);
    const health = await req(url, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    const plugins = await req(url, '/api/plugins');
    const names = plugins.json.plugins.map((p) => p.name);
    assert.ok(names.includes('Copy File To Folder') && names.includes('End') && names.includes('Start'));
    assert.ok(plugins.json.plugins.length >= 20);
    assert.ok(plugins.json.plugins.every((p) => p.builtin === true));
    assert.ok(plugins.json.plugins.every((p) => typeof p.category === 'string' && p.category.length > 0));
    const flows = await req(url, '/api/flows');
    assert.equal(flows.json.flows.length, 4);
    const basic = flows.json.flows.find((f) => f.id === 'flow_basic_copy');
    assert.equal(basic.valid, true);
    assert.equal(basic.definition.steps.length, 3);
    assert.equal(basic.definition.connections.length, 2);
    for (const id of ['flow_tv', 'flow_movies']) {
      const strip = flows.json.flows.find((f) => f.id === id);
      assert.ok(strip, id + ' seeded');
      assert.equal(strip.valid, true);
      assert.equal(strip.definition.steps.length, 24);
      assert.equal(strip.definition.connections.length, 39);
    }
    const music = flows.json.flows.find((f) => f.id === 'flow_music');
    assert.ok(music, 'flow_music seeded');
    assert.equal(music.valid, true);
    assert.equal(music.definition.steps.length, 13);
    assert.equal(music.definition.connections.length, 16);
    const nodes = await req(url, '/api/nodes');
    assert.equal(nodes.json.nodes.length, 0);
    const dash = await req(url, '/api/dashboard');
    assert.equal(dash.json.outcomes24h.total, 0);
    assert.equal(dash.json.spaceSaved24hBytes, 0);
    assert.equal(dash.json.nodesTotal, 0);
    const settings = await req(url, '/api/settings');
    assert.equal(settings.json.settings.definitionRevision, 0);
    assert.ok(settings.json.settings.nodePairToken.length >= 32);
    const html = await req(url, '/');
    assert.ok(html.text.includes('ProcessArr'));
    assert.ok(html.text.includes('Settings'));
  } finally { await stop(runtime); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('local plugin preview/save and flow preview work through the API', async () => {
  const dir = tmpDir();
  const runtime = startServer({ dataDir: dir, port: 0, scheduler: false, configPath: '' });
  try {
    const url = await start(runtime);
    const badPreview = await req(url, '/api/plugins/preview', { method: 'POST', body: { code: 'return {' } });
    assert.equal(badPreview.json.valid, false);
    assert.ok(badPreview.json.error.includes('syntax'));
    const code = `return {
      name: 'Stamp Counter', description: 'Adds a counter to job variables.', kind: 'step',
      inputs: [{ name: 'start', label: 'Start at', type: 'number', default: 1 }],
      outputs: [{ number: 1, label: 'Continue' }],
      async run(ctx, inputs) { ctx.variables.counter = inputs.start; ctx.log('counter=' + inputs.start); return { output: 1 }; }
    };`;
    const preview = await req(url, '/api/plugins/preview', { method: 'POST', body: { code } });
    assert.equal(preview.json.valid, true);
    assert.equal(preview.json.plugin.kind, 'step');
    assert.equal(preview.json.plugin.inputs[0].name, 'start');
    const created = await req(url, '/api/plugins', { method: 'POST', body: { code } });
    assert.equal(created.status, 200);
    const pluginId = created.json.plugin.id;
    const flowBody = { definition: { name: 'Counter flow', description: 'basic counter', steps: [
      { id: 's', pluginId: 'builtin-start', inputs: {} },
      { id: 'p', pluginId, inputs: { start: 5 } },
      { id: 'c', pluginId: 'builtin-copy', inputs: { destFolder: '{{library.importPath}}', mode: 'copy', overwrite: true, preserveSubfolders: false } },
      { id: 'e', pluginId: 'builtin-end', inputs: {} }
    ] } };
    const flowPreview = await req(url, '/api/flows/preview', { method: 'POST', body: flowBody });
    assert.equal(flowPreview.json.valid, true);
    assert.equal(flowPreview.json.steps.length, 4);
    assert.equal(flowPreview.json.steps[1].inputs.start, 5);
    assert.equal(flowPreview.json.steps[1].plugin.name, 'Stamp Counter');
    const saved = await req(url, '/api/flows', { method: 'POST', body: flowBody });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.flow.definition.steps.length, 4);
    const invalid = await req(url, '/api/flows', { method: 'POST', body: { definition: { name: 'bad', steps: [{ id: 'p', pluginId, inputs: {} }] } } });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.valid, false);
    const after = await req(url, '/api/settings');
    assert.ok(Number(after.json.settings.definitionRevision) >= 2, 'definition revision bumped for node push');
  } finally { await stop(runtime); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('library validation, watch scan dedupe, and dashboard queue states', async () => {
  const dir = tmpDir();
  const runtime = startServer({ dataDir: dir, port: 0, scheduler: false, configPath: '' });
  try {
    const url = await start(runtime);
    const src = path.join(dir, 'watch'); fs.mkdirSync(src);
    const imp = path.join(dir, 'import'); fs.mkdirSync(imp);
    const file = path.join(src, 'episode.mkv'); fs.writeFileSync(file, 'video-data');
    const badLib = await req(url, '/api/libraries', { method: 'POST', body: { name: 'Bad', mediaType: 'tv', sourcePath: src, flowId: 'nope' } });
    assert.equal(badLib.status, 400);
    const flowId = (await req(url, '/api/flows')).json.flows[0].id;
    const saved = await req(url, '/api/libraries', { method: 'POST', body: { name: 'TV', mediaType: 'tv', sourcePath: src, importPath: imp, flowId, enabled: true, profileSync: true } });
    assert.equal(saved.status, 200);
    const libId = saved.json.library.id;
    const scan1 = await scanLibraries(runtime.store);
    assert.equal(scan1.queued, 1);
    assert.equal(scan1.files, 1);
    const scan2 = await scanLibraries(runtime.store);
    assert.equal(scan2.queued, 0);
    assert.equal(scan2.alreadyQueued, 1);
    const jobs = await req(url, '/api/jobs');
    assert.equal(jobs.json.jobs.length, 1);
    assert.equal(jobs.json.jobs[0].status, 'queued');
    assert.equal(jobs.json.jobs[0].job_type, 'scan');
    const dash = await req(url, '/api/dashboard');
    assert.equal(dash.json.activeJobs, 1);
    assert.equal(dash.json.libraries, 1);
    const dup = await req(url, '/api/libraries', { method: 'POST', body: { id: libId, name: 'TV', mediaType: 'tv', sourcePath: src, importPath: imp, flowId, enabled: true, profileSync: false } });
    assert.equal(dup.json.library.profile_sync, 0);
    assert.ok(Number((await req(url, '/api/settings')).json.settings.definitionRevision) >= 2);
  } finally { await stop(runtime); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('server node API authenticates with pair token and updates node state', async () => {
  const dir = tmpDir();
  const runtime = startServer({ dataDir: dir, port: 0, scheduler: false, configPath: '' });
  try {
    const url = await start(runtime);
    const token = runtime.store.getSetting('nodePairToken');
    const noauth = await req(url, '/api/node/register', { method: 'POST', body: { name: 'n1', token: 'wrong' } });
    assert.equal(noauth.status, 401);
    const defsNoAuth = await req(url, '/api/node/definitions');
    assert.equal(defsNoAuth.status, 401);
    const reg = await req(url, '/api/node/register', { method: 'POST', body: { name: 'n1', token, gpu: 'qsv', concurrency: 2, ffmpegVersion: 'ffmpeg test', version: '0.1.0-dev' } });
    assert.equal(reg.status, 200);
    const nodeId = reg.json.nodeId;
    assert.ok(nodeId);
    const hb = await req(url, '/api/node/heartbeat', { method: 'POST', body: { token, nodeId, name: 'n1', paused: true, gpu: 'qsv', concurrency: 2, stats: { jobsCompleted: 3, jobsFailed: 0, bytesSavedToday: 42 } } });
    assert.equal(hb.status, 200);
    const nodes = await req(url, '/api/nodes');
    assert.equal(nodes.json.nodes.length, 1);
    assert.equal(nodes.json.nodes[0].paused, 1);
    assert.equal(nodes.json.nodes[0].status, 'paused');
    assert.equal(nodes.json.nodes[0].online, true);
    const defs = await req(url, '/api/node/definitions', { headers: { 'x-node-token': token } });
    assert.equal(defs.status, 200);
    assert.ok(defs.json.plugins.length >= 20);
    assert.equal(defs.json.flows.length, 4);
    assert.ok(Array.isArray(defs.json.libraries));
    const rem = await req(url, `/api/nodes/${nodeId}`, { method: 'DELETE' });
    assert.equal(rem.status, 200);
    assert.equal((await req(url, '/api/nodes')).json.nodes.length, 0);
  } finally { await stop(runtime); fs.rmSync(dir, { recursive: true, force: true }); }
});

const pluginCode = (name, counter = 1) => `return {
  name: '${name}', description: 'Test plugin ${name}', kind: 'step',
  inputs: [{ name: 'n', label: 'N', type: 'number', default: ${counter} }],
  outputs: [{ number: 1, label: 'Continue' }, { number: 2, label: 'Skip' }],
  async run(ctx, inputs) { ctx.variables.n = inputs.n; return { output: 1 }; }
};`;

test('plugin export/import supports bundles, missing-file names, rename and overwrite', async () => {
  const dir = tmpDir();
  const runtime = startServer({ dataDir: dir, port: 0, scheduler: false, configPath: '' });
  try {
    const url = await start(runtime);
    const alpha = (await req(url, '/api/plugins', { method: 'POST', body: { name: 'Alpha', code: pluginCode('Alpha', 1) } })).json.plugin;
    const single = await req(url, `/api/plugins/${alpha.id}/export`);
    assert.equal(single.status, 200);
    assert.equal(single.json.format, 'processarr-plugin');
    assert.equal(single.json.plugin.name, 'Alpha');
    assert.ok(single.json.plugin.code.includes('name: \'Alpha\''));
    const all = await req(url, '/api/plugins/export-all');
    assert.equal(all.json.format, 'processarr-plugins');
    assert.ok(all.json.plugins.length >= 4);
    assert.ok(all.json.plugins.some((p) => p.name === 'Alpha'));

    const batch = await req(url, '/api/plugins/import', { method: 'POST', body: {
      collisionMode: 'rename',
      plugins: [
        { name: 'Alpha', code: pluginCode('Alpha', 2) },
        { name: 'Beta', code: pluginCode('Beta', 3) },
        { name: 'Start', code: pluginCode('Start', 4) }
      ]
    } });
    assert.equal(batch.status, 200);
    assert.equal(batch.json.imported, 3);
    assert.equal(batch.json.errors, 0);
    const statuses = Object.fromEntries(batch.json.results.map((r) => [r.originalName, r.status]));
    assert.equal(statuses.Alpha, 'renamed');
    assert.equal(statuses.Beta, 'created');
    assert.equal(statuses.Start, 'renamed');
    const list = (await req(url, '/api/plugins')).json.plugins;
    assert.ok(list.some((p) => p.name === 'Alpha' && p.code.includes("default: 1")));
    assert.ok(list.some((p) => p.name === 'Alpha (1)' && p.code.includes("default: 2")));
    assert.ok(list.some((p) => p.name === 'Start (1)' && p.code.includes("default: 4")));
    assert.ok(list.some((p) => p.name === 'Start' && p.builtin === true && p.code.includes("name: 'Start'")));

    const overwrite = await req(url, '/api/plugins/import', { method: 'POST', body: {
      collisionMode: 'overwrite',
      plugin: { name: 'Alpha (1)', code: pluginCode('Alpha', 9) }
    } });
    assert.equal(overwrite.json.imported, 1);
    assert.equal(overwrite.json.results[0].status, 'overwritten');
    const updated = (await req(url, '/api/plugins')).json.plugins.find((p) => p.name === 'Alpha (1)');
    assert.ok(updated.code.includes("default: 9"));

    const bad = await req(url, '/api/plugins/import', { method: 'POST', body: { plugins: [{ name: 'Broken', code: 'return {' }] } });
    assert.equal(bad.json.imported, 0);
    assert.equal(bad.json.errors, 1);
    assert.ok(bad.json.results[0].error.includes('syntax'));
  } finally { await stop(runtime); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('flow export/import preserves layout, remaps plugins by name and handles name collisions', async () => {
  const dir = tmpDir();
  const runtime = startServer({ dataDir: dir, port: 0, scheduler: false, configPath: '' });
  try {
    const url = await start(runtime);
    const plugin = (await req(url, '/api/plugins', { method: 'POST', body: { name: 'Stamp', code: pluginCode('Stamp', 5) } })).json.plugin;
    const def = {
      name: 'Canvas flow', description: 'layout test',
      steps: [
        { id: 's', pluginId: 'builtin-start', inputs: {}, note: 'begin' },
        { id: 'p', pluginId: plugin.id, inputs: { n: 7 }, note: 'stamp' },
        { id: 'c', pluginId: 'builtin-copy', inputs: { destFolder: '{{library.importPath}}', mode: 'copy', overwrite: true, preserveSubfolders: false }, note: '' },
        { id: 'e', pluginId: 'builtin-end', inputs: {}, note: '' }
      ],
      layout: { s: { x: 40, y: 90 }, p: { x: 320, y: 90 }, c: { x: 600, y: 90 }, e: { x: 880, y: 90 } },
      connections: [
        { id: 'c1', from: { stepId: 's', output: 1 }, to: { stepId: 'p' } },
        { id: 'c2', from: { stepId: 'p', output: 1 }, to: { stepId: 'c' } },
        { id: 'c3', from: { stepId: 'c', output: 1 }, to: { stepId: 'e' } }
      ]
    };
    const created = await req(url, '/api/flows', { method: 'POST', body: { definition: def } });
    assert.equal(created.status, 200);
    assert.deepEqual(created.json.flow.definition.layout, def.layout);
    const flowId = created.json.flow.id;
    const exported = await req(url, `/api/flows/${flowId}/export`);
    assert.equal(exported.json.format, 'processarr-flow');
    assert.equal(exported.json.flow.steps[1].pluginName, 'Stamp');
    assert.deepEqual(exported.json.flow.layout, def.layout);
    assert.equal(exported.json.flow.connections.length, 3);
    assert.equal(exported.json.flow.connections[1].from.stepId, 'p');

    const imported = await req(url, '/api/flows/import', { method: 'POST', body: {
      collisionMode: 'rename',
      flows: [
        { ...exported.json.flow, name: 'Canvas flow', description: 'renamed copy', steps: exported.json.flow.steps.map((s) => s.id === 'p' ? { ...s, pluginId: 'stale-server-id' } : s) },
        { name: 'Second flow', description: 'bundle second', steps: def.steps.map((s) => s.id === 'p' ? { ...s, pluginId: 'another-stale-id', pluginName: 'Stamp' } : s), layout: { s: { x: 10, y: 20 }, p: { x: 240, y: 20 }, c: { x: 470, y: 20 }, e: { x: 700, y: 20 } } }
      ]
    } });
    assert.equal(imported.status, 200);
    assert.equal(imported.json.imported, 2);
    assert.equal(imported.json.results[0].status, 'renamed');
    assert.equal(imported.json.results[0].name, 'Canvas flow (1)');
    assert.equal(imported.json.results[1].status, 'created');
    const flows = (await req(url, '/api/flows')).json.flows;
    const renamed = flows.find((f) => f.name === 'Canvas flow (1)');
    assert.deepEqual(renamed.definition.layout, def.layout);
    assert.deepEqual(renamed.definition.connections, def.connections);
    const remappedStep = renamed.definition.steps.find((s) => s.id === 'p');
    assert.equal(remappedStep.pluginId, plugin.id, 'plugin remapped from pluginName');
    assert.equal(flows.find((f) => f.name === 'Second flow').definition.steps.find((s) => s.id === 'p').pluginId, plugin.id);
    assert.ok(flows.find((f) => f.name === 'Second flow').valid);

    const overwrite = await req(url, '/api/flows/import', { method: 'POST', body: {
      collisionMode: 'overwrite',
      flow: { name: 'Canvas flow', description: 'overwritten', steps: def.steps, layout: { s: { x: 1, y: 2 }, p: { x: 3, y: 4 }, c: { x: 5, y: 6 }, e: { x: 7, y: 8 } } }
    } });
    assert.equal(overwrite.json.imported, 1);
    assert.equal(overwrite.json.results[0].status, 'overwritten');
    const changed = (await req(url, `/api/flows/${flowId}`)).json.flow;
    assert.equal(changed.description, 'overwritten');
    assert.deepEqual(changed.definition.layout.s, { x: 1, y: 2 });
    assert.ok(Number((await req(url, '/api/settings')).json.settings.definitionRevision) > 0);
  } finally { await stop(runtime); fs.rmSync(dir, { recursive: true, force: true }); }
});

