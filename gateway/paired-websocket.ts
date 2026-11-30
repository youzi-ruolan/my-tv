import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { Agent } from 'node:https'
import { join } from 'node:path'
import { connect } from 'node:tls'
import WebSocket from 'ws'
import { isLanIP } from '../packages/protocol-core'
import { TvError } from '../packages/protocol-core/http'

type Credential = { fingerprint: string; token?: string }
export function pairingStore(directory: string, protocol: 'samsung' | 'webos', ip: string) {
  const path = join(directory, protocol + '-' + createHash('sha256').update(ip).digest('hex') + '.json')
  return {
    async read(): Promise<Credential | undefined> {
      try {
        const value = JSON.parse(await readFile(path, 'utf8'))
        if (typeof value?.fingerprint === 'string' && /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(value.fingerprint)
          && (value.token === undefined || validPairingToken(value.token))) return value
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      }
      throw new TvError('电视配对记录无法读取，请重新配对。', 'auth')
    },
    async save(value: Credential) {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const temporary = path + '.' + randomUUID()
      try {
        await writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
        await rename(temporary, path)
      } finally { await rm(temporary, { force: true }) }
    },
    async forget() { await rm(path, { force: true }) },
  }
}

export function validPairingToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9+/_=-]{1,512}$/.test(value)
}

export async function openPinnedWebSocket(url: URL, pinned: string | undefined, signal: AbortSignal) {
  if (url.protocol !== 'wss:' || !isLanIP(url.hostname) || url.username || url.password) {
    throw new TvError('电视返回了无效的局域网遥控地址。', 'unsupported')
  }
  if (signal.aborted) throw new TvError('连接已取消。', 'network')
  const socket = connect({
    host: url.hostname, port: Number(url.port || 443), rejectUnauthorized: false, minVersion: 'TLSv1.2',
  })
  const cancel = () => socket.destroy()
  signal.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(cancel, 4000)
  socket.once('close', () => {
    clearTimeout(timeout)
    signal.removeEventListener('abort', cancel)
  })
  const fingerprint = await new Promise<string>((resolve, reject) => {
    const failure = () => reject(new TvError('无法连接电视，请确认电视已开机并启用局域网遥控。', 'network'))
    socket.once('close', failure)
    socket.on('error', failure)
    socket.once('secureConnect', () => {
      clearTimeout(timeout)
      const actual = socket.getPeerCertificate().fingerprint256
      if (!actual || (pinned && actual !== pinned)) {
        socket.destroy()
        reject(new TvError('电视证书已变化。确认电视身份后，请重新配对。', 'auth'))
        return
      }
      resolve(actual)
    })
  })
  if (signal.aborted) throw new TvError('连接已取消。', 'network')
  // Keep the verified socket as the WebSocket transport, including when the URL carries a paired token.
  const agent = new Agent()
  agent.createConnection = () => socket
  const channel = new WebSocket(url, { agent, handshakeTimeout: 3500, maxPayload: 65536, perMessageDeflate: false })
  return { channel, fingerprint }
}
