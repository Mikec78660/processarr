import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../apps/server/src/index.js';
import { startNode } from '../apps/node/src/index.js';

function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs = 8000, interval = 100) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    try { const value = await fn(); if (value) return value; last = value; } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for condition (last=${last instanceof Error ? last.message : JSON.stringify(last)})`);
}
async function ensureListening(server) {
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}
async function req(base, endpoint, options = {}) {
  const res = await fetch(`${base}${endpoint}`, {
    method: options.method || 'GET',
    headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
}

test('end-to-end: server watch scan → node claims job → copies to Arr import folder → metrics, pause, WebUI settings, definition push', async () => {
  const root = tmpDir('processarr-e2e-');
  const serverDir = path.join(root, 'server-data');
  const nodeDir = path.join(root, 'node-data');
  const watchDir = path.join(root, 'watch');
  const importDir = path.join(root, 'import');
  fs.mkdirSync(watchDir, { recursive: true });
  fs.mkdirSync(importDir, { recursive: true });
  fs.writeFileSync(path.join(watchDir, 'Show.S01E01.mkv'), 'episode-one-bytes');
  fs.writeFileSync(path.join(watchDir, 'Show.S01E02.mkv'), 'episode-two-bytes-longer');
  fs.writeFileSync(path.join(watchDir, 'notes.txt'), 'not a media file');

  const serverRt = startServer({ dataDir: serverDir, port: 0, host: '127.0.0.1', scheduler: false, configPath: '' });
  let nodeRt = null;
  try {
    const serverUrl = await ensureListening(serverRt.server);
    const serverHtml = await req(serverUrl, '/');
    assert.equal(serverHtml.status, 200);
    assert.ok(serverHtml.text.includes('ProcessArr'));
    assert.ok(serverHtml.text.includes('Settings'));
    const serverUiJs = await req(serverUrl, '/app.js');
    assert.ok(serverUiJs.text.includes('Media Management'));

    const settings = (await req(serverUrl, '/api/settings')).json.settings;
    const token = settings.nodePairToken;
    assert.equal((await req(serverUrl, '/api/nodes')).json.nodes.length, 0, 'server starts with no nodes');

    // Configure library through server API, like Settings → Library in the UI.
    const libRes = await req(serverUrl, '/api/libraries', { method: 'POST', body: {
      name: 'TV Shows', mediaType: 'tv', sourcePath: watchDir, importPath: importDir,
      flowId: 'flow_basic_copy', enabled: true, profileSync: false
    } });
    assert.equal(libRes.status, 200);
    const library = libRes.json.library;

    nodeRt = startNode({
      bootstrap: {
        name: 'test-node', port: 0, host: '127.0.0.1', dataDir: nodeDir,
        serverUrl, token, gpu: 'auto', concurrency: 1, pollMs: 250, ffmpeg: 'ffmpeg'
      },
      startAgent: true
    });
    const nodeUrl = await ensureListening(nodeRt.server);
    const nodeHtml = await req(nodeUrl, '/');
    assert.equal(nodeHtml.status, 200);
    assert.ok(nodeHtml.text.includes('ProcessArr Node'));

    await waitFor(async () => {
      await nodeRt.agent.tick();
      const st = nodeRt.agent.statusPayload();
      return st.connected && st.nodeId ? st : null;
    }, 6000);
    const regStatus = (await req(nodeUrl, '/api/node/status')).json;
    assert.equal(regStatus.ok, true);
    assert.equal(regStatus.connected, true);
    assert.equal(regStatus.name, 'test-node');
    assert.equal(regStatus.paused, false);
    assert.ok(regStatus.ffmpeg.version.length > 0);
    assert.ok(regStatus.nodeId);
    assert.ok(regStatus.revision >= 0);

    // Watch scan queues only media files; txt ignored.
    const scan1 = await req(serverUrl, '/api/scan/run', { method: 'POST', body: {} });
    assert.equal(scan1.json.summary.files, 2);
    assert.equal(scan1.json.summary.queued, 2);

    // Node claims and runs both jobs sequentially (concurrency 1) and copies them.
    const doneJobs = await waitFor(async () => {
      const jobs = (await req(serverUrl, '/api/jobs')).json.jobs;
      return jobs.length === 2 && jobs.every((j) => j.status === 'success') ? jobs : null;
    }, 8000);
    for (const job of doneJobs) {
      const expected = path.join(importDir, path.basename(job.file_path));
      assert.equal(job.final_path, expected);
      assert.equal(job.final_size, fs.statSync(job.file_path).size);
      assert.equal(job.bytes_saved, 0);
      assert.equal(job.node_id, regStatus.nodeId);
      assert.ok(job.logs.some((l) => l.includes('Step 2/3: Copy File To Folder')));
      assert.ok(job.logs.some((l) => l.includes(`Copied to ${expected}`)));
      assert.equal(job.progress, 100);
      assert.ok(job.duration_ms >= 0);
    }
    assert.equal(fs.readFileSync(path.join(importDir, 'Show.S01E01.mkv'), 'utf8'), 'episode-one-bytes');
    assert.equal(fs.readFileSync(path.join(importDir, 'Show.S01E02.mkv'), 'utf8'), 'episode-two-bytes-longer');
    assert.equal(fs.existsSync(path.join(importDir, 'notes.txt')), false, 'non-media file must not be copied');

    const dash = (await req(serverUrl, '/api/dashboard')).json;
    assert.equal(dash.outcomes24h.total, 2);
    assert.equal(dash.outcomes24h.success, 2);
    assert.equal(dash.outcomes24h.failed, 0);
    assert.equal(dash.activeJobs, 0);
    assert.equal(dash.nodesOnline, 1);
    assert.equal(dash.nodesTotal, 1);
    assert.equal(dash.spaceSaved24hBytes, 0);
    assert.equal(dash.libraries, 1);

    const nodeStatusAfter = (await req(nodeUrl, '/api/node/status')).json;
    assert.equal(nodeStatusAfter.stats.jobsCompleted, 2);
    assert.equal(nodeStatusAfter.stats.jobsToday, 2);
    assert.equal(nodeStatusAfter.recentJobs.length, 2);
    assert.ok(nodeStatusAfter.recentJobs.every((j) => j.status === 'success'));

    // Scan again: processed source files are remembered by size+mtime.
    const scan2 = await req(serverUrl, '/api/scan/run', { method: 'POST', body: {} });
    assert.equal(scan2.json.summary.files, 2);
    assert.equal(scan2.json.summary.queued, 0);
    assert.equal(scan2.json.summary.alreadyProcessed, 2);

    // Pause through node WebUI API; new job stays queued; resume processes it.
    fs.writeFileSync(path.join(watchDir, 'Show.S01E03.mkv'), 'episode-three-bytes');
    const paused = await req(nodeUrl, '/api/node/pause', { method: 'POST', body: { paused: true } });
    assert.equal(paused.json.paused, true);
    const scan3 = await req(serverUrl, '/api/scan/run', { method: 'POST', body: {} });
    assert.equal(scan3.json.summary.queued, 1);
    await sleep(350);
    await nodeRt.agent.tick();
    let jobsNow = (await req(serverUrl, '/api/jobs')).json.jobs;
    const queuedJob = jobsNow.find((j) => j.file_path.endsWith('Show.S01E03.mkv'));
    assert.equal(queuedJob.status, 'queued', 'paused node must not claim jobs');
    const pausedHb = await req(serverUrl, '/api/nodes');
    assert.equal(pausedHb.json.nodes[0].status, 'paused');

    const resumed = await req(nodeUrl, '/api/node/pause', { method: 'POST', body: { paused: false } });
    assert.equal(resumed.json.paused, false);
    await waitFor(async () => {
      const jobs = (await req(serverUrl, '/api/jobs')).json.jobs;
      return jobs.length === 3 && jobs.every((j) => j.status === 'success') ? jobs : null;
    }, 8000);
    assert.equal(fs.readFileSync(path.join(importDir, 'Show.S01E03.mkv'), 'utf8'), 'episode-three-bytes');

    // Node WebUI settings: GPU and concurrent files stored on node + reported to server.
    const configRes = await req(nodeUrl, '/api/node/config', { method: 'POST', body: { gpu: 'qsv', concurrency: 2 } });
    assert.equal(configRes.json.gpu, 'qsv');
    assert.equal(configRes.json.concurrency, 2);
    await waitFor(async () => {
      await nodeRt.agent.tick();
      const node = (await req(serverUrl, '/api/nodes')).json.nodes[0];
      return node && node.gpu === 'qsv' && node.concurrency === 2 ? node : null;
    }, 4000);
    const savedNodeConfig = JSON.parse(fs.readFileSync(path.join(nodeDir, 'node-config.json'), 'utf8'));
    assert.equal(savedNodeConfig.gpu, 'qsv');
    assert.equal(savedNodeConfig.concurrency, 2);

    // Server pushes updated definitions: settings change bumps revision, node pulls definitions and sees server name.
    const patchRes = await req(serverUrl, '/api/settings', { method: 'PATCH', body: { serverName: 'processarr-renamed' } });
    const newRevision = Number(patchRes.json.settings.definitionRevision);
    await waitFor(async () => {
      await nodeRt.agent.tick();
      const st = nodeRt.agent.statusPayload();
      return st.revision === newRevision && st.serverName === 'processarr-renamed' ? st : null;
    }, 4000);
    const defs = nodeRt.agent.definitions;
    assert.equal(defs.revision, newRevision);
    assert.equal(defs.libraries.length, 1);
    assert.equal(defs.libraries[0].id, library.id);
    assert.equal(defs.flows[0].id, 'flow_basic_copy');

    // Dashboard reflects final state.
    const dashFinal = (await req(serverUrl, '/api/dashboard')).json;
    assert.equal(dashFinal.outcomes24h.total, 3);
    assert.equal(dashFinal.nodesTotal, 1);
    assert.equal((await req(serverUrl, '/api/nodes')).json.nodes.length, 1);
  } finally {
    if (nodeRt) { try { await nodeRt.close(); } catch (e) {} }
    try { await serverRt.close(); } catch (e) {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});
