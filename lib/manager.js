import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fork } from 'node:child_process'

const MAX_EVENTS = 600
const DEFAULT_IDLE_TTL_MS = 30000

function sanitize (value, max = 500) {
  let text
  if (typeof value === 'string') text = value
  else if (value instanceof Error) text = value.message || String(value)
  else text = String(value ?? '')
  return text
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .slice(0, max)
}

function resolveNodeExecutable (env) {
  if (!process.versions.electron) return process.execPath
  if (env.DSH_BEDROCK_NODE_EXE && fs.existsSync(env.DSH_BEDROCK_NODE_EXE)) return env.DSH_BEDROCK_NODE_EXE
  const executable = process.platform === 'win32' ? 'node.exe' : 'node'
  const candidates = []
  const runtimesRoot = path.join(env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'dsh-runtimes')
  try {
    const runtimes = fs.readdirSync(runtimesRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
      .map(entry => path.join(runtimesRoot, entry.name))
    for (const runtime of runtimes) {
      candidates.push(path.join(runtime, 'dependencies', 'node', 'bin', executable))
      candidates.push(path.join(runtime, 'node', 'bin', executable))
    }
  } catch {}
  for (const candidate of candidates) {
    try { if (fs.statSync(candidate).isFile()) return candidate } catch {}
  }
  // Last resort: Electron can run as Node. Stable hosts should have the
  // runtime Node candidate above; DSH_BEDROCK_NODE_EXE overrides discovery.
  return process.execPath
}

export class BedrockManager {
  constructor ({ pluginDir, env = process.env } = {}) {
    this.pluginDir = pluginDir
    this.env = env
    this.workerPath = path.join(pluginDir, 'lib', 'bedbot-worker.cjs')
    this.dataDir = path.resolve(env.DSH_BEDROCK_DATA_DIR || path.join(pluginDir, 'data', 'msa'))
    this.idleTtlMs = Math.max(5000, Number(env.DSH_BEDROCK_IDLE_MS) || DEFAULT_IDLE_TTL_MS)
    this.nodeExecutable = resolveNodeExecutable(env)
    this.worker = null
    this.readyPromise = null
    this.readyResolve = null
    this.readyReject = null
    this.pending = new Map()
    this.rpcId = 0
    this.events = []
    this.systemSeenAt = new Map()
    this.seq = 0
    this.stderrTail = []
    this.stdoutTail = []
    this.disposed = false
    this.lastState = {
      online: false,
      phase: 'offline',
      account: { login: { status: 'signed_out', running: false }, credentialsCached: false, gamertag: null },
      server: null,
      since: null,
      lastError: null
    }
  }

  credentialInfo () {
    const info = { cached: false, refreshable: false, microsoftTokenExpiresAt: null }
    let files
    try { files = fs.readdirSync(this.dataDir) } catch { return info }
    const liveFile = files.find(name => /_live-cache\.json$/.test(name))
    if (!liveFile) return info
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(this.dataDir, liveFile), 'utf8'))
      const token = parsed?.token
      if (typeof token?.refresh_token === 'string' && token.refresh_token.length > 0) {
        info.cached = true
        info.refreshable = true
        if (Number.isFinite(token.obtainedOn) && Number.isFinite(token.expires_in)) {
          info.microsoftTokenExpiresAt = new Date(token.obtainedOn + token.expires_in * 1000).toISOString()
        }
      }
    } catch {}
    return info
  }

  async ensureWorker () {
    if (this.disposed) throw new Error('插件已卸载，无法再使用基岩版机器人。')
    if (this.worker && this.readyPromise) return this.readyPromise
    const child = fork(this.workerPath, [], {
      cwd: this.pluginDir,
      env: {
        ...this.env,
        ELECTRON_RUN_AS_NODE: '1',
        DSH_BEDROCK_DATA_DIR: this.dataDir,
        DSH_BEDROCK_IDLE_MS: String(this.idleTtlMs)
      },
      execPath: this.nodeExecutable,
      // The DSH desktop host is Electron; do not forward its own launch flags
      // (inspector/remote-debugging flags can make a plain Node child exit).
      execArgv: [],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true
    })
    this.worker = child
    this.stderrTail = []
    this.stdoutTail = []
    this.readyPromise = new Promise((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject
    })
    let readySettled = false
    const readyTimer = setTimeout(() => {
      if (readySettled) return
      readySettled = true
      try { child.kill() } catch {}
      this.readyReject?.(new Error('基岩版机器人后台进程启动超时。'))
    }, 15000)
    readyTimer.unref?.()
    child.on('message', message => {
      if (!message || typeof message !== 'object') return
      if (this.worker !== child) return
      if (message.type === 'ready') {
        if (!readySettled) {
          readySettled = true
          clearTimeout(readyTimer)
          this.readyResolve?.(child)
        }
      } else if (message.type === 'response') {
        const pending = this.pending.get(message.id)
        if (!pending) return
        this.pending.delete(message.id)
        clearTimeout(pending.timer)
        if (message.ok) pending.resolve(message.result)
        else {
          const error = new Error(sanitize(message.error?.message || '基岩版机器人操作失败', 1200))
          if (message.error?.code) error.code = message.error.code
          pending.reject(error)
        }
      } else if (message.type === 'bot-event') {
        this.pushEvent(message.event)
      } else if (message.type === 'state') {
        this.lastState = { ...this.lastState, ...message.state }
      }
    })
    child.on('error', error => {
      if (this.worker !== child) return
      const failure = new Error('无法启动基岩版机器人后台进程：' + sanitize(error))
      if (!readySettled) {
        readySettled = true
        clearTimeout(readyTimer)
        this.readyReject?.(failure)
      }
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer)
        pending.reject(failure)
      }
      this.pending.clear()
    })
    child.on('exit', (code, signal) => {
      if (this.worker !== child) return
      this.worker = null
      this.readyPromise = null
      const exitedEarly = !readySettled
      if (!readySettled) {
        readySettled = true
        clearTimeout(readyTimer)
        this.readyReject?.(new Error('基岩版机器人后台进程提前退出。'))
      }
      const failure = new Error('基岩版机器人后台进程已停止。')
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer)
        pending.reject(failure)
      }
      this.pending.clear()
      if (this.disposed) return
      const abnormal = (code !== 0 && code !== null) || signal || exitedEarly
      if (abnormal) {
        const detail = [...this.stderrTail, ...this.stdoutTail].filter(Boolean).slice(-3).join(' ')
        const launcher = `launcher=${this.nodeExecutable}; parentExecArgv=${JSON.stringify(process.execArgv)}`
        this.lastState = {
          ...this.lastState,
          online: false,
          phase: 'error',
          lastError: (detail ? '后台进程异常退出：' + sanitize(detail) : '后台进程异常退出。') + `（code=${code}, signal=${signal ?? 'none'}, ${launcher}）`
        }
      } else if (this.lastState.online) {
        this.lastState = { ...this.lastState, online: false, phase: 'offline' }
      }
    })
    child.stdout?.on('data', chunk => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue
        this.stdoutTail.push(sanitize(line, 400))
      }
      if (this.stdoutTail.length > 8) this.stdoutTail.splice(0, this.stdoutTail.length - 8)
      if (this.env.DSH_BEDROCK_DEBUG === '1') process.stderr.write('[bedrock-worker] ' + sanitize(chunk, 500) + '\n')
    })
    child.stderr?.on('data', chunk => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue
        this.stderrTail.push(sanitize(line, 400))
      }
      if (this.stderrTail.length > 8) this.stderrTail.splice(0, this.stderrTail.length - 8)
      if (this.env.DSH_BEDROCK_DEBUG === '1') process.stderr.write('[bedrock-worker:err] ' + sanitize(chunk, 500) + '\n')
    })
    return this.readyPromise
  }

  pushEvent (event) {
    if (!event || typeof event !== 'object') return
    const now = Date.now()
    // Some servers repeat the same action-bar/script line dozens of times per
    // second. Keep the first copy, but do not let that noise evict real chat
    // from the bounded event buffer. Player chat/whisper is never collapsed.
    if (event.kind === 'system') {
      const key = String(event.message ?? '')
      const last = this.systemSeenAt.get(key)
      if (last !== undefined && now - last < 60_000) return
      this.systemSeenAt.set(key, now)
      if (this.systemSeenAt.size > 200) {
        for (const [text, at] of this.systemSeenAt) {
          if (now - at >= 60_000) this.systemSeenAt.delete(text)
        }
      }
    }
    const entry = { seq: ++this.seq, at: new Date(now).toISOString(), ...event }
    this.events.push(entry)
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS)
  }

  async call (method, params = {}, timeoutMs = 30000) {
    const child = await this.ensureWorker()
    const id = ++this.rpcId
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`操作超时（${Math.round(timeoutMs / 1000)} 秒）：${method}`))
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer })
      try {
        child.send({ type: 'request', id, method, params }, error => {
          if (!error) return
          const pending = this.pending.get(id)
          if (!pending) return
          this.pending.delete(id)
          clearTimeout(pending.timer)
          pending.reject(new Error('无法把操作发送给机器人后台进程。'))
        })
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(new Error('无法把操作发送给机器人后台进程：' + sanitize(error)))
      }
    })
  }

  offlineState () {
    const creds = this.credentialInfo()
    const phase = this.lastState.phase === 'online' ? 'offline' : (this.lastState.phase || 'offline')
    const previousLogin = this.lastState.account?.login || { status: 'signed_out', running: false }
    const login = creds.cached && previousLogin.status === 'signed_out'
      ? { status: 'signed_in', running: false, fromCache: true }
      : previousLogin
    return {
      online: false,
      phase,
      account: { ...(this.lastState.account || {}), login, credentialsCached: creds.cached, gamertag: null },
      server: this.lastState.server || null,
      since: null,
      lastError: this.lastState.lastError || null,
      workerRunning: false,
      credentials: creds
    }
  }

  async status () {
    if (!this.worker) return this.offlineState()
    const state = await this.call('status', {}, 10000)
    const creds = this.credentialInfo()
    if (creds.cached && state.account?.login?.status === 'signed_out') {
      state.account = { ...state.account, login: { status: 'signed_in', running: false, fromCache: true } }
    }
    this.lastState = { ...this.lastState, ...state }
    return { ...state, workerRunning: true, credentials: creds }
  }

  async account (action = 'status') {
    if (action === 'status') {
      if (!this.worker) {
        const creds = this.credentialInfo()
        const login = creds.cached
          ? { status: 'signed_in', running: false, fromCache: true }
          : (this.lastState.account?.login || { status: 'signed_out', running: false })
        return {
          ok: true,
          account: login,
          credentialsCached: creds.cached,
          credentials: creds,
          note: creds.cached ? '本机已有登录缓存；进服时会自动验证并刷新。' : '尚未登录。调用 mcbe_account 的 start 开始微软设备码登录。'
        }
      }
      const out = await this.call('account.status', {}, 10000)
      const creds = this.credentialInfo()
      if (creds.cached && out.account?.status === 'signed_out') out.account = { status: 'signed_in', running: false, fromCache: true }
      return { ...out, credentials: creds }
    }
    if (action === 'start') return await this.call('account.start', {}, 35000)
    if (action === 'logout') return await this.call('account.logout', {}, 15000)
    throw new Error('mcbe_account 的 action 只能是 start、status、logout')
  }

  async join (args) {
    return await this.call('join', args, 80000)
  }

  async leave () {
    if (!this.worker) return { ok: true, left: false, message: '当前没有连接。', status: this.offlineState() }
    const result = await this.call('leave', {}, 10000)
    if (result.status) this.lastState = { ...this.lastState, ...result.status }
    return result
  }

  async chat (message) {
    return await this.call('chat', { message }, 10000)
  }

  async move (args) {
    return await this.call('move', args, 25000)
  }

  async act (args) {
    return await this.call('act', args, 30000)
  }

  eventsPage ({ since, limit } = {}) {
    const lim = Math.min(100, Math.max(1, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 20))
    const hasSince = since !== undefined && since !== null && Number.isFinite(Number(since))
    let entries
    if (hasSince) {
      const s = Math.max(0, Math.floor(Number(since)))
      const after = this.events.filter(event => event.seq > s)
      entries = after.slice(0, lim)
      const next = entries.length ? entries[entries.length - 1].seq : Math.max(s, this.seq)
      return { events: entries, next, hasMore: after.length > entries.length, buffered: this.events.length }
    }
    entries = this.events.slice(-lim)
    return { events: entries, next: this.seq, hasMore: this.events.length > entries.length, buffered: this.events.length }
  }

  dispose () {
    this.disposed = true
    const child = this.worker
    this.worker = null
    this.readyPromise = null
    const failure = new Error('插件已卸载。')
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(failure)
    }
    this.pending.clear()
    if (child) {
      try { child.removeAllListeners('message') } catch {}
      try { child.kill() } catch {}
    }
  }
}
