# Roadmap

## Milestone 0 — basic system (done)

- npm workspaces monorepo: `@processarr/core`, `@processarr/server`, `@processarr/node`.
- SQLite storage with `node:sqlite` (Node 22.5+).
- Server WebUI (Arr-style Settings: Library, Media Management, Apps, Node Pairing, System) + dashboard with real 24h job outcomes and space savings.
- Node WebUI with stats, status, current work logs, pause/resume, GPU, concurrency, server connection settings.
- Definition revision push to nodes over heartbeat/poll.
- Inline plugin compiler/preview and linear flow runner; built-ins: Start, Copy File To Folder, End.
- Arr blackhole provisioning (Sonarr/Radarr/Lidarr) and profile feedback (downgrade → conversion job; upgrade → Arr search).
- Docker server/node images, compose with optional node profile, LXC deployment notes, Debian install path, `.deb` build script, CI workflow, tests including full server→node e2e copy.

## Milestone 1 — real conversion plugins (next)

Port the proven Tdarr v11 flow logic into ProcessArr's simpler plugin model, as separate reusable plugins with per-flow settings:

- **Codec / bitrate / resolution detection** (built-in or custom inspector returning variables: codec, bitrate Mbps, resolution, pix_fmt, HDR/DV flags).
- **Conditional gates:** H.264 above 5 Mbps at 1080p / 10 Mbps at 4K → HEVC re-encode; other codecs pass to filtering/copy.
- **cropdetect black bars** with bit-depth scaled limit (`24 * 2^(bits-8)` for 10-bit limited-range bars), aspect-ratio guard (not wider than ~2.76:1), coded-height offset calculation for bitstream crops.
- **H.264 → HEVC encode on Jellyfin ffmpeg** with slowest hardware preset (`hevc_qsv -preset veryslow -global_quality <QP>`), QP ladder starting at 25 and upward trials capped, multi-sample 30-second QC windows with libvmaf (static QC ffmpeg), SSIM and PSNR targets (VMAF ≥ 95, SSIM ≥ 0.98, PSNR ≥ 40 dB).
- **HDR10/Dolby Vision preservation:** carry colour tags/SEI; skip DV re-encode and bitstream crop entirely for profiles that may carry enhancement-layer streams.
- **HEVC bitstream crop** (`-c copy -bsf:v hevc_metadata=crop_top=...:crop_bottom=...` from cropdetect pixels) without touching quality.
- **Output validation:** size ratio, duration ratio, stream/codec/HDR checks; fall back to filtered original if output > 90% of original size.
- **Audio/subtitle filtering** (English native audio strip; non-English subtitle-only remux; commentary subtitle removal) as an optional flow stage, matching the existing Tdarr behavior.
- **Apply conversion targets from Arr profile feedback jobs:** read `job.variables.target` (`resolution`, audio `format`/`bitrateKbps`) and encode accordingly.
- **Conversion output handling for Arr:** replace/import converted files into Arr libraries; decide whether to trigger Arr rescan/research after conversion.

## Milestone 2 — Arr polish

- Notify/import completion hook after jobs; optional explicit Arr rescan or history recording.
- Multiple libraries/roots per Arr app, path remapping UI for Docker mounts that differ from Arr paths.
- Per-node tokens instead of one shared pair token; optional WebUI auth.

## Milestone 3 — later features

- Dedup (content hashing / duplicate detection) as plugins or server feature.
- MCP integration for agent-driven operations.
- More node concurrency/hardware profiles; benchmarked QSV/NVENC presets.
- Additional packaging: apt repository for the `.deb` packages, GHCR images, release automation.

## Non-goals for the basic milestone

- No Tdarr legacy plugin compat layer.
- No branching flow graph editor; linear flows with output 1 continue / output 2 skip only.
- No dedup, MCP, or Pro-style server stats.
