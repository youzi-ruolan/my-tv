import { isLanIP, protocols } from '../../packages/protocol-core'
import { TvError } from '../../packages/protocol-core/http'
import { createTclAdapter } from '../../packages/protocol-core/tcl'
import { lanRequestError } from './platform'

export function wechatTcl(ip: string, onLost: (error: TvError) => void) {
  if (!isLanIP(ip)) throw new TvError('请输入电视的局域网 IPv4 地址。')
  if (typeof wx === 'undefined' || typeof wx.createTCPSocket !== 'function') {
    throw new TvError('当前微信版本不支持 TCP 直连，请升级微信。', 'unsupported')
  }
  let socket: WechatMiniprogram.TCPSocket
  try { socket = wx.createTCPSocket() } catch {
    throw new TvError('微信暂时无法创建 TCP 连接，请稍后重试。', 'network')
  }
  return createTclAdapter({
    open(connected, receive, failed) {
      socket.onConnect(connected)
      socket.onMessage(({ message }) => receive(new Uint8Array(message)))
      socket.onClose(() => failed())
      socket.onError(({ errMsg }) => failed(lanRequestError(errMsg, 'TCL+ 连接失败。请检查电视 IP、局域网遥控开关及电视系统。')))
      socket.connect({ address: ip, port: protocols.tcl.port })
    },
    async write(packet) { socket.write(packet) },
    close() { try { socket.close() } catch { /* Already closed. */ } },
  }, onLost)
}
