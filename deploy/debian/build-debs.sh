#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="${1:-$ROOT/dist/debs}"
VERSION="$(node -p "require('${ROOT}/package.json').version")"
DEPS_COMMON="nodejs (>= 22.5)"

if [ ! -d "$ROOT/node_modules" ]; then
  (cd "$ROOT" && npm ci --omit=dev --no-audit --no-fund)
fi

mkdir -p "$OUT"

build_package() {
  local pkg="$1"
  local appdir="$2"
  local unit="$3"
  local description="$4"
  local depends="$5"
  local extra_postinst="$6"
  local datadir="$7"
  local stage="$ROOT/dist/stage-$pkg"
  rm -rf "$stage"
  mkdir -p "$stage/DEBIAN" "$stage/opt/processarr/packages" "$stage/opt/processarr/apps" \
    "$stage/usr/lib/systemd/system" "$stage/etc/processarr"

  cp "$ROOT/package.json" "$stage/opt/processarr/package.json"
  cp -a "$ROOT/packages/core" "$stage/opt/processarr/packages/core"
  cp -a "$ROOT/apps/$appdir" "$stage/opt/processarr/apps/$appdir"
  cp -a "$ROOT/node_modules" "$stage/opt/processarr/node_modules"
  # Drop workspace links that point at the app that is not shipped in this package.
  local other=""
  if [ "$appdir" = "server" ]; then other="node"; else other="server"; fi
  rm -f "$stage/opt/processarr/node_modules/@processarr/$other"

  cp "$ROOT/deploy/debian/$unit" "$stage/usr/lib/systemd/system/$unit"
  cp "$ROOT/deploy/debian/$appdir.yaml" "$stage/etc/processarr/$appdir.yaml"

  cat > "$stage/DEBIAN/control" <<EOF
Package: $pkg
Version: $VERSION
Section: utils
Priority: optional
Architecture: all
Maintainer: Mike Ciesielczyk <mikec78660@users.noreply.github.com>
Depends: $depends
Description: $description
EOF
  if [ "$pkg" = "processarr-node" ]; then
    cat >> "$stage/DEBIAN/control" <<EOF
Recommends: jellyfin-ffmpeg7
EOF
  fi

  cat > "$stage/DEBIAN/conffiles" <<EOF
/etc/processarr/$appdir.yaml
EOF

  cat > "$stage/DEBIAN/postinst" <<EOF
#!/bin/sh
set -e
if ! getent passwd processarr >/dev/null 2>&1; then
  useradd --system --home-dir "$datadir" --shell /usr/sbin/nologin processarr
fi
mkdir -p "$datadir" /etc/processarr
chown processarr:processarr "$datadir"
$extra_postinst
if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload || true
  systemctl enable "$unit" >/dev/null 2>&1 || true
fi
EOF
  cat > "$stage/DEBIAN/prerm" <<EOF
#!/bin/sh
set -e
if command -v systemctl >/dev/null 2>&1; then
  systemctl stop "$unit" >/dev/null 2>&1 || true
fi
EOF
  cat > "$stage/DEBIAN/postrm" <<EOF
#!/bin/sh
set -e
if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload || true
fi
EOF
  chmod 0755 "$stage/DEBIAN/postinst" "$stage/DEBIAN/prerm" "$stage/DEBIAN/postrm"
  dpkg-deb --build --root-owner-group "$stage" "$OUT/${pkg}_${VERSION}_all.deb" >/dev/null
  rm -rf "$stage"
}

build_package processarr-server server processarr-server.service \
  "ProcessArr server: Arr-aware media processing queue, WebUI and flow engine" \
  "$DEPS_COMMON" \
  "" \
  "/var/lib/processarr-server"

build_package processarr-node node processarr-node.service \
  "ProcessArr node: media processing agent and WebUI using Jellyfin ffmpeg" \
  "$DEPS_COMMON, libva2, intel-media-va-driver | mesa-va-drivers" \
  "if getent group render >/dev/null 2>&1; then usermod -aG render processarr || true; fi
if getent group video >/dev/null 2>&1; then usermod -aG video processarr || true; fi
if [ -x /usr/lib/jellyfin-ffmpeg/ffmpeg ] && [ ! -e /usr/local/bin/ffmpeg ]; then ln -sf /usr/lib/jellyfin-ffmpeg/ffmpeg /usr/local/bin/ffmpeg; fi" \
  "/var/lib/processarr-node"

echo "Built packages in $OUT:"
ls -lh "$OUT"
