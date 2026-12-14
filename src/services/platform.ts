import { deviceId, isLanIP, protocols, type Device } from '../../packages/protocol-core'
import { ssdpProtocol, ssdpQuery, ssdpQueries } from '../../packages/protocol-core/ssdp'
import { isTclAdvertisement, tclDiscoveryPort, tclDiscoveryQuery } from '../../packages/protocol-core/tcl'
import { rendererReply, rendererSearch } from '../../packages/protocol-core/dlna'
import { TvError, type Http } from '../../packages/protocol-core/http'

export const iosLocalNetworkHint = 'iPhone：打开「设置 → 隐私与安全性 → 本地网络」，允许微信访问，然后回到小程序。'

export function isIOS() {
  let platform = ''
  // #ifdef MP-WEIXIN
  try { platform = wx.getDeviceInfo?.().platform || '' } catch { /* Older WeChat runtime. */ }
  // #endif
  return platform === 'ios'
}

export function lanRequestError(reason: string, fallback: string) {
  const cause = (reason || '').toLowerCase()
  if (/permission|authorize|denied|prohibit|operation not permitted|local network (?:is )?disallowed/.test(cause)) {
    return new TvError(isIOS() ? iosLocalNetworkHint : '请允许微信访问局域网，再重试。', 'auth')
  }
  // iOS includes "NSURLErrorDomain" even for timeouts and broken connections.
  if (/not in (?:the )?(?:legal )?domain list|domain (?:is )?not (?:allowed|configured)|不在合法域名/.test(cause)) {
    return new TvError('微信未允许访问该地址。请检查手机和电视是否在同一局域网、访客网络是否隔离设备。' +
      (isIOS() ? ' ' + iosLocalNetworkHint : ''), 'auth')
  }
  if (/timed? ?out|code=-1001\b/.test(cause)) return new TvError('连接超时。' + fallback, 'network')
  if (/refused|code=-1004\b/.test(cause)) return new TvError('无法连接该服务。请确认设备地址及对应服务已开启。', 'network')
  if (/connection (?:reset|lost)|code=-1005\b/.test(cause)) return new TvError('局域网连接中断，请重新连接。', 'network')
  return new TvError(fallback + (isIOS() ? ' ' + iosLocalNetworkHint : ''), 'network')
}

export const http: Http = (url, options) => new Promise((resolve, reject) => {
  uni.request({
    url, method: options?.method || 'GET', data: options?.body,
    header: options?.headers, timeout: 3200, dataType: 'text', responseType: 'text',
    success: response => resolve({ status: response.statusCode, text: typeof response.data === 'string' ? response.data : JSON.stringify(response.data ?? '') }),
    fail: result => reject(lanRequestError(result.errMsg, '未收到响应，请确认设备已开机、地址正确，并连接同一 Wi-Fi。')),
  })
})

export function networkInfo() {
  return new Promise<{ network: string; ip?: string }>(resolve => {
    uni.getNetworkType({
      success: ({ networkType }) => {
        // #ifdef MP-WEIXIN
        if (typeof wx.getLocalIPAddress === 'function') {
          wx.getLocalIPAddress({
            success: ({ localip }) => resolve({ network: networkType, ip: localip }),
            fail: () => resolve({ network: networkType }),
          })
          return
        }
        // #endif
        resolve({ network: networkType })
      },
      fail: () => resolve({ network: 'unknown' }),
    })
  })
}

export function networkAPIs(): string[] {
  // #ifdef MP-WEIXIN
  return ['request', 'createTCPSocket', 'createUDPSocket', 'connectSocket', 'startLocalServiceDiscovery', 'getLocalIPAddress']
    .filter(api => typeof (wx as unknown as Record<string, unknown>)[api] === 'function')
  // #endif
  // #ifndef MP-WEIXIN
  return ['浏览器 HTTP（受目标设备跨域策略限制）']
  // #endif
}
export function discover(
  found: (device: Device) => void,
  gateway: (ip: string, port: number) => void,
  finished: (notice?: string) => void,
) {
  // #ifdef MP-WEIXIN
  const serviceTypes = ['_androidtvremote2._tcp.', '_uniremote._tcp.']
  let mdns = false
  let stopped = false
  let socket: WechatMiniprogram.UDPSocket | undefined
  let tcl: WechatMiniprogram.UDPSocket | undefined
  const onFound: WechatMiniprogram.OnLocalServiceFoundCallback = ({ ip, port, serviceName, serviceType }) => {
    if (stopped || !ip || !isLanIP(ip)) return
    if (serviceType.startsWith('_uniremote.')) {
      if (port) gateway(ip, port)
      return
    }
    if (port === 6466) found({ id: deviceId(ip, 'android'), protocol: 'android', ip, name: serviceName.replace(/\.$/, '') || 'Android TV' })
  }
  const stop = (notice?: string) => {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    socket?.close()
    tcl?.close()
    if (mdns) {
      wx.offLocalServiceFound(onFound)
      wx.stopLocalServiceDiscovery({})
    }
    finished(notice)
  }
  if (typeof wx.createUDPSocket === 'function') {
    try {
      socket = wx.createUDPSocket()
      socket.onError(() => { socket?.close(); socket = undefined })
      socket.onMessage(({ remoteInfo, message }) => {
        const ip = remoteInfo.address
        const data = typeof message === 'string' ? message : String.fromCharCode(...new Uint8Array(message).slice(0, 4096))
        const protocol = ssdpProtocol(data)
        if (!stopped && isLanIP(ip) && protocol) {
          found({ id: deviceId(ip, protocol), ip, protocol, name: protocols[protocol].label })
        } else if (!stopped) {
          const renderer = rendererReply(ip, data)
          if (renderer) found(renderer)
        }
      })
      socket.bind()
      for (const target of [...ssdpQueries, rendererSearch]) socket.send({ address: '239.255.255.250', port: 1900, message: ssdpQuery(target) })
    } catch { socket?.close(); socket = undefined }
    // Some TVs reply to 6537 instead of the source port. Keep SSDP independent.
    try {
      tcl = wx.createUDPSocket()
      tcl.onError(() => { tcl?.close(); tcl = undefined })
      tcl.onMessage(({ remoteInfo, message }) => {
        const ip = remoteInfo.address
        if (stopped || !isLanIP(ip)) return
        const prefix = typeof message === 'string' ? message : String.fromCharCode(...new Uint8Array(message).subarray(0, 320))
        if (isTclAdvertisement(prefix)) found({ id: deviceId(ip, 'tcl'), ip, protocol: 'tcl', name: protocols.tcl.label })
      })
      tcl.bind(tclDiscoveryPort)
      tcl.send({ address: '255.255.255.255', port: tclDiscoveryPort, message: tclDiscoveryQuery() })
    } catch { tcl?.close(); tcl = undefined }
  }
  async function scanServices() {
    if (typeof wx.startLocalServiceDiscovery !== 'function') return false
    wx.onLocalServiceFound(onFound)
    mdns = true
    for (const serviceType of serviceTypes) {
      if (stopped) return true
      await new Promise<void>(resolve => wx.startLocalServiceDiscovery({ serviceType, complete: () => resolve() }))
      if (stopped) return true
      await new Promise<void>(resolve => setTimeout(resolve, 2300))
      if (stopped) return true
      await new Promise<void>(resolve => wx.stopLocalServiceDiscovery({ complete: () => resolve() }))
    }
    return true
  }
  const timer = setTimeout(() => stop(), 5600)
  void scanServices()
  return () => stop()
  // #endif

  // #ifndef MP-WEIXIN
  void found
  void gateway
  const browserTimer = setTimeout(() => finished('浏览器可预览遥控界面。使用微信真机发现设备，或通过网关搜索。'), 400)
  return () => clearTimeout(browserTimer)
  // #endif
}
