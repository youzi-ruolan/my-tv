import { afterEach, expect, it, vi } from 'vitest'
import { createHttpAdapter, TvError, type Http } from '../packages/protocol-core/http'
import { miTransport } from '../src/services/mitv'
import { lanRequestError } from '../src/services/platform'

const ip = '192.168.1.6'
const device = { id: 'test', protocol: 'mitv' as const, ip, name: '小米电视' }
const url = 'http://' + ip + ':6095/general?action=getVolum'
const timeout = new TvError('模拟超时', 'network')
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function fakeSockets(...replies: string[]) {
  const sent: string[] = []
  const createTCPSocket = vi.fn(() => {
    let connect: () => void
    let message: (data: { message: ArrayBuffer }) => void
    let close: () => void
    return {
      onConnect(fn: typeof connect) { connect = fn },
      onMessage(fn: typeof message) { message = fn },
      onClose(fn: typeof close) { close = fn },
      onError() {},
      close() { close() },
      connect(target: object) { expect(target).toEqual({ address: ip, port: 6095 }); connect() },
      write(data: string) {
        sent.push(data.split('\r\n')[0])
        const reply = replies.shift()
        if (!reply) return
        for (const part of [reply.slice(0, 6), reply.slice(6, -2), reply.slice(-2)]) {
          message({ message: new TextEncoder().encode(part).buffer })
        }
        close()
      },
    }
  })
  vi.stubGlobal('wx', { createTCPSocket, getDeviceInfo: () => ({ platform: 'ios' }) })
  return { sent, createTCPSocket }
}

it('distinguishes iOS network errors from actual permission and address denials', async () => {
  const { createTCPSocket } = fakeSockets()
  for (const code of [-1001, -1004, -1005]) {
    expect(lanRequestError('request:fail Error Domain=NSURLErrorDomain Code=' + code, '连接失败').code).toBe('network')
  }
  for (const reason of ['request:fail url not in domain list', 'permission denied', 'local network prohibited']) {
    const error = lanRequestError(reason, '')
    expect(error.code).toBe('auth')
    expect(error.message).toContain('本地网络')
    await expect(miTransport(ip, () => true, async () => { throw error })(url)).rejects.toBe(error)
  }
  expect(createTCPSocket).not.toHaveBeenCalled()
})

it('handles fragmented Xiaomi status and keys over the same LAN route after a failed read', async () => {
  const json = JSON.stringify({ status: 0, data: JSON.stringify({ volum: 12 }) })
  const { sent } = fakeSockets('HTTP/1.1 200 OK\r\nContent-Length: ' + json.length + '\r\n\r\n' + json,
    'HTTP/1.0 200 OK\r\n\r\n{"status":0}')
  const request = vi.fn<Http>().mockRejectedValue(timeout)
  const adapter = createHttpAdapter(device, miTransport(ip, () => true, request))
  expect(await adapter.connect()).toMatchObject({ volume: 12, keys: expect.arrayContaining(['ok', 'home']) })
  await adapter.sendKey('ok')
  expect(request).toHaveBeenCalledTimes(1)
  expect(sent).toEqual(['GET /general?action=getVolum HTTP/1.0', 'GET /controller?action=keyevent&keycode=enter HTTP/1.0'])
})

it('does not replay a power key or switch to a socket after key delivery is uncertain', async () => {
  const { createTCPSocket } = fakeSockets()
  const request = vi.fn<Http>().mockResolvedValueOnce({ status: 200, text: '{"volume":12}' }).mockRejectedValue(timeout)
  const adapter = createHttpAdapter(device, miTransport(ip, () => true, request))
  await adapter.connect()
  await expect(adapter.sendKey('power')).rejects.toBe(timeout)
  expect(request).toHaveBeenCalledTimes(2)
  expect(createTCPSocket).not.toHaveBeenCalled()
})

it('rejects truncated replies, unexpected targets and cancelled handshakes', async () => {
  const { sent } = fakeSockets('HTTP/1.1 200 OK\r\nContent-Length: 30\r\n\r\n{"volume":12}')
  const request = vi.fn<Http>().mockRejectedValue(timeout)
  const transport = miTransport(ip, () => true, request)
  await expect(transport(url)).rejects.toMatchObject({ code: 'network' })
  await expect(transport(url.replace(ip, '192.168.1.60'))).rejects.toThrow()
  await expect(transport(url + '\r\n')).rejects.toThrow()
  await expect(miTransport(ip, () => false, request)(url)).rejects.toThrow()
  expect(sent).toHaveLength(1)
})
