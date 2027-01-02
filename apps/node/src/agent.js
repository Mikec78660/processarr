import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runFlow } from '@processarr/core';

export const NODE_VERSION = '0.1.0-dev';
export const GPU_OPTIONS = [
  { value: 'auto', label: 'Auto detect' },
  { value: 'qsv', label: 'Intel Quick Sync (QSV)' },
  { value: 'nvenc', label: 'NVIDIA NVENC' },
  { value: 'vaapi', label: 'VAAPI (AMD/Intel)' },
  { value: 'amf', label: 'AMD AMF' },
  { value: 'cpu', label: 'CPU (software x264/x265)' }
];

function detectFfmpeg(bin) {
  try {
    const out = spawnSync(String(bin || 'ffmpeg'), ['-version'], { encoding: 'utf8', timeout: 5000 });
    if (out.status !== 0 || !out.stdout) return { path: bin, version: 'not found' };
    const first = String(out.stdout).split('\n')[0].trim();
    return { path: bin, version: first.slice(0, 200) };
  } catch (e) {
    return { path: bin, version: 'not found' };
  }
}

export class NodeAgent {
  constructor(bootstrap) {
    this.bootstrap = bootstrap;
    this.dataDir = bootstrap.dataDir;
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.settingsPath = path.join(this.dataDir, 'node-config.json');
    this.settings = {
      name: bootstrap.name,
      serverUrl: bootstrap.serverUrl,
      token: bootstrap.token,
      gpu: bootstrap.gpu,
      concurrency: bootstrap.concurrency
    };
    this.loadPersistedSettings();
    this.ffmpegInfo = detectFfmpeg(bootstrap.ffmpeg);
    this.paused = false;
    this.connected = false;
    this.connectionState = 'unpaired';
    this.nodeId = null;
    this.revision = -1;
    this.definitions = null;
    this.serverName = '';
    this.lastError = '';
    this.activeJobs = new Map();
    this.jobHistory = [];
    this.stats = { jobsCompleted: 0, jobsFailed: 0, jobsToday: 0, bytesSavedToday: 0, day: new Date().toISOString().slice(0, 10), lastJobAt: null };
    this.timer = null;
    this.ticking = false;
    this.pollMs = bootstrap.pollMs || 2000;
  }

  loadPersistedSettings() {
    if (!fs.existsSync(this.settingsPath)) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8'));
      if (saved && typeof saved === 'object') {
        for (const key of ['name', 'serverUrl', 'token', 'gpu', 'concurrency']) {
          if (saved[key] !== undefined) this.settings[key] = saved[key];
        }
      }
    } catch (e) { /* ignore corrupt settings file; WebUI will save fresh */ }
    this.settings.serverUrl = String(this.settings.serverUrl || '').trim().replace(/\/+$/, '');
    this.settings.token = String(this.settings.token || '').trim();
    this.settings.gpu = String(this.settings.gpu || 'auto');
    this.settings.concurrency = Math.max(1, Number(this.settings.concurrency) || 1);
  }

  saveSettings() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.settingsPath, JSON.stringify({
      name: this.settings.name, serverUrl: this.settings.serverUrl, token: this.settings.token,
      gpu: this.settings.gpu, concurrency: this.settings.concurrency
    }, null, 2));
  }

  async updateSettings(partial = {}) {
    const old = { ...this.settings };
    if (partial.name !== undefined) this.settings.name = String(partial.name || '').trim() || old.name;
    if (partial.serverUrl !== undefined) this.settings.serverUrl = String(partial.serverUrl || '').trim().replace(/\/+$/, '');
    if (partial.token !== undefined) this.settings.token = String(partial.token || '').trim();
    if (partial.gpu !== undefined) this.settings.gpu = GPU_OPTIONS.some((g) => g.value === partial.gpu) ? partial.gpu : 'auto';
    if (partial.concurrency !== undefined) this.settings.concurrency = Math.max(1, Math.min(32, Number(partial.concurrency) || 1));
    const serverChanged = old.serverUrl !== this.settings.serverUrl || old.token !== this.settings.token || old.name !== this.settings.name;
    if (serverChanged) {
      this.nodeId = null;
      this.revision = -1;
      this.definitions = null;
      this.connected = false;
      this.connectionState = 'connecting';
      this.serverName = '';
    }
    this.saveSettings();
    await this.tick();
    return this.statusPayload();
  }

  async setPaused(paused) {
    this.paused = !!paused;
    await this.tick();
    return this.statusPayload();
  }

  async start() {
    await this.tick();
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, this.pollMs);
    this.timer.unref?.();
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      this.rollStatsDay();
      await this.syncWithServer();
      if (this.connected && !this.paused) await this.claimJobs();
    } catch (e) {
      this.lastError = e.message;
      this.connected = false;
      this.connectionState = this.settings.serverUrl && this.settings.token ? 'error' : 'unpaired';
    } finally {
      this.ticking = false;
    }
  }

  rollStatsDay() {
    const today = new Date().toISOString().slice(0, 10);
    if (this.stats.day !== today) {
      this.stats.day = today;
      this.stats.jobsToday = 0;
      this.stats.bytesSavedToday = 0;
    }
  }

  async serverFetch(endpoint, method = 'GET', body, timeoutMs = 15000) {
    if (!this.settings.serverUrl || !this.settings.token) throw new Error('Node is not paired with a server');
    const res = await fetch(`${this.settings.serverUrl}${endpoint}`, {
      method,
      headers: { 'x-node-token': this.settings.token, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs)
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
    if (!res.ok) {
      const err = new Error(`Server ${res.status} ${endpoint}: ${json?.error || json?.message || text || res.statusText}`);
      err.status = res.status;
      throw err;
    }
    return json;
  }

  async syncWithServer() {
    if (!this.settings.serverUrl || !this.settings.token) {
      this.connected = false;
      this.connectionState = 'unpaired';
      return;
    }
    const currentJobId = Array.from(this.activeJobs.keys())[0] || null;
    let revision = this.revision;
    if (!this.nodeId) {
      const reg = await this.serverFetch('/api/node/register', 'POST', {
        name: this.settings.name, token: this.settings.token, gpu: this.settings.gpu,
        concurrency: this.settings.concurrency, ffmpegVersion: this.ffmpegInfo.version, version: NODE_VERSION,
        config: this.publicConfig()
      }, 12000);
      if (!reg?.nodeId) throw new Error('Server did not return a node id');
      this.nodeId = reg.nodeId;
      revision = Number(reg.revision ?? 0);
      this.serverName = reg.serverName || '';
      this.connected = true;
      this.connectionState = 'online';
      this.lastError = '';
    } else {
      try {
        const hb = await this.serverFetch('/api/node/heartbeat', 'POST', {
          token: this.settings.token, nodeId: this.nodeId, name: this.settings.name, paused: this.paused,
          gpu: this.settings.gpu, concurrency: this.settings.concurrency, ffmpegVersion: this.ffmpegInfo.version,
          version: NODE_VERSION, currentJobId, stats: this.snapshotStats(), config: this.publicConfig()
        }, 12000);
        revision = Number(hb?.revision ?? this.revision);
        this.serverName = hb?.serverName || this.serverName;
        this.connected = true;
        this.connectionState = this.paused ? 'paused' : 'online';
        this.lastError = '';
      } catch (e) {
        if (e.status === 404) {
          this.nodeId = null;
          this.revision = -1;
          this.definitions = null;
          this.connected = false;
          this.connectionState = 'connecting';
          return;
        }
        throw e;
      }
    }
    if (!this.definitions || revision !== this.revision) {
      const defs = await this.serverFetch('/api/node/definitions', 'GET', undefined, 15000);
      this.definitions = defs;
      this.revision = Number(defs.revision ?? revision);
    }
  }

  async claimJobs() {
    for (let i = 0; i < 8; i += 1) {
      if (this.activeJobs.size >= this.settings.concurrency) break;
      const resp = await this.serverFetch('/api/node/claim', 'POST', { token: this.settings.token, nodeId: this.nodeId }, 12000);
      const job = resp?.job;
      if (!job) break;
      const entry = {
        jobId: job.id, filePath: job.file_path, flowId: job.flow_id, libraryId: job.library_id,
        jobType: job.job_type, target: job.target, progress: 0, startedAt: new Date().toISOString(),
        logs: [], error: '', step: '', lastPostAt: 0, pendingLogs: []
      };
      this.activeJobs.set(job.id, entry);
      this.runJob(job, entry).catch((e) => this.finishJobFailure(job, entry, e));
    }
  }

  async postProgress(job, entry, force = false) {
    const now = Date.now();
    if (!force && now - entry.lastPostAt < 750 && entry.pendingLogs.length < 8) return;
    entry.lastPostAt = now;
    const logLine = entry.pendingLogs.length ? entry.pendingLogs.join('\n') : undefined;
    entry.pendingLogs = [];
    try {
      await this.serverFetch(`/api/node/jobs/${job.id}/progress`, 'POST', {
        token: this.settings.token, nodeId: this.nodeId, progress: entry.progress, log: logLine
      }, 10000);
    } catch (e) { /* progress reporting is best-effort */ }
  }

  async runJob(job, entry) {
    const defs = this.definitions;
    if (!defs) throw new Error('Node has no definitions synced from server');
    const pluginById = new Map((defs.plugins || []).map((p) => [p.id, p]));
    const flow = (defs.flows || []).find((f) => f.id === job.flow_id);
    if (!flow) throw new Error(`Flow ${job.flow_id} not found in server definitions`);
    const library = (defs.libraries || []).find((l) => l.id === job.library_id) || null;
    const app = library?.arr_app_id ? ((defs.apps || []).find((a) => a.id === library.arr_app_id) || null) : null;
    const lookup = (id) => pluginById.get(id);
    const started = Date.now();
    const result = await runFlow({
      flow: flow.definition,
      plugins: lookup,
      filePath: job.file_path,
      librarySourcePath: library?.source_path || '',
      libraryImportPath: library?.import_path || '',
      library,
      app,
      variables: job.variables || {},
      jobId: job.id,
      notify: job.notify || null,
      onProgress: (pct) => {
        entry.progress = pct;
        this.postProgress(job, entry).catch(() => {});
      },
      onLog: (line) => {
        entry.logs.push(line);
        if (entry.logs.length > 200) entry.logs = entry.logs.slice(-200);
        entry.pendingLogs.push(line);
        if (/^Step /.test(line)) entry.step = line;
        this.postProgress(job, entry).catch(() => {});
      }
    });
    const durationMs = Date.now() - started;
    try {
      await this.serverFetch(`/api/node/jobs/${job.id}/complete`, 'POST', {
        token: this.settings.token, nodeId: this.nodeId,
        result: {
          finalPath: result.finalPath, finalSize: result.finalSize, bytesSaved: result.bytesSaved,
          durationMs, logs: result.logs, variables: result.variables
        }
      }, 20000);
      entry.progress = 100;
      entry.status = 'success';
      this.recordJobSuccess(result, entry);
    } catch (e) {
      entry.error = e.message;
      entry.status = 'failed';
      this.recordJobFailure(entry);
      this.lastError = e.message;
    } finally {
      this.activeJobs.delete(job.id);
      this.pushHistory(entry);
      entry.logs = entry.logs.slice(-20);
    }
  }

  async finishJobFailure(job, entry, error) {
    const durationMs = entry.startedAt ? Date.now() - Date.parse(entry.startedAt) : 0;
    entry.error = error.message;
    entry.status = 'failed';
    entry.logs.push(`Job failed: ${error.message}`);
    try {
      await this.serverFetch(`/api/node/jobs/${job.id}/fail`, 'POST', {
        token: this.settings.token, nodeId: this.nodeId, error: error.message, logs: error.logs || entry.logs, durationMs
      }, 15000);
    } catch (e) { /* recorded locally */ }
    this.activeJobs.delete(job.id);
    this.recordJobFailure(entry);
    this.pushHistory(entry);
  }

  recordJobSuccess(result, entry) {
    this.stats.jobsCompleted += 1;
    this.stats.jobsToday += 1;
    this.stats.bytesSavedToday += Number(result.bytesSaved) || 0;
    this.stats.lastJobAt = new Date().toISOString();
    this.lastError = '';
  }

  recordJobFailure(entry) {
    this.stats.jobsFailed += 1;
    this.lastError = entry.error || 'Job failed';
  }

  pushHistory(entry) {
    this.jobHistory.unshift({
      jobId: entry.jobId, filePath: entry.filePath, status: entry.status || 'failed',
      progress: entry.progress, startedAt: entry.startedAt, finishedAt: new Date().toISOString(),
      error: entry.error || '', logs: entry.logs.slice(-20)
    });
    this.jobHistory = this.jobHistory.slice(0, 20);
  }

  snapshotStats() {
    return {
      jobsCompleted: this.stats.jobsCompleted, jobsFailed: this.stats.jobsFailed,
      jobsToday: this.stats.jobsToday, bytesSavedToday: this.stats.bytesSavedToday,
      activeJobs: this.activeJobs.size, lastJobAt: this.stats.lastJobAt
    };
  }

  publicConfig() {
    return { name: this.settings.name, gpu: this.settings.gpu, concurrency: this.settings.concurrency, ffmpeg: this.ffmpegInfo.version };
  }

  statusPayload() {
    return {
      ok: true,
      name: this.settings.name,
      version: NODE_VERSION,
      paused: this.paused,
      connected: this.connected,
      connectionState: this.connectionState,
      nodeId: this.nodeId,
      revision: this.revision,
      serverUrl: this.settings.serverUrl,
      serverName: this.serverName,
      token: this.settings.token,
      gpu: this.settings.gpu,
      concurrency: this.settings.concurrency,
      gpuOptions: GPU_OPTIONS,
      ffmpeg: this.ffmpegInfo,
      stats: { ...this.snapshotStats() },
      activeJobs: Array.from(this.activeJobs.values()).map((e) => ({
        jobId: e.jobId, filePath: e.filePath, jobType: e.jobType, target: e.target,
        progress: e.progress, startedAt: e.startedAt, step: e.step, logs: e.logs.slice(-40)
      })),
      recentJobs: this.jobHistory,
      lastError: this.lastError
    };
  }
}
