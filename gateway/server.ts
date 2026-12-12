import { execFile } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { extname, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import Fastify, { type FastifyRequest } from 'fastify'
import websocket from '@fastify/websocket'
import { Bonjour } from 'bonjour-service'
import QRCode from 'qrcode'
import { allKeys, androidKeys, deviceId, hasTvApprovalPrompt, isKey, isLanIP, isProtocol, protocols, type Capabilities, type Device, type Key } from '../packages/protocol-core'
import { createHttpAdapter, identifyDirectProtocol, TvError, type Http } from '../packages/protocol-core/http'
import { AndroidTV, forgetCredentials } from './android'
import { startDiscovery, type Discovery } from './discovery'
import { createSamsungAdapter, forgetSamsung } from './samsung'
import { createWebOsAdapter } from './webos'
import { gatewayTcl } from './tcl'
import { diagnostics, isDiagnostic, type Diagnostic } from '../packages/protocol-core/diagnostics'
import { pairingStore } from './paired-websocket'

const exec = promisify(execFile)
const minutes = 60_000
const local = (ip: string) => ip === '127.0.0.1' || ip === '::1' || isLanIP(ip.replace(/^::ffff:/, ''))
const body = (req: FastifyRequest) => (req.body ?? {}) as Record<string, unknown>
const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }
type Session = { expires: number; ip: string; started: number; count: number }
type Connected = { owner: string; device: Device; capabilities?: Capabilities; android?: AndroidTV;
  diagnostic?: (action: Diagnostic) => Promise<string>
  key: (key: Key) => Promise<void>; close: () => void; used: number; busy: boolean }

const deviceHttp: Http = async (url, { method = 'GET', headers, body } = {}) => {
  try {
    const response = await fetch(url, { method, headers, body, redirect: 'error', signal: AbortSignal.timeout(3500) })
    if (!response.body) return { status: response.status, text: '' }
    const reader = response.body.getReader()
    const parts: Uint8Array[] = []
    let bytes = 0
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.length
      if (bytes > 512 * 1024) { await reader.cancel(); throw new Error('Oversized response') }
      parts.push(part.value)
    }
    return { status: response.status, text: Buffer.concat(parts).toString('utf8') }
  } catch { throw new TvError('电视未返回有效响应，请检查网络、控制协议和电视授权。', 'network') }
}

type AdbRunner = (args: string[]) => Promise<string>
const runAdb: AdbRunner = async args => {
  const binary = process.env.UNIREMOTE_ADB_PATH || 'adb'
  const result = await exec(binary, args, { timeout: 3500, maxBuffer: 32768, windowsHide: true })
  return result.stdout
}
export async function createGateway(options: { directory?: string; web?: string; authCode?: string; adb?: boolean; adbRunner?: AdbRunner; tvHttp?: Http } = {}) {
  const app = Fastify({ bodyLimit: 4096, requestTimeout: 20000, logger: false })
  await app.register(websocket, { options: { maxPayload: 4096 } })
  const directory = options.directory ?? resolve(process.env.UNIREMOTE_DATA || '.uniremote')
  const web = resolve(options.web || 'dist/build/h5')
  const sessions = new Map<string, Session>()
  const devices = new Map<string, Connected>()
  const probes = new Set<string>()
  const discoveries = new Map<string, Discovery>()
  let enrollment = { code: options.authCode || randomBytes(4).toString('hex').toUpperCase(), expires: Date.now() + 10 * minutes, attempts: 0 }
  const renew = () => {
    enrollment = { code: randomBytes(4).toString('hex').toUpperCase(), expires: Date.now() + 10 * minutes, attempts: 0 }
    return enrollment.code
  }
  const disposeDevice = (id: string) => { devices.get(id)?.close(); devices.delete(id) }
  const revoke = (token: string) => {
    for (const [id, item] of devices) if (item.owner === token) disposeDevice(id)
    discoveries.get(token)?.stop()
    discoveries.delete(token)
    sessions.delete(token)
  }
  const cleanup = setInterval(() => {
    for (const [token, session] of sessions) if (session.expires < Date.now()) revoke(token)
    for (const [id, item] of devices) if (!item.busy && item.used < Date.now() - 20 * minutes) disposeDevice(id)
  }, minutes)
  cleanup.unref()
  app.addHook('onClose', async () => {
    clearInterval(cleanup)
    for (const token of sessions.keys()) revoke(token)
  })
  app.setErrorHandler((cause, _request, reply) => {
    const status = cause instanceof TvError
      ? { auth: 401, session: 401, network: 502, unsupported: 422, response: 400, busy: 429 }[cause.code]
      : (cause as { statusCode?: number }).statusCode ?? 500
    const message = cause instanceof TvError ? cause.message : status === 500 ? '网关处理失败，请检查本机设置。' : '请求格式无效。'
    void reply.code(status).send({ message, code: cause instanceof TvError ? cause.code : undefined })
  })
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff')
    if (!local(req.ip)) return reply.code(403).send({ message: '网关只接受本机或可信局域网访问。' })
    const origin = req.headers.origin
    if (origin && origin !== 'http://' + req.headers.host && !req.headers.referer?.startsWith('https://servicewechat.com/')) {
      return reply.code(403).send({ message: '请从网关地址打开网页，或使用微信小程序连接。' })
    }
  })
  function authenticate(req: FastifyRequest) {
    const token = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]
    const session = token && sessions.get(token)
    if (!token || !session || session.ip !== req.ip || session.expires < Date.now()) {
      throw new TvError('网关会话已失效，请重新授权。', 'session')
    }
    if (session.started + 1000 < Date.now()) { session.started = Date.now(); session.count = 0 }
    if (++session.count > 16) throw new TvError('操作太快，请稍后重试。', 'busy')
    return token
  }
  function target(token: string, id: string) {
    const item = devices.get(id)
    if (!item || item.owner !== token) throw new TvError('尚未连接这台电视，请回设备页连接。', 'network')
    return item
  }
  async function keypress(item: Connected, key: unknown) {
    if (!isKey(key) || !item.capabilities?.keys.includes(key)) throw new TvError('该按键不可用。', 'unsupported')
    if (item.busy) throw new TvError('上一条操作尚未完成。', 'busy')
    item.used = Date.now()
    item.busy = true
    try { await item.key(key) } finally { item.busy = false }
    return { status: 'sent' }
  }
  app.get('/health', async () => ({
    service: 'UniRemote', version: '0.6.1',
    protocols: Object.keys(protocols).filter(protocol => protocol !== 'dlna' && (protocol !== 'adb' || options.adb)),
  }))
  app.post('/api/auth', async request => {
    const code = body(request).code
    const validFormat = typeof code === 'string' && /^[0-9a-f]{8}$/i.test(code)
    if (!validFormat || enrollment.attempts >= 12 || enrollment.expires < Date.now()) {
      throw new TvError('授权码无效或过期，请在网关终端输入 code 生成新码。', 'auth')
    }
    enrollment.attempts++
    if (!timingSafeEqual(Buffer.from(code.toUpperCase()), Buffer.from(enrollment.code))) throw new TvError('网关授权码不正确。', 'auth')
    // A fresh terminal code authorizes replacing a lost session from this client.
    for (const [previous, session] of sessions) if (session.ip === request.ip) revoke(previous)
    if (sessions.size >= 12) throw new TvError('网关会话已满，请撤销其他会话。', 'busy')
    enrollment.expires = 0
    const token = randomBytes(32).toString('hex')
    sessions.set(token, { expires: Date.now() + 8 * 60 * minutes, ip: request.ip, started: Date.now(), count: 0 })
    return { token, expiresIn: 8 * 60 * 60 }
  })
  app.post('/api/auth/revoke', async request => { revoke(authenticate(request)); return { status: 'revoked' } })
  app.get('/api/devices', async request => {
    const token = authenticate(request)
    return { devices: [...devices.values()].filter(item => item.owner === token).map(item => item.device) }
  })
  app.post('/api/discovery/start', async request => {
    const token = authenticate(request)
    const pending = discoveries.get(token)
    if (pending) return { devices: await pending.result }
    const discovery = startDiscovery()
    discoveries.set(token, discovery)
    try { return { devices: await discovery.result } } finally { discoveries.delete(token) }
  })
  app.post('/api/discovery/stop', async request => { const token = authenticate(request); discoveries.get(token)?.stop(); return { status: 'stopped' } })
  const probe = async (request: FastifyRequest) => {
    const token = authenticate(request)
    const { ip, protocol, port, secret } = body(request)
    if (typeof ip !== 'string' || !isLanIP(ip) || !isProtocol(protocol)) throw new TvError('请输入有效的局域网电视地址和协议。')
    if (protocol === 'dlna') throw new TvError('请使用微信小程序搜索 DLNA 播放设备。', 'unsupported')
    if (port !== undefined && (protocol !== 'adb' || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)) throw new TvError('端口无效。')
    if (secret !== undefined && (typeof secret !== 'string' || secret.length > 80 || /[\r\n]/.test(secret))) throw new TvError('电视 PSK 格式无效。')
    const id = deviceId(ip, protocol, port as number | undefined)
    const previous = devices.get(id)
    if (probes.has(id) || previous?.busy || (previous && previous.owner !== token)) throw new TvError('该电视正忙，请稍后重试。', 'busy')
    if (devices.size >= 24 && !previous) throw new TvError('网关已达到设备连接上限。', 'busy')
    disposeDevice(id)
    probes.add(id)
    const device = { id, ip, protocol, port: port as number | undefined, name: protocol }
    const handle: Connected = {
      owner: token, device, used: Date.now(), busy: true,
      key: async () => { throw new TvError('请先建立遥控连接。', 'network') }, close() {},
    }
    devices.set(id, handle)
    try {
      let result: { status: 'connected' | 'pairing'; capabilities?: Capabilities; model?: string }
      if (protocol === 'android') {
        const android = new AndroidTV(ip, id, directory)
        handle.android = android
        handle.key = key => android.sendKey(key)
        handle.close = () => android.close()
        result = await android.start()
      } else if (protocol === 'tcl' || hasTvApprovalPrompt(protocol)) {
        const adapter = protocol === 'tcl' ? gatewayTcl(ip) : protocol === 'samsung'
          ? createSamsungAdapter(ip, directory, protocols.samsung.port)
          : createWebOsAdapter(ip, directory, protocols.webos.port)
        handle.key = key => adapter.sendKey(key)
        handle.close = () => adapter.disconnect()
        result = { status: 'connected', capabilities: await adapter.connect() }
      } else if (protocol === 'adb') {
        if (!options.adb) throw new TvError('ADB 控制默认关闭。请在启动网关时启用，并在电脑上完成电视授权。', 'unsupported')
        const serial = ip + ':' + (port ?? 5555)
        const adb = options.adbRunner ?? runAdb
        try {
          const devices = (await adb(['devices', '-l'])).split(/\r?\n/).map(line => line.trim().split(/\s+/))
          const selected = devices.find(parts => parts[0] === serial && parts[1] === 'device')
          if (!selected) {
            throw new TvError('ADB 设备尚未授权。请先在电脑上手动连接，在电视确认授权，再回到小程序。', 'auth')
          }
          const transport = selected.find(part => /^transport_id:[1-9]\d*$/.test(part))?.split(':')[1]
          const targetArgs = transport ? ['-t', transport] : ['-s', serial]
          handle.key = async key => {
            try { await adb([...targetArgs, 'shell', 'input', 'keyevent', String(androidKeys[key])]) }
            catch { throw new TvError('ADB 发送失败，请检查电脑和电视的授权连接。', 'network') }
          }
          handle.diagnostic = async action => {
            let text: string
            try { text = await adb([...targetArgs, 'shell', ...diagnostics[action].command.split(' ')]) }
            catch { throw new TvError('无法读取电视信息，请检查授权和系统命令支持情况。') }
            const output = text.trim().replace(/\p{Cc}/gu, char => char === '\n' || char === '\t' ? char : '').slice(0, 1024)
            if (!output) throw new TvError('电视未返回此项信息。')
            return output
          }
          result = { status: 'connected', capabilities: { keys: allKeys, diagnostics: true } }
        } catch (error) {
          throw error instanceof TvError ? error : new TvError('网关找不到可用的 adb，请安装 Android Platform Tools。', 'network')
        }
      } else {
        const adapter = createHttpAdapter(device, options.tvHttp ?? deviceHttp, typeof secret === 'string' ? secret : '')
        handle.key = key => adapter.sendKey(key)
        handle.close = () => adapter.disconnect()
        result = { status: 'connected', capabilities: await adapter.connect() }
      }
      if (!sessions.has(token) || devices.get(id) !== handle) { handle.close(); throw new TvError('连接已取消。', 'network') }
      handle.capabilities = result.capabilities
      handle.device.model = result.model
      handle.busy = false
      return result
    } catch (error) {
      if (devices.get(id) === handle) disposeDevice(id)
      throw error
    } finally { probes.delete(id) }
  }
  app.post('/api/devices/probe', probe)
  app.post('/api/devices/identify', async request => {
    authenticate(request)
    const { ip, rokuOnly } = body(request)
    if (typeof ip !== 'string' || !isLanIP(ip)) throw new TvError('请输入电视的局域网 IPv4 地址。')
    if (probes.has(ip) || probes.size >= 8) throw new TvError('设备识别正在进行，请稍后重试。', 'busy')
    probes.add(ip)
    try { return { protocol: await identifyDirectProtocol(ip, options.tvHttp ?? deviceHttp, rokuOnly === true) } }
    finally { probes.delete(ip) }
  })
  app.post('/api/devices/:id/connect', probe)
  app.post<{ Params: { id: string } }>('/api/devices/:id/pair', async request => {
    const item = target(authenticate(request), request.params.id)
    const { code } = body(request)
    if (!item.android || typeof code !== 'string' || !/^[a-f0-9]{6}$/i.test(code)) throw new TvError('请填写电视显示的 6 位验证码。')
    if (item.busy) throw new TvError('正在处理连接，请稍后重试。', 'busy')
    item.busy = true
    try {
      const result = await item.android.pair(code)
      item.capabilities = result.capabilities
      item.device.model = result.model
      item.used = Date.now()
      return result
    } finally { item.busy = false }
  })
  app.post<{ Params: { id: string } }>('/api/devices/:id/keys', async request => keypress(target(authenticate(request), request.params.id), body(request).key))
  app.post<{ Params: { id: string } }>('/api/devices/:id/diagnostic', async request => {
    const token = authenticate(request)
    const id = request.params.id
    const item = target(token, id)
    if (!options.adb || item.device.protocol !== 'adb' || !item.diagnostic) throw new TvError('请使用已授权 ADB 连接。', 'unsupported')
    const payload = body(request)
    const action = payload.action
    if (!isDiagnostic(action) || Object.keys(payload).length !== 1) throw new TvError('仅支持预设的诊断指令。', 'unsupported')
    if (item.busy) throw new TvError('请等待上一条操作完成。', 'busy')
    item.busy = true
    item.used = Date.now()
    try {
      const output = await item.diagnostic(action)
      if (devices.get(id) !== item || !sessions.has(token)) throw new TvError('电视已断开。', 'network')
      return { output }
    } finally { item.busy = false }
  })
  app.get<{ Params: { id: string } }>('/api/devices/:id/capabilities', async request => target(authenticate(request), request.params.id).capabilities ?? { keys: [] })
  app.post<{ Params: { id: string } }>('/api/devices/:id/disconnect', async request => {
    target(authenticate(request), request.params.id)
    disposeDevice(request.params.id)
    return { status: 'disconnected' }
  })
  app.post<{ Params: { id: string } }>('/api/devices/:id/forget', async request => {
    const token = authenticate(request)
    const id = request.params.id
    const [protocol, ip, port, extra] = id.split(':')
    if ((!isProtocol(protocol) || (protocol !== 'android' && !hasTvApprovalPrompt(protocol))) || !isLanIP(ip || '')
      || port !== String(protocols[protocol].port) || extra !== undefined) throw new TvError('配对设备无效。')
    if (probes.has(id) || devices.get(id)?.busy) throw new TvError('设备正忙，请稍后再试。', 'busy')
    if (devices.has(id)) { target(token, id); disposeDevice(id) }
    probes.add(id)
    try {
      if (protocol === 'samsung') await forgetSamsung(directory, ip)
      else if (protocol === 'webos') await pairingStore(directory, protocol, ip).forget()
      else await forgetCredentials(directory, id)
    } finally { probes.delete(id) }
    return { status: 'forgotten' }
  })
  app.get('/ws', { websocket: true }, (socket, request) => {
    try { authenticate(request) } catch { socket.close(1008, 'Unauthorized'); return }
    socket.on('error', () => socket.close())
    socket.on('message', async raw => {
      try {
        const token = authenticate(request)
        const { id, key } = JSON.parse(String(raw)) as { id?: unknown; key?: unknown }
        if (typeof id !== 'string') throw new TvError('设备编号无效。')
        socket.send(JSON.stringify(await keypress(target(token, id), key)))
      } catch (error) {
        if (socket.readyState === 1) socket.send(JSON.stringify({ status: 'error', message: error instanceof TvError ? error.message : '请求无效。' }))
      }
    })
  })
  app.get('/*', async (request, reply) => {
    const path = (request.params as { '*': string })['*'] || 'index.html'
    const full = resolve(web, path)
    if (/^(api|ws)(?:\/|$)/.test(path) || !full.startsWith(web + sep)) return reply.code(404).send()
    try {
      if (!(await stat(full)).isFile()) return reply.code(404).send()
      return reply.type(mime[extname(full)] ?? 'application/octet-stream').send(await readFile(full))
    } catch { return reply.code(404).send('网页资源尚未构建。请运行 pnpm build:h5。') }
  })
  return { app, code: enrollment.code, renew, revokeAll: () => { for (const token of sessions.keys()) revoke(token) } }
}

async function main() {
  const host = process.env.UNIREMOTE_HOST || '127.0.0.1'
  if (!['127.0.0.1', '0.0.0.0'].includes(host) && !isLanIP(host)) throw new Error('UNIREMOTE_HOST must be loopback or a LAN IPv4 address')
  const port = Number(process.env.UNIREMOTE_PORT || 5373)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('UNIREMOTE_PORT must be between 1024 and 65535')
  const openBrowser = process.argv.includes('--open') && process.platform === 'win32' && host === '127.0.0.1'
  const browserURL = 'http://127.0.0.1:' + port
  const launchBrowser = () => { execFile('rundll32.exe', ['url.dll,FileProtocolHandler', browserURL], { windowsHide: true }) }
  if (openBrowser) {
    try {
      const response = await fetch(browserURL + '/health', { signal: AbortSignal.timeout(700) })
      if (response.ok && (await response.json() as { service?: string }).service === 'UniRemote') { launchBrowser(); return }
    } catch { /* No gateway is listening yet. */ }
  }
  const gateway = await createGateway({ adb: process.env.UNIREMOTE_ADB === '1' })
  await gateway.app.listen({ host, port })
  if (openBrowser) launchBrowser()
  const addresses = host === '0.0.0.0'
    ? Object.values(networkInterfaces()).flat().filter(item => item && item.family === 'IPv4' && isLanIP(item.address)).map(item => item!.address)
    : [host]
  console.log('UniRemote 网关已启动')
  for (const address of addresses) console.log('  http://' + address + ':' + port)
  console.log('一次性授权码（10 分钟） · ' + gateway.code)
  console.log('终端输入 code 生成新授权码，输入 revoke 撤销所有会话。')
  let bonjour: Bonjour | undefined
  if (host !== '127.0.0.1' && addresses.length) {
    bonjour = new Bonjour({}, () => {})
    bonjour.publish({ name: 'UniRemote Gateway', type: 'uniremote', protocol: 'tcp', port })
    for (const address of addresses) {
      const url = 'http://' + address + ':' + port + '/'
      console.log('手机浏览器或小程序扫码 · ' + url)
      console.log(await QRCode.toString(url, { type: 'terminal', small: true }))
    }
  }
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', input => {
    for (const command of String(input).split(/\r?\n/)) {
      if (command.trim() === 'code') console.log('一次性授权码（10 分钟） · ' + gateway.renew())
      if (command.trim() === 'revoke') { gateway.revokeAll(); console.log('网关会话已全部撤销。') }
    }
  })
  const shutdown = async () => { bonjour?.destroy(); await gateway.app.close(); process.exit(0) }
  process.once('SIGINT', () => void shutdown())
  process.once('SIGTERM', () => void shutdown())
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error instanceof Error ? error.message : 'Gateway startup failed'); process.exitCode = 1 })
}
