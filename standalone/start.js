'use strict'

// STIG Manager Standalone launcher (POC).
// Starts the bundled MySQL (when present), then the embedded OIDC provider,
// then boots the unmodified API in-process. Once the API answers it starts
// STIG Manager Watcher (when installed) on the import folder.
//
// MySQL distribution lookup: STIGMAN_STANDALONE_MYSQL_DIR, else ../mysql
// (bundle layout), else assume an external DB via the usual STIGMAN_DB_* vars.

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { startProvider } = require('./oidc-provider')
const { startDatabase } = require('./db')
const watcher = require('./watcher')

const authPort = parseInt(process.env.STIGMAN_STANDALONE_AUTH_PORT) || 42000

function findMysqlDir () {
  if (process.env.STIGMAN_STANDALONE_MYSQL_DIR) return process.env.STIGMAN_STANDALONE_MYSQL_DIR
  // repo layout: <root>/mysql ; bundle layout: <bundle>/mysql beside <bundle>/app
  for (const candidate of [path.join(__dirname, '../mysql'), path.join(__dirname, '../../mysql')]) {
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

function spawnOpener (cmd, args) {
  return spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {})
}

function openBrowser (url) {
  const platform = os.platform()
  if (platform === 'win32') return spawnOpener('cmd', ['/c', 'start', '', url]).unref()
  if (platform === 'darwin') return spawnOpener('open', [url]).unref()
  if (os.release().toLowerCase().includes('microsoft')) {
    // WSL: xdg-open is usually not wired to a browser; use a Windows opener
    spawnOpener('wslview', [url])
      .on('error', () => spawnOpener('powershell.exe', ['-NoProfile', '-Command', `Start-Process "${url}"`]).unref())
      .unref()
    return
  }
  spawnOpener('xdg-open', [url]).unref()
}

// resolves once the API answers; never settles if it does not within two minutes
function whenApiReady (url) {
  return new Promise(resolve => {
    const deadline = Date.now() + 120000
    const timer = setInterval(async () => {
      if (Date.now() > deadline) return clearInterval(timer)
      try {
        // GET, not HEAD -- the API's spec router rejects undeclared methods with 405
        const res = await fetch(`${url}/api/op/definition`)
        await res.body?.cancel()
        if (!res.ok) return
      }
      catch {
        return
      }
      clearInterval(timer)
      resolve()
    }, 1000)
    timer.unref()
  })
}

// announce readiness, then open the default browser (best effort)
function announceAndOpenBrowser (url) {
  // the API replaces the console methods with its JSON logger once it boots;
  // write directly to stdout so these stay plain, readable lines
  process.stdout.write(`[standalone] STIG Manager started successfully\n`)
  process.stdout.write(`[standalone] if your browser does not open automatically, browse to ${url}\n`)
  if (process.env.STIGMAN_STANDALONE_OPEN_BROWSER !== 'false') openBrowser(url)
}

// no colons: the name must be valid on Windows
const launchStamp = new Date().toISOString().replace(/\.\d+Z$/, '').replace(/:/g, '-')

// Path of this launch's <prefix>-<start time>.log under <dataRoot>/log. Removes
// older files of the same prefix so that `keep` remain, this launch included.
function launchLogPath (dataRoot, prefix, keep = 10) {
  const logDir = path.join(dataRoot, 'log')
  fs.mkdirSync(logDir, { recursive: true })
  const previous = fs.readdirSync(logDir)
    .filter(name => name.startsWith(`${prefix}-`) && name.endsWith('.log'))
    .sort()
  for (const name of previous.slice(0, Math.max(0, previous.length - (keep - 1)))) {
    fs.rmSync(path.join(logDir, name), { force: true })
  }
  return path.join(logDir, `${prefix}-${launchStamp}.log`)
}

// The API logs only to the console. Copy everything written there into a
// per-launch file under <dataRoot>/log and keep the most recent launches, so a
// log survives the console window closing.
function startLogFile (dataRoot) {
  try {
    const file = launchLogPath(dataRoot, 'app')
    const fd = fs.openSync(file, 'a')
    for (const stream of [process.stdout, process.stderr]) {
      const write = stream.write.bind(stream)
      stream.write = (chunk, ...rest) => {
        // synchronous, so lines written just before process.exit() are not lost
        try { fs.writeSync(fd, chunk) } catch {}
        return write(chunk, ...rest)
      }
    }
    console.log(`[standalone] logging to ${file}`)
  }
  catch (err) {
    console.error('[standalone] log file unavailable, logging to the console only:', err.message)
  }
}

async function main () {
  const dataRoot = process.env.STIGMAN_STANDALONE_DATA || path.join(__dirname, 'data')
  startLogFile(dataRoot)
  const mysqlDir = findMysqlDir()
  if (mysqlDir) {
    const db = await startDatabase({
      mysqlDir,
      dataRoot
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

  const watcherDir = process.env.STIGMAN_STANDALONE_WATCHER === 'false' ? null : watcher.findWatcherDir()
  // the bundle launchers point this at an "imports" folder beside the start script
  const importDir = path.resolve(process.env.STIGMAN_STANDALONE_IMPORT_DIR || path.join(__dirname, 'imports'))
  // only this launch's Watcher process is given the secret
  const serviceClient = watcherDir
    ? { ...watcher.SERVICE_CLIENT, clientSecret: crypto.randomBytes(32).toString('hex') }
    : undefined

  const { issuer, localAccessToken, serviceAccessToken } = await startProvider({ port: authPort, serviceClient })
  process.env.STIGMAN_OIDC_PROVIDER = issuer
  // standalone posture: loopback only, unless deliberately overridden
  process.env.STIGMAN_API_ADDRESS ??= '127.0.0.1'
  process.env.STIGMAN_API_PORT ??= '42001'
  // warnings/errors only on the console; raise to 3+ when troubleshooting
  process.env.STIGMAN_LOG_LEVEL ??= '2'
  // Home-page welcome widget: explain the standalone posture (all overridable)
  process.env.STIGMAN_CLIENT_WELCOME_TITLE ??= 'Standalone Instance'
  process.env.STIGMAN_CLIENT_WELCOME_MESSAGE ??=
    'This copy of STIG Manager runs entirely on this computer. There are no accounts or logins -- ' +
    'you are the single Local User, with full access. Nothing is served to the network. ' +
    'All of your work is kept in the "data" folder next to the app; to back it up or move it, ' +
    'close the app and copy that folder.' +
    (watcherDir
      ? ` Checklist files (CKL, CKLB, XCCDF) placed in ${importDir} are imported automatically into the ` +
        `"${watcher.IMPORT_COLLECTION.name}" Collection, for STIGs that are in the STIG Library.`
      : '')

  const appUrl = `http://localhost:${process.env.STIGMAN_API_PORT}`
  whenApiReady(appUrl).then(async () => {
    if (watcherDir) {
      try {
        await watcher.startWatcher({
          watcherDir,
          apiBase: `${appUrl}/api`,
          authority: issuer,
          clientSecret: serviceClient.clientSecret,
          importDir,
          logFile: launchLogPath(dataRoot, 'watcher'),
          localAccessToken,
          serviceAccessToken
        })
      }
      catch (err) {
        process.stdout.write(`[standalone] the Watcher was not started: ${err.message}\n`)
      }
    }
    else {
      process.stdout.write('[standalone] STIG Manager Watcher is not installed or is disabled; the import folder is not watched\n')
    }
    announceAndOpenBrowser(appUrl)
  })
  require(path.join(__dirname, '../api/source/index.js'))
}

main().catch(err => {
  console.error('[standalone] failed to start:', err.message)
  process.exit(1)
})
