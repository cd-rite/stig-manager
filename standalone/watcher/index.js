'use strict'

// STIG Manager Watcher for STIG Manager Standalone.
// Runs an unmodified copy of the Watcher (fetched from its repository by
// ../fetch-watcher.sh) as a child process of the launcher. It imports the
// checklist files found in one folder into one Collection, as its own user.
//
// The Watcher user holds no privileges. It imports into the Collection where
// it has a Manage (or Owner) Grant; when it has none, the launcher creates the
// "Imports" Collection as the local user and grants it Manage there.

const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const IMPORT_COLLECTION = {
  name: 'Imports',
  description: 'Results imported by STIG Manager Watcher from the standalone import folder.'
}
const ROLE_MANAGE = 3
const ROLE_OWNER = 4

const SERVICE_CLIENT = {
  clientId: 'stigman-watcher',
  username: 'stigman-watcher',
  displayName: 'STIG Manager Watcher'
}

// the API replaces the console methods with its JSON logger once it boots;
// write directly so these stay plain, readable lines
function say (message) {
  process.stdout.write(`[standalone] ${message}\n`)
}

// The Watcher directory, or null when it is not installed
// (run ../fetch-watcher.sh to install it in a source checkout).
function findWatcherDir () {
  const dir = process.env.STIGMAN_STANDALONE_WATCHER_DIR || path.join(__dirname, 'stigman-watcher')
  return fs.existsSync(path.join(dir, 'index.js')) ? dir : null
}

async function apiRequest (apiBase, token, method, endpoint, body) {
  const res = await fetch(`${apiBase}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body && { 'Content-Type': 'application/json' })
    },
    body: body && JSON.stringify(body)
  })
  const text = await res.text()
  if (!res.ok) {
    throw Object.assign(new Error(`${method} ${endpoint} returned ${res.status}: ${text}`), { status: res.status })
  }
  return text ? JSON.parse(text) : null
}

// Returns { collectionId, name } of the Collection the Watcher imports into.
// The first request made as each user also creates that user in STIG Manager.
async function resolveImportCollection ({ apiBase, localAccessToken, serviceAccessToken }) {
  const watcherUser = await apiRequest(apiBase, serviceAccessToken(), 'GET', '/user')
  const managed = watcherUser.collectionGrants
    .filter(grant => grant.roleId >= ROLE_MANAGE)
    .map(grant => grant.collection)
    .sort((a, b) => Number(a.collectionId) - Number(b.collectionId))
  if (managed.length) {
    if (managed.length > 1) {
      say(`the Watcher user can manage ${managed.length} Collections; importing into the oldest, "${managed[0].name}"`)
    }
    return managed[0]
  }

  const localUser = await apiRequest(apiBase, localAccessToken(), 'GET', '/user')
  try {
    const created = await apiRequest(apiBase, localAccessToken(), 'POST', '/collections', {
      ...IMPORT_COLLECTION,
      grants: [
        { userId: localUser.userId, roleId: ROLE_OWNER },
        { userId: watcherUser.userId, roleId: ROLE_MANAGE }
      ]
    })
    say(`created the "${created.name}" Collection for imported results`)
    return created
  }
  catch (err) {
    if (err.status === 422) {
      throw new Error(
        `a Collection named "${IMPORT_COLLECTION.name}" already exists and the "${SERVICE_CLIENT.username}" user has no Manage Grant in it. ` +
        'Grant that user the Manage role in the Collection to import into, then restart STIG Manager.'
      )
    }
    throw err
  }
}

function spawnWatcher ({ watcherDir, apiBase, authority, clientSecret, collectionId, importDir, historyFile, logFile }) {
  // the Watcher needs none of the application settings, which include the database password
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('STIGMAN_'))
  )
  const env = {
    // defaults: a WATCHER_* variable set in the launcher environment overrides these
    WATCHER_MODE: 'scan',
    WATCHER_SCAN_INTERVAL: '60000',
    WATCHER_HISTORY_FILE: historyFile,
    WATCHER_LOG_LEVEL: 'warn',
    WATCHER_LOG_FILE_LEVEL: 'info',
    ...inherited,
    // fixed by the launcher
    WATCHER_PATH: importDir,
    WATCHER_COLLECTION: String(collectionId),
    WATCHER_API_BASE: apiBase,
    WATCHER_AUTHORITY: authority,
    WATCHER_CLIENT_ID: SERVICE_CLIENT.clientId,
    WATCHER_CLIENT_SECRET: clientSecret,
    WATCHER_LOG_FILE: logFile
  }
  // cwd: the Watcher reads its version from ./package.json
  const child = spawn(process.execPath, [path.join(watcherDir, 'index.js')], {
    cwd: watcherDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  })
  // relay through this process's streams so the output also reaches the launch log
  child.stdout.on('data', chunk => process.stdout.write(chunk))
  child.stderr.on('data', chunk => process.stderr.write(chunk))

  let stopping = false
  // SIGINT is the signal the Watcher handles: it writes its scan history, then exits
  process.on('exit', () => {
    stopping = true
    if (child.exitCode === null) child.kill('SIGINT')
  })
  child.on('error', err => say(`the Watcher could not be started: ${err.message}`))
  child.on('exit', code => {
    if (stopping) return
    say(`the Watcher stopped (exit code ${code}); files in ${importDir} are not imported until STIG Manager is restarted. See ${logFile}`)
  })
  return child
}

// Resolves the import Collection, creating it when needed, then starts the Watcher.
async function startWatcher ({ watcherDir, apiBase, authority, clientSecret, importDir, logFile, localAccessToken, serviceAccessToken }) {
  fs.mkdirSync(importDir, { recursive: true })
  // The history lives with the files it lists, where the user can edit it to
  // have a file imported again. The Watcher scans only .ckl, .cklb and .xml
  // files, so it does not read this one as a result.
  // Created here because the Watcher logs a warning when it does not exist yet.
  const historyFile = path.join(importDir, 'watcher-history.txt')
  if (!fs.existsSync(historyFile)) fs.writeFileSync(historyFile, '')
  const collection = await resolveImportCollection({ apiBase, localAccessToken, serviceAccessToken })
  spawnWatcher({ watcherDir, apiBase, authority, clientSecret, collectionId: collection.collectionId, importDir, historyFile, logFile })
  say(`the Watcher imports checklist files placed in ${importDir} into the "${collection.name}" Collection`)
}

module.exports = { SERVICE_CLIENT, IMPORT_COLLECTION, findWatcherDir, startWatcher }
