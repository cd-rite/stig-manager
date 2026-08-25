'use strict'

// STIG Manager Standalone launcher (POC).
// Starts the bundled MySQL (when present), then the embedded OIDC provider,
// then boots the unmodified API in-process.
//
// MySQL distribution lookup: STIGMAN_STANDALONE_MYSQL_DIR, else ../mysql
// (bundle layout), else assume an external DB via the usual STIGMAN_DB_* vars.

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawn } = require('node:child_process')
const { startProvider } = require('./oidc-provider')
const { startDatabase } = require('./db')

const authPort = parseInt(process.env.STIGMAN_STANDALONE_AUTH_PORT) || 54001

function findMysqlDir () {
  if (process.env.STIGMAN_STANDALONE_MYSQL_DIR) return process.env.STIGMAN_STANDALONE_MYSQL_DIR
  // repo layout: <root>/mysql ; bundle layout: <bundle>/mysql beside <bundle>/app
  for (const candidate of [path.join(__dirname, '../mysql'), path.join(__dirname, '../../mysql')]) {
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

// after the API comes up, open the user's default browser (best effort)
function openBrowserWhenReady (url) {
  if (process.env.STIGMAN_STANDALONE_OPEN_BROWSER === 'false') return
  const deadline = Date.now() + 120000
  const timer = setInterval(async () => {
    if (Date.now() > deadline) return clearInterval(timer)
    try {
      const res = await fetch(`${url}/api/op/definition`, { method: 'HEAD' })
      if (!res.ok) return
    }
    catch {
      return
    }
    clearInterval(timer)
    console.log(`[standalone] ready -- ${url}`)
    const platform = os.platform()
    const [cmd, args] = platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]]
    spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
  }, 1000)
  timer.unref()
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
  openBrowserWhenReady(`http://localhost:${process.env.STIGMAN_API_PORT || 54000}`)
  require(path.join(__dirname, '../api/source/index.js'))
}

main().catch(err => {
  console.error('[standalone] failed to start:', err.message)
  process.exit(1)
})
