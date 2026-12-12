import WebSocket from 'ws'
import { isLanIP, type Key, type TVAdapter } from '../packages/protocol-core'
import { TvError } from '../packages/protocol-core/http'
import { openPinnedWebSocket, pairingStore, validPairingToken } from './paired-websocket'

const buttons: Partial<Record<Key, string>> = {
  up: 'UP', down: 'DOWN', left: 'LEFT', right: 'RIGHT', ok: 'ENTER', back: 'BACK', home: 'HOME',
  menu: 'MENU', mute: 'MUTE', input: 'INPUT_HUB',
  '0': '0', '1': '1', '2': '2', '3': '3', '4': '4', '5': '5', '6': '6', '7': '7', '8': '8', '9': '9',
}
const commands: Partial<Record<Key, string>> = {
  power: 'system/turnOff', volumeUp: 'audio/volumeUp', volumeDown: 'audio/volumeDown',
  channelUp: 'tv/channelUp', channelDown: 'tv/channelDown',
  play: 'media.controls/play', pause: 'media.controls/pause', stop: 'media.controls/stop',
  rewind: 'media.controls/rewind', forward: 'media.controls/fastForward',
}
const permissions = [
  'CONTROL_AUDIO', 'CONTROL_POWER', 'CONTROL_INPUT_TV', 'CONTROL_INPUT_MEDIA_PLAYBACK',
  'CONTROL_MOUSE_AND_KEYBOARD', 'CONTROL_INPUT_TEXT',
]
type Frame = { type?: string; id?: string; payload?: Record<string, unknown> }

function waitUntilOpen(socket: WebSocket) {
  if (socket.readyState === WebSocket.OPEN) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const failure = () => reject(new TvError('无法打开 LG webOS 遥控连接。', 'network'))
    socket.once('error', failure)
    socket.once('close', failure)
    socket.once('open', resolve)
  })
}

function sendFrame(socket: WebSocket, message: string) {
  return new Promise<void>((resolve, reject) => {
    if (socket.readyState !== WebSocket.OPEN) {
      reject(new TvError('LG 电视连接已断开，请重新连接。', 'network'))
      return
    }
    socket.send(message, error => {
      if (error) reject(new TvError('LG 电视连接已断开，请重新连接。', 'network'))
      else resolve()
    })
  })
}

function exchange(socket: WebSocket, request: Frame & { uri?: string }, timeout: number) {
  return new Promise<Frame>((resolve, reject) => {
    const registering = request.type === 'register'
    const cleanup = () => {
      clearTimeout(timer)
      socket.off('close', onClose)
      socket.off('error', onClose)
      socket.off('message', onMessage)
    }
    const fail = (error: TvError) => { cleanup(); reject(error) }
    const onClose = () => fail(new TvError('LG 电视连接已断开，请重新连接。', 'network'))
    const onMessage = (message: Buffer) => {
      let response: Frame
      try { response = JSON.parse(message.toString('utf8')) } catch { return }
      if (!response || (response.id !== request.id && !(registering && !response.id))) return
      if (response.type === 'error' || response.payload?.returnValue === false) {
        fail(registering
          ? new TvError('LG 电视未授权。请在电视上允许 UniRemote，或检查 LG Connect Apps 设置。', 'auth')
          : new TvError('LG 电视当前不支持此控制指令。', 'unsupported'))
        return
      }
      if (response.type === (registering ? 'registered' : 'response')) {
        cleanup()
        resolve(response)
      }
    }
    const timer = setTimeout(() => fail(registering
      ? new TvError('等待 LG 电视授权超时。请在电视上选择「允许」。', 'auth')
      : new TvError('LG 电视未响应，请检查连接。', 'network')), timeout)
    socket.on('message', onMessage)
    socket.once('close', onClose)
    socket.once('error', onClose)
    void sendFrame(socket, JSON.stringify(request)).catch(fail)
  })
}

export function createWebOsAdapter(ip: string, directory: string, port = 3001): TVAdapter {
  if (!isLanIP(ip)) throw new TvError('请输入 LG 电视的局域网 IPv4 地址。')
  const credentials = pairingStore(directory, 'webos', ip)
  let controller: AbortController | undefined
  let control: WebSocket | undefined
  let input: WebSocket | undefined
  let sequence = 0

  function disconnect() {
    control?.terminate()
    input?.terminate()
    controller?.abort()
    control = undefined
    input = undefined
  }

  async function request(endpoint: string) {
    if (!control) throw new TvError('LG 电视连接已断开，请重新连接。', 'network')
    return exchange(control, { type: 'request', id: 'uniremote_' + sequence++, uri: 'ssap://' + endpoint }, 3500)
  }

  return {
    async connect() {
      const attempt = new AbortController()
      controller = attempt
      try {
        const saved = await credentials.read()
        const origin = new URL('wss://' + ip + ':' + port)
        const { channel, fingerprint } = await openPinnedWebSocket(origin, saved?.fingerprint, attempt.signal)
        control = channel
        control.on('error', () => {})
        await waitUntilOpen(control)
        const registered = await exchange(control, { type: 'register', id: 'register_0', payload: {
          pairingType: 'PROMPT', forcePairing: false, manifest: { manifestVersion: 1, appVersion: '1.0', permissions },
          ...(saved?.token ? { 'client-key': saved.token } : {}),
        } }, 30000)
        const token = registered.payload?.['client-key'] ?? saved?.token
        if (!validPairingToken(token)) throw new TvError('LG 电视未返回配对凭据，请重新配对。', 'auth')

        const { payload } = await request('com.webos.service.networkinput/getPointerInputSocket')
        if (typeof payload?.socketPath !== 'string') throw new TvError('LG 电视未开放方向键遥控。', 'unsupported')
        let destination: URL
        try { destination = new URL(payload.socketPath) } catch { throw new TvError('LG 电视返回了无效的方向键地址。', 'unsupported') }
        if (destination.origin !== origin.origin || destination.username || destination.password) {
          throw new TvError('LG 电视未提供同一设备上的加密方向键连接。', 'unsupported')
        }
        input = (await openPinnedWebSocket(destination, fingerprint, attempt.signal)).channel
        input.on('error', () => {})
        await waitUntilOpen(input)
        if (token !== saved?.token || fingerprint !== saved?.fingerprint) await credentials.save({ token, fingerprint })
        return { keys: [...Object.keys(buttons), ...Object.keys(commands)] as Key[] }
      } catch (error) {
        disconnect()
        throw error
      }
    },
    async sendKey(key) {
      if (!input || !control || input.readyState !== WebSocket.OPEN || control.readyState !== WebSocket.OPEN) {
        throw new TvError('LG 电视连接已断开，请重新连接。', 'network')
      }
      const button = buttons[key]
      if (button) { await sendFrame(input, 'type:button\nname:' + button + '\n\n'); return }
      const endpoint = commands[key]
      if (!endpoint) throw new TvError('LG 电视不支持此按键。', 'unsupported')
      await request(endpoint)
    },
    disconnect,
  }
}
