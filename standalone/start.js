'use strict'

// STIG Manager Standalone launcher (POC).
// Starts the bundled MySQL (when present), then the embedded OIDC provider,
// then boots the unmodified API in-process.
//
// MySQL distribution lookup: STIGMAN_STANDALONE_MYSQL_DIR, else ../mysql
// (bundle layout), else assume an external DB via the usual STIGMAN_DB_* vars.

const fs = require('node:fs')
const path = require('node:path')
const { startProvider } = require('./oidc-provider')
const { startDatabase } = require('./db')

const authPort = parseInt(process.env.STIGMAN_STANDALONE_AUTH_PORT) || 54001

function findMysqlDir () {
  if (process.env.STIGMAN_STANDALONE_MYSQL_DIR) return process.env.STIGMAN_STANDALONE_MYSQL_DIR
  const bundled = path.join(__dirname, '../mysql')
  return fs.existsSync(bundled) ? bundled : null
}

async function main () {
  const mysqlDir = findMysqlDir()
  if (mysqlDir) {
    const db = await startDatabase({
      mysqlDir,
      dataRoot: process.env.STIGMAN_STANDALONE_DATA || path.join(__dirname, 'data')
    })
    process.env.STIGMAN_DB_HOST = '127.0.0.1'
    process.env.STIGMAN_DB_PORT = String(db.port)
    process.env.STIGMAN_DB_USER = db.username
    process.env.STIGMAN_DB_PASSWORD = db.password
    process.env.STIGMAN_DB_SCHEMA = db.schema
    // run before the API's own signal handler exits the process
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      process.on(signal, () => db.terminate())
    }
  }
  else {
    console.log('[standalone] no bundled MySQL found, using external STIGMAN_DB_* settings')
  }

  const { issuer } = await startProvider({ port: authPort })
  process.env.STIGMAN_OIDC_PROVIDER = issuer
  // standalone posture: loopback only, unless deliberately overridden
  process.env.STIGMAN_API_ADDRESS ??= '127.0.0.1'
  require(path.join(__dirname, '../api/source/index.js'))
}

main().catch(err => {
  console.error('[standalone] failed to start:', err.message)
  process.exit(1)
})
