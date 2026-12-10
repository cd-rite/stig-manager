#!/usr/bin/env bash
# Assemble a self-contained STIG Manager Standalone bundle for macOS arm64 (Apple silicon).
# Cross-assembled from Linux/WSL/CI -- the bundle contents are just files.
# End-user experience: extract the archive, open start.command, browser opens.
#
# Usage: package-mac.sh <mysql-macos-arm64-dir> <node-darwin-arm64-dir> [staging-dir]
#   <mysql-macos-arm64-dir>  extracted MySQL macos arm64 tar.gz distribution
#   <node-darwin-arm64-dir>  extracted node-vX-darwin-arm64 distribution (contains bin/node)
#   [staging-dir]            default: standalone/dist (gitignored)
set -euo pipefail

MYSQL_DIST="${1:?usage: package-mac.sh <mysql-macos-arm64-dir> <node-darwin-arm64-dir> [staging-dir]}"
NODE_DIST="${2:?usage: package-mac.sh <mysql-macos-arm64-dir> <node-darwin-arm64-dir> [staging-dir]}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
STAGING="${3:-$REPO/standalone/dist}"
STAGE="$STAGING/stig-manager-standalone-macos"
BUNDLE="$STAGE/stig-manager-standalone"

[ -f "$MYSQL_DIST/bin/mysqld" ] || { echo "no mysqld under $MYSQL_DIST" >&2; exit 1; }
[ -f "$NODE_DIST/bin/node" ] || { echo "no bin/node under $NODE_DIST" >&2; exit 1; }
[ -d "$REPO/client/dist" ] || { echo "client/dist missing -- build the legacy client first" >&2; exit 1; }

rm -rf "$STAGE"
mkdir -p "$BUNDLE/bin" "$BUNDLE/app/api" "$BUNDLE/app/client" "$BUNDLE/app/standalone" "$BUNDLE/mysql/bin" "$BUNDLE/mysql/lib"

echo "-- node runtime"
cp "$NODE_DIST/bin/node" "$BUNDLE/bin/node"

echo "-- api (node_modules installed for darwin-arm64)"
cp -a "$REPO/api/source" "$BUNDLE/app/api/source"
# platform-specific optional deps (e.g. ffi-rs) must match the target platform,
# so install fresh for darwin instead of shipping the local node_modules
rm -rf "$BUNDLE/app/api/source/node_modules"
(cd "$BUNDLE/app/api/source" && npm ci --os=darwin --cpu=arm64 --no-audit --no-fund)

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
exec bin/node app/standalone/start.js
EOF
chmod +x "$BUNDLE/start.command"

echo "-- archive"
tar -C "$STAGE" -czf "$STAGING/stig-manager-standalone-macos-arm64.tar.gz" stig-manager-standalone

du -sh "$BUNDLE" "$STAGING/stig-manager-standalone-macos-arm64.tar.gz"
echo "done: $BUNDLE"
