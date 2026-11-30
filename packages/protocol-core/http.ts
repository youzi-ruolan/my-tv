import type { Capabilities, Device, Key, TVAdapter } from './index'
import { isLanIP } from './index'

interface RequestOptions {
  method?: 'GET' | 'POST'
  body?: string
  headers?: Record<string, string>
}
export interface HttpResponse { status: number; text: string }
export type Http = (url: string, options?: RequestOptions) => Promise<HttpResponse>

export class TvError extends Error {
  constructor(message: string, readonly code: 'network' | 'auth' | 'session' | 'unsupported' | 'response' | 'busy' = 'response') {
    super(message)
  }
}
const miKeys: Partial<Record<Key, string>> = {
  power: 'power', up: 'up', down: 'down', left: 'left', right: 'right', ok: 'enter',
  back: 'back', home: 'home', menu: 'menu', volumeUp: 'volumeup', volumeDown: 'volumedown',
}
const rokuKeys: Partial<Record<Key, string>> = {
  up: 'Up', down: 'Down', left: 'Left', right: 'Right', ok: 'Select',
  back: 'Back', home: 'Home', menu: 'Info', playPause: 'Play', rewind: 'Rev', forward: 'Fwd',
  volumeUp: 'VolumeUp', volumeDown: 'VolumeDown', mute: 'VolumeMute', channelUp: 'ChannelUp', channelDown: 'ChannelDown',
}
const sonyAliases: Partial<Record<Key, string[]>> = {
  power: ['Power', 'TvPower'], up: ['Up'], down: ['Down'], left: ['Left'], right: ['Right'],
  ok: ['Confirm', 'Enter'], back: ['Return', 'Back'], home: ['Home'], menu: ['ActionMenu', 'Options'],
  settings: ['Settings'], volumeUp: ['VolumeUp'], volumeDown: ['VolumeDown'], mute: ['Mute'],
  channelUp: ['ChannelUp'], channelDown: ['ChannelDown'], input: ['Input'],
  play: ['Play'], pause: ['Pause'], playPause: ['PlayPause'], stop: ['Stop'],
  rewind: ['Rewind'], forward: ['Forward'], previous: ['Prev'], next: ['Next'],
  '0': ['Num0'], '1': ['Num1'], '2': ['Num2'], '3': ['Num3'], '4': ['Num4'],
  '5': ['Num5'], '6': ['Num6'], '7': ['Num7'], '8': ['Num8'], '9': ['Num9'],
}

function requireSuccess(res: HttpResponse, authHint = '电视拒绝了请求，请核对电视上的控制授权或 PSK。') {
  if (res.status === 401 || res.status === 403) throw new TvError(authHint, 'auth')
  if (res.status < 200 || res.status >= 300) throw new TvError('电视返回 HTTP ' + res.status)
  return res.text
}
const rokuAuthHint = 'Roku 拒绝了遥控请求。请在电视的「设置 → 系统 → 高级系统设置 → 由移动应用控制」中启用网络访问。'
function parseObject(text: string): Record<string, unknown> {
  try {
    const data: unknown = JSON.parse(text)
    if (data && typeof data === 'object' && !Array.isArray(data)) return data as Record<string, unknown>
  } catch { /* Device may have returned a non-protocol response. */ }
  throw new TvError('收到响应，但内容不符合所选协议。', 'unsupported')
}
export function createHttpAdapter(device: Device, request: Http, secret = ''): TVAdapter {
  const origin = 'http://' + device.ip + (device.protocol === 'roku' ? ':8060' : device.protocol === 'mitv' ? ':6095' : '')
  let mapping: Partial<Record<Key, string>> = {}
  return {
    async connect(): Promise<Capabilities> {
      mapping = {}
      if (device.protocol === 'roku') {
        const body = requireSuccess(await request(origin + '/query/device-info'), rokuAuthHint)
        if (!/<device-info[\s>]/.test(body)) throw new TvError('该地址未返回 Roku 设备信息。', 'unsupported')
        const isTV = /<is-tv>true<\/is-tv>/.test(body)
        mapping = { ...rokuKeys, ...(isTV ? { power: 'PowerOff' } : {}) }
        if (!isTV) {
          for (const key of ['volumeUp', 'volumeDown', 'mute', 'channelUp', 'channelDown'] as const) delete mapping[key]
        }
      } else if (device.protocol === 'mitv') {
        const response = parseObject(requireSuccess(await request(origin + '/general?action=getVolum')))
        let nested: unknown = response.data
        if (typeof nested === 'string') {
          try { nested = JSON.parse(nested) as unknown } catch { nested = undefined }
        }
        const data = nested as { volum?: unknown; volume?: unknown } | null
        const volume = data?.volum ?? data?.volume ?? response.volum ?? response.volume
        if (!((typeof volume === 'number' && Number.isFinite(volume)) || (typeof volume === 'string' && /^\d+$/.test(volume)))) {
          throw new TvError('未识别到小米旧版 HTTP 音量响应，部分型号需使用网关。', 'unsupported')
        }
        mapping = miKeys
        return { keys: Object.keys(mapping) as Key[], volume: Number(volume) }
      } else if (device.protocol === 'sony') {
        if (!secret.trim()) throw new TvError('请填写电视上设置的预共享密钥（PSK）。', 'auth')
        const body = requireSuccess(await request(origin + '/sony/system', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Auth-PSK': secret },
          body: JSON.stringify({ id: 1, method: 'getRemoteControllerInfo', version: '1.0', params: [] }),
        }))
        const data = parseObject(body)
        if (Array.isArray(data.error)) {
          const code = data.error[0]
          throw new TvError('BRAVIA 拒绝读取遥控能力（' + code + '）。', code === 403 || code === 401 ? 'auth' : 'unsupported')
        }
        if (!Array.isArray(data.result) || !Array.isArray(data.result[1])) {
          throw new TvError('BRAVIA 未提供遥控按键列表。', 'unsupported')
        }
        const codes = new Map<string, string>()
        for (const entry of data.result[1]) {
          if (entry && typeof entry.name === 'string' && typeof entry.value === 'string' && /^[A-Za-z0-9+/]+=*$/.test(entry.value)) {
            codes.set(entry.name.toLowerCase(), entry.value)
          }
        }
        for (const key of Object.keys(sonyAliases) as Key[]) {
          const value = sonyAliases[key]?.map(name => codes.get(name.toLowerCase())).find(Boolean)
          if (value) mapping[key] = value
        }
        if (!Object.keys(mapping).length) throw new TvError('该型号未返回可用的遥控键。', 'unsupported')
      } else {
        throw new TvError('该协议需要局域网网关。', 'unsupported')
      }
      return { keys: Object.keys(mapping) as Key[] }
    },
    async sendKey(key) {
      const code = mapping[key]
      if (!code) throw new TvError('此设备未提供该按键。', 'unsupported')
      if (device.protocol === 'roku') {
        requireSuccess(await request(origin + '/keypress/' + code, { method: 'POST' }), rokuAuthHint)
      } else if (device.protocol === 'mitv') {
        const body = requireSuccess(await request(origin + '/controller?action=keyevent&keycode=' + code))
        if (body.trim().startsWith('{')) {
          const result = parseObject(body)
          if (typeof result.status === 'number' && result.status !== 0 && result.status !== 200) {
            throw new TvError('电视拒绝了该按键（' + result.status + '）。')
          }
        }
      } else {
        const body = requireSuccess(await request(origin + '/sony/ircc', {
          method: 'POST',
          headers: { 'Content-Type': 'text/xml; charset=utf-8', 'X-Auth-PSK': secret,
            SOAPACTION: '"urn:schemas-sony-com:service:IRCC:1#X_SendIRCC"' },
          body: '<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:X_SendIRCC xmlns:u="urn:schemas-sony-com:service:IRCC:1"><IRCCCode>' + code + '</IRCCCode></u:X_SendIRCC></s:Body></s:Envelope>',
        }))
        if (/<(?:\w+:)?Fault[\s>]/.test(body)) throw new TvError('电视拒绝了该按键。')
      }
    },
    disconnect() { mapping = {} },
  }
}

export async function identifyDirectProtocol(ip: string, request: Http, rokuOnly = false): Promise<'mitv' | 'roku'> {
  if (!isLanIP(ip)) throw new TvError('请输入电视的局域网 IPv4 地址。')
  const candidates = rokuOnly ? ['roku'] as const : ['mitv', 'roku'] as const
  for (const protocol of candidates) {
    const adapter = createHttpAdapter({ ip, protocol, name: '', id: '' }, request)
    try {
      await adapter.connect()
      return protocol
    } catch (cause) {
      if (!(cause instanceof TvError) || cause.code === 'auth') throw cause
    } finally { adapter.disconnect() }
  }
  if (rokuOnly) throw new TvError('未识别到 Roku TV。请确认电视开机、IP 正确且允许移动应用控制。', 'unsupported')
  throw new TvError('未识别到小米旧版 HTTP 或 Roku ECP。请检查电视 IP；索尼 BRAVIA、Android TV 和已授权 ADB 请在控制协议中选择。', 'unsupported')
}
