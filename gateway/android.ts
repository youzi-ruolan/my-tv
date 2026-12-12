import { createHash, createPublicKey, X509Certificate } from 'node:crypto'
import { readFile, writeFile, mkdir, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { connect, type TLSSocket } from 'node:tls'
import forge from 'node-forge'
import protobuf from 'protobufjs'
import { allKeys, androidKeys, type Capabilities, type Key } from '../packages/protocol-core'
import { TvError } from '../packages/protocol-core/http'

export const pairingMessage = protobuf.parse(`
  syntax = "proto2";
  message Empty {}
  message Name { required string service = 1; optional string client = 2; }
  message Format { required uint32 type = 1; required uint32 length = 2; }
  message Options { repeated Format input = 1; optional uint32 role = 3; }
  message Config { required Format encoding = 1; required uint32 role = 2; }
  message Secret { required bytes value = 1; }
  message Pair { required uint32 version = 1; required uint32 status = 2;
    optional Name request = 10; optional Empty requestAck = 11; optional Options options = 20;
    optional Config configuration = 30; optional Empty configurationAck = 31;
    optional Secret secret = 40; optional Secret secretAck = 41; }
`).root.lookupType('Pair')
export const remoteMessage = protobuf.parse(`
  syntax = "proto3";
  message Device { string model = 1; string vendor = 2; int32 unknown = 3; string flag = 4; string client = 5; string version = 6; }
  message Configure { int32 features = 1; Device device = 2; }
  message Active { int32 features = 1; }
  message Ping { int32 id = 1; }
  message Input { int32 code = 1; int32 direction = 2; }
  message Start { bool powered = 1; }
  message Volume { uint32 max = 6; uint32 level = 7; bool muted = 8; }
  message Remote { Configure configure = 1; Active active = 2; Ping ping = 8; Ping pong = 9;
    Input input = 10; Start start = 40; Volume volume = 50; }
`).root.lookupType('Remote')

interface Credentials { key: string; cert: string; fingerprint: string }
const certFile = (directory: string, id: string) => join(directory, createHash('sha256').update(id).digest('hex') + '.json')
async function readCredentials(directory: string, id: string): Promise<Credentials | undefined> {
  try {
    const data = JSON.parse(await readFile(certFile(directory, id), 'utf8')) as Partial<Credentials>
    if (!data.key || !data.cert || !data.fingerprint) throw new Error('Invalid TV credentials')
    return data as Credentials
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
export async function forgetCredentials(directory: string, id: string) {
  try { await unlink(certFile(directory, id)) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
}
async function makeCredentials(): Promise<Credentials> {
  const pair = await new Promise<forge.pki.rsa.KeyPair>((resolve, reject) => {
    forge.pki.rsa.generateKeyPair({ bits: 2048, workers: -1 }, (err, data) => err ? reject(err) : resolve(data))
  })
  const certificate = forge.pki.createCertificate()
  certificate.publicKey = pair.publicKey
  certificate.serialNumber = '01'
  certificate.validity.notBefore = new Date(Date.now() - 60000)
  certificate.validity.notAfter = new Date(Date.now() + 1000 * 60 * 60 * 24 * 365 * 5)
  certificate.setSubject([{ name: 'commonName', value: 'UniRemote' }])
  certificate.setIssuer(certificate.subject.attributes)
  certificate.sign(pair.privateKey, forge.md.sha256.create())
  return { key: forge.pki.privateKeyToPem(pair.privateKey), cert: forge.pki.certificateToPem(certificate), fingerprint: '' }
}

export function pairingSecret(client: X509Certificate, server: X509Certificate, code: string) {
  if (!/^[0-9a-f]{6}$/i.test(code)) throw new TvError('验证码应为 6 位十六进制字符。', 'auth')
  const numbers = (cert: X509Certificate) => {
    const { n, e } = createPublicKey(cert.publicKey.export({ type: 'spki', format: 'pem' })).export({ format: 'jwk' })
    if (!n || !e) throw new TvError('电视配对证书缺少 RSA 公钥。', 'unsupported')
    return [Buffer.from(n, 'base64url'), Buffer.from(e, 'base64url')]
  }
  const bytes = Buffer.from(code, 'hex')
  const hash = createHash('sha256').update(Buffer.concat([...numbers(client), ...numbers(server), bytes.subarray(1)])).digest()
  if (hash[0] !== bytes[0]) throw new TvError('验证码不匹配，请核对电视屏幕上的当前验证码。', 'auth')
  return hash
}

export class FrameReader {
  private buffer = Buffer.alloc(0)
  push(chunk: Buffer, onFrame: (frame: Buffer) => void) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (this.buffer.length) {
      let size = 0
      let offset = 0
      let complete = false
      for (; offset < Math.min(this.buffer.length, 4); offset++) {
        const byte = this.buffer[offset]
        size += (byte & 127) * 2 ** (7 * offset)
        if (!(byte & 128)) { offset++; complete = true; break }
      }
      if (size > 65536 || (!complete && offset === 4)) throw new Error('Invalid frame length')
      if (!complete || this.buffer.length < offset + size) return
      const frame = this.buffer.subarray(offset, offset + size)
      this.buffer = this.buffer.subarray(offset + size)
      onFrame(frame)
    }
  }
}

class Channel {
  readonly socket: TLSSocket
  readonly ready: Promise<X509Certificate>
  readonly pending: { resolve: (data: Record<string, unknown>) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }[] = []
  private inbox: Record<string, unknown>[] = []
  private failure?: Error
  private handler?: (data: Record<string, unknown>) => void

  constructor(host: string, port: number, cert: Credentials, private type: protobuf.Type) {
    const reader = new FrameReader()
    this.socket = connect({ host, port, minVersion: 'TLSv1.2', cert: cert.cert, key: cert.key, rejectUnauthorized: false })
    const socket = this.socket
    const timeout = setTimeout(() => socket.destroy(new Error('TV TLS timeout')), 4200)
    this.ready = new Promise((resolve, reject) => {
      socket.once('secureConnect', () => {
        clearTimeout(timeout)
        const peer = socket.getPeerCertificate()
        if (!peer.raw) { socket.destroy(new Error('Missing peer certificate')); return }
        const certificate = new X509Certificate(peer.raw)
        if (cert.fingerprint && certificate.fingerprint256 !== cert.fingerprint) {
          socket.destroy(new TvError('电视证书已变化，请确认电视 IP 后重新配对。', 'auth'))
          return
        }
        resolve(certificate)
      })
      socket.once('error', reject)
      socket.once('close', () => { clearTimeout(timeout); reject(new Error('TV channel disconnected')) })
    })
    socket.on('error', reason => this.fail(reason))
    socket.on('close', () => this.fail(new TvError('电视控制连接已断开，请重新连接。', 'network')))
    socket.on('data', chunk => {
      try {
        reader.push(chunk, frame => {
          const data = this.type.toObject(this.type.decode(frame))
          if (this.handler) { this.handler(data); return }
          const waiting = this.pending.shift()
          if (waiting) { clearTimeout(waiting.timer); waiting.resolve(data) }
          else if (this.inbox.length < 10) this.inbox.push(data)
          else throw new Error('TV sent too many messages')
        })
      } catch { socket.destroy(new TvError('电视返回了无法识别的协议消息。', 'unsupported')) }
    })
  }
  private fail(error: Error) {
    this.failure = error
    for (const waiting of this.pending.splice(0)) { clearTimeout(waiting.timer); waiting.reject(error) }
  }
  send(data: object, done?: (error?: Error | null) => void) {
    if (this.failure || this.socket.destroyed || !this.socket.writable || this.socket.writableLength > 65536) {
      throw new TvError('电视控制连接已断开，请重新连接。', 'network')
    }
    this.socket.write(this.type.encodeDelimited(this.type.create(data)).finish(), done)
  }
  next(timeout = 4500) {
    if (this.failure) return Promise.reject(this.failure)
    const message = this.inbox.shift()
    if (message) return Promise.resolve(message)
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const waiting = { resolve, reject, timer: setTimeout(() => {
        const index = this.pending.indexOf(waiting)
        if (index >= 0) this.pending.splice(index, 1)
        reject(new TvError('等待电视响应超时，请确认遥控服务正在运行。', 'network'))
      }, timeout) }
      this.pending.push(waiting)
    })
  }
  listen(handler: (data: Record<string, unknown>) => void) {
    this.handler = handler
    for (const data of this.inbox.splice(0)) handler(data)
  }
  close() { this.socket.destroy() }
}

const format = { type: 3, length: 6 }
export class AndroidTV {
  private credentials?: Credentials
  private control?: Channel
  private pairing?: { channel: Channel; peer: X509Certificate; expires: ReturnType<typeof setTimeout> }
  private negotiated = 0
  private capabilities: Capabilities = { keys: [] }
  model?: string

  constructor(private host: string, private id: string, private directory: string,
    private ports = { pairing: 6467, control: 6466 }) {}

  async start() {
    this.credentials = await readCredentials(this.directory, this.id)
    if (this.credentials) return { status: 'connected' as const, capabilities: await this.connectControl(), model: this.model }
    this.credentials = await makeCredentials()
    const channel = new Channel(this.host, this.ports.pairing, this.credentials, pairingMessage)
    try {
      const peer = await channel.ready
      channel.send({ version: 2, status: 200, request: { service: 'atvremote', client: 'UniRemote' } })
      await this.expectPair(channel, 'requestAck')
      channel.send({ version: 2, status: 200, options: { input: [format], role: 1 } })
      await this.expectPair(channel, 'options')
      channel.send({ version: 2, status: 200, configuration: { encoding: format, role: 1 } })
      await this.expectPair(channel, 'configurationAck')
      const expires = setTimeout(() => { this.pairing = undefined; channel.close() }, 90000)
      expires.unref()
      this.pairing = { channel, peer, expires }
      return { status: 'pairing' as const }
    } catch (error) {
      channel.close()
      throw error instanceof TvError ? error : new TvError('无法与 Android TV 配对。请检查电视遥控服务及同一 Wi‑Fi。', 'network')
    }
  }
  private async expectPair(channel: Channel, field: string) {
    const message = await channel.next()
    if (message.status !== 200 || !Object.prototype.hasOwnProperty.call(message, field)) {
      throw new TvError(message.status === 402 ? '电视拒绝了验证码，请重新连接后重试。' : '电视拒绝了当前配对步骤。', 'auth')
    }
  }
  async pair(code: string) {
    const state = this.pairing
    const cert = this.credentials
    if (!state || !cert) throw new TvError('配对已超时，请关闭弹窗后重新连接。', 'auth')
    const digest = pairingSecret(new X509Certificate(cert.cert), state.peer, code)
    try {
      state.channel.send({ version: 2, status: 200, secret: { value: digest } })
      await this.expectPair(state.channel, 'secretAck')
    } finally {
      clearTimeout(state.expires)
      state.channel.close()
      this.pairing = undefined
    }
    cert.fingerprint = state.peer.fingerprint256
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const path = certFile(this.directory, this.id)
    await writeFile(path + '.tmp', JSON.stringify(cert), { mode: 0o600 })
    await rename(path + '.tmp', path)
    return { status: 'connected' as const, capabilities: await this.connectControl(), model: this.model }
  }
  private async connectControl() {
    if (!this.credentials) throw new TvError('请先完成电视配对。', 'auth')
    const channel = new Channel(this.host, this.ports.control, this.credentials, remoteMessage)
    this.control = channel
    try {
      await channel.ready
      const deadline = Date.now() + 6500
      for (;;) {
        const data = await channel.next(Math.max(1, deadline - Date.now()))
        this.handle(data, channel)
        if (data.start) {
          if (!(this.negotiated & 2)) throw new TvError('该设备未提供遥控按键能力。', 'unsupported')
          this.capabilities.keys = allKeys
          channel.listen(data => this.handle(data, channel))
          return this.capabilities
        }
        if (Date.now() >= deadline) throw new Error('TV handshake timed out')
      }
    } catch (error) {
      channel.close()
      throw error instanceof TvError ? error : new TvError('Android TV 控制通道未就绪，请检查服务或重新配对。', 'network')
    }
  }
  private handle(data: Record<string, unknown>, channel: Channel) {
    if (data.configure) {
      const config = data.configure as { features: number; device?: { model?: string } }
      this.negotiated = config.features & (1 | 2 | 32 | 64)
      this.model = config.device?.model
      channel.send({ configure: { features: this.negotiated, device: { unknown: 1, flag: '1', client: 'atvremote', version: '1.0.0' } } })
    } else if (data.active) channel.send({ active: { features: this.negotiated } })
    else if (data.ping) channel.send({ pong: { id: (data.ping as { id: number }).id } })
    else if (data.volume) this.capabilities.volume = (data.volume as { level: number }).level
    else if (data.start) this.capabilities.powerState = (data.start as { powered: boolean }).powered ? 'on' : 'off'
  }
  async sendKey(key: Key) {
    if (!this.control || !this.capabilities.keys.includes(key)) throw new TvError('电视控制通道未就绪。', 'network')
    const control = this.control
    await new Promise<void>((resolve, reject) => {
      control.send({ input: { code: androidKeys[key], direction: 3 } }, error => {
        if (error) reject(new TvError('电视连接中断，按键写入失败，请重新连接。', 'network'))
        else resolve()
      })
    })
  }
  close() {
    if (this.pairing) {
      clearTimeout(this.pairing.expires)
      this.pairing.channel.close()
      this.pairing = undefined
    }
    this.control?.close()
  }
}
