#!/usr/bin/env bash
# Assemble a self-contained STIG Manager Standalone bundle (Linux POC).
# End-user experience: extract the archive, run ./start.sh, browser opens.
#
# Usage: package.sh <mysql-dist-dir> [staging-dir]
#   <mysql-dist-dir>  extracted MySQL no-install distribution (with lib-bundled/)
#   [staging-dir]     default: standalone/dist (gitignored)
set -euo pipefail

MYSQL_DIST="${1:?usage: package.sh <mysql-dist-dir> [staging-dir]}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
STAGING="${2:-$REPO/standalone/dist}"
BUNDLE="$STAGING/stig-manager-standalone"

[ -x "$MYSQL_DIST/bin/mysqld" ] || { echo "no mysqld under $MYSQL_DIST" >&2; exit 1; }
[ -d "$REPO/api/source/node_modules" ] || { echo "api/source/node_modules missing -- run npm ci first" >&2; exit 1; }
[ -d "$REPO/client/dist" ] || { echo "client/dist missing -- build the legacy client first" >&2; exit 1; }

rm -rf "$BUNDLE"
mkdir -p "$BUNDLE/bin" "$BUNDLE/app/api" "$BUNDLE/app/client" "$BUNDLE/app/standalone" "$BUNDLE/mysql/bin"

echo "-- node runtime"
cp "$(command -v node)" "$BUNDLE/bin/node"

echo "-- api"
cp -a "$REPO/api/source" "$BUNDLE/app/api/source"

echo "-- clients"
cp -a "$REPO/client/dist" "$BUNDLE/app/client/dist"
if [ -d "$REPO/clientV2/dist" ]; then
  mkdir -p "$BUNDLE/app/clientV2"
  cp -a "$REPO/clientV2/dist" "$BUNDLE/app/clientV2/dist"
fi

echo "-- docs"
# served by the API at /docs; the home-page Documentation links point there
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
[ -x "$MYSQL_DIST/bin/mysqladmin" ] && cp "$MYSQL_DIST/bin/mysqladmin" "$BUNDLE/mysql/bin/"
# mysqld RUNPATH resolves $ORIGIN/../lib/private (protobuf/abseil) -- must ship
mkdir -p "$BUNDLE/mysql/lib"
cp -a "$MYSQL_DIST/lib/private" "$BUNDLE/mysql/lib/private"
cp -a "$MYSQL_DIST/share" "$BUNDLE/mysql/share"
[ -d "$MYSQL_DIST/lib-bundled" ] && cp -a "$MYSQL_DIST/lib-bundled" "$BUNDLE/mysql/lib-bundled"
[ -f "$MYSQL_DIST/LICENSE" ] && cp "$MYSQL_DIST/LICENSE" "$BUNDLE/mysql/"

cat > "$BUNDLE/start.sh" <<'EOF'
#!/bin/sh
cd "$(dirname "$0")"
export STIGMAN_STANDALONE_DATA="$PWD/data"
export STIGMAN_STANDALONE_IMPORT_DIR="${STIGMAN_STANDALONE_IMPORT_DIR:-$PWD/imports}"
exec bin/node app/standalone/start.js
EOF
chmod +x "$BUNDLE/start.sh"

echo "-- archive"
tar -C "$STAGING" -czf "$STAGING/stig-manager-standalone-linux-x64.tar.gz" stig-manager-standalone

du -sh "$BUNDLE" "$STAGING/stig-manager-standalone-linux-x64.tar.gz"
echo "done: $BUNDLE"
