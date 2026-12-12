import { reactive } from 'vue'
import type { Capabilities, Device, Key } from '../../packages/protocol-core'
import { hasTvApprovalPrompt, isKey, isLanIP, usesGateway } from '../../packages/protocol-core'
import { TvError } from '../../packages/protocol-core/http'
import { lanRequestError } from './platform'

export const gatewayAccess = reactive({ address: '', token: '' })
interface GatewayResult {
  status: 'connected' | 'pairing'
  capabilities?: Capabilities
  model?: string
}
export function gatewayURL(input: string): string {
  const address = input.trim().replace(/^http:\/\//, '').replace(/\/$/, '')
  const [ip, port = '5383', extra] = address.split(':')
  if (extra !== undefined || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return ''
  if (isLanIP(ip)) return 'http://' + ip + ':' + Number(port)
  // #ifdef H5
  if ((ip === '127.0.0.1' || ip === 'localhost') && location.hostname === ip) return 'http://' + ip + ':' + Number(port)
  // #endif
  return ''
}

async function call<T>(path: string, data?: object, origin = gatewayAccess.address, token = gatewayAccess.token, timeout = 19000): Promise<T> {
  if (!origin) throw new TvError('请先配置并授权局域网网关。', 'auth')
  return new Promise((resolve, reject) => {
    uni.request({
      url: origin + path, method: data === undefined ? 'GET' : 'POST', data, timeout,
      header: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      success: ({ statusCode, data: response }) => {
        if (statusCode >= 200 && statusCode < 300) resolve(response as T)
        else {
          if (statusCode === 401 && (response as { code?: string } | null)?.code === 'session' && token === gatewayAccess.token) {
            gatewayAccess.token = ''
            reject(new TvError('网关授权已到期，请重新输入网关授权码。', 'session'))
            return
          }
          const message = (response as { message?: string } | null)?.message
          reject(new TvError(message || '网关返回 HTTP ' + statusCode,
            statusCode === 401 ? 'auth' : statusCode === 429 ? 'busy' : statusCode === 502 ? 'network' : statusCode === 422 ? 'unsupported' : 'response'))
        }
      },
      fail: result => reject(lanRequestError(result.errMsg, '无法访问网关。请确认网关正在运行，地址、端口和 Wi-Fi 均正确。')),
    })
  })
}
export async function authorizeGateway(address: string, code: string) {
  const url = gatewayURL(address)
  if (!url) throw new TvError('请填写网关窗口显示的地址和端口，例如 192.168.1.8:5383。')
  const result = await call<{ token: string }>('/api/auth', { code }, url, '')
  if (typeof result?.token !== 'string' || !/^[a-f0-9]{64}$/.test(result.token)) {
    throw new TvError('未收到有效的网关授权，请检查网关地址。', 'network')
  }
  gatewayAccess.address = url
  gatewayAccess.token = result.token
}
export async function gatewayHealth(address: string) {
  const url = gatewayURL(address)
  if (!url) throw new TvError('网关地址格式不正确。')
  return call<{ service: string; protocols?: string[] }>('/health', undefined, url, '', 5000)
}
function checkConnection(result: GatewayResult, allowPairing: boolean) {
  if (allowPairing && result?.status === 'pairing') return result
  const keys = result?.capabilities?.keys
  if (result?.status !== 'connected' || !Array.isArray(keys) || !keys.length || !keys.every(isKey)) {
    throw new TvError('网关未确认已连接或未返回有效的遥控按键。请检查网关版本。', 'network')
  }
  return result
}
export async function gatewayConnect(device: Device, secret: string) {
  if (device.protocol === 'webos' || device.protocol === 'tcl') {
    const health = await gatewayHealth(gatewayAccess.address)
    if (!health?.protocols?.includes(device.protocol)) {
      throw new TvError(device.protocol === 'tcl' ? 'TCL+ 需要 0.5.0 或更新的电脑网关。'
        : '请将电脑网关更新到 0.4.0 或更新版本，再连接 LG 电视。', 'unsupported')
    }
  }
  const result = await call<GatewayResult>('/api/devices/probe', { ip: device.ip, protocol: device.protocol, port: device.port,
    ...(secret ? { secret } : {}) }, undefined, undefined, hasTvApprovalPrompt(device.protocol) ? 50000 : undefined)
  return checkConnection(result, device.protocol === 'android')
}
export async function identifyThroughGateway(ip: string, rokuOnly = false) {
  const result = await call<{ protocol: string }>('/api/devices/identify', { ip, ...(rokuOnly ? { rokuOnly } : {}) })
  if (result.protocol !== 'roku' && (rokuOnly || result.protocol !== 'mitv')) throw new TvError('网关未识别出可直连协议。', 'unsupported')
  return result.protocol
}
export async function gatewayPair(device: Device, code: string) {
  return checkConnection(await call<GatewayResult>('/api/devices/' + encodeURIComponent(device.id) + '/pair', { code }), false)
}
export async function gatewayKey(device: Device, key: Key) {
  const reply = await call<{ status: string }>('/api/devices/' + encodeURIComponent(device.id) + '/keys', { key }, undefined, undefined, 5500)
  if (reply?.status !== 'sent') throw new TvError('网关未确认指令已发送，请检查连接。', 'network')
}
export async function gatewayDiagnostic(device: Device, action: string) {
  const result = await call<{ output: string }>('/api/devices/' + encodeURIComponent(device.id) + '/diagnostic', { action }, undefined, undefined, 6000)
  if (typeof result?.output !== 'string') throw new TvError('网关没有返回诊断结果，请更新网关。')
  return result.output
}
export function gatewayDisconnect(device: Device) {
  return call('/api/devices/' + encodeURIComponent(device.id) + '/disconnect', {})
}
export function gatewayForgetPairing(device: Device) {
  return call('/api/devices/' + encodeURIComponent(device.id) + '/forget', {})
}
export function gatewayDiscover() {
  return call<{ devices: Device[] }>('/api/discovery/start', {})
}
export function gatewayStopDiscovery() {
  return call('/api/discovery/stop', {})
}
export function shouldUseGateway(device: Device) {
  if (usesGateway(device.protocol)) return true
  // #ifdef H5
  return Boolean(gatewayAccess.token)
  // #endif
  // #ifndef H5
  return false
  // #endif
}
