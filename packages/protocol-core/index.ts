// The WeChat build must not send ECP commands from a third-party mobile client.
// Retain the protocol in the local simulator and its test suite.
declare const __ROKU_ENABLED__: boolean
export const rokuEnabled = typeof __ROKU_ENABLED__ === 'undefined' || __ROKU_ENABLED__

export const protocols = {
  dlna: { label: 'DLNA · 仅音量', mode: '小程序搜索直连 · 仅媒体音量，不能操作系统菜单', port: 1900 },
  tcl: { label: 'TCL+ 局域网', mode: '小程序直连 · 试验性支持，需电视开启 TCL+ 局域网遥控', port: 6553 },
  mitv: { label: '小米 HTTP', mode: '小程序直连', port: 6095 },
  roku: { label: 'Roku ECP', mode: '小程序直连', port: 8060 },
  sony: { label: 'Sony BRAVIA', mode: '小程序直连 · PSK', port: 80 },
  android: { label: 'Android TV Remote V2', mode: '需要局域网网关', port: 6466 },
  samsung: { label: '三星 Tizen', mode: '需要局域网网关 · 首次连接在电视上确认', port: 8002 },
  webos: { label: 'LG webOS', mode: '需要局域网网关 · 首次连接在电视上确认', port: 3001 },
  adb: { label: '已授权 ADB', mode: '需要局域网网关', port: 5555 },
} as const

export type Protocol = keyof typeof protocols
export type Key = keyof typeof androidKeys
export const androidKeys = {
  power: 26, up: 19, down: 20, left: 21, right: 22, ok: 23,
  back: 4, home: 3, menu: 82, settings: 176, volumeUp: 24, volumeDown: 25,
  mute: 164, channelUp: 166, channelDown: 167, input: 178,
  play: 126, pause: 127, playPause: 85, stop: 86, rewind: 89, forward: 90, previous: 88, next: 87,
  '0': 7, '1': 8, '2': 9, '3': 10, '4': 11, '5': 12, '6': 13, '7': 14, '8': 15, '9': 16,
} as const
export const allKeys = Object.keys(androidKeys) as Key[]
export const isKey = (value: unknown): value is Key =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(androidKeys, value)
export const keyLabels: Record<Key, string> = {
  power: '电源', up: '上', down: '下', left: '左', right: '右', ok: '确认',
  back: '返回', home: '主页', menu: '菜单', settings: '电视设置', volumeUp: '增大音量', volumeDown: '减小音量',
  mute: '静音', channelUp: '下一频道', channelDown: '上一频道', input: '信号源',
  play: '播放', pause: '暂停', playPause: '播放 / 暂停', stop: '停止', rewind: '快退', forward: '快进', previous: '上一项', next: '下一项',
  '0': '0', '1': '1', '2': '2', '3': '3', '4': '4', '5': '5', '6': '6', '7': '7', '8': '8', '9': '9',
}

export interface Device {
  id: string
  name: string
  ip: string
  protocol: Protocol
  model?: string
  descriptionUrl?: string
  port?: number
}
export interface Capabilities {
  keys: Key[]
  diagnostics?: boolean
  powerState?: string
  volume?: number
}
export interface TVAdapter {
  connect(): Promise<Capabilities>
  sendKey(key: Key): Promise<void>
  disconnect(): void
}

export function isLanIP(ip: string): boolean {
  if (!/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(ip)) return false
  const [a, b, c, d] = ip.split('.').map(Number)
  return [a, b, c, d].every(part => part <= 255) &&
    (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) &&
    !(d === 0 || d === 255)
}
export function deviceId(ip: string, protocol: Protocol, port?: number) {
  return protocol + ':' + ip + ':' + (port ?? protocols[protocol].port)
}
export function isProtocol(value: unknown): value is Protocol {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(protocols, value)
}
export function usesGateway(protocol: Protocol) {
  return protocol === 'android' || hasTvApprovalPrompt(protocol) || protocol === 'adb'
}
export function hasTvApprovalPrompt(protocol: Protocol) {
  return protocol === 'samsung' || protocol === 'webos'
}
