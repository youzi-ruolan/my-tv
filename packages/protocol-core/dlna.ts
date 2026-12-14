import { deviceId, isLanIP, protocols, type Device, type Key, type TVAdapter } from './index'
import { type Http, TvError } from './http'

// Only use the announcing host. Ignore URLBase and reject links to other
// origins in service descriptions, including scheme-relative references.
export const rendererSearch = 'urn:schemas-upnp-org:device:MediaRenderer:1'
export function descriptionOrigin(ip: string, url: string) {
  if (!isLanIP(ip) || url.length > 512) return
  const match = /^(http:\/\/([\d.]+)(?::(\d{1,5}))?)(\/[a-zA-Z0-9_./-]+)$/.exec(url)
  if (!match || match[2] !== ip || match[4].includes('..') || match[4].startsWith('//')) return
  const port = Number(match[3] || 80)
  if (port > 0 && port <= 65535) return match[1]
}
export function rendererReply(ip: string, packet: string): Device | undefined {
  if (!/^HTTP\/1\.[01] 200\b/.test(packet)) return
  const target = /^st:[ \t]*([^\r\n]+)/im.exec(packet)?.[1].trim()
  if (target?.toLowerCase() !== rendererSearch.toLowerCase()) return
  const descriptionUrl = /^location:[ \t]*([^\r\n]+)/im.exec(packet)?.[1].trim()
  if (!descriptionUrl || !descriptionOrigin(ip, descriptionUrl)) return
  return { ip, descriptionUrl, id: deviceId(ip, 'dlna'), protocol: 'dlna', name: protocols.dlna.label }
}
function value(xml: string, tag: string) {
  return new RegExp('<(?:[\\w-]+:)?' + tag + '(?:\\s[^>]*)?>([^<]*)</(?:[\\w-]+:)?' + tag + '>', 'i').exec(xml)?.[1].trim()
}
function endpoint(origin: string, description: string, path?: string) {
  if (!path) throw unsupported()
  if (path.startsWith(origin + '/')) path = path.slice(origin.length)
  if (!/^[a-zA-Z0-9_./-]{1,256}$/.test(path) || path.includes('..') || path.startsWith('//')) throw unsupported()
  return path.startsWith('/') ? origin + path : description.slice(0, description.lastIndexOf('/') + 1) + path
}
const unsupported = () => new TvError('未确认该播放设备支持 DLNA 音量控制，请改选电视遥控协议。', 'unsupported')

export function createRenderer(device: Device, request: Http): TVAdapter {
  const description = device.descriptionUrl || ''
  const origin = descriptionOrigin(device.ip, description)
  let control = ''
  let service = ''
  let keys: Key[] = []
  let step = 1
  let min = 0
  let max = 100
  let closed = false
  async function read(url: string, options?: Parameters<Http>[1], readOnly = true) {
    if (closed) throw new TvError('音量控制已断开。', 'network')
    const response = await request(url, options).catch(async error => {
      if (!readOnly || closed || !(error instanceof TvError) || error.code !== 'network') throw error
      await new Promise(resolve => setTimeout(resolve, 180))
      if (closed) throw error
      return request(url, options)
    })
    if (closed) throw new TvError('音量控制已断开。', 'network')
    if (response.status === 401 || response.status === 403) throw new TvError('电视未授权媒体控制。', 'auth')
    if (response.status !== 200 || response.text.length > 131072 || /<!DOCTYPE|<(?:\w+:)?Fault\b/i.test(response.text)) {
      throw unsupported()
    }
    return response.text
  }
  async function action(name: 'GetVolume' | 'SetVolume' | 'GetMute' | 'SetMute', desired = '') {
    const body = '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:' +
      name + ' xmlns:u="' + service + '"><InstanceID>0</InstanceID><Channel>Master</Channel>' + desired + '</u:' + name + '></s:Body></s:Envelope>'
    const xml = await read(control, { method: 'POST', body, headers: {
      'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: '"' + service + '#' + name + '"',
    } }, name === 'GetVolume' || name === 'GetMute')
    if (!new RegExp('<(?:\\w+:)?' + name + 'Response\\b').test(xml)) throw unsupported()
    return xml
  }
  async function volume() {
    const raw = value(await action('GetVolume'), 'CurrentVolume')
    if (!raw || !/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) throw unsupported()
    return Number(raw)
  }
  return {
    async connect() {
      if (!origin || device.protocol !== 'dlna') throw unsupported()
      const xml = await read(description)
      if (!/urn:schemas-upnp-org:device:MediaRenderer:\d+/.test(xml)) throw unsupported()
      const entry = xml.match(/<service\b[^>]*>[\s\S]*?<\/service>/gi)?.find(item =>
        /^urn:schemas-upnp-org:service:RenderingControl:[123]$/.test(value(item, 'serviceType') || ''))
      if (!entry) throw unsupported()
      service = value(entry, 'serviceType')!
      control = endpoint(origin, description, value(entry, 'controlURL'))
      const spec = await read(endpoint(origin, description, value(entry, 'SCPDURL')))
      const actions = spec.match(/<action\b[^>]*>[\s\S]*?<\/action>/gi)?.map(item => value(item, 'name')) || []
      if (!actions.includes('GetVolume') || !actions.includes('SetVolume')) throw unsupported()
      const range = spec.match(/<stateVariable\b[^>]*>[\s\S]*?<\/stateVariable>/gi)?.find(item => value(item, 'name') === 'Volume') || ''
      min = Number(value(range, 'minimum') ?? 0)
      max = Number(value(range, 'maximum') ?? 100)
      step = Number(value(range, 'step') ?? 1)
      if (![min, max, step].every(Number.isInteger) || min < 0 || max > 65535 || min >= max || step < 1 || step > 5) throw unsupported()
      const initial = await volume()
      keys = ['volumeUp', 'volumeDown']
      if (actions.includes('GetMute') && actions.includes('SetMute')) keys.push('mute')
      return { keys, volume: initial }
    },
    async sendKey(key) {
      if (!keys.includes(key)) throw unsupported()
      if (key === 'mute') {
        const raw = value(await action('GetMute'), 'CurrentMute')
        if (!raw || !/^(0|1|true|false)$/i.test(raw)) throw unsupported()
        await action('SetMute', '<DesiredMute>' + (/^(1|true)$/i.test(raw) ? 0 : 1) + '</DesiredMute>')
      } else {
        const current = await volume()
        const next = current + (key === 'volumeUp' ? step : -step)
        if (next < min || next > max) throw new TvError('媒体音量已到边界。')
        await action('SetVolume', '<DesiredVolume>' + next + '</DesiredVolume>')
      }
    },
    disconnect() { closed = true; keys = [] },
  }
}
