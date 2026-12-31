# ProcessArr multi-stage image: build targets `server` and `node`.
# Server: API + WebUI + SQLite watch/queue. Node: agent + WebUI + Jellyfin ffmpeg.
FROM node:22-bookworm-slim AS runtime

WORKDIR /opt/processarr
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/node/package.json apps/node/
RUN npm ci --omit=dev --no-audit --no-fund

COPY packages/core/src packages/core/src
COPY apps/server/src apps/server/src
COPY apps/server/public apps/server/public
COPY apps/node/src apps/node/src
COPY apps/node/public apps/node/public

RUN mkdir -p /data

# ---- Server image -----------------------------------------------------------
FROM runtime AS server
ENV PROCESSARR_PORT=8787 \
    PROCESSARR_HOST=0.0.0.0 \
    PROCESSARR_DATA_DIR=/data
EXPOSE 8787
VOLUME ["/data"]
CMD ["node", "apps/server/src/index.js"]

# ---- Node image (Jellyfin ffmpeg + VAAPI/QSV runtime libs) -----------------
FROM runtime AS node

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates wget gnupg; \
    install -d -m 0755 /etc/apt/keyrings; \
    wget -qO - https://repo.jellyfin.org/debian/jellyfin_team.gpg.key | gpg --dearmor -o /etc/apt/keyrings/jellyfin.gpg; \
    echo "deb [signed-by=/etc/apt/keyrings/jellyfin.gpg] https://repo.jellyfin.org/debian bookworm main" > /etc/apt/sources.list.d/jellyfin.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends jellyfin-ffmpeg7 libva2 intel-media-va-driver mesa-va-drivers handbrake-cli mkvtoolnix libfontconfig1 libfreetype6; \
    wget -qO /tmp/dovi_tool.tar.gz https://github.com/quietvoid/dovi_tool/releases/download/2.3.2/dovi_tool-2.3.2-x86_64-unknown-linux-musl.tar.gz; \
    tar -xzf /tmp/dovi_tool.tar.gz -C /tmp; install -m 0755 /tmp/dovi_tool /usr/local/bin/dovi_tool; rm -f /tmp/dovi_tool.tar.gz /tmp/dovi_tool; \
    rm -rf /var/lib/apt/lists/*; \
    if [ -x /usr/lib/jellyfin-ffmpeg/ffmpeg ]; then ln -sf /usr/lib/jellyfin-ffmpeg/ffmpeg /usr/local/bin/ffmpeg; else echo "jellyfin ffmpeg binary missing" >&2; exit 1; fi; \
    if [ -x /usr/lib/jellyfin-ffmpeg/ffprobe ]; then ln -sf /usr/lib/jellyfin-ffmpeg/ffprobe /usr/local/bin/ffprobe; else echo "jellyfin ffprobe binary missing" >&2; exit 1; fi; \
    /usr/local/bin/ffmpeg -version | head -n 1; \
    HandBrakeCLI --version 2>&1 | head -n 2; mkvmerge --version; dovi_tool --version

ENV PROCESSARR_NODE_PORT=8788 \
    PROCESSARR_NODE_HOST=0.0.0.0 \
    PROCESSARR_NODE_DATA_DIR=/data \
    PROCESSARR_FFMPEG=/usr/local/bin/ffmpeg
EXPOSE 8788
VOLUME ["/data"]
CMD ["node", "apps/node/src/index.js"]
