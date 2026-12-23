'use strict'

// Isolated Bedrock bot worker. Only this child process loads bedboo/mineflayer,
// so the DSH desktop host stays light while the bot is idle or disconnected.
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')

const PLUGIN_DIR = path.resolve(__dirname, '..')
const REPO_DIR = path.join(PLUGIN_DIR, 'vendor', 'bedboo')
const repoRequire = createRequire(path.join(REPO_DIR, 'package.json'))
const DATA_DIR = path.resolve(process.env.DSH_BEDROCK_DATA_DIR || path.join(PLUGIN_DIR, 'data', 'msa'))
const ACCOUNT_ID = 'dsh-bedrock-bot'
const IDLE_TTL_MS = Math.max(5000, Number(process.env.DSH_BEDROCK_IDLE_MS) || 30000)
const DEFAULT_VERSION = '1.26.70'
const MAX_EVENT_TEXT = 1200

let bedbooLib = null
let Vec3 = null
let bot = null
let phase = 'offline'
let server = null
let lastError = null
let onlineSince = null
let authflow = null
let idleTimer = null
let loginGeneration = 0
let login = { status: 'signed_out', running: false }
let startupWaiter = null
let pushEvent = () => {}

function safeText (value, max = 800) {
  let text
  if (typeof value === 'string') text = value
  else if (value instanceof Error) text = value.message || String(value)
  else if (value && typeof value === 'object') {
    if (typeof value.message === 'string') text = value.message
    else {
      try { text = JSON.stringify(value) } catch { text = String(value) }
    }
  } else text = String(value ?? '')
  text = text
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi, 'Bearer [redacted]')
  return text.length > max ? text.slice(0, max) + '…' : text
}

function errorResult (error, code) {
  return { message: safeText(error, 1200) || '未知错误', ...(code ? { code } : {}) }
}

function reply (id, ok, payload) {
  if (!process.connected) return
  process.send({ type: 'response', id, ok, ...(ok ? { result: payload } : { error: payload }) })
}

function emitState () {
  if (!process.connected) return
  try { process.send({ type: 'state', state: currentSnapshot(false) }) } catch {}
}

function round (value, digits = 3) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : null
}

function posOf (position) {
  if (!position) return null
  return { x: round(position.x), y: round(position.y), z: round(position.z) }
}

function readCredentialInfo () {
  const info = { cached: false, refreshable: false, microsoftTokenExpiresAt: null }
  let files
  try { files = fs.readdirSync(DATA_DIR) } catch { return info }
  const liveFile = files.find(name => /_live-cache\.json$/.test(name))
  if (!liveFile) return info
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(DATA_DIR, liveFile), 'utf8'))
    const token = parsed && parsed.token
    if (token && typeof token.refresh_token === 'string' && token.refresh_token.length > 0) {
      info.cached = true
      info.refreshable = true
      if (Number.isFinite(token.obtainedOn) && Number.isFinite(token.expires_in)) {
        info.microsoftTokenExpiresAt = new Date(token.obtainedOn + token.expires_in * 1000).toISOString()
      }
    }
  } catch {}
  return info
}

function publicLogin () {
  const out = { status: login.status, running: !!login.running }
  for (const key of ['userCode', 'verificationUri', 'verificationUriComplete', 'expiresInSeconds', 'intervalSeconds', 'error', 'signedInAt', 'xboxReady']) {
    if (login[key] !== undefined) out[key] = login[key]
  }
  return out
}

function delay (ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function cancelIdle () {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
}

function scheduleIdle () {
  cancelIdle()
  if (bot || login.running) return
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (!bot && !login.running && process.connected) process.exit(0)
  }, IDLE_TTL_MS)
}

function getBedboo () {
  if (!bedbooLib) {
    bedbooLib = repoRequire('bedboo')
    Vec3 = repoRequire('vec3')
  }
  return bedbooLib
}

function currentSnapshot (detailed = true) {
  const b = bot
  const online = !!b && phase === 'online' && !!b.entity
  const snap = {
    online,
    phase,
    account: {
      login: publicLogin(),
      credentialsCached: readCredentialInfo().cached,
      gamertag: online && server && server.auth === 'microsoft' ? (b.username || null) : null
    },
    server: server ? { ...server } : null,
    since: onlineSince ? new Date(onlineSince).toISOString() : null,
    lastError: lastError || null
  }
  if (!online) return snap
  const p = b.entity.position
  snap.bot = {
    username: b.username || null,
    version: b.version || null,
    protocolVersion: b.protocolVersion || null,
    gameMode: b.game?.gameMode || null,
    dimension: b.game?.dimension || null,
    position: posOf(p),
    yawDeg: round((b.entity.yaw || 0) * 180 / Math.PI, 2),
    pitchDeg: round((b.entity.pitch || 0) * 180 / Math.PI, 2),
    onGround: !!b.entity.onGround,
    vehicle: b.vehicle ? { id: String(b.vehicle.id ?? ''), name: b.vehicle.name || b.vehicle.displayName || 'unknown' } : null,
    health: round(b.health, 2),
    food: round(b.food, 2),
    heldItem: b.heldItem ? { name: b.heldItem.name, count: b.heldItem.count } : null,
    hotbarSlot: Number.isInteger(b.quickBarSlot) ? b.quickBarSlot : null,
    usingHeldItem: !!b.usingHeldItem
  }
  if (!detailed) return snap
  try { snap.players = Object.keys(b.players || {}).slice(0, 100) } catch { snap.players = [] }
  try {
    const start = Number.isInteger(b.QUICK_BAR_START) ? b.QUICK_BAR_START : 36
    const slots = b.inventory?.slots || []
    snap.hotbar = []
    for (let i = 0; i < 9; i++) {
      const item = slots[start + i]
      snap.hotbar.push(item ? { slot: i, name: item.name, count: item.count } : { slot: i, name: null, count: 0 })
    }
    snap.inventory = []
    for (let i = 0; i < slots.length; i++) {
      const item = slots[i]
      if (item && item.name && Number(item.count) > 0) snap.inventory.push({ slot: i, name: item.name, count: item.count })
    }
  } catch { snap.hotbar = []; snap.inventory = [] }
  try {
    const out = []
    for (const entity of Object.values(b.entities || {})) {
      if (!entity || entity === b.entity || entity === b) continue
      const ep = entity.position
      if (!ep || !p) continue
      const dx = ep.x - p.x, dy = ep.y - p.y, dz = ep.z - p.z
      const distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
      if (!Number.isFinite(distance) || distance > 24) continue
      out.push({
        id: String(entity.id),
        name: entity.name || entity.displayName || 'unknown',
        type: entity.type || 'unknown',
        ...(entity.username ? { username: entity.username } : {}),
        position: posOf(ep),
        distance: round(distance, 2),
        ...(Number.isFinite(entity.health) ? { health: entity.health } : {})
      })
    }
    out.sort((a, b2) => a.distance - b2.distance)
    snap.nearbyEntities = out.slice(0, 30)
  } catch { snap.nearbyEntities = [] }
  try {
    const counts = new Map()
    const ox = Math.floor(p.x), oy = Math.floor(p.y), oz = Math.floor(p.z)
    for (let dy = -1; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          const block = b.blockAt(new Vec3(ox + dx, oy + dy, oz + dz), false)
          const name = block && block.name
          if (!name || name === 'air' || name === 'cave_air' || name === 'void_air') continue
          counts.set(name, (counts.get(name) || 0) + 1)
        }
      }
    }
    snap.nearbyBlocks = {
      radiusHorizontal: 2,
      fromY: oy - 1,
      toY: oy + 2,
      blocks: [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b2) => b2.count - a.count || a.name.localeCompare(b2.name))
    }
  } catch { snap.nearbyBlocks = null }
  return snap
}

function setPhase (next) {
  if (phase === next) return
  phase = next
  emitState()
}

function attachBot (b) {
  bot = b
  emitState()
  b.on('login', () => {
    if (bot !== b) return
    if (phase === 'connecting') setPhase('authenticating')
    pushEvent('login', { username: b.username || null })
  })
  b.on('spawn', () => {
    if (bot !== b) return
    phase = 'online'
    onlineSince = Date.now()
    lastError = null
    if (server?.auth === 'microsoft') {
      login.status = 'signed_in'
      login.running = false
      login.signedInAt = login.signedInAt || Date.now()
      login.xboxReady = true
    }
    pushEvent('spawn', {
      username: b.username || null,
      version: b.version || null,
      position: posOf(b.entity?.position)
    })
    emitState()
    if (startupWaiter) { const done = startupWaiter; startupWaiter = null; done({ kind: 'spawn' }) }
  })
  b.on('error', err => {
    if (bot !== b) return
    const message = safeText(err, 1000)
    lastError = message
    pushEvent('error', { message })
    emitState()
    if (startupWaiter && phase !== 'online') {
      const done = startupWaiter
      startupWaiter = null
      done({ kind: 'error', message })
    }
  })
  b.on('kicked', (reason, loggedIn) => {
    if (bot !== b) return
    const text = safeText(reason, 1000)
    phase = 'kicked'
    lastError = text
    pushEvent('kicked', { reason: text, loggedIn: !!loggedIn })
    emitState()
    if (startupWaiter) { const done = startupWaiter; startupWaiter = null; done({ kind: 'kicked', reason: text }) }
  })
  b.on('end', reason => {
    if (bot !== b) return
    const reasonText = safeText(reason || 'disconnected', 200)
    bot = null
    onlineSince = null
    if (login.running) {
      login.running = false
      if (login.status === 'awaiting_user') { login.status = 'error'; login.error = '进服连接在微软登录完成前结束。' }
    }
    if (phase !== 'kicked' && phase !== 'error') phase = 'offline'
    pushEvent('disconnected', { reason: reasonText })
    emitState()
    scheduleIdle()
    if (startupWaiter) { const done = startupWaiter; startupWaiter = null; done({ kind: 'end', reason: reasonText }) }
  })
  b.on('chat', (username, message) => {
    if (bot !== b || username === b.username) return
    pushEvent('chat', { source: safeText(username, 80), message: safeText(message, MAX_EVENT_TEXT) })
  })
  b.on('whisper', (username, message) => {
    if (bot !== b) return
    pushEvent('whisper', { source: safeText(username, 80), message: safeText(message, MAX_EVENT_TEXT) })
  })
  b.on('message', (jsonMsg, position) => {
    if (bot !== b || position === 'chat' || position === 'whisper') return
    let text
    try { text = jsonMsg?.toString?.() ?? String(jsonMsg) } catch { text = String(jsonMsg) }
    pushEvent('system', { message: safeText(text, MAX_EVENT_TEXT) })
  })
  b.on('death', () => {
    if (bot !== b) return
    pushEvent('death', { position: posOf(b.entity?.position) })
    emitState()
  })
  b.on('respawn', () => {
    if (bot !== b) return
    pushEvent('respawn', { position: posOf(b.entity?.position) })
    emitState()
  })
  b.on('playerJoined', player => {
    if (bot === b) pushEvent('playerJoined', { username: safeText(player?.username || '', 80) })
  })
  b.on('playerLeft', player => {
    if (bot === b) pushEvent('playerLeft', { username: safeText(player?.username || '', 80) })
  })
  b.on('forcedMove', () => {
    if (bot === b) emitState()
  })
}

function requireOnline () {
  if (!bot || phase !== 'online' || !bot.entity) {
    throw Object.assign(new Error('机器人当前不在服务器中。请先用 mcbe_join 进服。'), { code: 'NOT_ONLINE' })
  }
  return bot
}

function parseAddress (raw, portOverride) {
  let text = String(raw ?? '').trim()
  if (!text || text.length > 300) throw new Error('address 不能为空，格式为 主机名 或 主机名:端口')
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) throw new Error('address 只填主机名和端口，不要带 http:// 等协议前缀')
  let host, port = portOverride === undefined || portOverride === null ? null : Number(portOverride)
  if (text.startsWith('[')) {
    const end = text.indexOf(']')
    if (end < 0) throw new Error('IPv6 地址缺少右方括号')
    host = text.slice(1, end)
    const rest = text.slice(end + 1)
    if (rest.startsWith(':')) port = Number(rest.slice(1))
    else if (rest) throw new Error('地址格式不正确')
  } else {
    const first = text.indexOf(':')
    if (first >= 0 && first === text.lastIndexOf(':') && /^\d+$/.test(text.slice(first + 1))) {
      host = text.slice(0, first)
      port = Number(text.slice(first + 1))
      portOverride = undefined
    } else host = text
  }
  if (!port) port = 19132
  host = String(host || '').trim()
  if (!host || /\s/.test(host) || host.includes('/')) throw new Error('服务器主机名不合法')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须是 1–65535 的整数')
  return { host, port }
}

function loginErrorText (error) {
  const raw = safeText(error, 1000)
  if (/timed out|timeout/i.test(raw) && /auth|device/i.test(raw)) return '微软登录等待超时，请重新调用 mcbe_account 的 start。'
  if (/authorization_declined|declined/i.test(raw)) return '微软登录被拒绝。'
  if (/expired/i.test(raw) && /code|token/i.test(raw)) return '登录码已过期，请重新调用 mcbe_account 的 start。'
  return raw || '微软登录失败'
}

async function startLogin () {
  cancelIdle()
  if (login.running) return { ok: true, account: publicLogin(), alreadyPending: true }
  if (login.status === 'signed_in') return { ok: true, account: publicLogin(), alreadySignedIn: true }
  if (bot && server?.auth === 'microsoft' && phase === 'online') {
    login.status = 'signed_in'
    login.running = false
    login.signedInAt = login.signedInAt || Date.now()
    login.xboxReady = true
    return { ok: true, account: publicLogin(), alreadySignedIn: true }
  }
  const generation = ++loginGeneration
  const { Authflow, Titles } = repoRequire('prismarine-auth')
  fs.mkdirSync(DATA_DIR, { recursive: true })
  login = { status: 'starting', running: true }
  emitState()
  let codeResolve
  let codeSeen = false
  const codePromise = new Promise(resolve => { codeResolve = resolve })
  let flow
  try {
    flow = new Authflow(ACCOUNT_ID, DATA_DIR, {
      flow: 'live',
      authTitle: Titles.MinecraftNintendoSwitch,
      deviceType: 'Nintendo'
    }, data => {
      if (generation !== loginGeneration) return
      codeSeen = true
      login.status = 'awaiting_user'
      login.userCode = String(data.user_code || '')
      login.verificationUri = String(data.verification_uri || 'https://www.microsoft.com/link')
      if (data.verification_uri_complete) login.verificationUriComplete = String(data.verification_uri_complete)
      login.expiresInSeconds = Number(data.expires_in) || null
      login.intervalSeconds = Number(data.interval) || null
      emitState()
      codeResolve({ kind: 'code' })
    })
    authflow = flow
  } catch (error) {
    login = { status: 'error', running: false, error: loginErrorText(error) }
    emitState()
    scheduleIdle()
    return { ok: false, error: login.error, account: publicLogin() }
  }
  const flowPromise = (async () => {
    try {
      await flow.getMsaToken()
      if (generation !== loginGeneration) return
      login.status = 'checking'
      login.userCode = undefined
      emitState()
      await flow.getXboxToken()
      if (generation !== loginGeneration) return
      login = { status: 'signed_in', running: false, signedInAt: Date.now(), xboxReady: true }
      emitState()
    } catch (error) {
      if (generation !== loginGeneration) return
      login = { status: 'error', running: false, error: loginErrorText(error) }
      emitState()
    } finally {
      if (generation === loginGeneration) {
        login.running = false
        if (!codeSeen && login.status === 'starting') { login.status = 'error'; login.error = '登录流程提前结束' }
        emitState()
        scheduleIdle()
      }
    }
  })()
  const timeout = new Promise(resolve => setTimeout(() => resolve({ kind: 'timeout' }), 25000))
  const first = await Promise.race([codePromise, flowPromise.then(() => ({ kind: 'finished' })), timeout])
  if (first.kind === 'code') {
    return {
      ok: true,
      needsUserAction: true,
      account: publicLogin(),
      instructions: '在浏览器打开 verificationUri，输入 userCode 完成微软官方登录。不要把密码或令牌发给任何人；完成后调用 mcbe_account(status) 确认。'
    }
  }
  if (first.kind === 'finished' || first.kind === 'timeout') {
    const signed = login.status === 'signed_in'
    return { ok: signed || login.running, alreadySignedIn: signed, account: publicLogin(), ...(login.error ? { error: login.error } : {}) }
  }
  return { ok: true, account: publicLogin() }
}

function clearCredentialFiles () {
  let files = []
  try { files = fs.readdirSync(DATA_DIR) } catch { return 0 }
  let removed = 0
  for (const name of files) {
    if (/_(msal|live|sisu|xbl|bed|mca|mcs|pfb)-cache\.json$/.test(name)) {
      try { fs.unlinkSync(path.join(DATA_DIR, name)); removed++ } catch {}
    }
  }
  return removed
}

async function logout () {
  if (bot) throw Object.assign(new Error('请先退出服务器（mcbe_leave），再退出微软账号。'), { code: 'STILL_ONLINE' })
  loginGeneration++
  if (authflow?.msa) authflow.msa.polling = false
  authflow = null
  login = { status: 'signed_out', running: false }
  const removed = clearCredentialFiles()
  emitState()
  scheduleIdle()
  return { ok: true, loggedOut: true, removedCacheFiles: removed, account: publicLogin() }
}

function normalizeStartupFailure (outcome) {
  if (outcome.kind === 'kicked') return '服务器拒绝了连接：' + outcome.reason
  if (outcome.kind === 'error') return '连接失败：' + outcome.message
  if (outcome.kind === 'end') return '连接已结束：' + outcome.reason
  return '等待服务器完成出生超时（60 秒）。服务器可能版本不匹配、未完成加载或网络较慢。'
}

async function joinServer (args) {
  if (bot) {
    if (phase === 'online') return { ok: true, alreadyOnline: true, status: currentSnapshot() }
    throw new Error('已有一个连接正在建立或等待登录完成，请先用 mcbe_leave 结束它。')
  }
  const address = parseAddress(args.address, args.port)
  const offline = args.offline === true
  const version = String(args.version || DEFAULT_VERSION)
  const transport = args.transport || (/^(?:bedrock_)?1\.26\.7[01](?:\.|$)/.test(version) ? 'nethernet' : 'raknet')
  const username = String(args.username || (offline ? 'DSHBot' : ACCOUNT_ID)).trim()
  if (!username || username.length > 32) throw new Error('username 长度应为 1–32 个字符')
  if (!offline) {
    if (login.running) return { ok: true, needsUserAction: true, account: publicLogin(), message: '微软登录仍在等待你完成；完成后再次调用 mcbe_join 即可。' }
    if (!readCredentialInfo().cached && login.status !== 'signed_in') {
      const started = await startLogin()
      return { ok: true, needsUserAction: true, account: started.account, message: '还没有 Microsoft 登录缓存，已发起设备码登录；完成后再调用 mcbe_join。' }
    }
  }
  cancelIdle()
  server = { host: address.host, port: address.port, transport, version, auth: offline ? 'offline' : 'microsoft' }
  lastError = null
  phase = 'connecting'
  emitState()
  let b
  try {
    const bedboo = getBedboo()
    const options = {
      host: address.host,
      port: address.port,
      version,
      transport,
      username: offline ? username : ACCOUNT_ID,
      auth: offline ? 'offline' : 'microsoft',
      logErrors: false,
      hideErrors: true,
      conLog: null
    }
    if (!offline) {
      options.profilesFolder = DATA_DIR
      options.onMsaCode = data => {
        loginGeneration++
        login = {
          status: 'awaiting_user',
          running: true,
          userCode: String(data.user_code || ''),
          verificationUri: String(data.verification_uri || 'https://www.microsoft.com/link'),
          ...(data.verification_uri_complete ? { verificationUriComplete: String(data.verification_uri_complete) } : {}),
          expiresInSeconds: Number(data.expires_in) || null,
          intervalSeconds: Number(data.interval) || null
        }
        phase = 'awaiting_login'
        emitState()
        if (startupWaiter) { const done = startupWaiter; startupWaiter = null; done({ kind: 'challenge' }) }
      }
    }
    b = bedboo.createBot(options)
    attachBot(b)
    const outcome = await new Promise(resolve => {
      let done = false
      const finish = value => {
        if (done) return
        done = true
        clearTimeout(timer)
        if (startupWaiter === finish) startupWaiter = null
        resolve(value)
      }
      startupWaiter = finish
      const timer = setTimeout(() => finish({ kind: 'timeout' }), 60000)
      if (phase === 'online') finish({ kind: 'spawn' })
    })
    if (outcome.kind === 'spawn') {
      return { ok: true, joined: true, status: currentSnapshot(), message: '已进入服务器并完成出生。' }
    }
    if (outcome.kind === 'challenge') {
      return {
        ok: true,
        needsUserAction: true,
        account: publicLogin(),
        status: currentSnapshot(),
        instructions: '此 Microsoft 账号需要重新授权。在浏览器打开 verificationUri 并输入 userCode；完成后调用 mcbe_status 查看是否已进服。'
      }
    }
    if (outcome.kind === 'error') {
      try { b.end('connection failed') } catch {}
      lastError = outcome.message
      throw new Error(normalizeStartupFailure(outcome))
    }
    if (outcome.kind === 'kicked' || outcome.kind === 'end') throw new Error(normalizeStartupFailure(outcome))
    try { b.end('spawn timeout') } catch {}
    throw new Error(normalizeStartupFailure(outcome))
  } catch (error) {
    lastError = safeText(error, 1000)
    if (bot && phase !== 'online') {
      try { bot.end('join failed') } catch {}
    }
    if (phase !== 'awaiting_login' && phase !== 'kicked') phase = lastError ? 'error' : 'offline'
    emitState()
    throw error
  }
}

async function leaveServer () {
  if (!bot) return { ok: true, left: false, message: '当前没有连接。', status: currentSnapshot() }
  const b = bot
  try { b.clearControlStates?.() } catch {}
  try { b.setControlState?.('jump', false) } catch {}
  try {
    if (typeof b.quit === 'function') await Promise.race([b.quit('DSH leave'), delay(2000)])
    else b.end('DSH leave')
  } catch {}
  try { b.end?.('DSH leave') } catch {}
  await delay(100)
  return { ok: true, left: true, status: currentSnapshot() }
}

function waitTicks (b, ticks) {
  return b.waitForTicks(ticks)
}

function finiteNumber (value, name) {
  const n = Number(value)
  if (!Number.isFinite(n)) throw new Error(`${name} 必须是有限数字`)
  return n
}

function movementSummary (start, b) {
  const end = posOf(b.entity.position)
  const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z
  return {
    from: start,
    to: end,
    displacement: { x: round(dx), y: round(dy), z: round(dz) },
    horizontalDistance: round(Math.sqrt(dx * dx + dz * dz)),
    verticalChange: round(dy),
    onGround: !!b.entity.onGround
  }
}

async function moveBot (args) {
  const b = requireOnline()
  if (args.action === 'dismount') {
    if (!b.vehicle) throw new Error('当前没有骑乘矿车、船或其他载具。')
    const vehicle = { id: String(b.vehicle.id ?? ''), name: b.vehicle.name || b.vehicle.displayName || 'unknown' }
    const start = posOf(b.entity.position)
    const dismounted = await new Promise(resolve => {
      let done = false
      const finish = value => {
        if (done) return
        done = true
        clearTimeout(timer)
        b.removeListener('dismount', onDismount)
        resolve(value)
      }
      const onDismount = () => finish(true)
      const timer = setTimeout(() => finish(false), 3000)
      b.once('dismount', onDismount)
      try { b.dismount() } catch { finish(false) }
    })
    if (!dismounted) return { ok: true, action: 'dismount', requested: true, dismounted: false, vehicle, position: posOf(b.entity.position), message: '已发送下车请求，但服务器未在 3 秒内确认。' }
    return { ok: true, action: 'dismount', requested: true, dismounted: true, vehicle, ...movementSummary(start, b) }
  }
  if (args.action === 'stop') {
    b.clearControlStates()
    b.setControlState('jump', false)
    return { ok: true, action: 'stop', controls: 'cleared', position: posOf(b.entity.position) }
  }
  if (args.action === 'look_at') {
    const point = new Vec3(finiteNumber(args.x, 'x'), finiteNumber(args.y, 'y'), finiteNumber(args.z, 'z'))
    await b.lookAt(point, true)
    await waitTicks(b, 1)
    return { ok: true, action: 'look_at', yawDeg: round((b.entity.yaw || 0) * 180 / Math.PI, 2), pitchDeg: round((b.entity.pitch || 0) * 180 / Math.PI, 2) }
  }
  const controls = ['forward', 'back', 'left', 'right']
  const direction = args.direction === undefined || args.direction === null ? null : String(args.direction)
  if (direction !== null && !controls.includes(direction)) throw new Error('direction 只能是 forward、back、left、right')
  if (args.action === 'walk' || args.action === 'jump') {
    const b2 = b
    const start = posOf(b2.entity.position)
    if (args.action === 'walk') {
      if (!direction) throw new Error('walk 需要 direction（forward/back/left/right）')
      const seconds = Math.min(10, Math.max(0.05, finiteNumber(args.seconds ?? 1, 'seconds')))
      const ticks = Math.max(1, Math.round(seconds * 20))
      b2.setControlState(direction, true)
      let jump = false
      let peakY = start.y
      function onPeak () {
        const y = b2.entity?.position?.y
        if (Number.isFinite(y)) peakY = Math.max(peakY, y)
      }
      try {
        if (args.jump === true) {
          b2.on('physicsTick', onPeak)
          b2.setControlState('jump', true)
          await waitTicks(b2, 1)
          b2.setControlState('jump', false)
          jump = true
          await waitTicks(b2, Math.max(0, ticks - 1))
        } else {
          await waitTicks(b2, ticks)
        }
      } finally {
        if (jump) b2.removeListener('physicsTick', onPeak)
        b2.setControlState(direction, false)
        b2.setControlState('jump', false)
      }
      return { ok: true, action: 'walk', direction, ticks, jumped: jump, ...(jump ? { peakY: round(peakY), rise: round(peakY - start.y) } : {}), ...movementSummary(start, b2) }
    }
    if (direction) b2.setControlState(direction, true)
    let peakY = start.y
    let airTicks = 0
    let landed = false
    b2.setControlState('jump', true)
    try {
      await waitTicks(b2, 1)
      b2.setControlState('jump', false)
      for (let i = 0; i < 32; i++) {
        await waitTicks(b2, 1)
        const now = b2.entity.position
        if (Number.isFinite(now.y)) peakY = Math.max(peakY, now.y)
        if (!b2.entity.onGround) airTicks++
        if (i >= 2 && b2.entity.onGround) { landed = true; break }
      }
    } finally {
      b2.setControlState('jump', false)
      if (direction) b2.setControlState(direction, false)
    }
    return { ok: true, action: 'jump', direction, airTicks, landed, peakY: round(peakY), rise: round(peakY - start.y), ...movementSummary(start, b2) }
  }
  throw new Error('action 只能是 walk、jump、look_at、stop、dismount')
}

function targetLabel (entity) {
  return entity.username || entity.displayName || entity.name || String(entity.type || 'unknown')
}

function findEntityTarget (b, args, maxRange) {
  const candidates = Object.values(b.entities || {}).filter(entity => entity && entity !== b.entity && entity !== b && entity.position)
  let target = null
  if (args.entityId !== undefined && args.entityId !== null && String(args.entityId) !== '') {
    target = candidates.find(entity => String(entity.id) === String(args.entityId)) || null
    if (!target) throw new Error(`附近实体列表里没有 id=${args.entityId}；可先调用 mcbe_status 查看 nearbyEntities。`)
  } else if (args.name !== undefined && args.name !== null && String(args.name).trim()) {
    const wanted = String(args.name).trim().toLowerCase()
    const matches = candidates.filter(entity => [entity.name, entity.displayName, entity.username].some(value => typeof value === 'string' && value.toLowerCase().includes(wanted)))
    if (!matches.length) throw new Error(`附近没有名称包含 “${args.name}” 的实体。`)
    matches.sort((a, c) => b.entity.position.distanceTo(a.position) - b.entity.position.distanceTo(c.position))
    target = matches[0]
  } else {
    const living = candidates.filter(entity => entity.type === 'player' || entity.type === 'mob')
    const pool = living.length ? living : candidates
    pool.sort((a, c) => b.entity.position.distanceTo(a.position) - b.entity.position.distanceTo(c.position))
    target = pool[0] || null
    if (!target) throw new Error('附近没有可选的实体。')
  }
  const distance = b.entity.position.distanceTo(target.position)
  if (!Number.isFinite(distance) || distance > maxRange) throw new Error(`目标 ${targetLabel(target)} 距离 ${distance.toFixed(2)} 格，超出交互距离 ${maxRange} 格。`)
  return { target, distance }
}

function faceVector (face) {
  switch (String(face || 'up').toLowerCase()) {
    case 'up': return new Vec3(0, 1, 0)
    case 'down': return new Vec3(0, -1, 0)
    case 'north': return new Vec3(0, 0, -1)
    case 'south': return new Vec3(0, 0, 1)
    case 'west': return new Vec3(-1, 0, 0)
    case 'east': return new Vec3(1, 0, 0)
    default: throw new Error('face 只能是 up、down、north、south、east、west')
  }
}

function waitForHurt (b, target) {
  return new Promise(resolve => {
    const id = String(target.id)
    let done = false
    const finish = kind => {
      if (done) return
      done = true
      clearTimeout(timer)
      b.removeListener('entityHurt', onHurt)
      b.removeListener('entityGone', onGone)
      resolve(kind)
    }
    const onHurt = entity => { if (entity && String(entity.id) === id) finish('hurt') }
    const onGone = entity => { if (entity && String(entity.id) === id) finish('gone') }
    b.on('entityHurt', onHurt)
    b.on('entityGone', onGone)
    const timer = setTimeout(() => finish(null), 450)
  })
}

async function actBot (args) {
  const b = requireOnline()
  switch (args.action) {
    case 'select_slot': {
      const slot = Number(args.slot)
      if (!Number.isInteger(slot) || slot < 0 || slot > 8) throw new Error('slot 必须是 0–8 的整数（快捷栏槽位）。')
      b.setQuickBarSlot(slot)
      await waitTicks(b, 2)
      const held = b.heldItem
      return { ok: true, action: 'select_slot', slot: Number.isInteger(b.quickBarSlot) ? b.quickBarSlot : slot, heldItem: held ? { name: held.name, count: held.count } : null }
    }
    case 'move_to_hotbar': {
      const source = Number(args.inventorySlot)
      const quickStart = Number.isInteger(b.QUICK_BAR_START) ? b.QUICK_BAR_START : 36
      const target = args.hotbarSlot === undefined ? Number(b.quickBarSlot ?? 0) : Number(args.hotbarSlot)
      const slots = b.inventory?.slots || []
      if (!Number.isInteger(source) || source < 0 || source >= slots.length) throw new Error('inventorySlot 必须是 mcbe_status.inventory 中显示的有效槽位。')
      if (!Number.isInteger(target) || target < 0 || target > 8) throw new Error('hotbarSlot 必须是 0–8 的整数。')
      const item = slots[source]
      if (!item || !item.name) throw new Error(`背包槽位 ${source} 是空的。`)
      const dest = quickStart + target
      if (source === dest) {
        b.setQuickBarSlot(target)
        return { ok: true, action: 'move_to_hotbar', from: source, to: target, moved: false, heldItem: { name: item.name, count: item.count } }
      }
      await b.moveSlotItem(source, dest)
      b.setQuickBarSlot(target)
      await waitTicks(b, 1)
      const now = b.inventory?.slots?.[dest]
      if (!now || now.name !== item.name) throw new Error('服务器未确认物品移到目标快捷栏。')
      return { ok: true, action: 'move_to_hotbar', from: source, to: target, moved: true, heldItem: { name: now.name, count: now.count } }
    }
    case 'use_item': {
      const offhand = args.offhand === true
      const item = offhand ? b.inventory?.slots?.[45] : b.heldItem
      if (!item) throw new Error(offhand ? '副手没有物品。' : '当前快捷栏槽位没有物品，可先用 mcbe_act 的 select_slot 切换。')
      b.activateItem(offhand)
      await waitTicks(b, 1)
      return { ok: true, action: 'use_item', hand: offhand ? 'off_hand' : 'main_hand', item: item.name, usingHeldItem: !!b.usingHeldItem }
    }
    case 'release_item': {
      b.deactivateItem()
      await waitTicks(b, 1)
      return { ok: true, action: 'release_item', usingHeldItem: !!b.usingHeldItem }
    }
    case 'use_block': {
      const x = Number(args.x), y = Number(args.y), z = Number(args.z)
      if (![x, y, z].every(Number.isInteger)) throw new Error('use_block 需要整数方块坐标 x、y、z。')
      const block = b.blockAt(new Vec3(x, y, z))
      if (!block) throw new Error(`坐标 (${x}, ${y}, ${z}) 的区块尚未加载，无法使用该方块。`)
      if (block.name === 'air' || block.name === 'cave_air' || block.name === 'void_air') throw new Error(`坐标 (${x}, ${y}, ${z}) 是空气，没有可使用的方块。`)
      await b.activateBlock(block, faceVector(args.face), new Vec3(0.5, 0.5, 0.5))
      return { ok: true, action: 'use_block', block: block.name, position: { x, y, z }, face: String(args.face || 'up').toLowerCase() }
    }
    case 'dig': {
      const x = Number(args.x), y = Number(args.y), z = Number(args.z)
      if (![x, y, z].every(Number.isInteger)) throw new Error('dig 需要整数方块坐标 x、y、z。')
      const block = b.blockAt(new Vec3(x, y, z))
      if (!block) throw new Error(`坐标 (${x}, ${y}, ${z}) 的区块尚未加载，无法挖掘。`)
      if (block.name === 'air' || block.name === 'cave_air' || block.name === 'void_air') throw new Error(`坐标 (${x}, ${y}, ${z}) 已经是空气。`)
      const name = block.name
      const held = b.heldItem ? { name: b.heldItem.name, count: b.heldItem.count } : null
      if (typeof b.canDigBlock === 'function' && !b.canDigBlock(block)) throw new Error(`当前不能挖掘 ${name}（超出范围或未持有合适工具）。`)
      await b.dig(block, true)
      const after = b.blockAt(new Vec3(x, y, z))
      const removed = !after || after.name === 'air' || after.name === 'cave_air' || after.name === 'void_air'
      return { ok: removed, action: 'dig', block: name, position: { x, y, z }, removed, tool: held, remainingBlock: after?.name || null }
    }
    case 'use_entity': {
      const { target, distance } = findEntityTarget(b, args, 5)
      await b.activateEntity(target)
      return { ok: true, action: 'use_entity', target: { id: String(target.id), name: targetLabel(target), type: target.type || 'unknown', distance: round(distance, 2) } }
    }
    case 'attack': {
      const { target, distance } = findEntityTarget(b, args, 5)
      const info = { id: String(target.id), name: targetLabel(target), type: target.type || 'unknown', distance: round(distance, 2) }
      const confirmation = waitForHurt(b, target)
      b.attack(target)
      const observed = await confirmation
      return { ok: true, action: 'attack', target: info, swingSent: true, confirmed: observed !== null, ...(observed ? { observed: observed === 'hurt' ? 'target_hurt' : 'target_removed' } : { note: '攻击包已发送，但短时间内未收到目标受伤/消失的确认。' }) }
    }
    default:
      throw new Error('action 只能是 use_item、release_item、use_block、dig、use_entity、attack、select_slot、move_to_hotbar')
  }
}

async function dispatch (method, args) {
  switch (method) {
    case 'account.start': return startLogin()
    case 'account.logout': return logout()
    case 'account.status': return { ok: true, account: publicLogin(), credentialsCached: readCredentialInfo().cached }
    case 'join': return joinServer(args)
    case 'leave': return leaveServer()
    case 'status': return currentSnapshot()
    case 'chat': {
      const b = requireOnline()
      const message = String(args.message ?? '')
      if (!message.trim()) throw new Error('message 不能为空。')
      if (message.length > 500) throw new Error('message 最多 500 个字符。')
      b.chat(message)
      return { ok: true, sent: true, message, characters: message.length, ...(message.startsWith('/') ? { mode: 'command' } : { mode: 'chat' }) }
    }
    case 'move': return moveBot(args || {})
    case 'act': return actBot(args || {})
    case 'metrics': return { rss: process.memoryUsage().rss, heapUsed: process.memoryUsage().heapUsed, cpu: process.cpuUsage(), uptimeSeconds: process.uptime() }
    default: throw new Error(`未知操作：${method}`)
  }
}

process.on('message', msg => {
  if (!msg || msg.type !== 'request') return
  const { id, method, params } = msg
  cancelIdle()
  Promise.resolve().then(() => dispatch(method, params || {})).then(
    result => {
      reply(id, true, result)
      if (!bot && !login.running) scheduleIdle()
    },
    error => {
      reply(id, false, errorResult(error, error && error.code))
      if (!bot && !login.running) scheduleIdle()
    }
  )
})

process.on('disconnect', () => {
  try { if (bot) bot.end('DSH stopped') } catch {}
  process.exit(0)
})

process.on('uncaughtException', error => {
  lastError = safeText(error, 1000)
  if (startupWaiter) { const done = startupWaiter; startupWaiter = null; done({ kind: 'error', message: lastError }) }
  emitState()
})

process.on('unhandledRejection', error => {
  lastError = safeText(error, 1000)
  emitState()
})

// Keep protocol/auth chatter private and bounded. Tool results only carry
// sanitized summaries; stdout never receives device codes or tokens.
const rawLog = console.log.bind(console)
console.log = (...parts) => { if (process.env.DSH_BEDROCK_DEBUG === '1') rawLog(...parts.map(part => safeText(part, 300))) }
console.info = () => {}
console.debug = () => {}
console.warn = (...parts) => { if (process.env.DSH_BEDROCK_DEBUG === '1') rawLog(...parts.map(part => safeText(part, 300))) }
console.error = (...parts) => { if (process.env.DSH_BEDROCK_DEBUG === '1') rawLog(...parts.map(part => safeText(part, 300))) }

pushEvent = (kind, data) => {
  if (!process.connected) return
  try { process.send({ type: 'bot-event', event: { kind, ...(data || {}) } }) } catch {}
}

fs.mkdirSync(DATA_DIR, { recursive: true })
if (process.send) process.send({ type: 'ready', pid: process.pid })
scheduleIdle()
