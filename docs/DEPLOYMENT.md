# Deployment

ProcessArr is Docker-first, works inside Proxmox LXC containers with Docker, and can also run as a plain Debian install. `.deb` packages can be built for the server and node from the same tree.

## 1. Docker Compose (recommended)

1. Copy `.env.example` to `.env` and set `PROCESSARR_MEDIA_ROOT`.
2. Create the media layout. The default example uses `./media` mounted at `/media` in both containers:

```bash
mkdir -p media/tv media/movies media/music media/processarr-import/tv media/processarr-import/movies media/processarr-import/music media/arr-blackhole/torrents data/server data/node
```

3. Start the server only. **The server starts with no nodes by default.**

```bash
docker compose up -d --build
```

4. Open <http://localhost:8787>:
   - **Settings → Apps:** add Sonarr/Radarr/Lidarr base URL (e.g. `http://radarr:7878`) and API key. Saving a new app runs onboarding automatically: reads its root folders, discovers the qBittorrent category download folder, creates the import/blackhole folders, adds the linked library, provisions the `ProcessArr Blackhole` TorrentBlackhole client and adds the Arr Remote Path Mapping. **Test** checks the API key; **Set up & Provision** re-runs setup after edits. If you leave optional import/torrent fields blank, setup uses `<importRoot>/<media folder>` and `<arrBlackholeRoot>/torrents/<type>`.
   - **Settings → Library / Media Management:** review the auto-created library (source = download folder, **Arr library** = Arr root folder, import = blackhole watch folder), flow mapping, enabled and profile sync toggles; optionally **Run profile sync now**.
   - **Settings → Node Pairing:** copy the server URL and pair token.

5. Start the bundled node (optional profile) and open <http://localhost:8788>:

```bash
docker compose --profile node up -d --build
```

In the node WebUI → **Settings**, enter the server URL (`http://server:8787` from inside Compose, or the host URL from a browser-managed node) and the pair token; choose GPU and concurrent files; **Save & connect**. The node appears in Settings → Node Pairing and Dashboard. You can also bootstrap via `.env` (`PROCESSARR_NODE_SERVER_URL`, `PROCESSARR_NODE_TOKEN`) — the WebUI remains the source of truth after first boot.

6. Create or drop a media file into the library source folder and click **Scan libraries now** (or wait for the scan interval). The node claims the job, runs the flow and copies the file into the import folder; Arr's Torrent Blackhole watches that folder and imports it.

### Image build targets

```bash
docker build --target server -t processarr-server:dev .
docker build --target node   -t processarr-node:dev .
```

- `server` target: `node:22-bookworm-slim`, runtime deps only, `/data` volume, port 8787.
- `node` target: same base + Jellyfin apt repo + `jellyfin-ffmpeg7` + `libva2 intel-media-va-driver mesa-va-drivers`; symlinks `/usr/local/bin/ffmpeg` to `/usr/lib/jellyfin-ffmpeg/ffmpeg`; port 8788.

### GPU passthrough

Uncomment in `docker-compose.yml` for the node:

```yaml
devices:
  - /dev/dri:/dev/dri
```

This is needed for Intel QSV or AMD VAAPI. For NVIDIA NVENC the host needs the NVIDIA container runtime and the driver libs; add a deploy `resources.reservations.devices` capability `gpu` or use runtime `nvidia`. The current basic copy milestone does not call an encoder yet, but the node reports GPU selection and ffmpeg build now so later encode plugins plug in cleanly.

## 2. Docker inside Proxmox LXC

Docker inside an unprivileged LXC needs nesting enabled on the container and `/dev/dri` passed through for the node:

```bash
# on the Proxmox host, for a container with root disk 100 (example)
pct set <ctid> --features nesting=1,keyctl=1
# bind mounts for media instead of copying data into the container rootfs
pct set <ctid> -mp0 /mnt/arr,mp=/mnt/arr
# GPU passthrough for Intel/AMD iGPU/QSV (node container only)
pct set <ctid> --dev0 /dev/dri/renderD128,mp=/dev/dri/renderD128
```

Notes (same pattern used for Tdarr's node LXC):

- Run Docker inside the LXC as root or grant the container user access to the Docker socket.
- Mount media at the same paths inside both containers (Compose uses `/media` by default; adjust `PROCESSARR_MEDIA_ROOT` and the compose volume target if you need `/mnt/arr` paths to match Arr).
- The server needs read access to library source folders and Arr media files for scanning/profile reconciliation; the node needs read/write access for file copies and future conversions.
- If `/dev/dri` is passed through, the node container must see the device; test with `docker exec processarr-node /usr/local/bin/ffmpeg -hide_banner -encoders | grep -E 'hevc_qsv|hevc_nvenc|hevc_vaapi'` once encode plugins exist.
- `nesting=1` is required for Docker's overlayfs; `keyctl=1` avoids keyring errors on some images.
- Avoid putting `data/server` or `data/node` on a bind mount that is world-writable; node pair tokens and Arr API keys live in the server SQLite DB.

## 3. Plain Debian (no Docker)

### Prerequisites

- Node.js **22.5 or newer** (`node --version`). Debian's stock `nodejs` may be older; install Node 22 from NodeSource or your distribution's backports.
- `npm` (ships with Node).
- For the node: Jellyfin's ffmpeg `jellyfin-ffmpeg7` package.

```bash
# Jellyfin apt repository (Debian bookworm example)
sudo apt-get install -y ca-certificates curl gnupg
sudo install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://repo.jellyfin.org/debian/jellyfin_team.gpg.key | sudo gpg --dearmor -o /etc/apt/keyrings/jellyfin.gpg
# If curl fails on this host with "getaddrinfo() thread failed to start", use:
# wget -qO - https://repo.jellyfin.org/debian/jellyfin_team.gpg.key | sudo gpg --dearmor -o /etc/apt/keyrings/jellyfin.gpg
echo "deb [signed-by=/etc/apt/keyrings/jellyfin.gpg] https://repo.jellyfin.org/debian bookworm main" | sudo tee /etc/apt/sources.list.d/jellyfin.list
sudo apt-get update
sudo apt-get install -y jellyfin-ffmpeg7 libva2 intel-media-va-driver
```

Check `ffmpeg` path — the package installs `/usr/lib/jellyfin-ffmpeg/ffmpeg`; symlink it to `/usr/local/bin/ffmpeg` if you want it in PATH. ProcessArr's node unit sets `PROCESSARR_FFMPEG=/usr/lib/jellyfin-ffmpeg/ffmpeg`.

### Running from the checkout

```bash
cd /opt/processarr
npm ci --omit=dev          # or npm ci for dev/test dependencies too
npm test
npm run check

# Server (port 8787, data ./data)
PROCESSARR_DATA_DIR=/var/lib/processarr-server PROCESSARR_PORT=8787 npm run start:server

# Node (port 8788, data ./data-node; pair via its WebUI at http://host:8788)
PROCESSARR_DATA_DIR=/var/lib/processarr-node PROCESSARR_NODE_PORT=8788 \
  PROCESSARR_FFMPEG=/usr/lib/jellyfin-ffmpeg/ffmpeg npm run start:node
```

The server loads optional `server.yaml` (or `$PROCESSARR_SERVER_CONFIG`); environment variables override it. Runtime editable settings live in SQLite. The node loads optional `node.yaml` for bootstrap; after first boot, server connection, GPU, concurrency and name live in the node WebUI and persist in `data/node-config.json`.

### Building `.deb` packages

```bash
cd /opt/processarr
bash deploy/debian/build-debs.sh
# -> dist/debs/processarr-server_0.1.0-dev_all.deb
# -> dist/debs/processarr-node_0.1.0-dev_all.deb
```

Each package contains:

- `/opt/processarr/{packages/core, apps/<server|node>, node_modules, package.json}` (workspace links preserved; the other app's workspace symlink is removed)
- `/usr/lib/systemd/system/processarr-{server,node}.service`
- `/etc/processarr/{server,node}.yaml` conffiles (samples)
- `DEBIAN/postinst`, `prerm`, `postrm` creating the `processarr` system user, `/var/lib/processarr-{server,node}` data directory, adding the node user to `render`/`video` groups when present, and enabling the unit when systemd is available.

Dependencies:

- both: `nodejs (>= 22.5)` (built-in `node:sqlite` needs Node 22.5+; install Node 22 before the `.deb` if your distro packages an older Node).
- node additionally: `libva2`, `intel-media-va-driver | mesa-va-drivers`; `Recommends: jellyfin-ffmpeg7` (install from Jellyfin repo; not in Debian main).

Install:

```bash
sudo apt install ./dist/debs/processarr-server_*_all.deb ./dist/debs/processarr-node_*_all.deb
sudo systemctl enable --now processarr-server processarr-node
journalctl -u processarr-server -f
```

Edit `/etc/processarr/server.yaml` for port/host/intervals; for overrides that should not be overwritten on package upgrade use `/etc/processarr/server.env` or `node.env` (loaded via `EnvironmentFile=-`). The `.deb` units use:

- server: data `/var/lib/processarr-server`, port 8787
- node: data `/var/lib/processarr-node`, port 8788, ffmpeg `/usr/lib/jellyfin-ffmpeg/ffmpeg`

If you need different users or paths, override with a systemd drop-in: `systemctl edit processarr-server`.

### GPU on Debian

Install VAAPI/QSV drivers (`intel-media-va-driver`, `libva2`), ensure `/dev/dri` exists and the `processarr` user is in the `render` group (postinst does this when the group exists), then reboot or re-login the service. The node WebUI reports the ffmpeg build it sees.

## 4. Node pairing and updates

1. Server → Settings → Node Pairing: copy server URL and pair token.
2. Node WebUI → Settings: paste both, choose GPU/concurrency/name, Save & connect.
3. The node appears in server Dashboard/Nodes; server pushes flow/plugin/library updates on the next heartbeat when the definition revision changes.
4. To unpair: remove the node in Node Pairing, or rotate the server pair token (all nodes must update their WebUI token).

## 5. Upgrades and backups

- Server state is a single SQLite database at `data/processarr.db` (plus WAL files). Back up that directory; it contains Arr API keys and the pair token.
- Node state is `data/node-config.json` plus recent job stats in memory (job history lives on the server).
- Docker: `docker compose pull/build` then `up -d`; data volumes persist.
- The repository is the rollback path for app code; no backup copies are made inside containers.
