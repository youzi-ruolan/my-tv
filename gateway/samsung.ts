import WebSocket from 'ws'
import { isLanIP, type Key, type TVAdapter } from '../packages/protocol-core'
import { TvError } from '../packages/protocol-core/http'
import { openPinnedWebSocket, pairingStore, validPairingToken } from './paired-websocket'

const remoteKeys: Partial<Record<Key, string>> = {
  power: 'KEY_POWER', up: 'KEY_UP', down: 'KEY_DOWN', left: 'KEY_LEFT', right: 'KEY_RIGHT', ok: 'KEY_ENTER',
  back: 'KEY_RETURN', home: 'KEY_HOME', menu: 'KEY_MENU', volumeUp: 'KEY_VOLUP', volumeDown: 'KEY_VOLDOWN',
  mute: 'KEY_MUTE', channelUp: 'KEY_CHUP', channelDown: 'KEY_CHDOWN', input: 'KEY_SOURCE',
  play: 'KEY_PLAY', pause: 'KEY_PAUSE', stop: 'KEY_STOP', rewind: 'KEY_REWIND', forward: 'KEY_FF',
  '0': 'KEY_0', '1': 'KEY_1', '2': 'KEY_2', '3': 'KEY_3', '4': 'KEY_4',
  '5': 'KEY_5', '6': 'KEY_6', '7': 'KEY_7', '8': 'KEY_8', '9': 'KEY_9',
}
const clientName = Buffer.from('UniRemote').toString('base64')
export async function forgetSamsung(directory: string, ip: string) {
  await pairingStore(directory, 'samsung', ip).forget()
}

export function createSamsungAdapter(ip: string, directory: string, port = 8002): TVAdapter {
  if (!isLanIP(ip)) throw new TvError('请输入三星电视的局域网 IPv4 地址。')
  const credentials = pairingStore(directory, 'samsung', ip)
  let remote: WebSocket | undefined
  let controller: AbortController | undefined

  function disconnect() {
    remote?.terminate()
    controller?.abort()
    remote = undefined
  }

  return {
    async connect() {
      const attempt = new AbortController()
      controller = attempt
      try {
        const saved = await credentials.read()
        const url = new URL('wss://' + ip + ':' + port + '/api/v2/channels/samsung.remote.control')
        url.searchParams.set('name', clientName)
        if (saved?.token) url.searchParams.set('token', saved.token)
        const { channel, fingerprint } = await openPinnedWebSocket(url, saved?.fingerprint, attempt.signal)
        remote = channel
        const token = await new Promise<string | undefined>((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new TvError('等待三星电视授权超时。请在电视上允许 UniRemote 后重试。', 'auth'))
          }, 30000)
          const finish = () => clearTimeout(timer)
          channel.on('error', () => {
            finish()
            reject(new TvError('三星遥控连接失败，请检查电视的设备连接管理。', 'network'))
          })
          channel.once('close', () => {
            finish()
            reject(new TvError('三星电视关闭了遥控连接。', 'network'))
          })
          const register = (data: Buffer) => {
            let response
            try { response = JSON.parse(data.toString('utf8')) } catch { return }
            if (response?.event === 'ms.channel.unauthorized') {
              finish()
              reject(new TvError('三星电视未授权。请在电视的设备连接管理中允许 UniRemote。', 'auth'))
            }
            if (response?.event === 'ms.channel.connect') {
              finish()
              channel.off('message', register)
              const candidate = response.data?.token
              resolve(validPairingToken(candidate) ? candidate : saved?.token)
            }
          }
          channel.on('message', register)
        })
        if (attempt.signal.aborted || channel.readyState !== WebSocket.OPEN) throw new TvError('三星电视连接已断开。', 'network')
        if (fingerprint !== saved?.fingerprint || token !== saved?.token) {
          await credentials.save({ fingerprint, token })
        }
        return { keys: Object.keys(remoteKeys) as Key[] }
      } catch (error) {
        disconnect()
        throw error
      }
    },
    async sendKey(key) {
      const code = remoteKeys[key]
      if (!code) throw new TvError('三星遥控器不支持此按键。', 'unsupported')
      const channel = remote
      if (channel?.readyState !== WebSocket.OPEN) throw new TvError('三星电视连接已断开，请重新连接。', 'network')
      const command = { method: 'ms.remote.control', params: {
        Cmd: 'Click', DataOfCmd: code, Option: 'false', TypeOfRemote: 'SendRemoteKey',
      } }
      await new Promise<void>((resolve, reject) => {
        channel.send(JSON.stringify(command), error => {
          if (error) reject(new TvError('三星电视连接已断开，请重新连接。', 'network'))
          else resolve()
        })
      })
    },
    disconnect,
  }
}
