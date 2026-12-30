import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../apps/server/src/db.js';
import {
  testAppConnection, provisionBlackhole, targetResolutionFromProfile,
  qualityResolutionFromFile, qualityNameFromFile, decideVideoAction,
  decideAudioAction, lidarrProfileTarget, lidarrCurrentFromTrackfile
} from '../apps/server/src/arr.js';
import { reconcileProfileFeedback } from '../apps/server/src/reconciler.js';
import { onboardApp } from '../apps/server/src/onboarding.js';
import { loadServerConfig } from '../apps/server/src/config.js';

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'processarr-arr-')); }

const DOWNLOAD_SCHEMA = [{
  implementation: 'TorrentBlackhole', implementationName: 'Torrent Blackhole',
  configContract: 'TorrentBlackholeSettings', infoLink: 'https://wiki.servarr.com/sonarr/supported#torrentblackhole',
  protocol: 'torrent', priority: 1,
  fields: [
    { name: 'torrentFolder', value: '' }, { name: 'watchFolder', value: '' },
    { name: 'saveMagnetFiles', value: false }, { name: 'magnetFileExtension', value: '.magnet' },
    { name: 'readOnly', value: true }
  ]
}];

function fakeArrState() {
  return {
    system: { appName: 'Radarr', version: '5.0.0' },
    profiles: [], lidarrProfiles: [], movies: [], series: [], episodeFiles: {}, artists: [], trackfiles: {},
    clients: [], commands: [], lastApiKey: '', nextClientId: 10,
    rootFolders: [], remoteMappings: [], nextMappingId: 20
  };
}
async function startFakeArr(state) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { state.lastApiKey = req.headers['x-api-key'] || ''; next(); });
  const ok = (res, val) => res.json(val);
  app.get('/api/v3/system/status', (req, res) => ok(res, state.system));
  app.get('/api/v1/system/status', (req, res) => ok(res, state.system));
  app.get('/api/v3/qualityprofile', (req, res) => ok(res, state.profiles));
  app.get('/api/v3/downloadclient/schema', (req, res) => ok(res, DOWNLOAD_SCHEMA));
  app.get('/api/v3/downloadclient', (req, res) => ok(res, state.clients));
  app.post('/api/v3/downloadclient', (req, res) => {
    const client = { ...req.body, id: state.nextClientId++ };
    state.clients.push(client); res.status(201); ok(res, client);
  });
  app.put('/api/v3/downloadclient/:id', (req, res) => {
    const idx = state.clients.findIndex((c) => String(c.id) === String(req.params.id));
    if (idx === -1) return res.status(404).json({ message: 'not found' });
    state.clients[idx] = { ...req.body, id: Number(req.params.id) };
    ok(res, state.clients[idx]);
  });
  app.get('/api/v3/rootfolder', (req, res) => ok(res, state.rootFolders));
  app.get('/api/v3/remotepathmapping', (req, res) => ok(res, state.remoteMappings));
  app.post('/api/v3/remotepathmapping', (req, res) => {
    const mapping = { ...req.body, id: state.nextMappingId++ };
    state.remoteMappings.push(mapping); res.status(201); ok(res, mapping);
  });
  app.put('/api/v3/remotepathmapping/:id', (req, res) => {
    const idx = state.remoteMappings.findIndex((m) => String(m.id) === String(req.params.id));
    if (idx === -1) return res.status(404).json({ message: 'not found' });
    state.remoteMappings[idx] = { ...req.body, id: Number(req.params.id) };
    ok(res, state.remoteMappings[idx]);
  });
  app.get('/api/v3/movie', (req, res) => ok(res, state.movies));
  app.get('/api/v3/series', (req, res) => ok(res, state.series));
  app.get('/api/v3/episodefile', (req, res) => ok(res, state.episodeFiles[String(req.query.seriesId)] || []));
  app.post('/api/v3/command', (req, res) => { state.commands.push({ api: 'v3', ...req.body }); ok(res, { id: 100 + state.commands.length, ...req.body }); });
  app.get('/api/v1/qualityprofile', (req, res) => ok(res, state.lidarrProfiles));
  app.get('/api/v1/artist', (req, res) => ok(res, state.artists));
  app.get('/api/v1/trackfile', (req, res) => ok(res, state.trackfiles[String(req.query.artistId)] || []));
  app.post('/api/v1/command', (req, res) => { state.commands.push({ api: 'v1', ...req.body }); ok(res, { id: 200 + state.commands.length, ...req.body }); });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test('Arr profile quality and upgrade/downgrade decision helpers', () => {
  assert.equal(qualityResolutionFromFile({ quality: { quality: { resolution: 1080 } } }), 1080);
  assert.equal(qualityResolutionFromFile({ quality: { quality: { name: 'Bluray-2160p' } }, mediaInfo: { resolution: '3840x2160' } }), 2160);
  assert.equal(qualityNameFromFile({ quality: { quality: { name: 'FLAC' } } }), 'FLAC');
  const profile = { id: 9, name: 'UHD', cutoff: 19, items: [
    { quality: { id: 7, name: 'Bluray-1080p', resolution: 1080 } },
    { quality: { id: 19, name: 'Bluray-2160p', resolution: 2160 } },
    { id: 1009, quality: null, items: [{ quality: { id: 18, name: 'WEBDL-2160p', resolution: 2160 } }] }
  ] };
  assert.equal(targetResolutionFromProfile(profile), 2160);
  assert.equal(targetResolutionFromProfile({ name: 'HD-720p', cutoff: 99, items: [] }), 720);
  assert.deepEqual(decideVideoAction(2160, 1080), { action: 'convert', reason: 'profile target 1080p is lower than current 2160p' });
  assert.equal(decideVideoAction(1080, 2160).action, 'search');
  assert.equal(decideVideoAction(1080, 1080).action, 'none');
  assert.equal(decideVideoAction(0, 1080).action, 'none');
  const flacToMp3 = decideAudioAction({ format: 'flac', quality: 'FLAC', bitrateKbps: null }, { format: 'mp3', quality: 'MP3-320', bitrateKbps: 320 });
  assert.equal(flacToMp3.action, 'convert');
  const mp3ToFlac = decideAudioAction({ format: 'mp3', quality: 'MP3-320', bitrateKbps: 320 }, { format: 'flac', quality: 'FLAC', bitrateKbps: null });
  assert.equal(mp3ToFlac.action, 'search');
  assert.equal(decideAudioAction({ format: 'mp3', quality: 'MP3-320', bitrateKbps: 320 }, { format: 'mp3', quality: 'MP3-320', bitrateKbps: 320 }).action, 'none');
  assert.equal(decideAudioAction({ format: 'mp3', quality: 'MP3-320', bitrateKbps: 320 }, { format: 'mp3', quality: 'MP3-128', bitrateKbps: 128 }).action, 'convert');
});

test('Lidarr profile cutoff group maps FLAC/Lossless and MP3-320/Standard correctly', () => {
  const groups = [
    { id: 1004, quality: null, items: [{ quality: { id: 4, name: 'MP3-320' } }, { quality: { id: 11, name: 'AAC-320' } }, { quality: { id: 2, name: 'MP3-VBR-V0' } }] },
    { id: 1005, quality: null, items: [{ quality: { id: 6, name: 'FLAC' } }, { quality: { id: 7, name: 'ALAC' } }] }
  ];
  const standard = { id: 3, name: 'Standard', cutoff: 1004, items: groups };
  const target = lidarrProfileTarget(standard);
  assert.equal(target.format, 'mp3');
  assert.equal(target.bitrateKbps, 320);
  assert.equal(target.quality, 'MP3-320');
  const lossless = { id: 2, name: 'Lossless', cutoff: 1005, items: groups };
  assert.equal(lidarrProfileTarget(lossless).format, 'flac');
  assert.equal(lidarrProfileTarget({ id: 1, name: 'Any', cutoff: 0, items: [] }), null);
  const current = lidarrCurrentFromTrackfile({ path: '/x.flac', quality: { quality: { id: 6, name: 'FLAC' } }, mediaInfo: { audioCodec: 'FLAC', audioBitRate: '887 kbps' } });
  assert.equal(current.format, 'flac');
  assert.equal(current.bitrateKbps, 887);
});

test('test connection and idempotent Torrent Blackhole provisioning', async () => {
  const state = fakeArrState();
  state.system = { appName: 'Radarr', version: '5.9.1' };
  const fake = await startFakeArr(state);
  try {
    const appRec = { id: 'app1', type: 'radarr', base_url: fake.url, api_key: 'secret-key', import_path: '/Media/import', torrent_folder: '/Media/bh/torrents/radarr', read_only: 1 };
    const test = await testAppConnection(appRec);
    assert.equal(test.ok, true);
    assert.equal(test.appName, 'Radarr');
    assert.equal(test.version, '5.9.1');
    assert.equal(state.lastApiKey, 'secret-key');
    const settings = { arrBlackholeRoot: '/Media/bh', importRoot: '/Media/import' };
    const first = await provisionBlackhole(appRec, settings);
    assert.equal(first.status, 'configured');
    assert.equal(state.clients.length, 1);
    const client = state.clients[0];
    assert.equal(client.implementation, 'TorrentBlackhole');
    assert.equal(client.configContract, 'TorrentBlackholeSettings');
    assert.equal(client.protocol, 'torrent');
    assert.equal(client.name, 'ProcessArr Blackhole');
    const fields = Object.fromEntries(client.fields.map((f) => [f.name, f.value]));
    assert.equal(fields.watchFolder, '/Media/import');
    assert.equal(fields.torrentFolder, '/Media/bh/torrents/radarr');
    assert.equal(fields.readOnly, true);
    assert.equal(fields.saveMagnetFiles, false);
    assert.equal(fields.magnetFileExtension, '.magnet');
    const second = await provisionBlackhole(appRec, settings);
    assert.equal(second.status, 'already_configured');
    assert.equal(state.clients.length, 1);
    const changed = { ...appRec, import_path: '/Media/import-v2' };
    const third = await provisionBlackhole(changed, settings);
    assert.equal(third.status, 'updated');
    assert.equal(state.clients.length, 1);
    const fields2 = Object.fromEntries(state.clients[0].fields.map((f) => [f.name, f.value]));
    assert.equal(fields2.watchFolder, '/Media/import-v2');
  } finally { await fake.close(); }
});

test('Arr onboarding reads root folder, creates ProcessArr library/folders, provisions Blackhole and Remote Path Mapping', async () => {
  const dir = tmpDir();
  const state = fakeArrState();
  state.system = { appName: 'Sonarr', version: '4.0.0' };
  state.rootFolders = [{ id: 1, path: '/media/tv/Archive' }, { id: 2, path: '/media/tv' }];
  state.clients = [{
    id: 3, name: 'qbittorrent-nox', implementation: 'QBittorrent', enable: true,
    fields: [
      { name: 'host', value: '127.0.0.1' }, { name: 'port', value: 1 },
      { name: 'username', value: 'u' }, { name: 'password', value: 'p' },
      { name: 'tvCategory', value: 'sonarr' }, { name: 'useSsl', value: false }
    ]
  }];
  const fake = await startFakeArr(state);
  const config = loadServerConfig('');
  config.dataDir = path.join(dir, 'data');
  const store = new Store(config);
  try {
    const download = path.join(dir, 'downloads', 'sonarr');
    const importRoot = path.join(dir, 'import');
    const blackholeRoot = path.join(dir, 'blackhole');
    fs.mkdirSync(download, { recursive: true });
    fs.writeFileSync(path.join(download, 'pre-existing.mkv'), 'old-download');
    const appRec = store.saveApp(null, { name: 'Sonarr', type: 'sonarr', baseUrl: fake.url, apiKey: 'key', enabled: true });
    const result = await onboardApp(store, appRec, { importRoot, arrBlackholeRoot: blackholeRoot }, {
      downloadFolder: download
    });
    assert.equal(result.ok, true);
    assert.equal(result.rootFolder, '/media/tv');
    assert.deepEqual(result.rootFolders, ['/media/tv/Archive', '/media/tv']);
    assert.equal(result.downloadFolder, download);
    assert.equal(result.baselineFiles, 1);
    assert.equal(result.importPath, path.join(importRoot, 'tv'));
    assert.equal(result.torrentFolder, path.join(blackholeRoot, 'torrents', 'sonarr'));
    assert.ok(fs.existsSync(download));
    assert.ok(fs.existsSync(result.importPath));
    assert.ok(fs.existsSync(result.torrentFolder));

    const savedApp = store.getApp(appRec.id);
    assert.equal(savedApp.import_path, result.importPath);
    assert.equal(savedApp.torrent_folder, result.torrentFolder);
    assert.equal(savedApp.read_only, 0);

    const library = store.getLibrary(result.libraryId);
    assert.equal(library.source_path, download);
    assert.equal(library.arr_root_path, '/media/tv');
    assert.equal(library.import_path, result.importPath);
    assert.equal(library.arr_app_id, appRec.id);
    assert.equal(library.media_type, 'tv');
    assert.equal(library.flow_id, 'flow_basic_copy');
    assert.equal(library.enabled, 1);
    assert.equal(library.profile_sync, 1);

    const blackhole = state.clients.find((c) => c.implementation === 'TorrentBlackhole');
    const fields = Object.fromEntries(blackhole.fields.map((f) => [f.name, f.value]));
    assert.equal(fields.watchFolder, result.importPath);
    assert.equal(fields.torrentFolder, result.torrentFolder);
    assert.equal(fields.readOnly, false);

    assert.equal(result.remoteMapping.status, 'configured');
    assert.equal(state.remoteMappings.length, 1);
    assert.equal(state.remoteMappings[0].host, '127.0.0.1');
    assert.equal(state.remoteMappings[0].remotePath, download + '/');
    assert.equal(state.remoteMappings[0].localPath, result.importPath + '/');

    const second = await onboardApp(store, appRec, { importRoot, arrBlackholeRoot: blackholeRoot }, { downloadFolder: download });
    assert.equal(second.blackhole.status, 'already_configured');
    assert.equal(second.remoteMapping.status, 'updated');
    assert.equal(state.clients.filter((c) => c.implementation === 'TorrentBlackhole').length, 1);
    assert.equal(state.remoteMappings.length, 1);
    assert.equal(store.listLibraries().length, 1);
  } finally { await fake.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Radarr profile downgrade queues conversion, upgrade sends Arr search, no duplicates', async () => {
  const dir = tmpDir();
  const state = fakeArrState();
  const fake = await startFakeArr(state);
  const config = loadServerConfig('');
  config.dataDir = dir;
  const store = new Store(config);
  try {
    const watch = path.join(dir, 'movies'); fs.mkdirSync(watch);
    const imp = path.join(dir, 'import'); fs.mkdirSync(imp);
    const file = path.join(watch, 'movie.mkv'); fs.writeFileSync(file, 'movie-bytes');
    const profile1080 = { id: 9, name: 'HD', cutoff: 7, items: [{ quality: { id: 7, name: 'Bluray-1080p', resolution: 1080 } }] };
    state.profiles = [profile1080];
    state.movies = [{ id: 1, title: 'Test Movie', qualityProfileId: 9, movieFile: { path: file, quality: { quality: { id: 19, name: 'Bluray-2160p', resolution: 2160 } }, mediaInfo: { videoCodec: 'hevc' } } }];
    const appRec = store.saveApp(null, { name: 'Radarr', type: 'radarr', baseUrl: fake.url, apiKey: 'key', importPath: imp, readOnly: true, enabled: true });
    store.saveLibrary(null, { name: 'Movies', mediaType: 'movies', sourcePath: watch, importPath: imp, flowId: 'flow_basic_copy', arrAppId: appRec.id, enabled: true, profileSync: true });
    const first = await reconcileProfileFeedback(store);
    assert.equal(first.conversions, 1);
    assert.equal(first.searches, 0);
    assert.equal(first.errors, 0);
    const jobs = store.listJobs();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].job_type, 'profile-conversion');
    assert.equal(jobs[0].file_path, file);
    assert.equal(jobs[0].target.resolution, 1080);
    assert.equal(jobs[0].target.action, 'convert');
    assert.equal(jobs[0].target.arrOriginalPath, file);
    assert.equal(jobs[0].variables.target.resolution, 1080);
    assert.equal(jobs[0].variables.current.resolution, 2160);
    const events = store.listProfileEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0].status, 'queued');
    assert.equal(events[0].action, 'convert');
    assert.ok(events[0].detail.includes(jobs[0].id));
    const second = await reconcileProfileFeedback(store);
    assert.equal(second.conversions, 0);
    assert.equal(store.listJobs().length, 1);
    assert.equal(store.listProfileEvents().length, 1);

    // Profile upgrade from 1080p current to 4K target: leave to Arr's upgrade rules.
    state.profiles = [{ id: 9, name: 'UHD', cutoff: 19, items: [{ quality: { id: 19, name: 'Bluray-2160p', resolution: 2160 } }] }];
    state.movies[0].movieFile.quality.quality = { id: 7, name: 'Bluray-1080p', resolution: 1080 };
    const third = await reconcileProfileFeedback(store);
    assert.equal(third.conversions, 0);
    assert.equal(third.searches, 1);
    assert.equal(store.listJobs().length, 1, 'upgrade must not create a conversion job');
    const searchEv = store.listProfileEvents().find((e) => e.action === 'search');
    assert.ok(searchEv);
    assert.equal(searchEv.status, 'search_sent');
    assert.equal(state.commands.length, 1);
    assert.deepEqual(state.commands[0], { api: 'v3', name: 'MoviesSearch', movieIds: [1] });
    const fourth = await reconcileProfileFeedback(store);
    assert.equal(fourth.searches, 0);
    assert.equal(state.commands.length, 1, 'no duplicate upgrade search for the same profile target');

    // Matching profile: no event, no job.
    state.profiles = [{ id: 9, name: 'HD', cutoff: 7, items: [{ quality: { id: 7, name: 'Bluray-1080p', resolution: 1080 } }] }];
    const fifth = await reconcileProfileFeedback(store);
    assert.equal(fifth.conversions, 0);
    assert.equal(fifth.searches, 0);
  } finally { await fake.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Lidarr FLAC to MP3-320 profile downgrade queues a music conversion and upgrade triggers artist search', async () => {
  const dir = tmpDir();
  const state = fakeArrState();
  state.system = { appName: 'Lidarr', version: '2.0.0' };
  const fake = await startFakeArr(state);
  const config = loadServerConfig('');
  config.dataDir = dir;
  const store = new Store(config);
  try {
    const watch = path.join(dir, 'music'); fs.mkdirSync(watch);
    const imp = path.join(dir, 'import'); fs.mkdirSync(imp);
    const file = path.join(watch, 'track.flac'); fs.writeFileSync(file, 'flac-bytes');
    const groups = [
      { id: 1004, quality: null, items: [{ quality: { id: 4, name: 'MP3-320' } }, { quality: { id: 11, name: 'AAC-320' } }] },
      { id: 1005, quality: null, items: [{ quality: { id: 6, name: 'FLAC' } }] }
    ];
    state.lidarrProfiles = [{ id: 3, name: 'Standard', cutoff: 1004, items: groups }];
    state.artists = [{ id: 7, artistName: 'Artist', qualityProfileId: 3 }];
    state.trackfiles = { '7': [{ path: file, quality: { quality: { id: 6, name: 'FLAC' } }, mediaInfo: { audioCodec: 'FLAC', audioBitRate: '887 kbps' } }] };
    const appRec = store.saveApp(null, { name: 'Lidarr', type: 'lidarr', baseUrl: fake.url, apiKey: 'key', importPath: imp, readOnly: true, enabled: true });
    store.saveLibrary(null, { name: 'Music', mediaType: 'music', sourcePath: watch, importPath: imp, flowId: 'flow_basic_copy', arrAppId: appRec.id, enabled: true, profileSync: true });
    const first = await reconcileProfileFeedback(store);
    assert.equal(first.conversions, 1);
    const jobs = store.listJobs();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].job_type, 'profile-conversion');
    assert.equal(jobs[0].target.format, 'mp3');
    assert.equal(jobs[0].target.codec, 'mp3');
    assert.equal(jobs[0].target.bitrateKbps, 320);
    assert.equal(jobs[0].target.quality, 'MP3-320');
    assert.equal(jobs[0].variables.current.format, 'flac');

    // Upgrade to Lossless profile with an MP3 current file -> search, no conversion.
    state.lidarrProfiles = [{ id: 3, name: 'Lossless', cutoff: 1005, items: groups }];
    state.trackfiles = { '7': [{ path: file, quality: { quality: { id: 4, name: 'MP3-320' } }, mediaInfo: { audioCodec: 'MP3', audioBitRate: '320 kbps' } }] };
    const second = await reconcileProfileFeedback(store);
    assert.equal(second.conversions, 0);
    assert.equal(second.searches, 1);
    assert.equal(store.listJobs().length, 1);
    const cmd = state.commands.find((c) => c.api === 'v1');
    assert.ok(cmd);
    assert.deepEqual(cmd, { api: 'v1', name: 'ArtistSearch', artistId: 7 });
  } finally { await fake.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Sonarr episode profile downgrade queues conversion and missing local file records needs_local_access', async () => {
  const dir = tmpDir();
  const state = fakeArrState();
  state.system = { appName: 'Sonarr', version: '4.0.0' };
  const fake = await startFakeArr(state);
  const config = loadServerConfig('');
  config.dataDir = dir;
  const store = new Store(config);
  try {
    const watch = path.join(dir, 'tv'); fs.mkdirSync(watch);
    const imp = path.join(dir, 'import'); fs.mkdirSync(imp);
    const file = path.join(watch, 'episode.mkv'); fs.writeFileSync(file, 'tv-bytes');
    state.profiles = [{ id: 1, name: 'HD-1080p', cutoff: 7, items: [{ quality: { id: 7, name: 'Bluray-1080p', resolution: 1080 } }] }];
    state.series = [{ id: 48, title: 'Show', qualityProfileId: 1 }];
    state.episodeFiles = { '48': [{ path: file, quality: { quality: { id: 19, name: 'Bluray-2160p', resolution: 2160 } } }] };
    const appRec = store.saveApp(null, { name: 'Sonarr', type: 'sonarr', baseUrl: fake.url, apiKey: 'key', importPath: imp, readOnly: true, enabled: true });
    store.saveLibrary(null, { name: 'TV', mediaType: 'tv', sourcePath: watch, importPath: imp, flowId: 'flow_basic_copy', arrAppId: appRec.id, enabled: true, profileSync: true });
    const first = await reconcileProfileFeedback(store);
    assert.equal(first.conversions, 1);
    const jobs = store.listJobs();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].job_type, 'profile-conversion');
    assert.equal(jobs[0].target.resolution, 1080);
    assert.equal(jobs[0].variables.itemTitle, 'Show');

    // Missing file on disk with a different target is recorded for attention, not queued.
    fs.rmSync(file);
    state.profiles = [{ id: 1, name: 'SD', cutoff: 2, items: [{ quality: { id: 2, name: 'DVD', resolution: 480 } }] }];
    const second = await reconcileProfileFeedback(store);
    assert.equal(second.needsAccess, 1);
    assert.equal(second.conversions, 0);
    const ev = store.listProfileEvents().find((e) => e.status === 'needs_local_access' && e.target.resolution === 480);
    assert.ok(ev);
  } finally { await fake.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
