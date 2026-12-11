#!/usr/bin/env bash
# Assemble a self-contained STIG Manager Standalone bundle for Windows x64.
# Cross-assembled from Linux/WSL/CI -- the bundle contents are just files.
# End-user experience: extract the archive, run start.cmd, browser opens.
#
# Usage: package-win.sh <mysql-winx64-dir> <node-win-x64-dir> [staging-dir]
#   <mysql-winx64-dir>  extracted MySQL winx64 no-install distribution
#   <node-win-x64-dir>  extracted node-vX-win-x64 distribution (contains node.exe)
#   [staging-dir]       default: standalone/dist (gitignored)
set -euo pipefail

MYSQL_DIST="${1:?usage: package-win.sh <mysql-winx64-dir> <node-win-x64-dir> [staging-dir]}"
NODE_DIST="${2:?usage: package-win.sh <mysql-winx64-dir> <node-win-x64-dir> [staging-dir]}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
STAGING="${3:-$REPO/standalone/dist}"
BUNDLE="$STAGING/stig-manager-standalone-win"

[ -f "$MYSQL_DIST/bin/mysqld.exe" ] || { echo "no mysqld.exe under $MYSQL_DIST" >&2; exit 1; }
[ -f "$NODE_DIST/node.exe" ] || { echo "no node.exe under $NODE_DIST" >&2; exit 1; }
[ -d "$REPO/client/dist" ] || { echo "client/dist missing -- build the legacy client first" >&2; exit 1; }

rm -rf "$BUNDLE"
mkdir -p "$BUNDLE/bin" "$BUNDLE/app/api" "$BUNDLE/app/client" "$BUNDLE/app/standalone" "$BUNDLE/mysql/bin"

echo "-- node runtime"
cp "$NODE_DIST/node.exe" "$BUNDLE/bin/node.exe"

echo "-- api (node_modules installed for win32-x64)"
cp -a "$REPO/api/source" "$BUNDLE/app/api/source"
# platform-specific optional deps (e.g. ffi-rs) must match the target platform,
# so install fresh for win32 instead of shipping the local node_modules
rm -rf "$BUNDLE/app/api/source/node_modules"
(cd "$BUNDLE/app/api/source" && npm ci --os=win32 --cpu=x64 --no-audit --no-fund)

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
cp "$MYSQL_DIST/bin/mysqld.exe" "$BUNDLE/mysql/bin/"
[ -f "$MYSQL_DIST/bin/mysqladmin.exe" ] && cp "$MYSQL_DIST/bin/mysqladmin.exe" "$BUNDLE/mysql/bin/"
# runtime DLLs ship beside the binaries on Windows (protobuf/abseil/ssl etc.)
find "$MYSQL_DIST/bin" -maxdepth 1 -iname '*.dll' ! -iname '*-debug.dll' -exec cp {} "$BUNDLE/mysql/bin/" \;
cp -a "$MYSQL_DIST/share" "$BUNDLE/mysql/share"
[ -f "$MYSQL_DIST/LICENSE" ] && cp "$MYSQL_DIST/LICENSE" "$BUNDLE/mysql/"

printf '%s\r\n' \
  '@echo off' \
  'cd /d "%~dp0"' \
  'set "STIGMAN_STANDALONE_DATA=%~dp0data"' \
  'if not defined STIGMAN_STANDALONE_IMPORT_DIR set "STIGMAN_STANDALONE_IMPORT_DIR=%~dp0imports"' \
  '"%~dp0bin\node.exe" "%~dp0app\standalone\start.js"' \
  'if errorlevel 1 (' \
  '  echo STIG Manager failed to start. See the messages above.' \
  '  pause' \
  ')' \
  > "$BUNDLE/start.cmd"

echo "-- archive"
python3 - "$STAGING" <<'EOF'
import os, sys, zipfile
staging = sys.argv[1]
bundle = os.path.join(staging, 'stig-manager-standalone-win')
out = os.path.join(staging, 'stig-manager-standalone-win-x64.zip')
# followlinks: npm installs file: dependencies as directory symlinks, whose
# contents must land in the zip as real files
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for root, _, files in os.walk(bundle, followlinks=True):
        for f in files:
            p = os.path.join(root, f)
            z.write(p, os.path.join('stig-manager-standalone', os.path.relpath(p, bundle)))
print(out)
EOF

du -sh "$BUNDLE" "$STAGING/stig-manager-standalone-win-x64.zip"
echo "done: $BUNDLE"
