# STIG Manager Standalone (POC)

Single-user, local-only build for people who want the checklist presentation without deploying the real app (no OIDC provider, no devops). Offered as a convenience; app behavior otherwise identical.

## What changes vs a traditional deployment

Nothing in `api/`, `client/`, or `clientV2/`. Keycloak is replaced by an embedded loopback OIDC provider; everything else is stock:

- `oidc-provider.js` — ~200-line OP on `127.0.0.1` (default `:54001`): discovery, `/authorize` (PKCE S256 required, `response_mode=query`, loopback `redirect_uri` only), `/token` (authorization_code + refresh_token grants; refresh slides, so the session lives as long as the app runs), `/jwks`. Ephemeral RS256 keypair per process. Every authorization instantly 302s back with a code — no login UI. The user is always `admin` with privileges `admin` + `create_collection` and the full stig-manager scope set. No `end_session_endpoint`, so the clients hide logout.
- `start.js` — starts the provider, sets `STIGMAN_OIDC_PROVIDER` to it, defaults `STIGMAN_API_ADDRESS` to `127.0.0.1`, then requires `api/source/index.js` in-process.

The auth flow as seen by the API and clients is identical to Keycloak: oidc-worker code flow with PKCE, JWKS signature verification, silent refresh, privileges from `realm_access.roles`. Auth is not bypassed — requests without a token still get 401. The Grant system is untouched; the admin user owns whatever Collections they create.

## Run (POC)

Runs on Windows and Linux (pure Node core, no shell dependencies). Needs a reachable MySQL 8.4 and built clients (or `STIGMAN_CLIENT_DIRECTORY=../../client/src`).

```
STIGMAN_DB_PASSWORD=... [other STIGMAN_DB_* as usual] node standalone/start.js
# browse http://localhost:54000
```

`STIGMAN_STANDALONE_AUTH_PORT` overrides the provider port (default 54001).

## Verified

- Provider contract: discovery/authorize/token/jwks; PKCE enforced, codes single-use and 60s-expiring, non-loopback redirect_uri rejected, refresh grant works.
- Full boot against a throwaway `mysql:8.4` container: migrations ran, API pulled JWKS from the embedded provider.
- Token round trip against the live API: `GET /user` auto-provisions `admin` with both privileges, `GET /users?elevate=true` 200, `POST /collections` 201, tokenless request 401.

## Not built yet (proposal)

- Bundled portable MySQL: `mysqld --initialize-insecure` into a user-space datadir, loopback port; keeps SQL/collations/migrations identical. No SQLite port — permanent dual-dialect tax.
- Packaging: zip with node runtime + `api/` + client dists + pruned mysqld; launcher opens browser, shuts mysqld down cleanly on exit.
- Persistence/updates: datadir survives app-folder replacement; Umzug migrates on next start; backup and escape-hatch to a real deployment via the existing appdata export.
- Signing key persistence (currently ephemeral; a restart forces a silent re-auth).
- Code-signing binaries for AppLocker-type environments.
