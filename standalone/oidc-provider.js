'use strict'

// Embedded loopback OIDC provider for STIG Manager Standalone.
// Satisfies the discovery/authorize/token/jwks contract expected by the API
// (utils/auth.js + utils/jwksCache.js) and the client oidc-worker, so both
// run unmodified. Every authorization instantly succeeds as a fixed local user
// holding the admin and create_collection privileges.
//
// An optional service client can obtain tokens with the client_credentials
// grant. Its tokens identify a separate user that holds no privileges, so what
// it can reach is decided only by the Collection Grants it is given.

const http = require('node:http')
const crypto = require('node:crypto')

const SCOPE_STR = [
  'openid',
  'stig-manager:stig',
  'stig-manager:stig:read',
  'stig-manager:collection',
  'stig-manager:user',
  'stig-manager:user:read',
  'stig-manager:op'
].join(' ')

// what STIG Manager Watcher requests
const SERVICE_SCOPE_STR = [
  'stig-manager:stig:read',
  'stig-manager:collection',
  'stig-manager:user:read'
].join(' ')

const CODE_LIFETIME_MS = 60 * 1000

function b64uJson (obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url')
}

function startProvider ({
  port = 54001,
  address = '127.0.0.1',
  username = 'localuser',
  displayName = 'Local User',
  accessTokenLifetime = 600,
  refreshTokenLifetime = 86400,
  serviceClient // optional: { clientId, clientSecret, username, displayName }
} = {}) {
  const issuer = `http://localhost:${port}`
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const publicJwk = publicKey.export({ format: 'jwk' })
  const kid = crypto.randomUUID()
  Object.assign(publicJwk, { kid, alg: 'RS256', use: 'sig' })

  const codes = new Map() // code -> { codeChallenge, expires }

  const localIdentity = { username, displayName, scope: SCOPE_STR, roles: ['admin', 'create_collection'] }
  const serviceIdentity = serviceClient && {
    username: serviceClient.username,
    displayName: serviceClient.displayName,
    scope: SERVICE_SCOPE_STR,
    roles: []
  }

  function signJwt (payload) {
    const signingInput = `${b64uJson({ alg: 'RS256', typ: 'JWT', kid })}.${b64uJson(payload)}`
    const signature = crypto.sign('RSA-SHA256', Buffer.from(signingInput), privateKey).toString('base64url')
    return `${signingInput}.${signature}`
  }

  function verifyJwt (token) {
    const [header, payload, signature] = token?.split('.') ?? []
    if (!header || !payload || !signature) return null
    const valid = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${header}.${payload}`),
      publicKey,
      Buffer.from(signature, 'base64url')
    )
    if (!valid) return null
    try {
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
      if (claims.exp * 1000 < Date.now()) return null
      return claims
    }
    catch {
      return null
    }
  }

  function signAccessToken (identity) {
    const now = Math.floor(Date.now() / 1000)
    return signJwt({
      iss: issuer,
      sub: identity.username,
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + accessTokenLifetime,
      preferred_username: identity.username,
      name: identity.displayName,
      scope: identity.scope,
      realm_access: { roles: identity.roles }
    })
  }

  function issueTokens () {
    const now = Math.floor(Date.now() / 1000)
    const access_token = signAccessToken(localIdentity)
    // refresh tokens slide: each refresh grant returns a new full-lifetime refresh token
    const refresh_token = signJwt({
      iss: issuer,
      sub: username,
      typ: 'Refresh',
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + refreshTokenLifetime
    })
    return { access_token, refresh_token, token_type: 'Bearer', expires_in: accessTokenLifetime, scope: SCOPE_STR }
  }

  function sendJson (res, status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(obj))
  }

  function tokenError (res, error_description) {
    sendJson(res, 400, { error: 'invalid_grant', error_description })
  }

  // client_secret_basic (Authorization header) or client_secret_post (form body)
  function getClientCredentials (authorization, form) {
    const [scheme, encoded] = authorization?.split(' ') ?? []
    if (scheme?.toLowerCase() === 'basic' && encoded) {
      const decoded = Buffer.from(encoded, 'base64').toString()
      const separator = decoded.indexOf(':')
      if (separator !== -1) {
        return { clientId: decoded.slice(0, separator), clientSecret: decoded.slice(separator + 1) }
      }
    }
    return { clientId: form.get('client_id'), clientSecret: form.get('client_secret') }
  }

  function isServiceClient ({ clientId, clientSecret }) {
    if (!serviceClient || clientId !== serviceClient.clientId || typeof clientSecret !== 'string') return false
    const digest = value => crypto.createHash('sha256').update(value).digest()
    return crypto.timingSafeEqual(digest(clientSecret), digest(serviceClient.clientSecret))
  }

  function isLoopbackRedirect (redirectUri) {
    try {
      const { hostname } = new URL(redirectUri)
      return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
    }
    catch {
      return false
    }
  }

  function handleAuthorize (url, res) {
    const p = url.searchParams
    if (p.get('response_type') !== 'code') {
      return sendJson(res, 400, { error: 'unsupported_response_type' })
    }
    if (p.get('response_mode') && p.get('response_mode') !== 'query') {
      return sendJson(res, 400, { error: 'invalid_request', error_description: 'only response_mode=query is supported' })
    }
    const redirectUri = p.get('redirect_uri')
    const codeChallenge = p.get('code_challenge')
    if (!redirectUri || !isLoopbackRedirect(redirectUri)) {
      return sendJson(res, 400, { error: 'invalid_request', error_description: 'redirect_uri must be a loopback origin' })
    }
    if (!codeChallenge || p.get('code_challenge_method') !== 'S256') {
      return sendJson(res, 400, { error: 'invalid_request', error_description: 'PKCE S256 is required' })
    }
    const code = crypto.randomUUID()
    codes.set(code, { codeChallenge, expires: Date.now() + CODE_LIFETIME_MS })
    const location = new URL(redirectUri)
    location.searchParams.set('code', code)
    if (p.get('state')) location.searchParams.set('state', p.get('state'))
    res.writeHead(302, { Location: location.toString() })
    res.end()
  }

  function handleToken (req, body, res) {
    const p = new URLSearchParams(body)
    const grantType = p.get('grant_type')
    if (grantType === 'client_credentials') {
      if (!isServiceClient(getClientCredentials(req.headers.authorization, p))) {
        return sendJson(res, 401, { error: 'invalid_client' })
      }
      return sendJson(res, 200, {
        access_token: signAccessToken(serviceIdentity),
        token_type: 'Bearer',
        expires_in: accessTokenLifetime,
        scope: serviceIdentity.scope
      })
    }
    if (grantType === 'authorization_code') {
      const grant = codes.get(p.get('code'))
      codes.delete(p.get('code'))
      if (!grant || grant.expires < Date.now()) {
        return tokenError(res, 'unknown or expired authorization code')
      }
      const challenge = crypto.createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url')
      if (challenge !== grant.codeChallenge) {
        return tokenError(res, 'PKCE verification failed')
      }
      return sendJson(res, 200, issueTokens())
    }
    if (grantType === 'refresh_token') {
      const claims = verifyJwt(p.get('refresh_token'))
      if (claims?.typ !== 'Refresh') {
        return tokenError(res, 'invalid refresh token')
      }
      return sendJson(res, 200, issueTokens())
    }
    sendJson(res, 400, { error: 'unsupported_grant_type' })
  }

  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization'
      })
      return res.end()
    }
    const url = new URL(req.url, issuer)
    if (req.method === 'GET' && url.pathname === '/.well-known/openid-configuration') {
      return sendJson(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: serviceClient
          ? ['authorization_code', 'refresh_token', 'client_credentials']
          : ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        id_token_signing_alg_values_supported: ['RS256'],
        subject_types_supported: ['public'],
        scopes_supported: SCOPE_STR.split(' ')
      })
    }
    if (req.method === 'GET' && url.pathname === '/jwks') {
      return sendJson(res, 200, { keys: [publicJwk] })
    }
    if (req.method === 'GET' && url.pathname === '/authorize') {
      return handleAuthorize(url, res)
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => handleToken(req, body, res))
      return
    }
    sendJson(res, 404, { error: 'not_found' })
  })

  return new Promise((resolve, reject) => {
    server.on('error', reject)
    server.listen(port, address, () => {
      console.log(`[standalone-auth] issuer ${issuer} listening on ${address}:${port} as user "${username}"`)
      // the access token functions let the launcher call the API as either user
      // without a round trip through the token endpoint
      resolve({
        server,
        issuer,
        localAccessToken: () => signAccessToken(localIdentity),
        serviceAccessToken: serviceIdentity && (() => signAccessToken(serviceIdentity))
      })
    })
  })
}

module.exports = { startProvider }
