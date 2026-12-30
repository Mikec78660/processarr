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

test('server boots with exactly the three basic plugins, one flow, and zero nodes', async () => {
  const dir = tmpDir();
  const runtime = startServer({ dataDir: dir, port: 0, scheduler: false, configPath: '' });
  try {
    const url = await start(runtime);
    const health = await req(url, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    const plugins = await req(url, '/api/plugins');
    assert.deepEqual(plugins.json.plugins.map((p) => p.name).sort(), ['Copy File To Folder', 'End', 'Start']);
    assert.ok(plugins.json.plugins.every((p) => p.builtin === true));
    const flows = await req(url, '/api/flows');
    assert.equal(flows.json.flows.length, 1);
    assert.equal(flows.json.flows[0].valid, true);
    assert.equal(flows.json.flows[0].definition.steps.length, 3);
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
    assert.equal(defs.json.plugins.length, 3);
    assert.equal(defs.json.flows.length, 1);
    assert.ok(Array.isArray(defs.json.libraries));
    const rem = await req(url, `/api/nodes/${nodeId}`, { method: 'DELETE' });
    assert.equal(rem.status, 200);
    assert.equal((await req(url, '/api/nodes')).json.nodes.length, 0);
  } finally { await stop(runtime); fs.rmSync(dir, { recursive: true, force: true }); }
});
