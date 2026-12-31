# ProcessArr

A simpler, Arr-aware replacement for Tdarr's server + node media processing model. ProcessArr keeps Tdarr's core idea — a central server queues work and one or more processing nodes execute flows — while making plugins inline and making the server understand Sonarr, Radarr and Lidarr.

Repository: <https://github.com/Mikec78660/processarr>

## What it does today

- **Server + node architecture.** The server owns the library configuration, flows, plugin definitions, queue, job history, metrics and Arr integrations. Nodes register with a pair token, receive flow/plugin/library definitions pushed by revision, claim jobs and report progress/logs/results.
- **Node WebUI.** Every node has its own web UI for status, stats, current work with live logs, pause/resume, GPU selection, concurrent-file limit and server connection settings — replacing Tdarr's node YAML settings.
- **Server WebUI in the style of Sonarr/Radarr.** Navigation runs down a left sidebar (Dashboard, Libraries, Queue, Flows, Plugins, Settings); the node WebUI uses the same sidebar pattern (Overview, Settings). Settings starts with **Library**, followed by **Media Management** (library → flow mapping and profile feedback), **Apps**, **Node Pairing** and **System**. The dashboard shows real 24-hour job outcomes and space savings instead of Tdarr Pro stats.
- **Per-library flows and watch folders.** Each library has a source folder (the download folder ProcessArr watches), an import folder that Arr treats as its Torrent Blackhole watch folder, its own flow, and the Arr root folder recorded as its **Arr library** location.
- **Automatic Arr onboarding.** Add Sonarr, Radarr or Lidarr with its URL + API key; ProcessArr reads the Arr root folders, discovers the qBittorrent download-client folder, creates the folders, adds the linked library, provisions a `TorrentBlackhole` download client (`ProcessArr Blackhole`) whose watch folder is ProcessArr's import folder, and adds the Arr Remote Path Mapping from the download folder to the import folder. Existing download-folder files are marked as baseline so only new downloads are processed.
- **Arr profile feedback.** ProcessArr reads Arr quality profiles and existing media:
  - Profile **downgrade** (e.g. a Radarr movie currently 4K whose profile is now 1080p, or a Lidarr FLAC track whose profile is now 320 kbps MP3) queues a conversion job carrying the target metadata.
  - Profile **upgrade** (e.g. 1080p → 4K) does **not** transcode; ProcessArr asks Arr to run its own upgrade search, leaving upgrade rules in Arr.
- **Inline plugins + Tdarr plugin library.** Plugins are JavaScript modules authored directly in the flow editor, with a live inputs/outputs/settings preview plus a flow-canvas node shape (rectangle with input/output connection points) before saving. The built-in catalog includes Start/Copy/End, two ProcessArr reusable plugins (`Arr Media Identity`, `Keep Streams By Language`), plus 107 Tdarr-derived plugins grouped into Flow, File, Utility, FFmpeg, Audio, Video, Subtitles and HandBrake categories (matching `Mikec78660/Tdarr_Plugins`; AI-Dubbing is omitted because it needs external Speaches). A shipped flow template (`flow_language_strip`) removes non-English/non-native audio and subtitles the same way as the Tdarr flow and uses only reusable plugins — no inline custom JS steps. Health checks support both **quick** (HandBrakeCLI scan) and **full** (FFmpeg full decode). Plugins and flows export/import as versioned JSON (single or bulk), with rename ` (1)` or overwrite collision handling. Dedup and MCP come later.
- **Docker-first, LXC-friendly, Debian-installable.** Multi-target `Dockerfile` (`server` and `node`), `docker-compose.yml`, systemd units and a `.deb` build script for both server and node. The node image installs the same Jellyfin ffmpeg build Tdarr uses.

> **Milestone note:** this is the basic system. Profile feedback detects changes and queues conversion jobs with explicit targets (`resolution`, or `format`/`bitrateKbps`), but the ffmpeg transcode/crop/VMAF plugins that rewrite the media are the next milestone. Today the seeded flow copies the source file into the import folder.

## Quick start (Docker Compose)

```bash
git clone https://github.com/Mikec78660/processarr.git /opt/processarr
cd /opt/processarr
cp .env.example .env
mkdir -p media/tv media/movies media/music media/processarr-import media/arr-blackhole data/server data/node
# Start the server only — the server ships with no nodes by default:
docker compose up -d --build
# Optional: start the bundled node image as well:
docker compose --profile node up -d --build
```

Open <http://localhost:8787>. Add Arr apps under **Settings → Apps**, add libraries under **Settings → Library**, then map each library to a flow under **Settings → Media Management**.

Open <http://localhost:8788> for the node WebUI. In **Settings**, paste the server URL and the pair token shown on the server under **Settings → Node Pairing**. The node registers itself; the server has no nodes until you do this.

Compose mounts `${PROCESSARR_MEDIA_ROOT:-./media}` at `/media`. Use libraries such as `/media/tv` (source) and `/media/processarr-import/tv` (import); point each Arr app's blackhole watch folder at the same import folder path that the Arr container sees.

## Quick start (plain Debian / Proxmox LXC)

Requirements: Node.js **22.5+** (for built-in `node:sqlite`), `dpkg-deb` for packaging, and for the node the Jellyfin ffmpeg package.

```bash
cd /opt/processarr
npm ci
npm test

# Run server
PROCESSARR_DATA_DIR=/var/lib/processarr-server PROCESSARR_PORT=8787 npm run start:server

# Run node (edit its WebUI settings after starting)
PROCESSARR_DATA_DIR=/var/lib/processarr-node PROCESSARR_NODE_PORT=8788 PROCESSARR_FFMPEG=/usr/lib/jellyfin-ffmpeg/ffmpeg npm run start:node
```

Build and install Debian packages:

```bash
bash deploy/debian/build-debs.sh          # writes dist/debs/processarr-{server,node}_<version>_all.deb
sudo apt install ./dist/debs/processarr-server_*_all.deb ./dist/debs/processarr-node_*_all.deb
sudo systemctl enable --now processarr-server
sudo systemctl enable --now processarr-node
```

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for Docker, Proxmox LXC (nesting, bind mounts, `/dev/dri` GPU passthrough) and Debian setup details.

## Server WebUI

| Area | What it shows |
|------|----------------|
| Dashboard | Actual last-24-hours job outcomes (success/failed/skipped), actual space saved, active queue, nodes online, libraries, recent jobs, nodes, Arr profile feedback events. |
| Libraries | Library list, source/import folders, flow and Arr app per library. |
| Queue | All jobs with status, progress, node, logs, saved bytes, duration; click **Logs** for full details. |
| Flows | Flow list with canvas thumbnails; **Edit in new window** opens a standalone full-window editor with zoom/pan, a draggable category-grouped plugin library, interactive port-to-port connections (split outputs and multi-input joins), inline local plugin editing, JSON export/import and live validation. |
| Plugins | Built-in and local plugin list grouped by category (Flow, File, Utility, FFmpeg, Audio, Video, Subtitles, HandBrake). Export/import plugins as JSON (single or bulk); plugin modals show the plugin as a flow-canvas rectangle node with the input connection point on top and output connection points on the bottom. |
| Settings → Library | Create/edit libraries: name, media type, source folder, Arr library root, import folder, flow, Arr app, profile sync, enabled. |
| Settings → Media Management | Library → flow mapping and profile sync toggles inline, plus **Run profile sync now**. |
| Settings → Apps | Sonarr/Radarr/Lidarr connections: **Test**, **Set up & Provision** (onboarding + blackhole + Remote Path Mapping + library), Edit, Delete. Adding a new app runs setup automatically. |
| Settings → Node Pairing | Server URL, pair token (copy/rotate), registered nodes with online/paused state, GPU, concurrency, ffmpeg version, current job and stats. Server starts with zero nodes. |
| Settings → System | Server name, profile feedback on/off, scan/reconcile intervals, default import root, Arr blackhole root. |

## Node WebUI

- Overview: online/unpaired/paused status, server name, jobs completed today, space saved today, active jobs vs concurrency, **Pause / Resume** button, current work with progress and live logs, recent jobs on this node, ffmpeg build and node details.
- Settings: **Server URL**, **pair token**, node name, **GPU selection** (auto, QSV, NVENC, VAAPI, AMF, CPU), **concurrent files** limit. These are persisted on the node (`data/node-config.json`) and reported to the server on heartbeat — the things Tdarr keeps in node YAML.

## How flows work

A flow is a graph of plugin steps connected by edges. A step's inputs are resolved from the plugin's declared defaults plus the step settings. Each step returns `{ output: N }`; that output routes along every connection leaving output N. Outputs can fan out to multiple steps, and a step with multiple incoming connections runs once after all of them fire. A graph edge is `{ id, from: { stepId, output }, to: { stepId } }`; flows without `connections` are upgraded to a linear Start→…→End chain automatically.

```js
return {
  name: 'Log File',
  description: 'Logs the working file path and continues.',
  kind: 'step',
  inputs: [
    { name: 'prefix', label: 'Prefix', type: 'text', default: 'Processing' }
  ],
  outputs: [{ number: 1, label: 'Continue' }],
  async run(ctx, inputs) {
    ctx.log(inputs.prefix + ': ' + (ctx.workingFile || ctx.filePath));
    return { output: 1 };
  }
};
```

The built-in **Copy File To Folder** plugin accepts a `destFolder`; `{{library.importPath}}` resolves to the current library's import folder, so one flow works across libraries. `ctx.libraryImportPath`, `ctx.librarySourcePath`, `ctx.variables` and `ctx.log()` are available to every plugin. Full details are in [docs/PLUGIN_API.md](docs/PLUGIN_API.md).

## Arr integration summary

- **Import setup:** adding an Arr app or clicking **Set up & Provision** runs onboarding: reads root folders, finds the qBittorrent category download folder, creates the folders, writes the app folders, provisions a `TorrentBlackhole` client named `ProcessArr Blackhole` (`watchFolder` = ProcessArr import folder, `torrentFolder` = blackhole torrent folder, `readOnly` = false), creates/updates the linked ProcessArr library, and adds the Arr Remote Path Mapping from download folder → import folder. Idempotent: a second run returns `already_configured`/`updated`.
- **Profile feedback:** the server polls enabled Arr apps on the reconcile interval:
  - Video: compares the file's quality resolution (nested Arr `quality.quality.resolution`, fallback mediaInfo) with the item's profile cutoff resolution. Lower target → conversion job; higher target → Arr search command (`SeriesSearch` / `MoviesSearch`); equal → nothing.
  - Music: maps Lidarr profile cutoff groups to a target (Lossless group → FLAC; High Quality Lossy → MP3-320, etc.) and compares current track quality (`FLAC`, `MP3-320`, …). Lower/equal-format lower bitrate → conversion; higher → `ArtistSearch`.
  - Missing local file access or no linked library is recorded as a profile event needing attention rather than queued.
- Details and API shapes: [docs/ARR_INTEGRATION.md](docs/ARR_INTEGRATION.md).

## Project layout

```
/opt/processarr
├── apps/server            Express API + WebUI + SQLite (node:sqlite)
├── apps/node              Node agent + WebUI + Jellyfin ffmpeg probe
├── packages/core          Plugin compiler, flow validation and flow runner
├── deploy/debian          systemd units, config samples and .deb build script
├── docs                   Architecture, deployment, plugin API, Arr integration, roadmap
├── tests                  node:test suites: core, server APIs, Arr helpers, full e2e
├── Dockerfile             multi-stage build targets: server, node
├── docker-compose.yml     server by default, optional node profile
└── .github/workflows/ci.yml
```

## Testing

```bash
npm test        # 22 tests: plugin compiler/flow runner (branching + joins), server API + flow/plugin import-export, Arr provisioning/reconciler, e2e server→node copy
npm run check   # syntax checks for all JS sources and WebUI scripts
```

The end-to-end suite starts a real server and node on ephemeral ports, configures a library, scans a temp watch folder, lets the node copy files into the import folder, verifies dashboard metrics, pause/resume, node WebUI settings and definition revision push.

## Configuration

Server: `server.yaml` (optional) or environment variables `PROCESSARR_SERVER_CONFIG`, `PROCESSARR_PORT`, `PROCESSARR_HOST`, `PROCESSARR_DATA_DIR`, `PROCESSARR_SCAN_INTERVAL_SEC`, `PROCESSARR_RECONCILE_INTERVAL_SEC`. Runtime settings (intervals, roots, profile sync, pair token) are stored in the server database and editable in Settings → System.

Node bootstrap: `node.yaml` (optional) or environment variables `PROCESSARR_NODE_CONFIG`, `PROCESSARR_NODE_PORT`, `PROCESSARR_NODE_HOST`, `PROCESSARR_NODE_DATA_DIR`, `PROCESSARR_NODE_SERVER_URL`, `PROCESSARR_NODE_TOKEN`, `PROCESSARR_NODE_NAME`, `PROCESSARR_NODE_GPU`, `PROCESSARR_NODE_CONCURRENCY`, `PROCESSARR_FFMPEG`. After first boot, connection/GPU/concurrency live in the node WebUI.

## Security notes

ProcessArr is designed for a trusted LAN like the Arr apps. The server WebUI/API has no login yet; the node API is authenticated by the server's pair token (`x-node-token` or body token). Do not expose ports 8787/8788 directly to the internet; put them behind a reverse proxy with auth if needed.

## Roadmap

Next: ffmpeg conversion plugins (codec/bitrate checks, cropdetect bar cropping, H.264→HEVC with QC ladder using libvmaf/SSIM/PSNR, HDR/Dolby Vision preservation, HEVC bitstream crop, size/duration validation, >90% size fallback), conversion output handling for Arr, import notifications, dedup and MCP. See [docs/ROADMAP.md](docs/ROADMAP.md).

## License

MIT © 2026 Mike Ciesielczyk
