import { isLanIP, protocols } from '../../packages/protocol-core'
import { TvError, type Http, type HttpResponse } from '../../packages/protocol-core/http'
import { http, lanRequestError } from './platform'

const probe = '/general?action=getVolum'
const unavailable = () => new TvError('小米遥控服务没有响应。请核对电视 IP，确认该型号支持局域网遥控（6095）。', 'network')

// Some iOS requests lose the connection before a reply. Only the read-only
// handshake may select another transport. Never resubmit keys or retry denial.
export function miTransport(ip: string, active: () => boolean, request: Http = http): Http {
  const host = ip + ':' + protocols.mitv.port
  const origin = 'http://' + host
  let socketMode = false
  return async (url, options) => {
    const path = url.slice(origin.length)
    if (!active() || !isLanIP(ip) || !url.startsWith(origin) || (options?.method && options.method !== 'GET') ||
        (path !== probe && !/^\/controller\?action=keyevent&keycode=[a-z]+$/.test(path))) throw unavailable()
    if (!socketMode) {
      try { return await request(url, options) } catch (error) {
        if (!active() || path !== probe || !(error instanceof TvError) || error.code !== 'network' ||
            typeof wx === 'undefined' || !wx.createTCPSocket) throw error
        socketMode = true
      }
    }
    return socketGet(ip, host, path, active)
  }
}

// Restricted to the small, uncompressed JSON / ASCII status replies of the 6095 service.
function socketGet(ip: string, host: string, path: string, active: () => boolean): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    let socket: WechatMiniprogram.TCPSocket | undefined
    let packet = ''
    let done = false
    let sent = false
    const timer = setTimeout(() => finish(unavailable()), 3000)
    function finish(result: TvError | HttpResponse) {
      if (done) return
      done = true
      clearTimeout(timer)
      try { socket?.close() } catch { /* already closed */ }
      if (result instanceof TvError) reject(result)
      else resolve(result)
    }
    function receive(closed: boolean) {
      if (done) return
      const boundary = packet.indexOf('\r\n\r\n')
      if (boundary < 0) {
        if (closed) finish(unavailable())
        return
      }
      const headers = packet.slice(0, boundary)
      const status = Number(/^HTTP\/1\.[01] (\d{3})\b/.exec(headers)?.[1])
      const length = /^content-length:\s*(\d+)\s*$/im.exec(headers)
      const text = packet.slice(boundary + 4)
      if (!status || /^(?:transfer-encoding|content-encoding):/im.test(headers) ||
          (length && (text.length > Number(length[1]) || (closed && text.length !== Number(length[1]))))) {
        finish(unavailable())
      } else if (closed || (length && text.length === Number(length[1]))) finish({ status, text })
    }
    try {
      const client = socket = wx.createTCPSocket()
      client.onConnect(() => {
        if (done || sent) return
        if (!active()) return finish(unavailable())
        sent = true
        try {
          client.write('GET ' + path + ' HTTP/1.0\r\nHost: ' + host + '\r\nConnection: close\r\nAccept-Encoding: identity\r\n\r\n')
        } catch { finish(unavailable()) }
      })
      client.onMessage(({ message }) => {
        if (done) return
        if (!sent || message.byteLength + packet.length > 16384) return finish(unavailable())
        packet += String.fromCharCode(...new Uint8Array(message))
        receive(false)
      })
      client.onError(({ errMsg }) => finish(lanRequestError(errMsg, unavailable().message)))
      client.onClose(() => receive(true))
      client.connect({ address: ip, port: protocols.mitv.port })
    } catch { finish(unavailable()) }
  })
}
