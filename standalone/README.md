# STIG Manager Standalone (POC)

Single-user, local-only build for people who want the checklist presentation without deploying the real app (no OIDC provider, no devops). Offered as a convenience; app behavior otherwise identical.

## What changes vs a traditional deployment

Nothing in `api/`, `client/`, or `clientV2/`. Keycloak is replaced by an embedded loopback OIDC provider; everything else is stock:

- `oidc-provider.js` — ~200-line OP on `127.0.0.1` (default `:42000`): discovery, `/authorize` (PKCE S256 required, `response_mode=query`, loopback `redirect_uri` only), `/token` (authorization_code + refresh_token grants; refresh slides, so the session lives as long as the app runs), `/jwks`. Ephemeral RS256 keypair per process. Every authorization instantly 302s back with a code — no login UI. The user is always `localuser` (display name "Local User") with privileges `admin` + `create_collection` and the full stig-manager scope set. No `end_session_endpoint`, so the clients hide logout.
- `db.js` — portable MySQL lifecycle: initializes a datadir on first run (`--initialize-insecure`), starts the bundled `mysqld` on a free loopback port with `--no-defaults` and a small-footprint flag set, provisions the `stigman` schema/user (random password persisted in `data/standalone.json`), and shuts down via SQL `SHUTDOWN` (async `stop()`) or a signal-safe `terminate()`. Uses the API's own mysql2 for provisioning — no dependencies of its own.
- `start.js` — starts the bundled MySQL when a distribution is present (`STIGMAN_STANDALONE_MYSQL_DIR`, `mysql/` at repo root, or `mysql/` at bundle root), exports `STIGMAN_DB_*`, starts the provider, sets `STIGMAN_OIDC_PROVIDER` to it, defaults `STIGMAN_API_ADDRESS` to `127.0.0.1`, `STIGMAN_LOG_LEVEL` to `2` (warnings/errors only — raise for troubleshooting), and the `STIGMAN_CLIENT_WELCOME_*` vars to a "Standalone Instance" home-page notice (local-only, where data lives, how to back it up), then requires `api/source/index.js` in-process. Once the API answers, it opens the default browser (`STIGMAN_STANDALONE_OPEN_BROWSER=false` to disable). Without a bundled distribution it falls back to external `STIGMAN_DB_*` settings.
- `package.sh` — assembles the end-user bundle (Linux POC): current node runtime, `api/source` with node_modules, both client dists, built docs (`docs/_build/html` → served at `/docs`; warns if missing), the launcher files, and a pruned MySQL (`bin/mysqld` + `bin/mysqladmin` + `lib/private` + `share` + `lib-bundled`; `lib/private` is required — mysqld RUNPATH resolves protobuf/abseil there). Output: `standalone/dist/stig-manager-standalone-linux-x64.tar.gz` (~125MB compressed, ~365MB unpacked). End-user experience: extract, `./start.sh`, browser opens; data lives in `data/` inside the bundle folder.
- `package-win.sh` — same idea for Windows x64, cross-assembled from Linux/CI: `node.exe`, a fresh `npm ci --os=win32 --cpu=x64` of the API dependencies (platform-specific optional deps like `ffi-rs` must match the target; `file:` deps are zipped dereferenced), both client dists, docs, and a pruned MySQL winx64 (`mysqld.exe` + `mysqladmin.exe` + runtime DLLs from `bin/` + `share/`). Launcher is `start.cmd` (keeps the console window on failure). Output: `standalone/dist/stig-manager-standalone-win-x64.zip` (~104MB compressed, ~300MB unpacked).

The auth flow as seen by the API and clients is identical to Keycloak: oidc-worker code flow with PKCE, JWKS signature verification, silent refresh, privileges from `realm_access.roles`. Auth is not bypassed — requests without a token still get 401. The Grant system is untouched; the local user owns whatever Collections they create.

## Run (POC)

Runs on Windows and Linux (pure Node core, no shell dependencies). Needs built clients (or `STIGMAN_CLIENT_DIRECTORY=../../client/src`).

With a bundled MySQL distribution (preparation covered in the build section below):

```
STIGMAN_STANDALONE_MYSQL_DIR=/path/to/mysql-dist node standalone/start.js
# browse http://localhost:42001
```

Or against an external MySQL 8.4:

```
STIGMAN_DB_PASSWORD=... [other STIGMAN_DB_* as usual] node standalone/start.js
```

Default ports: app `42001` (`STIGMAN_API_PORT` overrides), provider `42000` (`STIGMAN_STANDALONE_AUTH_PORT`); MySQL takes a free ephemeral loopback port each run (recorded in `standalone.json`).

Env: `STIGMAN_STANDALONE_DATA` (data root, default `standalone/data/` — gitignored), `STIGMAN_STANDALONE_OPEN_BROWSER=false` (skip browser launch). Full reference: `envvars-standalone.csv` in the docs.

## Build the bundles

Linux: `./standalone/package.sh <mysql-dist-dir> [staging-dir]`
Windows (cross-assembled): `./standalone/package-win.sh <mysql-winx64-dir> <node-win-x64-dir> [staging-dir]` — the MySQL winx64 zip and the node win-x64 zip, both extracted; needs network for the win32-targeted `npm ci`.

Staging defaults to `standalone/dist/` (gitignored). Everything else is copied from the working tree, so build the inputs first:

- `api/source/node_modules` — `cd api/source && npm ci` (hard requirement)
- `client/dist` — `cd client && ./build.sh` (needs `npm i -g uglify-js`; hard requirement)
- `clientV2/dist` — `cd clientV2 && npm ci && npm run build` (skipped if absent)
- `docs/_build/html` — `cd docs && ./build.sh` (Docker Sphinx build; warns if absent — bundle 404s on `/docs`)
- the running `node` — becomes `bin/node`, so build with the version you want to ship
- `<mysql-dist-dir>` — extracted MySQL 8.4.x `linux-glibc2.28-x86_64-minimal` tarball with a `lib-bundled/` added:

```
tar xf mysql-8.4.x-linux-glibc2.28-x86_64-minimal.tar.xz
# mysqld needs libaio.so.1 + libnuma.so.1; ship them app-local in <dist>/lib-bundled
# (extract from the libaio1t64/libnuma1 debs; symlink libaio.so.1 -> libaio.so.1t64.0.2)
LD_LIBRARY_PATH=<dist>/lib-bundled <dist>/bin/mysqld --version   # sanity check
```

CI does all of the above: `.github/workflows/build-standalone.yml` (manual dispatch) builds clients + docs, fetches the pinned MySQL distributions (linux minimal tarball + winx64 zip) and the node win-x64 zip, assembles `lib-bundled`, runs both package scripts, smoke-tests the extracted Linux bundle inline and the Windows bundle in a `windows-latest` job (API up, clients + docs served, issuer discovery, single mysqld, clean shutdown), and uploads both archives as artifacts.

Docs section: `docs/installation-and-setup/installation-and-setup.rst` (`deploy-standalone`) and `envvars-standalone.csv` in the Environment Variables reference.

## Verified

- Provider contract: discovery/authorize/token/jwks; PKCE enforced, codes single-use and 60s-expiring, non-loopback redirect_uri rejected, refresh grant works.
- Token round trip against the live API: `GET /user` auto-provisions the fixed user with both privileges, `GET /users?elevate=true` 200, `POST /collections` 201 (note: `grants` is a required body property), tokenless request 401.
- Bundled MySQL on Linux (WSL2, Ubuntu 24.04, mysql-8.4.10 minimal tarball): first-run datadir init + full migration run, restart reuses datadir/password from `standalone.json` and data persists, SIGTERM produces a clean mysqld `Shutdown complete`, no orphan process.
- Packaged bundle: extracted `stig-manager-standalone-linux-x64.tar.gz` to a fresh directory, ran `./start.sh` — datadir init, migrations, both clients and `/docs` served, token round trip good, clean shutdown.
- Windows bundle (Windows 10/11 x64, no VC++ redist install needed): extracted `stig-manager-standalone-win-x64.zip`, ran `start.cmd` — mysqld.exe datadir init + TCP provisioning, migrations, clients and `/docs` served, single mysqld process, API and issuer both bound to `127.0.0.1` only, `mysqladmin shutdown` produces a normal shutdown.

## Portable MySQL

MySQL's official no-install zip/tar distribution (same 8.4.x we require), run as an unprivileged child process by `db.js`. `db.js` adds `lib-bundled/` to `LD_LIBRARY_PATH` when spawning (see the build section for preparing a distribution). The unix socket used for root provisioning lives under the OS tmp dir (107-byte socket path limit); Windows provisions over TCP instead. Target bundle layout:

```
stig-manager-standalone/
  start.cmd / start.sh
  bin/node(.exe)
  app/          api/source + node_modules, client dists, standalone/
  mysql/        pruned MySQL 8.4 no-install distribution
  data/         created on first run; survives app-folder replacement
    mysql/          datadir
    standalone.json generated: db port, random db password
```

Signal handling: the API's own handler calls `process.exit()` before an async shutdown could finish, so `start.js` registers `db.terminate()` first — fire-and-forget SIGTERM (Linux) or a detached `mysqladmin shutdown` (Windows); mysqld completes its clean shutdown on its own. Hard kill/crash is survivable — InnoDB auto-recovers on next start.

Not yet done in `db.js`/packaging: single-instance guard (second launch should open the browser to the running instance), preflight self-check messages. MySQL upgrades a datadir automatically within 8.x but must never be downgraded.

## Locked-down environments (posture)

The UI runs entirely in the machine's already-approved browser — no Electron, which would add an unvetted Chromium without removing any blocked executable. Odds of running scale with lockdown tier:

- Ordinary hardening (no admin, AV, SmartScreen): design already complies — loopback-only listeners (no firewall prompt), no installer/services/registry/privileged ports, nothing executed from %TEMP%, only well-known vendor-signed binaries (node: OpenJS, mysqld: Oracle). No SEA/pkg single-exe packing — packed blobs trip AV heuristics.
- AppLocker/WDAC publisher rules: hinges on Authenticode-signing our launcher; vendor signatures cover the rest.
- Default-deny allowlisting (NMCI proper): no packaging choice helps — requires the approval pipeline (e.g. DADMS). Engineering contribution: per-release manifest of executables + hashes, no outbound network, no telemetry, one-page security-posture doc in the bundle.

Support-load mitigations: launcher preflight self-check (bind loopback, write datadir, start mysqld — each failure a plain-English message), and a support-bundle script that zips logs/config (minus secrets).

## Other proposal items (not built)

- Signing key persistence (currently ephemeral; a restart forces a silent re-auth).
- Code-signing binaries for AppLocker-type environments.
