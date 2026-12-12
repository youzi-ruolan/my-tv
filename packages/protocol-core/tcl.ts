import { cbc } from '@noble/ciphers/aes'
import { type Key, type TVAdapter } from './index'
import { TvError } from './http'

// TCL+ interoperability reference: github.com/jarvis2f/tcl-remote (MIT).
const codes: Partial<Record<Key, number>> = {
  up: 11, down: 12, left: 13, right: 14, ok: 15, back: 16, menu: 18, home: 19,
  power: 20, volumeUp: 21, volumeDown: 22, mute: 23, channelUp: 27, channelDown: 28,
}
const ascii = (value: string) => Uint8Array.from(value, c => c.charCodeAt(0))
// The firmware specifies this fixed encoding. It doesn't authenticate either peer.
const keyBytes = ascii('tnscreentnscreen')
const iv = Uint8Array.of(18, 52, 86, 120, 144, 171, 205, 239, 18, 52, 86, 120, 144, 171, 205, 239)
const frame = (body: Uint8Array) => {
  const buffer = new ArrayBuffer(4 + body.length)
  new DataView(buffer).setUint32(0, body.length)
  new Uint8Array(buffer, 4).set(body)
  return buffer
}

// Temporary controller name only. No phone number, network identifier or persistent ID.
function clientId() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const n = Math.floor(Math.random() * 16)
    return (char === 'x' ? n : 8 + (n & 3)).toString(16)
  })
}
export const tclDiscoveryPort = 6537
export function tclDiscoveryQuery() {
  return '1:' + Date.now() + ':UniRemote:PHONE:1:UniRemote:' + clientId() + ':0:0\0'
}
export function isTclAdvertisement(message: string) {
  return /^\d{1,3}:\d{1,16}:[^:\0]{1,256}:TV:/.test(message)
}

export interface TclSocket {
  open(connected: () => void, receive: (chunk: Uint8Array) => void, failed: (reason?: TvError) => void): void
  write(packet: ArrayBuffer): Promise<void>
  close(): void
}

export function createTclAdapter(socket: TclSocket, onLost?: (error: TvError) => void): TVAdapter {
  let state: 'new' | 'connecting' | 'open' | 'closed' = 'new'
  let encrypted = false
  let rejectConnect: ((cause: TvError) => void) | undefined
  let timeout: ReturnType<typeof setTimeout>
  const offline = () => new TvError('TCL+ 连接已断开，请重新连接电视。', 'network')
  function stop(reason: TvError, notify = true) {
    if (state === 'closed') return
    const connected = state === 'open'
    state = 'closed'
    clearTimeout(timeout)
    rejectConnect?.(reason)
    rejectConnect = undefined
    socket.close()
    if (connected && notify) onLost?.(reason)
  }
  return {
    connect() {
      if (state !== 'new') return Promise.reject(offline())
      state = 'connecting'
      return new Promise((resolve, reject) => {
        rejectConnect = reject
        const failed = (error?: TvError) => stop(error ?? (state === 'open' ? offline()
          : new TvError('未连上 TCL+。请确认电视已开机、允许局域网遥控，或按系统改选 V2。', 'network')))
        timeout = setTimeout(failed, 5200)
        // TCP can split the length header or combine the handshake and subsequent frames.
        const reply = new Uint8Array(16388)
        let used = 0
        function receive(chunk: Uint8Array) {
          if (state !== 'connecting') return
          const count = Math.min(chunk.length, reply.length - used)
          reply.set(chunk.subarray(0, count), used)
          used += count
          if (used < 4) return
          const size = new DataView(reply.buffer).getUint32(0)
          if (!size || size > reply.length - 4) {
            failed(new TvError('电视未返回有效的 TCL+ 握手数据。', 'unsupported'))
            return
          }
          if (used < 4 + size) return
          const fields = String.fromCharCode(...reply.subarray(4, 4 + size)).replace(/\0+$/, '').split('>>')
          if (fields[0] !== '159' || !['0', '1'].includes(fields[6])) {
            failed(new TvError('当前固件的 TCL+ 握手或加密方式暂不支持。', 'unsupported'))
            return
          }
          encrypted = fields[6] === '1'
          clearTimeout(timeout)
          rejectConnect = undefined
          state = 'open'
          resolve({ keys: Object.keys(codes) as Key[] })
        }
        try {
          socket.open(() => {
            if (state !== 'connecting') return
            const id = clientId().replace(/-/g, '').slice(0, 16)
            void socket.write(frame(ascii('159>>UniRemote>>1>>' + id + '>>1'))).catch(() => failed())
          }, receive, failed)
        } catch { failed() }
      })
    },
    async sendKey(key) {
      if (state !== 'open') throw offline()
      const code = codes[key]
      if (typeof code !== 'number') throw new TvError('TCL+ 未提供此按键。', 'unsupported')
      const payload = ascii('149>>' + code)
      try {
        await socket.write(frame(encrypted ? cbc(keyBytes, iv).encrypt(payload) : payload))
      } catch {
        const error = offline()
        stop(error)
        throw error
      }
      if (state !== 'open') throw offline()
    },
    disconnect() { stop(offline(), false) },
  }
}
