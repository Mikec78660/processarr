import fs from 'node:fs';
import path from 'node:path';
import {
  arrApiBase, arrGet, arrPost, arrPut, provisionBlackhole
} from './arr.js';
import { walkMediaFiles } from './scanner.js';

const APP_MEDIA = {
  sonarr: { mediaType: 'tv', label: 'TV' },
  radarr: { mediaType: 'movies', label: 'Movies' },
  lidarr: { mediaType: 'music', label: 'Music' }
};

function fieldValue(obj, name) {
  const field = (obj.fields || []).find((f) => f.name === name);
  return field ? field.value : undefined;
}

function trimSlash(value) {
  return String(value || '').replace(/\/+$/, '');
}

function withTrailingSlash(value) {
  const v = trimSlash(value);
  return v ? `${v}/` : v;
}

function ensureDir(dir) {
  if (!dir) return false;
  fs.mkdirSync(dir, { recursive: true, mode: 0o777 });
  try { fs.chmodSync(dir, 0o777); } catch (e) { /* mount may not allow chmod */ }
  return true;
}

function chooseRootFolder(roots) {
  const paths = (roots || []).map((r) => trimSlash(r?.path)).filter(Boolean);
  if (!paths.length) return null;
  const nonArchive = paths.filter((p) => !/(^|\/)archive$/i.test(p));
  const candidates = nonArchive.length ? nonArchive : paths;
  // Prefer the base library folder over nested folders such as /Media/TV/Archive.
  return candidates.sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
}

async function discoverQbitDownloadFolder(app, mediaType) {
  const base = arrApiBase(app.type);
  const clients = await arrGet(app, `${base}/downloadclient`);
  const qb = (clients || []).find((c) => c.implementation === 'QBittorrent' && c.enable !== false)
    || (clients || []).find((c) => c.implementation === 'QBittorrent');
  if (!qb) return null;
  const host = String(fieldValue(qb, 'host') || '').trim();
  const port = Number(fieldValue(qb, 'port') || 8080) || 8080;
  const useSsl = Boolean(fieldValue(qb, 'useSsl'));
  const urlBase = trimSlash(fieldValue(qb, 'urlBase') || '');
  const username = String(fieldValue(qb, 'username') || '');
  const password = String(fieldValue(qb, 'password') || '');
  const category = String(
    fieldValue(qb, 'tvCategory') || fieldValue(qb, 'movieCategory') || fieldValue(qb, 'musicCategory')
    || fieldValue(qb, 'category') || app.type
  ).trim();
  if (!host) return null;
  const qbitUrl = `${useSsl ? 'https' : 'http'}://${host}:${port}${urlBase}`.replace(/\/+$/, '');
  try {
    const login = await fetch(`${qbitUrl}/api/v2/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username, password }).toString(),
      signal: AbortSignal.timeout(10000)
    });
    if (!login.ok && login.status !== 204) {
      return { host, port, category, savePath: null, warning: `qBittorrent login returned HTTP ${login.status}` };
    }
    const cookie = (login.headers.getSetCookie ? login.headers.getSetCookie() : [login.headers.get('set-cookie')])
      .filter(Boolean).map((v) => String(v).split(';')[0]).join('; ');
    const headers = cookie ? { Cookie: cookie } : {};
    const categoriesRes = await fetch(`${qbitUrl}/api/v2/torrents/categories`, { headers, signal: AbortSignal.timeout(10000) });
    let savePath = null;
    if (categoriesRes.ok) {
      const categories = await categoriesRes.json();
      const cat = categories?.[category];
      if (cat?.savePath) savePath = String(cat.savePath).trim();
    }
    if (!savePath) {
      const prefsRes = await fetch(`${qbitUrl}/api/v2/app/preferences`, { headers, signal: AbortSignal.timeout(10000) });
      if (prefsRes.ok) {
        const prefs = await prefsRes.json();
        savePath = String(prefs?.save_path || '').trim() || null;
      }
    }
    return { host, port, category, savePath: trimSlash(savePath) || null, warning: savePath ? null : `qBittorrent category ${category} has no save path` };
  } catch (e) {
    return { host, port, category, savePath: null, warning: `qBittorrent folder lookup failed: ${e.message}` };
  }
}

async function provisionRemotePathMapping(app, { host, remotePath, localPath }) {
  if (!host || !remotePath || !localPath) {
    return { status: 'skipped', reason: 'No qBittorrent host or remote/local path to map' };
  }
  const base = arrApiBase(app.type);
  const remote = withTrailingSlash(remotePath);
  const local = withTrailingSlash(localPath);
  const existing = (await arrGet(app, `${base}/remotepathmapping`)) || [];
  const payload = { host, remotePath: remote, localPath: local };
  const match = existing.find((m) => String(m.host || '').toLowerCase() === host.toLowerCase()
    && withTrailingSlash(m.remotePath) === remote)
    || existing.find((m) => String(m.host || '').toLowerCase() === host.toLowerCase());
  if (match) {
    const updated = await arrPut(app, `${base}/remotepathmapping/${match.id}`, { ...payload, id: match.id });
    return {
      status: 'updated', id: updated?.id ?? match.id, host: updated?.host ?? host,
      remotePath: updated?.remotePath ?? remote, localPath: updated?.localPath ?? local
    };
  }
  const created = await arrPost(app, `${base}/remotepathmapping`, payload);
  return {
    status: 'configured', id: created?.id ?? null, host: created?.host ?? host,
    remotePath: created?.remotePath ?? remote, localPath: created?.localPath ?? local
  };
}

/**
 * Onboard an Arr app into ProcessArr:
 *  - read the Arr root folders (library locations)
 *  - find the download client folder (qBittorrent category save path)
 *  - create/update the ProcessArr library linked to the app
 *  - create the import and blackhole folders
 *  - provision the TorrentBlackhole download client in Arr
 *  - add/update the Arr Remote Path Mapping from the download folder to ProcessArr's output folder
 */
export async function onboardApp(store, app, settings = {}, opts = {}) {
  const meta = APP_MEDIA[app.type];
  if (!meta) throw new Error(`Unsupported Arr app type: ${app.type}`);
  const base = arrApiBase(app.type);

  const roots = await arrGet(app, `${base}/rootfolder`);
  const rootFolder = opts.rootFolder ? trimSlash(opts.rootFolder) : chooseRootFolder(roots);
  if (!rootFolder) throw new Error(`${app.type} has no root folders configured`);

  const discovered = await discoverQbitDownloadFolder(app, meta.mediaType);
  const downloadFolder = trimSlash(opts.downloadFolder || discovered?.savePath
    || path.posix.join('/Scratch', app.type));
  const mediaFolder = meta.mediaType; // tv, movies, music — matches the Arr stack /Scratch/import/<type> layout
  const importRoot = trimSlash(settings.importRoot || '/Media/processarr-import');
  const blackholeRoot = trimSlash(settings.arrBlackholeRoot || '/Media/arr-blackhole');
  const appImport = trimSlash(app.import_path);
  const defaultImport = path.posix.join(importRoot, mediaFolder);
  const importPath = trimSlash(opts.importPath || (appImport && appImport !== importRoot ? appImport : defaultImport));
  const appTorrent = trimSlash(app.torrent_folder);
  const defaultTorrent = path.posix.join(blackholeRoot, 'torrents', app.type);
  const torrentFolder = trimSlash(opts.torrentFolder || (appTorrent && appTorrent.endsWith(`/${app.type}`) ? appTorrent : defaultTorrent));

  ensureDir(downloadFolder);
  ensureDir(importPath);
  ensureDir(torrentFolder);

  // Persist the resolved folders on the App record so Provision Blackhole and
  // the UI reflect the folders that were actually created.
  const updatedApp = store.saveApp(app.id, {
    ...app,
    importPath,
    torrentFolder,
    readOnly: opts.readOnly !== undefined ? opts.readOnly : false
  });

  const blackhole = await provisionBlackhole(updatedApp, settings, {
    importPath, torrentFolder, name: opts.blackholeName || 'ProcessArr Blackhole'
  });

  const preferredFlowId = meta.mediaType === 'music' ? 'flow_music' : meta.mediaType === 'movies' ? 'flow_movies' : 'flow_tv';
  const flow = store.getFlow(preferredFlowId) || store.getFlow('flow_basic_copy') || store.listFlows()[0];
  if (!flow) throw new Error('No ProcessArr flow is available for the new library');
  const existingLib = store.listLibraries().find((l) => l.arr_app_id === app.id && l.media_type === meta.mediaType);
  const library = store.saveLibrary(existingLib?.id || null, {
    name: existingLib?.name || `${app.name || app.type} — ${meta.label}`,
    mediaType: meta.mediaType,
    sourcePath: downloadFolder,
    importPath,
    arrRootPath: rootFolder,
    flowId: flow.id,
    arrAppId: app.id,
    enabled: true,
    profileSync: String(settings.profileSyncEnabled ?? 'true').toLowerCase() !== 'false'
  });

  const remoteMapping = await provisionRemotePathMapping(app, {
    host: discovered?.host || '',
    remotePath: downloadFolder,
    localPath: importPath
  });

  // Files already sitting in the download folder when the library is added
  // are treated as the baseline, so ProcessArr starts watching new downloads
  // rather than re-copying the existing backlog into the Arr import folder.
  let baselineFiles = 0;
  if (opts.skipExisting !== false) {
    const files = walkMediaFiles(downloadFolder, meta.mediaType);
    const now = new Date().toISOString();
    const stmt = store.db.prepare(`INSERT INTO processed_files (file_path, library_id, size, mtime_ms, job_id, processed_at)
      VALUES (?,?,?,?,?,?)
      ON CONFLICT(file_path) DO UPDATE SET library_id=excluded.library_id, size=excluded.size, mtime_ms=excluded.mtime_ms, job_id=excluded.job_id, processed_at=excluded.processed_at`);
    for (const file of files) stmt.run(file.path, library.id, file.size, file.mtimeMs, 'onboard-baseline', now);
    baselineFiles = files.length;
  }

  return {
    ok: true,
    appId: app.id,
    appType: app.type,
    rootFolders: (roots || []).map((r) => trimSlash(r.path)).filter(Boolean),
    rootFolder,
    downloadFolder,
    downloadClient: discovered ? { host: discovered.host, port: discovered.port, category: discovered.category, savePath: discovered.savePath } : null,
    importPath,
    torrentFolder,
    libraryId: library.id,
    library,
    blackhole,
    remoteMapping,
    baselineFiles,
    warnings: [discovered?.warning].filter(Boolean)
  };
}
