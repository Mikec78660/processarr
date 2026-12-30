import fs from 'node:fs';
import path from 'node:path';
import {
  arrApiBase, arrGet, qualityResolutionFromFile, qualityNameFromFile,
  targetResolutionFromProfile, decideVideoAction, lidarrProfileTarget,
  lidarrCurrentFromTrackfile, decideAudioAction, triggerUpgradeSearch
} from './arr.js';

function mediaTypeForApp(app) {
  if (app.type === 'sonarr') return 'tv';
  if (app.type === 'radarr') return 'movies';
  return 'music';
}

function linkedLibrariesForApp(store, app) {
  const mediaType = mediaTypeForApp(app);
  return store.listLibraries().filter((l) => l.arr_app_id === app.id && l.enabled && l.profile_sync && l.media_type === mediaType);
}

function resolveLocalFile(filePath, libraries) {
  if (!filePath) return { localPath: null, library: null };
  const resolved = path.resolve(filePath);
  if (fs.existsSync(resolved)) {
    const lib = libraries.find((l) => {
      const src = path.resolve(l.source_path);
      return resolved === src || resolved.startsWith(src + path.sep);
    }) || libraries[0] || null;
    return { localPath: resolved, library: lib };
  }
  for (const lib of libraries) {
    if (!lib.source_path) continue;
    const candidate = path.resolve(lib.source_path, path.basename(filePath));
    if (fs.existsSync(candidate)) return { localPath: candidate, library: lib };
  }
  return { localPath: null, library: libraries[0] || null };
}

function eventLabel(target) {
  if (target.resolution) return `${target.resolution}p`;
  if (target.format) return target.bitrateKbps ? `${target.bitrateKbps} kbps ${target.format}` : target.format;
  return target.quality || 'target';
}

async function queueConversion(store, app, libraries, { mediaType, filePath, arrItemId, itemTitle, profile, current, target, summary }) {
  const targetKey = { ...target, profileId: profile?.id ?? target.profileId ?? '', profileName: profile?.name ?? target.profileName ?? '' };
  delete targetKey.profileName; // keep dedupe key stable across profile renames
  const active = store.findActiveProfileEvent({ appId: app.id, filePath, action: 'convert', target: targetKey });
  if (active) return { status: 'existing', eventId: active.id };
  const { localPath, library } = resolveLocalFile(filePath, libraries);
  if (!library) {
    store.upsertProfileEvent({
      appId: app.id, appType: app.type, arrItemId, itemTitle, filePath,
      profileId: String(profile?.id ?? ''), profileName: profile?.name ?? '',
      current, target: targetKey, action: 'convert', status: 'needs_library',
      detail: 'No ProcessArr library is linked to this Arr app with profile sync enabled.'
    });
    summary.needsLibrary += 1;
    return { status: 'needs_library' };
  }
  if (!localPath) {
    store.upsertProfileEvent({
      appId: app.id, appType: app.type, arrItemId, itemTitle, filePath,
      profileId: String(profile?.id ?? ''), profileName: profile?.name ?? '',
      current, target: targetKey, action: 'convert', status: 'needs_local_access',
      detail: 'ProcessArr cannot see the Arr file on disk at this path. Mount/share the Arr library at the same path or a matching library source path.'
    });
    summary.needsAccess += 1;
    return { status: 'needs_local_access' };
  }
  let sizeBytes = 0;
  try { sizeBytes = fs.statSync(localPath).size; } catch (e) {}
  const event = store.upsertProfileEvent({
    appId: app.id, appType: app.type, arrItemId, itemTitle, filePath,
    profileId: String(profile?.id ?? ''), profileName: profile?.name ?? '',
    current, target: targetKey, action: 'convert', status: 'queued',
    detail: `Profile changed to ${eventLabel(targetKey)}; conversion job requested.`
  });
  const job = store.createJob({
    library, filePath: localPath, sizeBytes, jobType: 'profile-conversion',
    target: { ...targetKey, action: 'convert', arrOriginalPath: filePath },
    variables: {
      source: 'arr-profile', appId: app.id, appType: app.type, arrItemId, itemTitle,
      profileId: String(profile?.id ?? ''), profileName: profile?.name ?? '',
      current, target: targetKey, mediaType
    }
  });
  store.setProfileEventStatus(event.id || event, 'queued', job.created
    ? `Conversion job ${job.job.id} queued for ${eventLabel(targetKey)}.`
    : `Conversion job ${job.job.id} already queued.`);
  summary.conversions += 1;
  return { status: 'queued', jobId: job.job.id, created: job.created };
}

async function queueUpgradeSearch(store, app, libraries, { filePath, arrItemId, itemTitle, profile, current, target, ids, summary }) {
  const targetKey = { ...target, profileId: profile?.id ?? target.profileId ?? '' };
  delete targetKey.profileName;
  const active = store.findActiveProfileEvent({ appId: app.id, filePath, action: 'search', target: targetKey });
  if (active) return { status: 'existing', eventId: active.id };
  const library = resolveLocalFile(filePath, libraries).library || libraries[0] || null;
  const event = store.upsertProfileEvent({
    appId: app.id, appType: app.type, arrItemId, itemTitle, filePath,
    profileId: String(profile?.id ?? ''), profileName: profile?.name ?? '',
    current, target: targetKey, action: 'search', status: 'search_queued',
    detail: `Profile target ${eventLabel(targetKey)} is higher than the current file; leaving upgrade to Arr rules.`
  });
  try {
    const result = await triggerUpgradeSearch(app, ids);
    store.setProfileEventStatus(event.id || event, 'search_sent', `Arr upgrade search sent: ${result.command} command ${result.id ?? '(no id)'}.`);
    summary.searches += 1;
    return { status: 'search_sent', command: result.command, id: result.id };
  } catch (e) {
    store.setProfileEventStatus(event.id || event, 'search_failed', `Could not trigger Arr upgrade search: ${e.message}`);
    summary.errors += 1;
    return { status: 'search_failed', error: e.message };
  }
}

async function reconcileSonarr(store, app, libraries, summary) {
  const base = arrApiBase(app.type);
  const profiles = await arrGet(app, `${base}/qualityprofile`);
  const seriesList = await arrGet(app, '/api/v3/series');
  const profileById = new Map((profiles || []).map((p) => [String(p.id), p]));
  for (const series of seriesList || []) {
    const profile = profileById.get(String(series.qualityProfileId));
    const targetResolution = targetResolutionFromProfile(profile);
    if (!profile || !targetResolution) continue;
    let episodeFiles = [];
    try { episodeFiles = await arrGet(app, `/api/v3/episodefile?seriesId=${series.id}`); } catch (e) { summary.errors += 1; continue; }
    for (const file of episodeFiles || []) {
      const currentResolution = qualityResolutionFromFile(file);
      const decision = decideVideoAction(currentResolution, targetResolution);
      if (decision.action === 'none') continue;
      const current = { resolution: currentResolution, quality: qualityNameFromFile(file), profileId: profile.id, profileName: profile.name };
      const target = { resolution: targetResolution, profileId: profile.id };
      const common = { mediaType: 'tv', filePath: file.path, arrItemId: String(series.id), itemTitle: series.title || `Series ${series.id}`, profile, current, target };
      if (decision.action === 'convert') {
        await queueConversion(store, app, libraries, { ...common, summary });
      } else if (decision.action === 'search') {
        await queueUpgradeSearch(store, app, libraries, { ...common, ids: { seriesId: series.id }, summary });
      }
    }
  }
}

async function reconcileRadarr(store, app, libraries, summary) {
  const base = arrApiBase(app.type);
  const profiles = await arrGet(app, `${base}/qualityprofile`);
  const movies = await arrGet(app, '/api/v3/movie');
  const profileById = new Map((profiles || []).map((p) => [String(p.id), p]));
  for (const movie of movies || []) {
    if (!movie.movieFile || !movie.movieFile.path) continue;
    const profile = profileById.get(String(movie.qualityProfileId));
    const targetResolution = targetResolutionFromProfile(profile);
    if (!profile || !targetResolution) continue;
    const currentResolution = qualityResolutionFromFile(movie.movieFile);
    const decision = decideVideoAction(currentResolution, targetResolution);
    if (decision.action === 'none') continue;
    const current = { resolution: currentResolution, quality: qualityNameFromFile(movie.movieFile), profileId: profile.id, profileName: profile.name };
    const target = { resolution: targetResolution, profileId: profile.id };
    const common = { mediaType: 'movies', filePath: movie.movieFile.path, arrItemId: String(movie.id), itemTitle: movie.title || `Movie ${movie.id}`, profile, current, target };
    if (decision.action === 'convert') await queueConversion(store, app, libraries, { ...common, summary });
    else if (decision.action === 'search') await queueUpgradeSearch(store, app, libraries, { ...common, ids: { movieId: movie.id }, summary });
  }
}

async function reconcileLidarr(store, app, libraries, summary) {
  const profiles = await arrGet(app, '/api/v1/qualityprofile');
  const artists = await arrGet(app, '/api/v1/artist');
  const profileById = new Map((profiles || []).map((p) => [String(p.id), p]));
  for (const artist of artists || []) {
    const profile = profileById.get(String(artist.qualityProfileId));
    const target = lidarrProfileTarget(profile);
    if (!profile || !target) continue;
    let trackfiles = [];
    try { trackfiles = await arrGet(app, `/api/v1/trackfile?artistId=${artist.id}`); } catch (e) { summary.errors += 1; continue; }
    for (const tf of trackfiles || []) {
      if (!tf.path) continue;
      const current = lidarrCurrentFromTrackfile(tf);
      const decision = decideAudioAction(current, target);
      if (decision.action === 'none') continue;
      const currentInfo = { ...current, profileId: profile.id, profileName: profile.name };
      const targetInfo = { format: target.format, codec: target.codec, bitrateKbps: target.bitrateKbps, quality: target.quality, profileId: profile.id };
      const common = { mediaType: 'music', filePath: tf.path, arrItemId: String(artist.id), itemTitle: artist.artistName || `Artist ${artist.id}`, profile, current: currentInfo, target: targetInfo };
      if (decision.action === 'convert') await queueConversion(store, app, libraries, { ...common, summary });
      else if (decision.action === 'search') await queueUpgradeSearch(store, app, libraries, { ...common, ids: { artistId: artist.id }, summary });
    }
  }
}

/**
 * Poll enabled Arr apps, compare each file's current quality with the item's
 * quality profile target, and either queue a downgrade conversion or trigger
 * Arr's own upgrade search for profile upgrades.
 */
export async function reconcileProfileFeedback(store, log = () => {}) {
  const summary = { appsChecked: 0, conversions: 0, searches: 0, needsAccess: 0, needsLibrary: 0, errors: 0, skipped: 0 };
  if (store.getSetting('profileSyncEnabled', 'true') !== 'true') {
    summary.skipped = 1;
    return summary;
  }
  const apps = store.listApps().filter((a) => a.enabled);
  for (const app of apps) {
    const libraries = linkedLibrariesForApp(store, app);
    if (!libraries.length) continue;
    summary.appsChecked += 1;
    try {
      if (app.type === 'sonarr') await reconcileSonarr(store, app, libraries, summary);
      else if (app.type === 'radarr') await reconcileRadarr(store, app, libraries, summary);
      else if (app.type === 'lidarr') await reconcileLidarr(store, app, libraries, summary);
    } catch (e) {
      summary.errors += 1;
      store.setAppStatus(app.id, `Profile feedback error: ${e.message}`);
      log(`profile feedback ${app.name}: ${e.message}`);
    }
  }
  return summary;
}
