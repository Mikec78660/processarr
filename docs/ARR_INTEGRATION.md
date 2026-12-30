# Arr integration

ProcessArr talks to Sonarr/Radarr via `/api/v3` and Lidarr via `/api/v1`, authenticating with `X-Api-Key` from each app's connection settings. Two features use those APIs:

1. **App onboarding / import setup** — reading root folders and download-client settings, adding a ProcessArr library, provisioning a Torrent Blackhole download client and adding an Arr Remote Path Mapping (idempotent).
2. **Quality profile feedback** (periodic reconcile, per library with profile sync enabled).

## 1. App onboarding and Torrent Blackhole provisioning

Saving a new Arr app runs `onboardApp()` (`apps/server/src/onboarding.js`); **Set up & Provision** in the Apps table re-runs it after an edit. It performs:

1. `GET <base>/rootfolder` and selects the base library root (the shortest root, skipping nested `<root>/Archive` folders). Example on the live Sonarr: `/Media/TV/Archive` and `/Media/TV` → `/Media/TV`.
2. Finds the enabled `QBittorrent` download client (`GET <base>/downloadclient`), reads its media category (`tvCategory`, `movieCategory` or `musicCategory`), and queries qBittorrent's `/api/v2/torrents/categories` to read that category's `savePath` (falling back to default `save_path`). Example: category `sonarr` → `/Scratch/sonarr`. If the lookup fails, it falls back to `/Scratch/<appType>` and returns a warning.
3. Resolves folders:
   - **Download folder / library source**: qBittorrent category save path, e.g. `/Scratch/sonarr`. This is the folder ProcessArr watches.
   - **Import folder / library import and blackhole watch folder**: `<importRoot>/<tv|movies|music>`, e.g. `/Scratch/import/tv`.
   - **Blackhole torrent folder**: `<arrBlackholeRoot>/torrents/<appType>`, e.g. `/Scratch/arr-blackhole/torrents/sonarr`.
   - Creates all three directories (0777 when permitted).
4. Updates the app record with `import_path`, `torrent_folder` and `read_only=false`.
5. Runs Torrent Blackhole provisioning (below).
6. Creates or updates one ProcessArr library linked to the app: `source_path` = download folder, `arr_root_path` = Arr root folder (`/Media/TV`), `import_path` = import folder, flow = `flow_basic_copy` (or the first available flow), `profile_sync=1`, `enabled=1`. The library record stores the Arr library location in `arr_root_path` so profile feedback can resolve Arr file paths and the UI shows it.
7. Adds/updates the Arr Remote Path Mapping: host = download client host (`qbittorrent-nox.lan`), remotePath = download folder with trailing slash (`/Scratch/sonarr/`), localPath = ProcessArr import folder with trailing slash (`/Scratch/import/tv/`). Then Sonarr's qBittorrent queue path `/Scratch/sonarr/file.mkv` resolves to the processed file at `/Scratch/import/tv/file.mkv`.
8. Marks media files already present in the download folder as baseline `processed_files` rows (unless `setupOptions.skipExisting === false`), so the scanner starts watching **new** downloads instead of re-copying the existing backlog into the Arr import folder.

### Torrent Blackhole provisioning details

`provisionBlackhole()` in `apps/server/src/arr.js`:

1. `GET <base>/downloadclient/schema` and finds the entry with `implementation === 'TorrentBlackhole'`, `configContract: 'TorrentBlackholeSettings'`, `protocol: 'torrent'`. The schema's fields include `torrentFolder`, `watchFolder`, `saveMagnetFiles`, `magnetFileExtension`, `readOnly`.
2. `GET <base>/downloadclient` to inspect existing clients.
3. Builds fields from the schema in schema order:

| Field | Value |
|-------|-------|
| `torrentFolder` | app's `torrentFolder` setting, or `<arrBlackholeRoot>/torrents/<appType>` |
| `watchFolder` | app's `importPath` setting, or default `importRoot` |
| `saveMagnetFiles` | `false` |
| `magnetFileExtension` | `.magnet` |
| `readOnly` | app's "Read-only blackhole" setting (onboarding sets false so Arr can consume/import output) |

Other schema fields retain the schema's default value. Payload also sets `enable: true`, `name: 'ProcessArr Blackhole'`, `implementationName`, `implementation`, `configContract`, `infoLink`, `protocol`, `priority`.

4. Existing match: a `TorrentBlackhole` client named `ProcessArr Blackhole` **or** whose watch folder equals the desired watch folder.
   - Same name/watch/torrent/readOnly/enabled → `{status: 'already_configured'}` without a write.
   - Differences → `PUT <base>/downloadclient/<id>` → `{status: 'updated'}`.
   - None → `POST <base>/downloadclient` → `{status: 'configured'}`.

The server stores the outcome in the app's `last_status` (`Set up: library <id>, import /path`) and the UI toast reports the library, import path and Remote Path Mapping status. Test connection uses `<base>/system/status` plus `<base>/qualityprofile`.

### Folder alignment

The Arr app's black-hole **watchFolder** must be the same folder that ProcessArr copies finished files into (the library's import folder), as seen by the Arr container. Example shared layout mounted everywhere:

- Arr root folder / library location: `/Media/TV` (stored as `arr_root_path`)
- ProcessArr library source / qBittorrent category save path: `/Scratch/sonarr`
- ProcessArr library import / blackhole watch folder: `/Scratch/import/tv`
- ProcessArr torrentFolder: `/Scratch/arr-blackhole/torrents/sonarr`
- Arr Remote Path Mapping: host `qbittorrent-nox.lan`, remote `/Scratch/sonarr/` → local `/Scratch/import/tv/`

> Stack convention: keep download/staging/import folders on `/Scratch`, never `/Media`; set Server Settings → System `importRoot=/Scratch/import` and `arrBlackholeRoot=/Scratch/arr-blackhole` before onboarding.

Create/verify directories so both Arr and ProcessArr can see them. Provisioning/onboarding creates the import and torrent folders; the qBittorrent download folder must exist and be writable by qBittorrent and ProcessArr.

## 2. Profile feedback

`reconcileProfileFeedback()` (`apps/server/src/reconciler.js`) runs on the reconcile interval or via **Run profile sync now**. Only enabled Arr apps with at least one enabled library that is linked to the app, has `profile_sync = 1`, and matches the app media type (`sonarr → tv`, `radarr → movies`, `lidarr → music`) are polled.

### Video (Sonarr / Radarr)

- Profiles: `GET /api/v3/qualityprofile`; the item's profile is selected by `qualityProfileId`.
- Target resolution: `targetResolutionFromProfile()` searches profile items matching the cutoff (item `id` or `quality.id`), collects resolutions from `quality.resolution` or nested group items, takes the max; falls back to a resolution in the profile name (`2160p`, `1080p`, `720p`, ...).
- Current resolution: `qualityResolutionFromFile()` reads nested Arr shape `file.quality.quality.resolution`, then `file.quality.resolution`, then `mediaInfo.resolution` height after `x` (`1920x1036` → 1036), then `mediaInfo.height`/`height`.
- Decision (`decideVideoAction`):
  - target < current → **convert**: queue a `profile-conversion` job.
  - target > current → **search**: call Arr command, no transcode.
  - equal or missing → nothing.
- Sonarr poll: `GET /api/v3/series` and per series `GET /api/v3/episodefile?seriesId=<id>`; each episode file is evaluated against the series profile. Search command: `POST /api/v3/command {"name":"SeriesSearch","seriesId":<id>}`.
- Radarr poll: `GET /api/v3/movie`; each `movieFile` is evaluated against the movie profile. Search command: `POST /api/v3/command {"name":"MoviesSearch","movieIds":[<id>]}`.

> Note: `qualityResolutionFromFile` falls back to `mediaInfo.resolution` height after `x` when Arr's quality resolution is absent; normal Sonarr/Radarr files carry the nested quality resolution first.

### Music (Lidarr)

- `GET /api/v1/qualityprofile`; trackfiles via `GET /api/v1/trackfile?artistId=<artistId>` (the endpoint requires `artistId`; without it Lidarr returns 400).
- Target from profile cutoff (`lidarrProfileTarget`):
  - cutoff `0` (Any) → no target.
  - find profile item matching cutoff group id or quality id; gather its qualities:
    - Lossless names (`FLAC`, `ALAC`, `APE`, `WavPack`, FLAC/ALAC 24bit) → format `flac`/that lossless format.
    - MP3 entries → highest `MP3-<bitrate>` (e.g. High Quality Lossy cutoff group → **MP3-320**, 320 kbps).
    - AAC entries → highest `AAC-<bitrate>`.
  - Live profile data observed on Lidarr: cutoff `1005` = Lossless group (FLAC...), cutoff `1004` = High Quality Lossy group (includes MP3-320).
- Current from trackfile quality (`quality.quality.name`, e.g. `FLAC`, `MP3-320`) plus mediaInfo audioCodec/audioBitRate.
- Decision (`decideAudioAction`):
  - lower format rank (mp3 < aac/ogg < wav < flac/alac/ape/wavpack) → **convert**.
  - same format with lower target bitrate → **convert**; higher bitrate → **search**; lossless target with lossless current → nothing.
  - higher format rank → **search**: `POST /api/v1/command {"name":"ArtistSearch","artistId":<id>}`.

### Events and jobs

- `profile_events` records every decision (and needs-attention cases): `app_id/type`, `arr_item_id`, `item_title`, `file_path`, `profile_id/name`, `current` JSON, `target` JSON, `action`, `status`, `detail`.
- Dedupe:
  - Active events (`queued`, `needs_local_access`, `needs_library`, `search_sent`, `search_failed`) are reused for 24h by `(app_id, file_path, action, target JSON)` so repeated reconcile ticks do not duplicate events or Arr commands.
  - `createJob` refuses a duplicate active (`queued`/`running`) job for the same `file_path`.
- Convert flow:
  1. Resolve the Arr file on local disk: if the exact Arr path exists use it; otherwise try `<library.source_path>/<basename>` for each linked library.
  2. If no linked library → event `needs_library`.
  3. If local file missing → event `needs_local_access` with mount guidance (the server must see Arr's library root at the same path or a matching library source path).
  4. Otherwise queue job `job_type: 'profile-conversion'` with:
     - `target`: `{ resolution, profileId, action:'convert', arrOriginalPath }` for video, or `{ format, codec, bitrateKbps, quality, profileId, action:'convert', arrOriginalPath }` for music.
     - `variables`: `source:'arr-profile'`, app info, `arrItemId`, `itemTitle`, `profileName`, `current`, `target`, `mediaType`.
     - event `queued` with detail referencing the job id.
- Search flow: event `search_queued` → Arr command → `search_sent` with command name/id; failures become `search_failed` with the error.

### What conversion jobs do today

The basic milestone has no ffmpeg transcode plugin yet. A profile-conversion job runs the library's flow like any other job (today: Start → Copy File To Folder → End), and carries the desired target in `job.target` / `job.variables` so the upcoming conversion plugins can read it, e.g. `variables.target.resolution` or `variables.target.format`/`bitrateKbps`. The Queue job modal displays that target JSON.

### Arr upgrade rules remain authoritative

Profile upgrades never create conversion jobs. ProcessArr only sends Arr's existing search command for the item/artist so Arr applies its own cutoff/upgrade rules and downloads a better version. The profile event records that a search was sent instead.

### Live API shapes observed during development

- Sonarr series/episodefile quality is nested: `file.quality.quality = { id, name, source, resolution }`; `mediaInfo` carries codecs/bitrate/resolution.
- Radarr movieFile quality is nested the same way; `mediaInfo.videoCodec`, `videoBitDepth`, `audioCodec`, `audioBitrate`.
- Lidarr trackfile quality is nested: `quality.quality = { id, name }`; `mediaInfo.audioCodec/audioBitRate` e.g. `"887 kbps"`.
- Lidarr `/api/v1/trackfile` requires `?artistId=<id>` (400 without it); `albumId=0` gave 404.
- Sonarr already had existing download clients named `Torrent Blackhole` / `Torrent Blackhole Large` plus qBittorrent; provisioning matches only `implementation === 'TorrentBlackhole'` and the desired name/watch folder, so unrelated clients are left alone.
