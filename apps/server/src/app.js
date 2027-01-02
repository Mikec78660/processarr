import crypto from 'node:crypto';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlugin, resolveInputs, validateFlow, pluginSummary } from '@processarr/core';
import { testAppConnection } from './arr.js';
import { onboardApp } from './onboarding.js';
import { reconcileProfileFeedback } from './reconciler.js';
import { scanLibraries } from './scanner.js';
import { fireUviEvent, maybeFireProgress, clearProgressTracking, uviSettings } from './notify.js';
import {
  collectImportItems,
  exportPluginPayload, exportPluginsBundlePayload,
  exportFlowPayload, exportFlowsBundlePayload,
  importPlugins, importFlows
} from './importexport.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, message, status = 400) => res.status(status).json({ ok: false, error: message });

function tokenMatches(store, token) {
  const expected = store.getSetting('nodePairToken', '');
  if (!expected || !token) return false;
  const a = Buffer.from(String(token));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function nodeTokenFromReq(store, req) {
  const token = req.headers['x-node-token'] || req.query.token || req.body?.token;
  return tokenMatches(store, token);
}

function pluginLookup(store) {
  const list = store.listPlugins();
  return (id) => list.find((p) => p.id === id);
}

export function createServerApp({ config, store }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2048kb' }));
  const publicDir = path.join(__dirname, '..', 'public');
  app.use(express.static(publicDir));

  app.get('/api/health', (req, res) => res.json({ ok: true, name: 'processarr', version: '0.1.0-dev' }));

  app.get('/api/dashboard', wrap(async (req, res) => {
    res.json({
      ok: true,
      ...store.dashboardStats(),
      profileEvents: store.listProfileEvents(20),
      settings: store.publicSettings(),
      nodes: store.listNodes().map((n) => ({ ...n, online: store.nodeOnline(n) }))
    });
  }));

  app.get('/api/settings', wrap(async (req, res) => res.json({ ok: true, settings: store.publicSettings() })));

  app.patch('/api/settings', wrap(async (req, res) => {
    const body = req.body || {};
    if (body.serverName !== undefined) store.setSetting('serverName', String(body.serverName || 'processarr'));
    if (body.profileSyncEnabled !== undefined) store.setSetting('profileSyncEnabled', body.profileSyncEnabled ? 'true' : 'false');
    if (body.scanIntervalSec !== undefined) store.setSetting('scanIntervalSec', String(Math.max(5, Number(body.scanIntervalSec) || 30)));
    if (body.reconcileIntervalSec !== undefined) store.setSetting('reconcileIntervalSec', String(Math.max(30, Number(body.reconcileIntervalSec) || 300)));
    if (body.importRoot !== undefined) store.setSetting('importRoot', String(body.importRoot || '/Media/processarr-import'));
    if (body.arrBlackholeRoot !== undefined) store.setSetting('arrBlackholeRoot', String(body.arrBlackholeRoot || '/Media/arr-blackhole'));
    if (body.uviNotifyEnabled !== undefined) store.setSetting('uviNotifyEnabled', body.uviNotifyEnabled ? 'true' : 'false');
    if (body.uviNotifyUrl !== undefined) store.setSetting('uviNotifyUrl', String(body.uviNotifyUrl || ''));
    if (body.uviNotifyToken !== undefined && String(body.uviNotifyToken || '') !== '') store.setSetting('uviNotifyToken', String(body.uviNotifyToken));
    if (body.uviNotifyWorkUrl !== undefined) store.setSetting('uviNotifyWorkUrl', String(body.uviNotifyWorkUrl || ''));
    if (body.uviNotifyWorkToken !== undefined && String(body.uviNotifyWorkToken || '') !== '') store.setSetting('uviNotifyWorkToken', String(body.uviNotifyWorkToken));
    if (body.uviNotifyProgress !== undefined) store.setSetting('uviNotifyProgress', body.uviNotifyProgress ? 'true' : 'false');
    store.bumpRevision();
    res.json({ ok: true, settings: store.publicSettings() });
  }));

  app.post('/api/settings/rotate-node-token', wrap(async (req, res) => {
    store.setSetting('nodePairToken', crypto.randomBytes(24).toString('hex'));
    store.bumpRevision();
    res.json({ ok: true, settings: store.publicSettings() });
  }));

  // Libraries
  app.get('/api/libraries', wrap(async (req, res) => res.json({ ok: true, libraries: store.listLibraries() })));
  app.post('/api/libraries', wrap(async (req, res) => {
    try {
      const library = store.saveLibrary(req.body?.id || null, req.body || {});
      res.json({ ok: true, library });
    } catch (e) { bad(res, e.message); }
  }));
  app.delete('/api/libraries/:id', wrap(async (req, res) => {
    store.deleteLibrary(req.params.id);
    res.json({ ok: true });
  }));

  // Apps
  app.get('/api/apps', wrap(async (req, res) => res.json({ ok: true, apps: store.listApps() })));
  app.post('/api/apps', wrap(async (req, res) => {
    try {
      const isNew = !req.body?.id;
      let saved = store.saveApp(req.body?.id || null, req.body || {});
      let setup = null;
      if (saved.enabled && req.body?.autoSetup !== false && isNew) {
        try {
          setup = await onboardApp(store, saved, store.getSettings(), req.body?.setupOptions || {});
          store.setAppStatus(saved.id, `Set up: library ${setup.libraryId}, import ${setup.importPath}`);
          saved = store.getApp(saved.id);
        } catch (e) {
          setup = { ok: false, error: e.message };
          store.setAppStatus(saved.id, `Setup failed: ${e.message}`);
          saved = store.getApp(saved.id);
        }
      }
      res.json({ ok: true, app: saved, setup });
    } catch (e) { bad(res, e.message); }
  }));
  app.delete('/api/apps/:id', wrap(async (req, res) => {
    store.deleteApp(req.params.id);
    res.json({ ok: true });
  }));
  app.post('/api/apps/:id/test', wrap(async (req, res) => {
    const appRec = store.getApp(req.params.id);
    if (!appRec) return bad(res, 'App not found', 404);
    try {
      const result = await testAppConnection(appRec);
      store.setAppStatus(appRec.id, `${result.ok ? 'OK' : 'FAIL'} ${result.appName} ${result.version}`.trim());
      res.json({ ok: true, result });
    } catch (e) {
      store.setAppStatus(appRec.id, `Test failed: ${e.message}`);
      res.json({ ok: false, error: e.message });
    }
  }));
  app.post('/api/apps/:id/provision-blackhole', wrap(async (req, res) => {
    const appRec = store.getApp(req.params.id);
    if (!appRec) return bad(res, 'App not found', 404);
    try {
      const result = await onboardApp(store, appRec, store.getSettings(), req.body || {});
      store.setAppStatus(appRec.id, `Set up: library ${result.libraryId}, import ${result.importPath}`);
      res.json({ ok: true, result });
    } catch (e) {
      store.setAppStatus(appRec.id, `Provision/setup failed: ${e.message}`);
      res.json({ ok: false, error: e.message });
    }
  }));

  // Plugins
  app.get('/api/plugins', wrap(async (req, res) => res.json({ ok: true, plugins: store.listPlugins() })));
  app.get('/api/plugins/export-all', wrap(async (req, res) => {
    res.json({ ok: true, ...exportPluginsBundlePayload(store.listPlugins()) });
  }));
  app.post('/api/plugins/import', wrap(async (req, res) => {
    const items = collectImportItems(req.body || {}, 'plugins');
    if (!items.length) return bad(res, 'No plugin objects found in the import payload');
    res.json({ ok: true, ...importPlugins(store, items, req.body?.collisionMode) });
  }));
  app.get('/api/plugins/:id', wrap(async (req, res) => {
    const plugin = store.getPlugin(req.params.id);
    if (!plugin) return bad(res, 'Plugin not found', 404);
    res.json({ ok: true, plugin });
  }));
  app.get('/api/plugins/:id/export', wrap(async (req, res) => {
    const plugin = store.getPlugin(req.params.id);
    if (!plugin) return bad(res, 'Plugin not found', 404);
    res.json({ ok: true, ...exportPluginPayload(plugin) });
  }));
  app.post('/api/plugins/preview', wrap(async (req, res) => {
    try {
      const meta = compilePlugin(String(req.body?.code || ''));
      res.json({ ok: true, valid: true, plugin: pluginSummary(meta) });
    } catch (e) {
      res.json({ ok: false, valid: false, error: e.message });
    }
  }));
  app.post('/api/plugins', wrap(async (req, res) => {
    try {
      const plugin = store.saveLocalPlugin(req.body || {});
      res.json({ ok: true, plugin });
    } catch (e) { bad(res, e.message); }
  }));
  app.put('/api/plugins/:id', wrap(async (req, res) => {
    try {
      const plugin = store.saveLocalPlugin({ ...(req.body || {}), id: req.params.id });
      res.json({ ok: true, plugin });
    } catch (e) { bad(res, e.message); }
  }));
  app.delete('/api/plugins/:id', wrap(async (req, res) => {
    try { store.deletePlugin(req.params.id); res.json({ ok: true }); } catch (e) { bad(res, e.message); }
  }));

  // Flows
  app.get('/api/flows', wrap(async (req, res) => {
    const list = store.listFlows();
    res.json({ ok: true, flows: list.map((f) => {
      const v = validateFlow(f.definition, store.listPlugins());
      return { ...f, valid: v.valid, problems: v.problems };
    }) });
  }));
  app.get('/api/flows/export-all', wrap(async (req, res) => {
    res.json({ ok: true, ...exportFlowsBundlePayload(store, store.listFlows()) });
  }));
  app.post('/api/flows/import', wrap(async (req, res) => {
    const items = collectImportItems(req.body || {}, 'flows');
    if (!items.length) return bad(res, 'No flow objects found in the import payload');
    res.json({ ok: true, ...importFlows(store, items, req.body?.collisionMode) });
  }));
  app.get('/api/flows/:id', wrap(async (req, res) => {
    const flow = store.getFlow(req.params.id);
    if (!flow) return bad(res, 'Flow not found', 404);
    res.json({ ok: true, flow });
  }));
  app.get('/api/flows/:id/export', wrap(async (req, res) => {
    const flow = store.getFlow(req.params.id);
    if (!flow) return bad(res, 'Flow not found', 404);
    res.json({ ok: true, ...exportFlowPayload(store, flow) });
  }));
  app.post('/api/flows/validate', wrap(async (req, res) => {
    const v = validateFlow(req.body?.definition || req.body || {}, store.listPlugins());
    res.json({ ok: true, valid: v.valid, problems: v.problems, flow: v.flow });
  }));
  app.post('/api/flows/preview', wrap(async (req, res) => {
    const definition = req.body?.definition || req.body || {};
    const v = validateFlow(definition, store.listPlugins());
    const steps = [];
    if (v.flow) {
      const lookup = pluginLookup(store);
      for (const [idx, step] of v.flow.steps.entries()) {
        const rec = lookup(step.pluginId);
        let plugin = null; let error = null; let inputs = null;
        if (rec) {
          try {
            const meta = compilePlugin(rec.code);
            plugin = { id: rec.id, name: meta.name, description: meta.description, kind: meta.kind, inputs: meta.inputs, outputs: meta.outputs, code: rec.code, builtin: !!rec.builtin };
            try { inputs = resolveInputs(meta.inputs, step.inputs); } catch (e) { error = e.message; inputs = step.inputs || {}; }
          } catch (e) { error = e.message; }
        } else {
          error = 'Plugin not found';
        }
        steps.push({ index: idx + 1, id: step.id, pluginId: step.pluginId, note: step.note, plugin, inputs, error });
      }
    }
    res.json({ ok: true, valid: v.valid, problems: v.problems, flow: v.flow, steps });
  }));
  const saveFlowHandler = (getFlowId) => wrap(async (req, res) => {
    const definition = req.body?.definition || req.body || {};
    const v = validateFlow(definition, store.listPlugins());
    if (!v.valid) return res.status(400).json({ ok: false, valid: false, problems: v.problems });
    try {
      const saved = store.saveFlow(getFlowId(req) || req.body?.id || null, v.flow);
      res.json({ ok: true, valid: true, flow: saved });
    } catch (e) { bad(res, e.message); }
  });
  app.post('/api/flows', saveFlowHandler(() => null));
  app.put('/api/flows/:id', saveFlowHandler((req) => req.params.id));
  app.delete('/api/flows/:id', wrap(async (req, res) => {
    try { store.deleteFlow(req.params.id); res.json({ ok: true }); } catch (e) { bad(res, e.message); }
  }));

  // Queue and profile feedback
  app.get('/api/jobs', wrap(async (req, res) => {
    const limit = Math.min(500, Number(req.query.limit) || 200);
    res.json({ ok: true, jobs: store.listJobs(limit) });
  }));
  app.get('/api/jobs/:id', wrap(async (req, res) => {
    const job = store.getJob(req.params.id);
    if (!job) return bad(res, 'Job not found', 404);
    res.json({ ok: true, job });
  }));
  app.get('/api/profile-events', wrap(async (req, res) => res.json({ ok: true, events: store.listProfileEvents(200) })));
  app.post('/api/profile/reconcile', wrap(async (req, res) => {
    const summary = await reconcileProfileFeedback(store, (msg) => console.log(msg));
    res.json({ ok: true, summary });
  }));
  app.post('/api/scan/run', wrap(async (req, res) => {
    const summary = await scanLibraries(store, (msg) => console.log(msg));
    res.json({ ok: true, summary });
  }));

  // Nodes (server UI management)
  app.get('/api/nodes', wrap(async (req, res) => {
    res.json({ ok: true, nodes: store.listNodes().map((n) => ({ ...n, online: store.nodeOnline(n) })), revision: Number(store.getSetting('definitionRevision', '0')) });
  }));
  app.delete('/api/nodes/:id', wrap(async (req, res) => {
    store.db.prepare('DELETE FROM nodes WHERE id = ?').run(req.params.id);
    store.bumpRevision();
    res.json({ ok: true });
  }));

  // Node agent API (authenticated by pair token)
  app.post('/api/node/register', wrap(async (req, res) => {
    if (!tokenMatches(store, req.body?.token)) return bad(res, 'Invalid node pair token', 401);
    const name = String(req.body?.name || '').trim();
    if (!name) return bad(res, 'Node name is required');
    const node = store.registerNode({
      name, gpu: req.body?.gpu || 'auto', concurrency: Number(req.body?.concurrency) || 1,
      ffmpegVersion: req.body?.ffmpegVersion || '', version: req.body?.version || '', config: req.body?.config || {}
    });
    res.json({
      ok: true, nodeId: node.id, nodeName: node.name,
      revision: Number(store.getSetting('definitionRevision', '0')),
      serverName: store.getSetting('serverName', 'processarr'),
      settings: store.publicSettings()
    });
  }));
  app.post('/api/node/heartbeat', wrap(async (req, res) => {
    if (!tokenMatches(store, req.body?.token)) return bad(res, 'Invalid node pair token', 401);
    const nodeId = String(req.body?.nodeId || '');
    const node = store.getNode(nodeId);
    if (!node) return bad(res, 'Node not registered', 404);
    store.heartbeatNode(nodeId, {
      paused: !!req.body?.paused, gpu: req.body?.gpu, concurrency: req.body?.concurrency,
      ffmpegVersion: req.body?.ffmpegVersion, currentJobId: req.body?.currentJobId || null,
      stats: req.body?.stats || {}
    });
    res.json({ ok: true, revision: Number(store.getSetting('definitionRevision', '0')), serverName: store.getSetting('serverName', 'processarr') });
  }));
  app.get('/api/node/definitions', wrap(async (req, res) => {
    if (!nodeTokenFromReq(store, req)) return bad(res, 'Invalid node pair token', 401);
    res.json({ ok: true, ...store.definitionsPayload() });
  }));
  app.post('/api/node/claim', wrap(async (req, res) => {
    if (!tokenMatches(store, req.body?.token)) return bad(res, 'Invalid node pair token', 401);
    const nodeId = String(req.body?.nodeId || '');
    if (!store.getNode(nodeId)) return bad(res, 'Node not registered', 404);
    const job = store.claimNextJob(nodeId);
    if (job) {
      // Hand the node the Uvi notification config so flow plugins (Uvi Notify) can post
      // custom messages; fire the lifecycle start announcement (fire-and-forget).
      const s = uviSettings(store);
      if (s.enabled && s.url) {
        job.notify = { enabled: true, url: s.url, token: s.token, workUrl: s.workUrl, workToken: s.workToken };
        fireUviEvent(store, 'start', job);
      }
    }
    res.json({ ok: true, job });
  }));
  app.post('/api/node/jobs/:id/progress', wrap(async (req, res) => {
    if (!tokenMatches(store, req.body?.token)) return bad(res, 'Invalid node pair token', 401);
    const job = store.getJob(req.params.id);
    if (!job) return bad(res, 'Job not found', 404);
    if (req.body?.progress !== undefined) store.updateJobProgress(job.id, req.body.progress);
    if (req.body?.log) store.appendJobLog(job.id, req.body.log);
    if (req.body?.progress !== undefined) maybeFireProgress(store, store.getJob(job.id));
    res.json({ ok: true });
  }));
  app.post('/api/node/jobs/:id/complete', wrap(async (req, res) => {
    if (!tokenMatches(store, req.body?.token)) return bad(res, 'Invalid node pair token', 401);
    const job = store.getJob(req.params.id);
    if (!job) return bad(res, 'Job not found', 404);
    const result = req.body?.result || {};
    const updated = store.completeJob(job.id, {
      finalPath: result.finalPath, finalSize: result.finalSize, bytesSaved: result.bytesSaved,
      durationMs: result.durationMs, logs: result.logs || job.logs, variables: result.variables
    });
    clearProgressTracking(job.id);
    fireUviEvent(store, 'complete', updated || job);
    res.json({ ok: true, job: updated });
  }));
  app.post('/api/node/jobs/:id/fail', wrap(async (req, res) => {
    if (!tokenMatches(store, req.body?.token)) return bad(res, 'Invalid node pair token', 401);
    const job = store.getJob(req.params.id);
    if (!job) return bad(res, 'Job not found', 404);
    const updated = store.failJob(job.id, req.body?.error || 'Job failed', req.body?.logs || job.logs, req.body?.durationMs || 0);
    clearProgressTracking(job.id);
    fireUviEvent(store, 'fail', updated || job);
    res.json({ ok: true, job: updated });
  }));

  app.post('/api/jobs/:id/requeue', wrap(async (req, res) => {
    const job = store.getJob(req.params.id);
    if (!job) return bad(res, 'Job not found', 404);
    if (job.status !== 'failed') return bad(res, `Job is ${job.status}, only failed jobs can be requeued`, 409);
    store.db.prepare(`UPDATE jobs SET status='queued', error=NULL, progress=0, node_id=NULL, started_at=NULL, completed_at=NULL WHERE id=?`).run(job.id);
    clearProgressTracking(job.id);
    res.json({ ok: true, job: store.getJob(job.id) });
  }));

  app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'API route not found' }));
  app.use((err, req, res, next) => {
    console.error('server error:', err.message);
    if (res.headersSent) return next(err);
    res.status(500).json({ ok: false, error: err.message || 'Internal server error' });
  });
  return app;
}
