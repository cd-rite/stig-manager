#!/usr/bin/env bash
# Fetch STIG Manager Watcher from its repository and install its production
# dependencies from its own package-lock.json. The result is a directory the
# launcher can run; watcher/index.js looks for it at watcher/stigman-watcher.
# Called by the package scripts, and run by hand to set up a source checkout.
#
# Usage: fetch-watcher.sh [dest-dir]
#   [dest-dir]  default: standalone/watcher/stigman-watcher (gitignored)
# Environment:
#   WATCHER_REF   branch, tag or full commit SHA to fetch in place of the
#                 pinned release tag below
#   WATCHER_REPO  repository URL (default: the NUWCDIVNPT repository on GitHub)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="${1:-$HERE/watcher/stigman-watcher}"
# The Watcher release that bundles carry. Change it here to ship a newer one.
WATCHER_RELEASE_TAG=1.6.9
REF="${WATCHER_REF:-$WATCHER_RELEASE_TAG}"
REPO_URL="${WATCHER_REPO:-https://github.com/NUWCDIVNPT/stigman-watcher.git}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# fetch-by-ref works the same for a branch, a tag and a commit SHA
git init -q "$WORK"
git -C "$WORK" fetch -q --depth 1 "$REPO_URL" "$REF"
git -C "$WORK" checkout -q FETCH_HEAD
SHA="$(git -C "$WORK" rev-parse HEAD)"

rm -rf "$DEST"
mkdir -p "$DEST"
# only the files the Watcher runs from
cp -a "$WORK/index.js" "$WORK/lib" "$WORK/package.json" "$WORK/package-lock.json" "$WORK/LICENSE.md" "$DEST/"
# records which commit a bundle carries
printf '%s %s (ref %s)\n' "$REPO_URL" "$SHA" "$REF" > "$DEST/SOURCE"

# The only optional dependency is fsevents, a macOS native addon for file system
# events. The launcher runs the Watcher in scan mode, which does not use it, so
# the install is the same JavaScript for every platform.
(cd "$DEST" && npm ci --omit=dev --omit=optional --no-audit --no-fund)

echo "watcher: $(cat "$DEST/SOURCE")"
