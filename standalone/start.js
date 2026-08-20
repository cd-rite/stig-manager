'use strict'

// STIG Manager Standalone launcher (POC).
// Starts the embedded OIDC provider, points the unmodified API/clients at it,
// then boots the API in-process. Database env vars pass through as usual.

const path = require('node:path')
const { startProvider } = require('./oidc-provider')

const authPort = parseInt(process.env.STIGMAN_STANDALONE_AUTH_PORT) || 54001

startProvider({ port: authPort })
  .then(({ issuer }) => {
    process.env.STIGMAN_OIDC_PROVIDER = issuer
    // standalone posture: loopback only, unless deliberately overridden
    process.env.STIGMAN_API_ADDRESS ??= '127.0.0.1'
    require(path.join(__dirname, '../api/source/index.js'))
  })
  .catch(err => {
    console.error('[standalone-auth] failed to start:', err.message)
    process.exit(1)
  })
