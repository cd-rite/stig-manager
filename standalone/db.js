'use strict'

// Portable MySQL lifecycle for STIG Manager Standalone.
// Runs a bundled MySQL no-install distribution as an unprivileged child process:
// initialize datadir on first run, start on a free loopback port, provision the
// stigman schema/user, and shut down gracefully via SQL SHUTDOWN.
//
// Uses the API's own mysql2 dependency for provisioning -- no packages of its own.

const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const os = require('node:os')

const mysql = require(path.join(__dirname, '../api/source/node_modules/mysql2/promise'))

const IS_WINDOWS = os.platform() === 'win32'

function log (message, detail) {
  console.log(`[standalone-db] ${message}`, detail ?? '')
}

function mysqldPath (mysqlDir) {
  return path.join(mysqlDir, 'bin', IS_WINDOWS ? 'mysqld.exe' : 'mysqld')
}

function getFreePort () {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function readState (stateFile) {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  }
  catch {
    return null
  }
}

function serverArgs ({ mysqlDir, datadir, port, socket, errorLog }) {
  const args = [
    '--no-defaults',
    `--basedir=${mysqlDir}`,
    `--datadir=${datadir}`,
    `--log-error=${errorLog}`,
    '--bind-address=127.0.0.1',
    `--port=${port}`,
    '--mysqlx=OFF',
    '--skip-log-bin',
    '--performance-schema=OFF',
    `--innodb-buffer-pool-size=${process.env.STIGMAN_STANDALONE_DB_BUFFER_POOL_SIZE || '512M'}`,
    '--sort-buffer-size=16M'
  ]
  if (IS_WINDOWS) {
    // single-process mysqld: without this, Windows mysqld runs a monitor parent
    // plus a worker child, and the spawned pid is not the server
    args.push('--no-monitor')
  }
  else {
    args.push(`--socket=${socket}`)
  }
  return args
}

function spawnMysqld (mysqlDir, args) {
  const bundledLib = path.join(mysqlDir, 'lib-bundled')
  const env = { ...process.env }
  if (!IS_WINDOWS && fs.existsSync(bundledLib)) {
    env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH ? `${bundledLib}:${env.LD_LIBRARY_PATH}` : bundledLib
  }
  return spawn(mysqldPath(mysqlDir), args, { env, stdio: 'ignore', windowsHide: true })
}

function initializeDatadir (mysqlDir, datadir, errorLog) {
  log('initializing new data directory', datadir)
  fs.mkdirSync(datadir, { recursive: true })
  return new Promise((resolve, reject) => {
    const child = spawnMysqld(mysqlDir, [
      '--no-defaults',
      '--initialize-insecure',
      `--basedir=${mysqlDir}`,
      `--datadir=${datadir}`,
      `--log-error=${errorLog}`
    ])
    child.on('error', reject)
    child.on('exit', code => {
      if (code === 0) resolve()
      else reject(new Error(`mysqld --initialize-insecure exited with code ${code}, see ${errorLog}`))
    })
  })
}

async function waitForReady (connectionConfig, child, errorLog, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs
  let exited = false
  child.once('exit', () => { exited = true })
  while (Date.now() < deadline) {
    if (exited) throw new Error(`mysqld exited during startup, see ${errorLog}`)
    try {
      const conn = await mysql.createConnection(connectionConfig)
      await conn.end()
      return
    }
    catch {
      await new Promise(r => setTimeout(r, 250))
    }
  }
  throw new Error(`mysqld not ready after ${timeoutMs}ms, see ${errorLog}`)
}

async function provision (rootConfig, { schema, username, password }) {
  const conn = await mysql.createConnection(rootConfig)
  try {
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${schema}\``)
    for (const host of ['localhost', '127.0.0.1']) {
      await conn.query(`CREATE USER IF NOT EXISTS '${username}'@'${host}' IDENTIFIED BY ${conn.escape(password)}`)
      await conn.query(`ALTER USER '${username}'@'${host}' IDENTIFIED BY ${conn.escape(password)}`)
      await conn.query(`GRANT ALL ON \`${schema}\`.* TO '${username}'@'${host}'`)
    }
  }
  finally {
    await conn.end()
  }
}

// Starts the bundled MySQL server. Returns { port, schema, username, password, stop }.
async function startDatabase ({
  mysqlDir,
  dataRoot,
  schema = 'stigman',
  username = 'stigman'
} = {}) {
  if (!fs.existsSync(mysqldPath(mysqlDir))) {
    throw new Error(`mysqld not found under ${mysqlDir}`)
  }
  const datadir = path.join(dataRoot, 'mysql')
  const logDir = path.join(dataRoot, 'log')
  const stateFile = path.join(dataRoot, 'standalone.json')
  const errorLog = path.join(logDir, 'mysqld.err')
  // unix socket paths are limited to ~107 bytes, so key a short tmp name to the data root
  const socketName = `stigman-db-${crypto.createHash('sha256').update(dataRoot).digest('hex').slice(0, 8)}.sock`
  let socket = path.join(os.tmpdir(), socketName)
  if (socket.length > 100) socket = path.join('/tmp', socketName)
  fs.mkdirSync(logDir, { recursive: true })

  const firstRun = !fs.existsSync(path.join(datadir, 'mysql.ibd'))
  if (firstRun) {
    await initializeDatadir(mysqlDir, datadir, errorLog)
  }

  const state = readState(stateFile) ?? {}
  state.password ??= crypto.randomBytes(24).toString('base64url')
  state.port = await getFreePort()
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2))

  log(`starting mysqld on 127.0.0.1:${state.port}`)
  const child = spawnMysqld(mysqlDir, serverArgs({ mysqlDir, datadir, port: state.port, socket, errorLog }))
  child.on('error', err => log('mysqld spawn error', err.message))

  // root@localhost with no password exists only for loopback bootstrap/admin;
  // on linux, connect over the private socket to sidestep host-name resolution
  const rootConfig = IS_WINDOWS
    ? { host: '127.0.0.1', port: state.port, user: 'root' }
    : { socketPath: socket, user: 'root' }

  await waitForReady(rootConfig, child, errorLog)
  await provision(rootConfig, { schema, username, password: state.password })
  log('database ready')

  let stopped = false
  async function stop () {
    if (stopped) return
    stopped = true
    const exited = new Promise(resolve => {
      if (child.exitCode !== null) return resolve()
      child.once('exit', resolve)
    })
    try {
      const conn = await mysql.createConnection(rootConfig)
      await conn.query('SHUTDOWN')
      conn.destroy() // server is going down; no clean COM_QUIT possible
    }
    catch (e) {
      log('graceful shutdown failed, killing mysqld', e.message)
      child.kill()
    }
    await exited
    log('mysqld stopped')
  }

  // fire-and-forget shutdown for signal handlers: the API's own handler will
  // process.exit() before an async stop() could finish, but mysqld shuts down
  // cleanly on its own once signaled
  function terminate () {
    if (stopped || child.exitCode !== null) return
    stopped = true
    if (IS_WINDOWS) {
      const mysqladmin = path.join(mysqlDir, 'bin', 'mysqladmin.exe')
      if (fs.existsSync(mysqladmin)) {
        spawn(mysqladmin, ['--no-defaults', '-h', '127.0.0.1', `--port=${state.port}`, '-u', 'root', 'shutdown'],
          { detached: true, stdio: 'ignore', windowsHide: true }).unref()
        return
      }
    }
    child.kill('SIGTERM')
  }

  return { port: state.port, schema, username, password: state.password, stop, terminate }
}

module.exports = { startDatabase }
