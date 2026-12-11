#!/usr/bin/env bash
# Assemble a self-contained STIG Manager Standalone bundle for macOS, either
# arm64 (Apple silicon) or x64 (Intel).
# Cross-assembled from Linux/WSL/CI -- the bundle contents are just files.
# End-user experience: extract the archive, open start.command, browser opens.
#
# Usage: package-mac.sh <arm64|x64> <mysql-macos-dir> <node-darwin-dir> [staging-dir]
#   <arm64|x64>        target architecture; both distributions must match it
#   <mysql-macos-dir>  extracted MySQL macos tar.gz distribution (arm64 or x86_64)
#   <node-darwin-dir>  extracted node-vX-darwin-<arch> distribution (contains bin/node)
#   [staging-dir]      default: standalone/dist (gitignored)
set -euo pipefail

USAGE="usage: package-mac.sh <arm64|x64> <mysql-macos-dir> <node-darwin-dir> [staging-dir]"
ARCH="${1:?$USAGE}"
MYSQL_DIST="${2:?$USAGE}"
NODE_DIST="${3:?$USAGE}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
STAGING="${4:-$REPO/standalone/dist}"
STAGE="$STAGING/stig-manager-standalone-macos-$ARCH"
BUNDLE="$STAGE/stig-manager-standalone"

case "$ARCH" in arm64|x64) ;; *) echo "$USAGE" >&2; exit 1 ;; esac

[ -f "$MYSQL_DIST/bin/mysqld" ] || { echo "no mysqld under $MYSQL_DIST" >&2; exit 1; }
[ -f "$NODE_DIST/bin/node" ] || { echo "no bin/node under $NODE_DIST" >&2; exit 1; }
[ -d "$REPO/client/dist" ] || { echo "client/dist missing -- build the legacy client first" >&2; exit 1; }

rm -rf "$STAGE"
mkdir -p "$BUNDLE/bin" "$BUNDLE/app/api" "$BUNDLE/app/client" "$BUNDLE/app/standalone" "$BUNDLE/mysql/bin" "$BUNDLE/mysql/lib"

echo "-- node runtime"
cp "$NODE_DIST/bin/node" "$BUNDLE/bin/node"

echo "-- api (node_modules installed for darwin-$ARCH)"
cp -a "$REPO/api/source" "$BUNDLE/app/api/source"
# platform-specific optional deps (e.g. ffi-rs) must match the target platform,
# so install fresh for darwin instead of shipping the local node_modules
rm -rf "$BUNDLE/app/api/source/node_modules"
(cd "$BUNDLE/app/api/source" && npm ci --os=darwin --cpu="$ARCH" --no-audit --no-fund)

echo "-- clients"
cp -a "$REPO/client/dist" "$BUNDLE/app/client/dist"
if [ -d "$REPO/clientV2/dist" ]; then
  mkdir -p "$BUNDLE/app/clientV2"
  cp -a "$REPO/clientV2/dist" "$BUNDLE/app/clientV2/dist"
fi

echo "-- docs"
if [ -d "$REPO/docs/_build/html" ] && [ -f "$REPO/docs/_build/html/index.html" ]; then
  mkdir -p "$BUNDLE/app/docs/_build"
  cp -a "$REPO/docs/_build/html" "$BUNDLE/app/docs/_build/html"
else
  echo "WARNING: docs/_build/html missing -- bundle will 404 on /docs (build with docs/build.sh)" >&2
fi

echo "-- standalone launcher"
cp "$REPO/standalone/start.js" "$REPO/standalone/oidc-provider.js" "$REPO/standalone/db.js" "$BUNDLE/app/standalone/"

echo "-- watcher"
mkdir -p "$BUNDLE/app/standalone/watcher"
cp "$REPO/standalone/watcher/index.js" "$BUNDLE/app/standalone/watcher/"
"$REPO/standalone/fetch-watcher.sh" "$BUNDLE/app/standalone/watcher/stigman-watcher"

echo "-- mysql (pruned)"
cp "$MYSQL_DIST/bin/mysqld" "$BUNDLE/mysql/bin/"
[ -f "$MYSQL_DIST/bin/mysqladmin" ] && cp "$MYSQL_DIST/bin/mysqladmin" "$BUNDLE/mysql/bin/"
# mysqld loads libprotobuf-lite from its own directory and libssl/libcrypto from
# ../lib. The distribution's bin/ copy is a symlink into lib/; ship the real file.
cp -L "$MYSQL_DIST"/bin/libprotobuf-lite.*.dylib "$BUNDLE/mysql/bin/"
cp "$MYSQL_DIST"/lib/libssl.[0-9]*.dylib "$MYSQL_DIST"/lib/libcrypto.[0-9]*.dylib "$BUNDLE/mysql/lib/"
# ICU data files, read from <basedir>/lib/private
cp -a "$MYSQL_DIST/lib/private" "$BUNDLE/mysql/lib/private"
cp -a "$MYSQL_DIST/share" "$BUNDLE/mysql/share"
[ -f "$MYSQL_DIST/LICENSE" ] && cp "$MYSQL_DIST/LICENSE" "$BUNDLE/mysql/"

# .command: Finder opens it in Terminal on double-click, and the window stays
# open with the messages if startup fails
cat > "$BUNDLE/start.command" <<'EOF'
#!/bin/sh
cd "$(dirname "$0")"
export STIGMAN_STANDALONE_DATA="$PWD/data"
export STIGMAN_STANDALONE_IMPORT_DIR="${STIGMAN_STANDALONE_IMPORT_DIR:-$PWD/imports}"
exec bin/node app/standalone/start.js
EOF
chmod +x "$BUNDLE/start.command"

echo "-- archive"
tar -C "$STAGE" -czf "$STAGING/stig-manager-standalone-macos-$ARCH.tar.gz" stig-manager-standalone

du -sh "$BUNDLE" "$STAGING/stig-manager-standalone-macos-$ARCH.tar.gz"
echo "done: $BUNDLE"
