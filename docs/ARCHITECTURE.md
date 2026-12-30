# Architecture

ProcessArr keeps Tdarr's server + node split, but with a much smaller surface.

```
                 +-------------------------------+        +-------------------------------+
 Browser  -----> | ProcessArr Server :8787       | <----> | ProcessArr Node :8788         |
                 |  WebUI + JSON API             |  poll  |  WebUI + agent                |
                 |  SQLite (node:sqlite)         |        |  flow runner (shared core)    |
                 |  Scanner + Reconciler         |        |  Jellyfin ffmpeg              |
                 |  Flow/Plugin validation       |        |  GPU / concurrency settings   |
                 +-------------------------------+        +-------------------------------+
                       |  reads/writes DB, scans library paths, calls Arr APIs
                       v
             Sonarr / Radarr / Lidarr APIs
```

## Server

- **HTTP/WebUI:** Express serves JSON APIs under `/api` and a static SPA in `apps/server/public`. The UI uses an Arr-style **left sidebar** (Dashboard, Libraries, Queue, Flows, Plugins, Settings: Library, Media Management, Apps, Node Pairing, System); the node WebUI uses the same sidebar pattern (Overview, Settings).
- **Storage:** `node:sqlite` (`apps/server/src/db.js`) in `data/processarr.db` (WAL mode). Tables:
  - `settings` key/value incl. `nodePairToken`, intervals, roots and `definitionRevision`.
  - `apps`: Sonarr/Radarr/Lidarr connection settings and last test/provision status.
  - `libraries`: name, media type, source folder (download folder watched), `arr_root_path` (Arr library location), import folder, flow id, Arr app id, enabled, profile sync.
  - `flows`: normalized flow definitions (`{name, description, steps, layout}`), revision. `layout` stores canvas node positions keyed by step id (`{stepId: {x, y}}`) and is sanitised by `normalizeFlowDefinition`.
  - `plugins`: built-in and local plugins with source code, compiled inputs/outputs and kind (`start|step|end`).
  - `nodes`: registered nodes, status, paused flag, GPU, concurrency, ffmpeg version, heartbeat timestamp, current job id, stats/config JSON. **Empty by default.**
  - `jobs`: queued/running/success/failed/skipped, job type (`scan` or `profile-conversion`), target JSON, variables JSON, original/final size, bytes saved, progress, logs, error, timestamps, duration.
  - `processed_files`: source `file_path` with size + mtime, used by the scanner to avoid re-queuing already processed files.
  - `profile_events`: Arr profile feedback audit trail with current/target JSON, action (`convert`/`search`), status and detail.
- **Definition revision push:** saving/deleting flows, plugins, libraries, apps, settings or rotating the token bumps `definitionRevision`. Nodes send that revision in their heartbeat; when it differs they fetch `/api/node/definitions` (flows, plugins, libraries + settings). This is the ProcessArr counterpart to Tdarr's server pushing updated config to nodes, without a persistent websocket.
- **Scanner (`scanner.js`):** on the scan interval (and via Dashboard/Queue "Scan libraries now") walks enabled library source folders for media extensions, skips files with matching `processed_files` size+mtime, and queues `scan` jobs. Non-media files such as `.txt` or subtitles are ignored.
- **Arr onboarding (`onboarding.js`):** runs when a new Arr app is saved and via **Set up & Provision**. Reads root folders, discovers the qBittorrent category download folder, creates download/import/torrent folders, updates app folders, provisions the `ProcessArr Blackhole` TorrentBlackhole client, creates/updates the linked library (`source_path` = download folder, `arr_root_path` = Arr root, `import_path` = import folder), adds the Arr Remote Path Mapping, and baseline-marks existing download-folder media in `processed_files`. Idempotent.
- **Reconciler (`reconciler.js`):** on the reconcile interval (and Settings → Media Management "Run profile sync now") polls enabled Arr apps that have a linked library with profile sync on; emits profile events and either queues a conversion job, triggers an Arr upgrade search, or records a needs-attention event. See `ARR_INTEGRATION.md`.
- **Jobs:** a job is claimed by exactly one node (`UPDATE ... WHERE status='queued'`). Progress and interim logs are posted by the node; final logs, results and bytes saved are stored on completion. On success with a library, the source file is recorded in `processed_files` so watch scans do not re-queue it while unchanged.
- **Metrics (`/api/dashboard`):** computed live from `jobs` in the last 24 hours: success/failed/skipped counts, sum of `bytes_saved`, active queue count, online nodes (heartbeat within 30s), libraries, recent jobs, nodes, profile event counts.

## Node

- **Agent (`apps/node/src/agent.js`)** is a single polling loop (default 2s):
  1. If unpaired (no URL/token), remains idle; WebUI shows `unpaired`.
  2. Registers (`POST /api/node/register`) once with name/GPU/concurrency/ffmpeg version; re-registers automatically if the server reports 404 (e.g. node removed or server DB reset).
  3. Heartbeats (`POST /api/node/heartbeat`) with pause state, GPU, concurrency, ffmpeg version, current job id and stats; receives the current `revision`.
  4. If revision changed or definitions not loaded, fetches `/api/node/definitions`.
  5. If connected and not paused, claims jobs (`POST /api/node/claim`) until the concurrent-file limit is reached.
- **Running a job:** resolves `job.flow_id` and `job.library_id` from the definitions cache and calls the shared `runFlow()` from `@processarr/core` with:
  - `filePath` = job source path,
  - `librarySourcePath` = library source folder,
  - `libraryImportPath` = library import folder,
  - `library` object and `job.variables`.
  Progress and log lines are streamed best-effort to `/api/node/jobs/:id/progress`; on finish the node posts `/complete` or `/fail`. Multiple jobs can run concurrently up to the configured limit; pause only stops claiming new work.
- **FFmpeg:** the node probes `PROCESSARR_FFMPEG` (default `ffmpeg`, Docker image uses Jellyfin's `/usr/local/bin/ffmpeg` symlink to `/usr/lib/jellyfin-ffmpeg/ffmpeg`) and reports the first line of `-version` to the WebUI/server. The node image installs `jellyfin-ffmpeg7` plus VAAPI/QSV libraries.
- **Node WebUI (`apps/node/public`):** Arr-style left sidebar with Overview (status, stats, current work logs, pause/resume, recent jobs, ffmpeg) and Settings (server URL, pair token, name, GPU, concurrency) stored in `data/node-config.json`; these replace Tdarr's node YAML settings.

## Shared core (`packages/core`)

- **`plugins.js`:** compiles pasted plugin code with `new Function('require','module','exports','ctx','inputs', code)`. Code must return an object (or set `module.exports`) with `name`, `inputs` or `settings`, `outputs`, `kind`, and `run(ctx, inputs)`. Metadata is normalized: inputs get `{name,label,type,default,required,help,options}`, outputs get `{number,label}`. Built-ins: `Start` (`builtin-start`), `Copy File To Folder` (`builtin-copy`), `End` (`builtin-end`).
- **`flow.js`:** normalizes flows, validates structure (non-empty, unique step ids, known plugins, first = Start, last = End, start/end not elsewhere), resolves inputs by type, and executes steps sequentially. Output 1 continues, output 2 returns `{status:'skipped'}`; other outputs are rejected in the basic linear runner. `ctx` exposes `filePath`, `workingFile`, `librarySourcePath`, `libraryImportPath`, `library`, `variables`, `logs`, `log()`, `progress()`.

## Current limitations (by design for this milestone)

- Only Start / Copy File To Folder / End plugins exist; conversion jobs queue target metadata but no ffmpeg transcode plugin consumes it yet.
- Flows are linear in execution (output 1 continue, output 2 clean skip) and rendered/layout on a Tdarr-style **visual canvas**: each step is a rectangle node with an input port on the left and numbered output ports on the right, connected in order. Dragging nodes updates `definition.layout`; the editor supports adding steps, reordering, editing inputs and inline local plugins. This is a canvas layout over a linear chain, not a general branching graph runner.
- **Flow/plugin JSON export/import:** `GET /api/plugins/export-all`, `GET /api/plugins/:id/export`, `POST /api/plugins/import`, `GET /api/flows/export-all`, `GET /api/flows/:id/export`, `POST /api/flows/import`. Formats are versioned (`processarr-plugin`, `processarr-plugins`, `processarr-flow`, `processarr-flows`). Import accepts a single object, an array, or a bundle, processes multiple items in one request, remaps flow steps to local plugins by `pluginName`, and handles name collisions via `collisionMode: 'overwrite'` or default rename (`name (1)`, `name (2)`, …). Server-side validation/errors are reported per item in `results`.
- Server WebUI has no authentication; node API uses the shared pair token.
- Single pair token for all nodes; rotate rotates it for every node.
- The server only notifies Arr via the blackhole watch folder: there is no explicit "import completed" Arr API call after a job yet.
