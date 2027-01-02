import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getBuiltinPlugins, compilePlugin, pluginSummary, normalizeFlowDefinition, tvFlowDefinition, moviesFlowDefinition, musicQualityFlowDefinition } from '@processarr/core';

const SETTING_DEFAULTS = {
  serverName: 'processarr',
  profileSyncEnabled: 'true',
  scanIntervalSec: '30',
  reconcileIntervalSec: '300',
  importRoot: '/Media/processarr-import',
  arrBlackholeRoot: '/Media/arr-blackhole',
  definitionRevision: '0',
  uviNotifyEnabled: 'false',
  uviNotifyUrl: 'http://192.168.0.11:4820',
  uviNotifyToken: '',
  uviNotifyWorkUrl: 'http://192.168.0.11:4821',
  uviNotifyWorkToken: '',
  uviNotifyProgress: 'false'
};

export class Store {
  constructor(config) {
    this.config = config;
    fs.mkdirSync(config.dataDir, { recursive: true });
    this.dbPath = path.join(config.dataDir, 'processarr.db');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.initSchema();
    this.seed();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS apps (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL,
        base_url TEXT NOT NULL DEFAULT '', api_key TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1, import_path TEXT NOT NULL DEFAULT '',
        torrent_folder TEXT NOT NULL DEFAULT '', read_only INTEGER NOT NULL DEFAULT 1,
        last_tested_at TEXT, last_status TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS libraries (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, media_type TEXT NOT NULL,
        source_path TEXT NOT NULL, import_path TEXT NOT NULL DEFAULT '',
        arr_root_path TEXT NOT NULL DEFAULT '',
        flow_id TEXT NOT NULL DEFAULT '', arr_app_id TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1, profile_sync INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS flows (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        definition TEXT NOT NULL, builtin INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS plugins (
        id TEXT PRIMARY KEY, slug TEXT NOT NULL, name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'step',
        category TEXT NOT NULL DEFAULT 'Utility',
        code TEXT NOT NULL, inputs TEXT NOT NULL DEFAULT '[]', outputs TEXT NOT NULL DEFAULT '[]',
        builtin INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS nodes (
        id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'offline',
        paused INTEGER NOT NULL DEFAULT 0, gpu TEXT NOT NULL DEFAULT 'auto',
        concurrency INTEGER NOT NULL DEFAULT 1, ffmpeg_version TEXT NOT NULL DEFAULT '',
        last_heartbeat_at TEXT, current_job_id TEXT, stats TEXT NOT NULL DEFAULT '{}',
        config TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, library_id TEXT, flow_id TEXT, node_id TEXT,
        job_type TEXT NOT NULL DEFAULT 'scan', file_path TEXT NOT NULL,
        original_size INTEGER NOT NULL DEFAULT 0, final_path TEXT,
        final_size INTEGER NOT NULL DEFAULT 0, bytes_saved INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'queued', progress INTEGER NOT NULL DEFAULT 0,
        target TEXT NOT NULL DEFAULT '{}', variables TEXT NOT NULL DEFAULT '{}',
        error TEXT, logs TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL,
        started_at TEXT, completed_at TEXT, duration_ms INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS processed_files (
        file_path TEXT PRIMARY KEY, library_id TEXT, size INTEGER NOT NULL,
        mtime_ms INTEGER NOT NULL, job_id TEXT, processed_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS profile_events (
        id TEXT PRIMARY KEY, app_id TEXT, app_type TEXT, arr_item_id TEXT,
        item_title TEXT, file_path TEXT, profile_id TEXT, profile_name TEXT,
        current TEXT NOT NULL DEFAULT '{}', target TEXT NOT NULL DEFAULT '{}',
        action TEXT NOT NULL DEFAULT 'convert', status TEXT NOT NULL DEFAULT 'queued',
        detail TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_jobs_file ON jobs(file_path, status);
      CREATE INDEX IF NOT EXISTS idx_profile_events_status ON profile_events(status, updated_at);
    `);
    // Older databases created before Arr onboarding support need the Arr root path column.
    try { this.db.exec("ALTER TABLE libraries ADD COLUMN arr_root_path TEXT NOT NULL DEFAULT ''"); } catch (e) { /* column already exists */ }
    // Older databases created before plugin categories need the category column.
    try { this.db.exec("ALTER TABLE plugins ADD COLUMN category TEXT NOT NULL DEFAULT 'Utility'"); } catch (e) { /* column already exists */ }
  }

  seed() {
    const now = this.now();
    if (!this.getSetting('nodePairToken')) {
      this.setSetting('nodePairToken', crypto.randomBytes(24).toString('hex'));
    }
    for (const [key, value] of Object.entries(SETTING_DEFAULTS)) {
      if (!this.getSetting(key)) this.setSetting(key, value);
    }
    for (const builtin of getBuiltinPlugins()) {
      const existing = this.getPlugin(builtin.id);
      const category = builtin.category || 'Utility';
      if (!existing) {
        this.db.prepare(`INSERT INTO plugins (id, slug, name, description, kind, category, code, inputs, outputs, builtin, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).run(
          builtin.id, builtin.slug, builtin.name, builtin.description, builtin.kind, category, builtin.code,
          JSON.stringify(builtin.inputs), JSON.stringify(builtin.outputs), now, now
        );
      } else if (existing.builtin) {
        // Refresh built-in plugin definitions/categories when the shipped library changes.
        this.db.prepare(`UPDATE plugins SET slug=?, name=?, description=?, kind=?, category=?, code=?, inputs=?, outputs=?, updated_at=? WHERE id=?`).run(
          builtin.slug, builtin.name, builtin.description, builtin.kind, category, builtin.code,
          JSON.stringify(builtin.inputs), JSON.stringify(builtin.outputs), now, builtin.id
        );
      }
    }
    // Remove built-in plugins that were replaced by a newer shipped catalog (local plugins stay untouched).
    const currentBuiltinIds = new Set(getBuiltinPlugins().map((b) => b.id));
    let removedBuiltins = 0;
    for (const row of this.db.prepare('SELECT id FROM plugins WHERE builtin = 1').all()) {
      if (!currentBuiltinIds.has(row.id)) { this.db.prepare('DELETE FROM plugins WHERE id = ?').run(row.id); removedBuiltins += 1; }
    }
    if (removedBuiltins > 0) this.bumpRevision();
    const flowsPreExisting = this.listFlows().length > 0;
    if (!this.getFlow('flow_basic_copy')) {
      const definition = {
        name: 'Basic copy to import folder',
        description: 'Start -> copy the media file into the import folder -> end.',
        steps: [
          { id: 'step-start', pluginId: 'builtin-start', inputs: { label: '' }, note: '' },
          { id: 'step-copy', pluginId: 'builtin-copy', inputs: { destFolder: '{{library.importPath}}', mode: 'copy', overwrite: true, preserveSubfolders: false }, note: '' },
          { id: 'step-end', pluginId: 'builtin-end', inputs: {}, note: '' }
        ],
        layout: {
          'step-start': { x: 60, y: 80 },
          'step-copy': { x: 300, y: 80 },
          'step-end': { x: 540, y: 80 }
        },
        connections: [
          { id: 'conn-1', from: { stepId: 'step-start', output: 1 }, to: { stepId: 'step-copy' } },
          { id: 'conn-2', from: { stepId: 'step-copy', output: 1 }, to: { stepId: 'step-end' } }
        ]
      };
      this.db.prepare(`INSERT INTO flows (id, name, description, definition, builtin, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, 1, ?, ?)`).run('flow_basic_copy', definition.name, definition.description, JSON.stringify(definition), now, now);
    }
    // Library-specific flows: TV and Movies share the language-strip/HEVC behavior today,
    // while Music fits each file to the Lidarr artist quality profile.
    const isShippedLanguageTemplate = (definition) => {
      const steps = definition?.steps || [];
      const legacyIds = ['step-resolve', 'step-remove-audio', 'step-remove-subs-en', 'step-remove-subs-other'];
      const isLegacyTemplate = steps.length === 17 && legacyIds.every((id) => steps.some((s) => s.id === id && s.pluginId === 'builtin-tdarr-custom-function'));
      const isPluginOnlyTemplate = steps.length === 17
        && steps.some((s) => s.id === 'step-resolve' && s.pluginId === 'builtin-pa-arr-media-identity')
        && steps.some((s) => s.id === 'step-remove-audio' && s.pluginId === 'builtin-pa-keep-streams-by-language')
        && !steps.some((s) => s.id === 'step-health-in');
      const isHealthCheckTemplate = steps.length === 19
        && steps.some((s) => s.id === 'step-health-in' && s.pluginId === 'builtin-tdarr-run-health-check')
        && steps.some((s) => s.id === 'step-health-work' && s.pluginId === 'builtin-tdarr-run-health-check')
        && steps.some((s) => s.id === 'step-remove-audio' && s.pluginId === 'builtin-pa-keep-streams-by-language')
        && !steps.some((s) => s.id === 'step-check-codec');
      const isVideoBitrateHevcTemplate = steps.length === 24
        && steps.some((s) => s.id === 'step-check-codec')
        && steps.some((s) => s.id === 'step-bitrate-1080' && s.pluginId === 'builtin-tdarr-check-video-bitrate')
        && steps.some((s) => s.id === 'step-bitrate-4k' && s.pluginId === 'builtin-tdarr-check-video-bitrate');
      const isCurrentOverallBitrateTemplate = steps.length === 24
        && steps.some((s) => s.id === 'step-check-codec' && s.pluginId === 'builtin-tdarr-check-video-codec')
        && steps.some((s) => s.id === 'step-bitrate-1080' && s.pluginId === 'builtin-tdarr-check-overall-bitrate')
        && steps.some((s) => s.id === 'step-bitrate-4k' && s.pluginId === 'builtin-tdarr-check-overall-bitrate')
        && steps.some((s) => s.id === 'step-set-encoder' && s.pluginId === 'builtin-tdarr-ffmpeg-command-set-video-encoder');
      return isLegacyTemplate || isPluginOnlyTemplate || isHealthCheckTemplate || isVideoBitrateHevcTemplate || isCurrentOverallBitrateTemplate;
    };
    const insertFlow = (id, definition) => {
      this.db.prepare(`INSERT INTO flows (id, name, description, definition, builtin, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, 1, ?, ?)`).run(id, definition.name, definition.description, JSON.stringify(definition), now, now);
      return true;
    };
    const refreshShippedFlow = (id, definition) => {
      const existing = this.getFlow(id);
      if (!existing) return insertFlow(id, definition);
      const old = existing.definition || {};
      if (!isShippedLanguageTemplate(old)) return false; // leave user-edited flows untouched
      if (JSON.stringify(old) === JSON.stringify(definition) && existing.name === definition.name && existing.description === definition.description) return false;
      this.db.prepare('UPDATE flows SET name=?, description=?, definition=?, revision=?, updated_at=? WHERE id=?').run(
        definition.name, definition.description, JSON.stringify(definition), Number(existing.revision || 1) + 1, now, id);
      return true;
    };

    let flowChanged = false;
    if (refreshShippedFlow('flow_tv', tvFlowDefinition())) flowChanged = true;
    if (refreshShippedFlow('flow_movies', moviesFlowDefinition())) flowChanged = true;
    if (!this.getFlow('flow_music')) {
      const musicDefinition = musicQualityFlowDefinition();
      this.db.prepare(`INSERT INTO flows (id, name, description, definition, builtin, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, 1, ?, ?)`).run('flow_music', musicDefinition.name, musicDefinition.description, JSON.stringify(musicDefinition), now, now);
      flowChanged = true;
    }

    // Migrate the old single language-strip flow to per-library TV/Movies flows only when it is
    // still a shipped template. Reassign its libraries, then remove the legacy row when unused.
    const legacyLang = this.getFlow('flow_language_strip');
    if (legacyLang && isShippedLanguageTemplate(legacyLang.definition || {})) {
      const targetFor = (lib) => (lib.media_type === 'movies' ? 'flow_movies' : lib.media_type === 'music' ? 'flow_music' : 'flow_tv');
      const legacyLibs = this.listLibraries().filter((l) => l.flow_id === 'flow_language_strip');
      for (const lib of legacyLibs) {
        if (!this.getFlow(targetFor(lib))) continue;
        this.db.prepare('UPDATE libraries SET flow_id=?, updated_at=? WHERE id=?').run(targetFor(lib), now, lib.id);
        flowChanged = true;
      }
      const stillUsed = this.db.prepare('SELECT id FROM libraries WHERE flow_id = ? LIMIT 1').get('flow_language_strip');
      if (!stillUsed) {
        this.db.prepare('DELETE FROM flows WHERE id = ?').run('flow_language_strip');
        flowChanged = true;
      }
    }
    if (flowChanged && flowsPreExisting) this.bumpRevision();
  }

  now() { return new Date().toISOString(); }
  id(prefix) { return `${prefix}_${crypto.randomBytes(6).toString('hex')}`; }

  getSetting(key, fallback = '') {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : fallback;
  }

  setSetting(key, value) {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
    return value;
  }

  getSettings() {
    const out = { ...SETTING_DEFAULTS };
    for (const row of this.db.prepare('SELECT key, value FROM settings').all()) out[row.key] = row.value;
    out.nodePairToken = this.getSetting('nodePairToken');
    return out;
  }

  bumpRevision() {
    const next = Number(this.getSetting('definitionRevision', '0')) + 1;
    this.setSetting('definitionRevision', String(next));
    return next;
  }

  // Apps
  listApps() { return this.db.prepare('SELECT * FROM apps ORDER BY name').all(); }
  getApp(id) { return this.db.prepare('SELECT * FROM apps WHERE id = ?').get(id); }
  saveApp(id, input) {
    const now = this.now();
    const cur = id ? this.getApp(id) : null;
    const rec = {
      id: cur ? cur.id : (id || this.id('app')),
      name: String(input.name || cur?.name || '').trim(),
      type: String(input.type || cur?.type || 'radarr').toLowerCase(),
      base_url: String(input.baseUrl ?? cur?.base_url ?? '').trim().replace(/\/+$/, ''),
      api_key: String(input.apiKey ?? cur?.api_key ?? '').trim(),
      enabled: input.enabled !== undefined ? (input.enabled ? 1 : 0) : (cur?.enabled ?? 1),
      import_path: String(input.importPath ?? cur?.import_path ?? '').trim(),
      torrent_folder: String(input.torrentFolder ?? cur?.torrent_folder ?? '').trim(),
      read_only: input.readOnly !== undefined ? (input.readOnly ? 1 : 0) : (cur?.read_only ?? 1),
      last_tested_at: cur?.last_tested_at || null,
      last_status: cur?.last_status || null
    };
    if (!rec.name) throw new Error('App name is required');
    if (!['sonarr', 'radarr', 'lidarr'].includes(rec.type)) throw new Error('App type must be sonarr, radarr or lidarr');
    if (!rec.base_url) throw new Error('App base URL is required');
    if (!rec.api_key) throw new Error('App API key is required');
    if (cur) {
      this.db.prepare(`UPDATE apps SET name=?, type=?, base_url=?, api_key=?, enabled=?, import_path=?, torrent_folder=?, read_only=?, updated_at=? WHERE id=?`).run(
        rec.name, rec.type, rec.base_url, rec.api_key, rec.enabled, rec.import_path, rec.torrent_folder, rec.read_only, now, rec.id);
    } else {
      this.db.prepare(`INSERT INTO apps (id, name, type, base_url, api_key, enabled, import_path, torrent_folder, read_only, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
        rec.id, rec.name, rec.type, rec.base_url, rec.api_key, rec.enabled, rec.import_path, rec.torrent_folder, rec.read_only, now, now);
    }
    this.bumpRevision();
    return this.getApp(rec.id);
  }
  deleteApp(id) { this.db.prepare('DELETE FROM apps WHERE id = ?').run(id); this.bumpRevision(); }
  setAppStatus(id, status) {
    this.db.prepare('UPDATE apps SET last_status=?, last_tested_at=?, updated_at=? WHERE id=?').run(String(status).slice(0, 500), this.now(), this.now(), id);
  }

  // Libraries
  listLibraries() { return this.db.prepare('SELECT * FROM libraries ORDER BY name').all(); }
  getLibrary(id) { return this.db.prepare('SELECT * FROM libraries WHERE id = ?').get(id); }
  saveLibrary(id, input) {
    const now = this.now();
    const cur = id ? this.getLibrary(id) : null;
    const rec = {
      id: cur ? cur.id : (id || this.id('lib')),
      name: String(input.name || cur?.name || '').trim(),
      media_type: String(input.mediaType || cur?.media_type || 'movies').toLowerCase(),
      source_path: String(input.sourcePath ?? cur?.source_path ?? '').trim(),
      import_path: String(input.importPath ?? cur?.import_path ?? this.getSetting('importRoot', '')).trim(),
      arr_root_path: String(input.arrRootPath ?? cur?.arr_root_path ?? '').trim(),
      flow_id: String(input.flowId ?? cur?.flow_id ?? '').trim(),
      arr_app_id: String(input.arrAppId ?? cur?.arr_app_id ?? '').trim(),
      enabled: input.enabled !== undefined ? (input.enabled ? 1 : 0) : (cur?.enabled ?? 1),
      profile_sync: input.profileSync !== undefined ? (input.profileSync ? 1 : 0) : (cur?.profile_sync ?? 1)
    };
    if (!rec.name) throw new Error('Library name is required');
    if (!['tv', 'movies', 'music'].includes(rec.media_type)) throw new Error('Library media type must be tv, movies or music');
    if (!rec.source_path) throw new Error('Library source path is required');
    if (!rec.flow_id) throw new Error('Library flow is required');
    if (!this.getFlow(rec.flow_id)) throw new Error('Selected flow does not exist');
    if (cur) {
      this.db.prepare(`UPDATE libraries SET name=?, media_type=?, source_path=?, import_path=?, arr_root_path=?, flow_id=?, arr_app_id=?, enabled=?, profile_sync=?, updated_at=? WHERE id=?`).run(
        rec.name, rec.media_type, rec.source_path, rec.import_path, rec.arr_root_path, rec.flow_id, rec.arr_app_id, rec.enabled, rec.profile_sync, now, rec.id);
    } else {
      this.db.prepare(`INSERT INTO libraries (id, name, media_type, source_path, import_path, arr_root_path, flow_id, arr_app_id, enabled, profile_sync, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        rec.id, rec.name, rec.media_type, rec.source_path, rec.import_path, rec.arr_root_path, rec.flow_id, rec.arr_app_id, rec.enabled, rec.profile_sync, now, now);
    }
    this.bumpRevision();
    return this.getLibrary(rec.id);
  }
  deleteLibrary(id) { this.db.prepare('DELETE FROM libraries WHERE id = ?').run(id); this.bumpRevision(); }

  // Plugins
  rowToPlugin(row) {
    if (!row) return null;
    let inputs = []; let outputs = [];
    try { inputs = JSON.parse(row.inputs || '[]'); } catch (e) {}
    try { outputs = JSON.parse(row.outputs || '[]'); } catch (e) {}
    let category = row.category || '';
    if (!category) {
      try { category = compilePlugin(row.code).category; } catch (e) { category = 'Utility'; }
    }
    return { ...row, builtin: !!row.builtin, category, inputs, outputs };
  }
  listPlugins() {
    return this.db.prepare('SELECT * FROM plugins ORDER BY builtin DESC, name').all().map((r) => this.rowToPlugin(r));
  }
  getPlugin(id) {
    return this.rowToPlugin(this.db.prepare('SELECT * FROM plugins WHERE id = ?').get(id));
  }
  saveLocalPlugin(input) {
    const meta = compilePlugin(String(input.code || ''));
    const now = this.now();
    const id = input.id && !this.getPlugin(input.id) ? input.id : this.id('plg');
    const existing = input.id ? this.getPlugin(input.id) : null;
    if (existing?.builtin) throw new Error('Built-in plugins cannot be modified');
    const slug = String(input.slug || existing?.slug || meta.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).slice(0, 60) || 'plugin';
    const name = String(input.name || meta.name);
    const description = String(meta.description || input.description || '');
    if (existing) {
      this.db.prepare('UPDATE plugins SET slug=?, name=?, description=?, kind=?, category=?, code=?, inputs=?, outputs=?, updated_at=? WHERE id=?').run(
        slug, name, description, meta.kind, meta.category, String(input.code), JSON.stringify(meta.inputs), JSON.stringify(meta.outputs), now, existing.id);
    } else {
      this.db.prepare('INSERT INTO plugins (id, slug, name, description, kind, category, code, inputs, outputs, builtin, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,0,?,?)').run(
        id, slug, name, description, meta.kind, meta.category, String(input.code), JSON.stringify(meta.inputs), JSON.stringify(meta.outputs), now, now);
    }
    this.bumpRevision();
    return this.getPlugin(existing ? existing.id : id);
  }
  deletePlugin(id) {
    const p = this.getPlugin(id);
    if (!p) throw new Error('Plugin not found');
    if (p.builtin) throw new Error('Built-in plugins cannot be deleted');
    const flows = this.listFlows();
    for (const f of flows) {
      const def = JSON.parse(f.definition || '{}');
      if ((def.steps || []).some((s) => s.pluginId === id)) throw new Error(`Plugin is used by flow "${f.name}"`);
    }
    this.db.prepare('DELETE FROM plugins WHERE id = ?').run(id);
    this.bumpRevision();
  }

  // Flows
  rowToFlow(row) {
    if (!row) return null;
    let definition = { name: row.name, description: row.description, steps: [] };
    try { definition = JSON.parse(row.definition); } catch (e) {}
    try { definition = normalizeFlowDefinition(definition); } catch (e) { /* legacy/corrupt definitions are surfaced by validation later */ }
    return { ...row, builtin: !!row.builtin, definition };
  }
  listFlows() { return this.db.prepare('SELECT * FROM flows ORDER BY name').all().map((r) => this.rowToFlow(r)); }
  getFlow(id) { return this.rowToFlow(this.db.prepare('SELECT * FROM flows WHERE id = ?').get(id)); }
  saveFlow(id, definition) {
    const now = this.now();
    const cur = id ? this.getFlow(id) : null;
    if (id && !cur) throw new Error('Flow not found');
    const normalizedInput = normalizeFlowDefinition({
      name: definition?.name || cur?.name || '',
      description: definition?.description || '',
      steps: Array.isArray(definition?.steps) ? definition.steps : [],
      layout: definition?.layout || {},
      ...(definition && Array.isArray(definition.connections) ? { connections: definition.connections } : {})
    });
    const flowId = cur ? cur.id : (id || this.id('flow'));
    const definitionJson = JSON.stringify(normalizedInput);
    if (cur) {
      this.db.prepare('UPDATE flows SET name=?, description=?, definition=?, revision=?, updated_at=? WHERE id=?').run(
        normalizedInput.name, normalizedInput.description, definitionJson, Number(cur.revision || 1) + 1, now, flowId);
    } else {
      this.db.prepare(`INSERT INTO flows (id, name, description, definition, builtin, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, 1, ?, ?)`).run(flowId, normalizedInput.name, normalizedInput.description, definitionJson, now, now);
    }
    const saved = this.getFlow(flowId);
    this.bumpRevision();
    return saved;
  }
  deleteFlow(id) {
    const flow = this.getFlow(id);
    if (!flow) throw new Error('Flow not found');
    const users = this.listLibraries().filter((l) => l.flow_id === id);
    if (users.length) throw new Error(`Flow is used by library "${users[0].name}"`);
    this.db.prepare('DELETE FROM flows WHERE id = ?').run(id);
    this.bumpRevision();
  }

  // Nodes
  listNodes() { return this.db.prepare('SELECT * FROM nodes ORDER BY name').all(); }
  getNode(id) { return this.db.prepare('SELECT * FROM nodes WHERE id = ?').get(id); }
  getNodeByName(name) { return this.db.prepare('SELECT * FROM nodes WHERE name = ?').get(name); }
  registerNode({ name, gpu, concurrency, ffmpegVersion, version, config }) {
    const now = this.now();
    const existing = this.getNodeByName(name);
    const id = existing ? existing.id : this.id('node');
    if (existing) {
      this.db.prepare(`UPDATE nodes SET status='online', gpu=?, concurrency=?, ffmpeg_version=?, last_heartbeat_at=?, config=?, updated_at=? WHERE id=?`).run(
        String(gpu || 'auto'), Number(concurrency) || 1, String(ffmpegVersion || ''), now, JSON.stringify(config || {}), now, id);
    } else {
      this.db.prepare(`INSERT INTO nodes (id, name, status, paused, gpu, concurrency, ffmpeg_version, last_heartbeat_at, stats, config, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, String(name), 'online', 0, String(gpu || 'auto'), Number(concurrency) || 1, String(ffmpegVersion || ''), now, '{}', JSON.stringify(config || {}), now, now);
    }
    return this.getNode(id);
  }
  heartbeatNode(nodeId, info) {
    const now = this.now();
    const cur = this.getNode(nodeId);
    if (!cur) return null;
    this.db.prepare(`UPDATE nodes SET status=?, paused=?, gpu=?, concurrency=?, ffmpeg_version=?, last_heartbeat_at=?, current_job_id=?, stats=?, updated_at=? WHERE id=?`).run(
      info.paused ? 'paused' : 'online', info.paused ? 1 : 0, String(info.gpu || cur.gpu || 'auto'), Number(info.concurrency) || cur.concurrency || 1,
      String(info.ffmpegVersion || cur.ffmpeg_version || ''), now, info.currentJobId || null, JSON.stringify(info.stats || {}), now, nodeId);
    return this.getNode(nodeId);
  }

  // Jobs
  rowToJob(row) {
    if (!row) return null;
    let target = {}; let variables = {}; let logs = [];
    try { target = JSON.parse(row.target || '{}'); } catch (e) {}
    try { variables = JSON.parse(row.variables || '{}'); } catch (e) {}
    try { logs = JSON.parse(row.logs || '[]'); } catch (e) {}
    return { ...row, target, variables, logs };
  }
  listJobs(limit = 100) { return this.db.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?').all(Number(limit) || 100).map((r) => this.rowToJob(r)); }
  getJob(id) { return this.rowToJob(this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id)); }
  createJob({ library, filePath, sizeBytes, jobType = 'scan', target = {}, variables = {} }) {
    const active = this.db.prepare(`SELECT id FROM jobs WHERE file_path = ? AND status IN ('queued','running') LIMIT 1`).get(filePath);
    if (active) return { job: this.getJob(active.id), created: false };
    const now = this.now();
    const id = this.id('job');
    this.db.prepare(`INSERT INTO jobs (id, library_id, flow_id, job_type, file_path, original_size, status, target, variables, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      id, library?.id || null, library?.flow_id || null, jobType, filePath, Number(sizeBytes) || 0, 'queued', JSON.stringify(target || {}), JSON.stringify(variables || {}), now);
    return { job: this.getJob(id), created: true };
  }
  claimNextJob(nodeId) {
    const row = this.db.prepare(`SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1`).get();
    if (!row) return null;
    const now = this.now();
    const res = this.db.prepare(`UPDATE jobs SET status='running', node_id=?, started_at=?, progress=0 WHERE id=? AND status='queued'`).run(nodeId, now, row.id);
    if (!res.changes) return null;
    return this.getJob(row.id);
  }
  updateJobProgress(id, progress) {
    this.db.prepare('UPDATE jobs SET progress=? WHERE id=? AND status=\'running\'').run(Math.max(0, Math.min(100, Number(progress) || 0)), id);
  }
  appendJobLog(id, line) {
    const job = this.getJob(id);
    if (!job) return;
    const logs = job.logs.slice(-400);
    logs.push(String(line).slice(0, 1000));
    this.db.prepare('UPDATE jobs SET logs=? WHERE id=?').run(JSON.stringify(logs), id);
  }
  completeJob(id, { finalPath, finalSize, bytesSaved, durationMs, logs, variables }) {
    const job = this.getJob(id);
    if (!job) return null;
    const now = this.now();
    const saved = Number(bytesSaved ?? Math.max(0, Number(job.original_size) - Number(finalSize || 0))) || 0;
    this.db.prepare(`UPDATE jobs SET status='success', progress=100, final_path=?, final_size=?, bytes_saved=?, duration_ms=?, logs=?, variables=?, completed_at=? WHERE id=?`).run(
      String(finalPath || ''), Number(finalSize) || 0, saved, Number(durationMs) || 0, JSON.stringify(logs || job.logs || []), JSON.stringify(variables || job.variables || {}), now, id);
    if (job.library_id) {
      const lib = this.getLibrary(job.library_id);
      if (lib && finalPath) {
        try {
          const st = fs.statSync(finalPath);
          const source = job.file_path;
          let srcStat = null;
          try { srcStat = fs.statSync(source); } catch (e) {}
          this.db.prepare(`INSERT INTO processed_files (file_path, library_id, size, mtime_ms, job_id, processed_at) VALUES (?,?,?,?,?,?)
            ON CONFLICT(file_path) DO UPDATE SET library_id=excluded.library_id, size=excluded.size, mtime_ms=excluded.mtime_ms, job_id=excluded.job_id, processed_at=excluded.processed_at`).run(
            source, lib.id, srcStat ? srcStat.size : Number(job.original_size) || 0, srcStat ? Math.round(srcStat.mtimeMs) : 0, id, now);
        } catch (e) {
          this.db.prepare(`INSERT INTO processed_files (file_path, library_id, size, mtime_ms, job_id, processed_at) VALUES (?,?,?,?,?,?)
            ON CONFLICT(file_path) DO UPDATE SET job_id=excluded.job_id, processed_at=excluded.processed_at`).run(
            job.file_path, lib.id, Number(job.original_size) || 0, 0, id, now);
        }
      }
    }
    return this.getJob(id);
  }
  failJob(id, error, logs, durationMs) {
    const now = this.now();
    this.db.prepare(`UPDATE jobs SET status='failed', error=?, logs=?, duration_ms=?, completed_at=? WHERE id=?`).run(
      String(error || 'Job failed').slice(0, 2000), JSON.stringify(logs || []), Number(durationMs) || 0, now, id);
    return this.getJob(id);
  }
  dashboardStats() {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const outcomes = { success: 0, failed: 0, skipped: 0, total: 0 };
    for (const row of this.db.prepare(`SELECT status, COUNT(*) AS c FROM jobs WHERE completed_at >= ? GROUP BY status`).all(since)) {
      if (row.status in outcomes) outcomes[row.status] = Number(row.c);
      outcomes.total += Number(row.c);
    }
    const saved = this.db.prepare(`SELECT COALESCE(SUM(bytes_saved),0) AS s FROM jobs WHERE status = 'success' AND completed_at >= ?`).get(since)?.s || 0;
    const active = this.db.prepare(`SELECT COUNT(*) AS c FROM jobs WHERE status IN ('queued','running')`).get()?.c || 0;
    const nodes = this.listNodes();
    const online = nodes.filter((n) => this.nodeOnline(n)).length;
    const recent = this.listJobs(10);
    const profileActions = this.db.prepare(`SELECT status, COUNT(*) AS c FROM profile_events GROUP BY status`).all();
    return {
      outcomes24h: outcomes,
      spaceSaved24hBytes: Number(saved),
      activeJobs: Number(active),
      nodesOnline: online,
      nodesTotal: nodes.length,
      libraries: this.listLibraries().length,
      recentJobs: recent,
      nodes,
      profileActions: Object.fromEntries(profileActions.map((r) => [r.status, Number(r.c)]))
    };
  }
  nodeOnline(node) {
    if (!node || !node.last_heartbeat_at) return false;
    return Date.now() - Date.parse(node.last_heartbeat_at) < 30000;
  }

  // Profile events
  listProfileEvents(limit = 200) {
    return this.db.prepare('SELECT * FROM profile_events ORDER BY updated_at DESC LIMIT ?').all(Number(limit) || 200).map((r) => ({
      ...r, current: safeJson(r.current), target: safeJson(r.target)
    }));
  }
  findActiveProfileEvent({ appId, filePath, action, target }) {
    const row = this.db.prepare(`SELECT * FROM profile_events WHERE app_id=? AND file_path=? AND action=? AND target=? AND status IN ('queued','needs_local_access','needs_library','search_sent','search_failed') ORDER BY updated_at DESC LIMIT 1`).get(
      String(appId || ''), String(filePath || ''), String(action || 'convert'), JSON.stringify(target || {})
    );
    return row ? { ...row, current: safeJson(row.current), target: safeJson(row.target) } : null;
  }
  upsertProfileEvent(event) {
    const now = this.now();
    const existing = this.db.prepare(`SELECT * FROM profile_events WHERE app_id=? AND file_path=? AND action=? AND target=? AND status IN ('queued','needs_local_access','needs_library','search_sent','search_failed','converted') AND updated_at >= ? ORDER BY updated_at DESC LIMIT 1`).get(
      String(event.appId || ''), String(event.filePath || ''), String(event.action || 'convert'), JSON.stringify(event.target || {}), new Date(Date.now() - 24 * 3600 * 1000).toISOString()
    );
    if (existing) {
      this.db.prepare('UPDATE profile_events SET current=?, profile_id=?, profile_name=?, status=?, detail=?, updated_at=? WHERE id=?').run(
        JSON.stringify(event.current || {}), String(event.profileId || existing.profile_id || ''), String(event.profileName || existing.profile_name || ''),
        String(event.status || existing.status), String(event.detail || ''), now, existing.id);
      return { ...existing, id: existing.id, status: String(event.status || existing.status), detail: String(event.detail || ''), updated: true };
    }
    const id = this.id('pe');
    this.db.prepare(`INSERT INTO profile_events (id, app_id, app_type, arr_item_id, item_title, file_path, profile_id, profile_name, current, target, action, status, detail, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, String(event.appId || ''), String(event.appType || ''), String(event.arrItemId || ''), String(event.itemTitle || ''),
      String(event.filePath || ''), String(event.profileId || ''), String(event.profileName || ''),
      JSON.stringify(event.current || {}), JSON.stringify(event.target || {}), String(event.action || 'convert'), String(event.status || 'queued'), String(event.detail || ''), now, now
    );
    return this.db.prepare('SELECT * FROM profile_events WHERE id=?').get(id);
  }
  setProfileEventStatus(id, status, detail) {
    this.db.prepare('UPDATE profile_events SET status=?, detail=?, updated_at=? WHERE id=?').run(String(status), String(detail || ''), this.now(), id);
  }

  definitionsPayload() {
    const flows = this.listFlows().map((f) => ({ id: f.id, name: f.name, description: f.description, revision: f.revision, definition: f.definition }));
    const plugins = this.listPlugins().map((p) => ({ id: p.id, name: p.name, description: p.description, category: p.category, kind: p.kind, builtin: p.builtin, code: p.code, inputs: p.inputs, outputs: p.outputs }));
    const apps = this.listApps().map((a) => ({ id: a.id, name: a.name, type: a.type, base_url: a.base_url, api_key: a.api_key, import_path: a.import_path, enabled: a.enabled }));
    return { revision: Number(this.getSetting('definitionRevision', '0')), flows, plugins, libraries: this.listLibraries(), apps, settings: this.publicSettings() };
  }
  publicSettings() {
    const s = this.getSettings();
    return {
      serverName: s.serverName, profileSyncEnabled: s.profileSyncEnabled === 'true' || s.profileSyncEnabled === true,
      scanIntervalSec: Number(s.scanIntervalSec) || 30, reconcileIntervalSec: Number(s.reconcileIntervalSec) || 300,
      importRoot: s.importRoot, arrBlackholeRoot: s.arrBlackholeRoot, definitionRevision: Number(s.definitionRevision) || 0,
      nodePairToken: s.nodePairToken,
      uviNotifyEnabled: s.uviNotifyEnabled === 'true' || s.uviNotifyEnabled === true,
      uviNotifyUrl: s.uviNotifyUrl || '',
      uviNotifyTokenSet: !!s.uviNotifyToken,
      uviNotifyWorkUrl: s.uviNotifyWorkUrl || '',
      uviNotifyWorkTokenSet: !!s.uviNotifyWorkToken,
      uviNotifyProgress: s.uviNotifyProgress === 'true' || s.uviNotifyProgress === true
    };
  }
  close() { try { this.db.close(); } catch (e) {} }
}

function safeJson(value) {
  try { return JSON.parse(value || '{}'); } catch (e) { return {}; }
}
