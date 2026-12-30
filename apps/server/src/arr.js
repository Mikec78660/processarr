import path from 'node:path';

export function arrApiBase(appType) {
  return appType === 'lidarr' ? '/api/v1' : '/api/v3';
}

export async function arrRequest(app, method, endpoint, body, timeoutMs = 15000) {
  if (!app || !app.base_url) throw new Error('Arr app has no base URL');
  const url = `${String(app.base_url).replace(/\/+$/, '')}${endpoint}`;
  const headers = { 'X-Api-Key': app.api_key || '', Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch (e) { parsed = text; }
  if (!res.ok) {
    const message = typeof parsed === 'object' && parsed ? (parsed.message || parsed.error || JSON.stringify(parsed)) : String(parsed || text || res.statusText);
    const err = new Error(`Arr API ${res.status} ${method} ${endpoint}: ${message}`);
    err.status = res.status;
    throw err;
  }
  return parsed;
}

export async function arrGet(app, endpoint) { return arrRequest(app, 'GET', endpoint); }
export async function arrPost(app, endpoint, body) { return arrRequest(app, 'POST', endpoint, body); }
export async function arrPut(app, endpoint, body) { return arrRequest(app, 'PUT', endpoint, body); }

export async function testAppConnection(app) {
  const base = arrApiBase(app.type);
  const status = await arrGet(app, `${base}/system/status`);
  await arrGet(app, `${base}/qualityprofile`);
  const result = {
    ok: true,
    appName: status?.appName || app.type,
    version: status?.version || '',
    urlBase: status?.urlBase || ''
  };
  return result;
}

function fieldValue(client, name) {
  const field = (client.fields || []).find((f) => f.name === name);
  return field ? field.value : undefined;
}

/**
 * Ensure an Arr app has a Torrent Blackhole download client pointing its
 * watch folder at the ProcessArr import folder. Idempotent.
 */
export async function provisionBlackhole(app, settings, opts = {}) {
  const base = arrApiBase(app.type);
  const schemaList = await arrGet(app, `${base}/downloadclient/schema`);
  const schema = (schemaList || []).find((s) => s.implementation === 'TorrentBlackhole');
  if (!schema) throw new Error(`${app.type} does not expose a TorrentBlackhole download client schema`);
  const clients = await arrGet(app, `${base}/downloadclient`);
  const desiredName = opts.name || 'ProcessArr Blackhole';
  const watchFolder = String(app.import_path || opts.importPath || settings.importRoot || '/Media/processarr-import').replace(/\/+$/, '');
  const torrentRoot = String(settings.arrBlackholeRoot || '/Media/arr-blackhole').replace(/\/+$/, '');
  const torrentFolder = String(app.torrent_folder || opts.torrentFolder || path.posix.join(torrentRoot, 'torrents', app.type));
  const readOnly = app.read_only !== 0 && app.read_only !== false;
  const values = {
    torrentFolder,
    watchFolder,
    saveMagnetFiles: false,
    magnetFileExtension: '.magnet',
    readOnly
  };
  const fields = (schema.fields || []).map((f) => ({
    name: f.name,
    value: Object.prototype.hasOwnProperty.call(values, f.name) ? values[f.name] : f.value
  }));
  const payload = {
    enable: true,
    name: desiredName,
    implementationName: schema.implementationName || schema.name || 'Torrent Blackhole',
    implementation: schema.implementation,
    configContract: schema.configContract,
    infoLink: schema.infoLink || '',
    protocol: schema.protocol || 'torrent',
    priority: Number(schema.priority ?? 1),
    fields
  };
  const existing = (clients || []).find((c) => c.implementation === 'TorrentBlackhole' && (
    c.name === desiredName || String(fieldValue(c, 'watchFolder') || '').replace(/\/+$/, '') === watchFolder
  ));
  if (existing) {
    const sameWatch = String(fieldValue(existing, 'watchFolder') || '').replace(/\/+$/, '') === watchFolder;
    const sameTorrent = String(fieldValue(existing, 'torrentFolder') || '').replace(/\/+$/, '') === torrentFolder;
    const sameReadOnly = Boolean(fieldValue(existing, 'readOnly')) === Boolean(readOnly);
    if (existing.name === desiredName && sameWatch && sameTorrent && sameReadOnly && existing.enable !== false) {
      return {
        status: 'already_configured', id: existing.id, name: existing.name,
        watchFolder, torrentFolder, readOnly,
        implementation: existing.implementation, configContract: existing.configContract
      };
    }
    const updated = await arrPut(app, `${base}/downloadclient/${existing.id}`, { ...payload, id: existing.id });
    return {
      status: 'updated', id: updated?.id ?? existing.id, name: updated?.name ?? desiredName,
      watchFolder, torrentFolder, readOnly,
      implementation: payload.implementation, configContract: payload.configContract
    };
  }
  const created = await arrPost(app, `${base}/downloadclient`, payload);
  return {
    status: 'configured', id: created?.id ?? null, name: created?.name ?? desiredName,
    watchFolder, torrentFolder, readOnly,
    implementation: payload.implementation, configContract: payload.configContract
  };
}

export function qualityResolutionFromFile(file) {
  const q = file?.quality?.quality || file?.quality || {};
  const direct = Number(q.resolution);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const mi = file?.mediaInfo?.resolution;
  if (typeof mi === 'string') {
    const m = mi.match(/x(\d+)/);
    if (m) return Number(m[1]);
  }
  const height = Number(file?.mediaInfo?.height || file?.height);
  if (Number.isFinite(height) && height > 0) return height;
  return 0;
}

export function qualityNameFromFile(file) {
  const q = file?.quality?.quality || file?.quality || {};
  return String(q.name || q.title || '').trim();
}

function collectProfileResolutions(item) {
  const out = [];
  if (item?.quality?.resolution) out.push(Number(item.quality.resolution));
  for (const sub of item?.items || item?.qualities || []) {
    if (sub?.quality?.resolution) out.push(Number(sub.quality.resolution));
  }
  return out.filter((n) => Number.isFinite(n) && n > 0);
}

export function targetResolutionFromProfile(profile) {
  if (!profile) return 0;
  const cutoff = String(profile.cutoff ?? '');
  const items = profile.items || [];
  let res = 0;
  for (const item of items) {
    const matches = String(item?.id ?? '') === cutoff || String(item?.quality?.id ?? '') === cutoff;
    if (matches) {
      const resolutions = collectProfileResolutions(item);
      if (resolutions.length) res = Math.max(...resolutions);
    }
  }
  if (!res) {
    const fromName = String(profile.name || '').match(/(2160|1440|1080|720|576|540|480|360)p/i);
    if (fromName) res = Number(fromName[1]);
  }
  if (!res) {
    // Any profile with all qualities can still indicate its target from the cutoff name.
    const cutoffName = String(profile.cutoffQuality?.name || profile.name || '');
    const m = cutoffName.match(/(2160|1080|720|576|480|360)p/i);
    if (m) res = Number(m[1]);
  }
  return res;
}

export async function profileTargetForMovieOrSeries(app, profileId) {
  const base = arrApiBase(app.type);
  const profiles = await arrGet(app, `${base}/qualityprofile`);
  const profile = (profiles || []).find((p) => Number(p.id) === Number(profileId));
  if (!profile) return null;
  return { profile, resolution: targetResolutionFromProfile(profile) };
}

function lidarrTargetFromProfile(profile) {
  if (!profile) return null;
  if (String(profile.cutoff ?? '0') === '0') return null;
  const cutoff = String(profile.cutoff);
  const items = profile.items || [];
  let selected = null;
  for (const item of items) {
    if (String(item?.id ?? '') === cutoff || String(item?.quality?.id ?? '') === cutoff) selected = item;
  }
  const qualities = [];
  if (selected?.quality?.name) qualities.push({ id: selected.quality.id, name: selected.quality.name });
  for (const q of selected?.items || selected?.qualities || []) {
    if (q?.quality?.name) qualities.push({ id: q.quality.id, name: q.quality.name });
  }
  if (!qualities.length) {
    for (const item of items) {
      if (item?.quality?.name) qualities.push({ id: item.quality.id, name: item.quality.name });
      for (const q of item?.items || item?.qualities || []) if (q?.quality?.name) qualities.push({ id: q.quality.id, name: q.quality.name });
    }
  }
  const names = qualities.map((q) => q.name);
  const lossless = names.find((n) => /^(flac|alac|ape|wavpack|flac 24bit|alac 24bit)$/i.test(n));
  if (lossless) return { format: lossless.toLowerCase().includes('flac') ? 'flac' : lossless.toLowerCase(), codec: lossless.toLowerCase(), bitrateKbps: null, quality: lossless };
  const mp3 = names.filter((n) => /^mp3/i.test(n));
  if (mp3.length) {
    let best = null; let bestRate = -1;
    for (const n of mp3) {
      const m = n.match(/MP3-(\d+)/i);
      const rate = m ? Number(m[1]) : 0;
      if (rate > bestRate) { bestRate = rate; best = n; }
    }
    if (best) return { format: 'mp3', codec: 'mp3', bitrateKbps: bestRate || null, quality: best };
  }
  const aac = names.filter((n) => /^aac/i.test(n)).sort().pop();
  if (aac) {
    const m = aac.match(/(\d+)/);
    return { format: 'aac', codec: 'aac', bitrateKbps: m ? Number(m[1]) : null, quality: aac };
  }
  const anyName = names.find((n) => n && !/unknown/i.test(n));
  if (!anyName) return null;
  return { format: anyName.toLowerCase().split(/[ -]/)[0], codec: anyName.toLowerCase().split(/[ -]/)[0], bitrateKbps: null, quality: anyName };
}

export function lidarrProfileTarget(profile) {
  return lidarrTargetFromProfile(profile);
}

export function lidarrCurrentFromTrackfile(tf) {
  const name = qualityNameFromFile(tf);
  const fmtMatch = name.match(/^([a-zA-Z0-9]+)/);
  const format = fmtMatch ? fmtMatch[1].toLowerCase() : String(tf?.mediaInfo?.audioCodec || '').toLowerCase();
  let bitrateKbps = null;
  const m = name.match(/MP3-(\d+)/i) || name.match(/AAC-(\d+)/i);
  if (m) bitrateKbps = Number(m[1]);
  if (!bitrateKbps && tf?.mediaInfo?.audioBitRate) {
    const bm = String(tf.mediaInfo.audioBitRate).match(/([\d.]+)\s*kbps/i);
    if (bm) bitrateKbps = Math.round(Number(bm[1]));
  }
  return { format, quality: name, bitrateKbps };
}

/**
 * Compare current vs target and decide convert / upgrade-search / no-op.
 * Returns {action:'convert'|'search'|'none', reason}
 */
export function decideVideoAction(currentResolution, targetResolution) {
  const cur = Number(currentResolution) || 0;
  const tgt = Number(targetResolution) || 0;
  if (!cur || !tgt) return { action: 'none', reason: 'missing resolution' };
  if (tgt < cur) return { action: 'convert', reason: `profile target ${tgt}p is lower than current ${cur}p` };
  if (tgt > cur) return { action: 'search', reason: `profile target ${tgt}p is higher than current ${cur}p; leave upgrade to Arr rules` };
  return { action: 'none', reason: `current ${cur}p matches target ${tgt}p` };
}

const FORMAT_RANK = { mp3: 1, aac: 2, ogg: 2, flac: 4, alac: 4, ape: 4, wavpack: 4, wav: 3 };

export function decideAudioAction(current, target) {
  if (!current || !target) return { action: 'none', reason: 'missing current/target audio quality' };
  const cf = String(current.format || '').toLowerCase();
  const tf = String(target.format || '').toLowerCase();
  if (!tf) return { action: 'none', reason: 'target has no format' };
  if (cf === tf) {
    const curRate = Number(current.bitrateKbps) || 0;
    const tgtRate = Number(target.bitrateKbps) || 0;
    if (tf === 'flac' || tf === 'alac' || !tgtRate) return { action: 'none', reason: `current ${current.quality} matches target ${target.quality}` };
    if (tgtRate < curRate) return { action: 'convert', reason: `profile target ${target.quality} (${tgtRate} kbps) is lower than current ${curRate} kbps` };
    if (tgtRate > curRate) return { action: 'search', reason: `profile target ${target.quality} (${tgtRate} kbps) is higher than current ${curRate} kbps; leave upgrade to Arr rules` };
    return { action: 'none', reason: `current matches target ${target.quality}` };
  }
  const cr = FORMAT_RANK[cf] ?? 1;
  const tr = FORMAT_RANK[tf] ?? 1;
  if (tr < cr) return { action: 'convert', reason: `profile target ${target.quality} (${tf}) is lower quality than current ${current.quality} (${cf})` };
  if (tr > cr) return { action: 'search', reason: `profile target ${target.quality} (${tf}) is higher quality than current ${current.quality}; leave upgrade to Arr rules` };
  return { action: 'convert', reason: `profile target format ${tf} differs from current ${cf}` };
}

export async function triggerUpgradeSearch(app, ids = {}) {
  const base = arrApiBase(app.type);
  let command;
  if (app.type === 'sonarr') command = { name: 'SeriesSearch', seriesId: ids.seriesId };
  else if (app.type === 'radarr') command = { name: 'MoviesSearch', movieIds: [ids.movieId] };
  else command = { name: 'ArtistSearch', artistId: ids.artistId };
  const result = await arrPost(app, `${base}/command`, command);
  return { command: command.name, id: result?.id ?? null, body: command };
}
