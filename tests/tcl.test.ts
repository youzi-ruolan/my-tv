import { createDecipheriv } from 'node:crypto'
import { createServer } from 'node:net'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { gatewayTcl } from '../gateway/tcl'
import { deviceId } from '../packages/protocol-core'
import { isTclAdvertisement, tclDiscoveryQuery } from '../packages/protocol-core/tcl'
import { useRemote } from '../src/composables/remote'
import { wechatTcl } from '../src/services/tcl'

const ip = '192.168.1.90'
const keys = { up: 11, down: 12, left: 13, right: 14, ok: 15, back: 16, menu: 18, home: 19,
  power: 20, volumeUp: 21, volumeDown: 22, mute: 23, channelUp: 27, channelDown: 28 }
const names = Object.keys(keys) as (keyof typeof keys)[]
const answer = (algorithm: string) => '159>>MockTV>>14>>a>>b>>c>>' + algorithm
function packet(text: string) {
  const result = Buffer.alloc(4 + Buffer.byteLength(text))
  result.writeUInt32BE(result.length - 4)
  result.write(text, 4)
  return result
}
function decrypt(data: Buffer) {
  const cipher = createDecipheriv('aes-128-cbc', 'tnscreentnscreen', Buffer.from('1234567890abcdef'.repeat(2), 'hex'))
  return Buffer.concat([cipher.update(data), cipher.final()]).toString()
}
function mockWechat() {
  let received: (event: { message: ArrayBuffer }) => void
  let connected: () => void
  let closed: () => void
  const packets: Buffer[] = []
  const socket = {
    onConnect(listener: typeof connected) { connected = listener },
    onMessage(listener: typeof received) { received = listener },
    onClose(listener: typeof closed) { closed = listener },
    onError: vi.fn(),
    connect: vi.fn(() => connected()),
    write: vi.fn((data: ArrayBuffer) => { packets.push(Buffer.from(data)) }),
    close: vi.fn(() => closed()),
  }
  vi.stubGlobal('wx', { createTCPSocket: () => socket })
  vi.stubGlobal('uni', { getStorageSync: vi.fn(), setStorageSync: vi.fn() })
  return { socket, packets, send(data: Buffer) { received({ message: Uint8Array.from(data).buffer }) } }
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('accepts only TV advertisements and ignores the outgoing phone query', () => {
  expect(isTclAdvertisement(tclDiscoveryQuery())).toBe(false)
  expect(isTclAdvertisement('14:1234567890:客厅:TV:1:MockTV:42')).toBe(true)
  expect(isTclAdvertisement('HTTP/1.1 200 OK')).toBe(false)
})

for (const algorithm of ['0', '1']) {
  it('uses one WeChat TCP session with fragmented handshake and all 14 keys, algorithm ' + algorithm, async () => {
    const { socket, packets, send } = mockWechat()
    setActivePinia(createPinia())
    const remote = useRemote()
    const connection = remote.connect({ ip, id: deviceId(ip, 'tcl'), name: '客厅', protocol: 'tcl' })
    expect(socket.connect).toHaveBeenCalledWith({ address: ip, port: 6553 })
    expect(packets[0].readUInt32BE()).toBe(packets[0].length - 4)
    expect(packets[0].subarray(4).toString()).toMatch(/^159>>UniRemote>>1>>[a-f0-9]{16}>>1$/)
    const reply = packet(answer(algorithm))
    send(reply.subarray(0, 2))
    send(reply.subarray(2, 9))
    expect(remote.canSend.value).toBe(false)
    remote.tap('power')
    expect(packets).toHaveLength(1)
    send(Buffer.concat([reply.subarray(9), packet('event')]))
    await connection
    expect(remote.canSend.value).toBe(true)
    expect(remote.capabilities.value.keys).toEqual(names)
    remote.tap('play')
    for (const name of names) {
      remote.tap(name)
      await vi.waitFor(() => expect(packets.length).toBe(names.indexOf(name) + 2))
      await Promise.resolve()
    }
    expect(packets.slice(1).map(frame => {
      expect(frame.readUInt32BE()).toBe(frame.length - 4)
      return algorithm === '1' ? decrypt(frame.subarray(4)) : frame.subarray(4).toString()
    })).toEqual(names.map(name => '149>>' + keys[name]))
    socket.close()
    expect(remote.state.value).toBe('disconnected')
    expect(remote.current.value?.ip).toBe(ip)
    remote.tap('ok')
    expect(packets).toHaveLength(15)
  })
}

it('rejects truncated, unrelated or unknown TCL+ handshakes without sending keys', async () => {
  vi.useFakeTimers()
  for (const response of [packet('hello'), packet('159>>short'), packet(answer('7')), Buffer.from('ffffffff', 'hex')]) {
    const { socket, send, packets } = mockWechat()
    const tv = wechatTcl(ip, vi.fn())
    const connecting = tv.connect()
    send(response)
    await expect(connecting).rejects.toMatchObject({ code: 'unsupported' })
    await expect(tv.sendKey('ok')).rejects.toMatchObject({ code: 'network' })
    expect(packets).toHaveLength(1)
    expect(socket.close).toHaveBeenCalledOnce()
  }
  const { socket, send } = mockWechat()
  const tv = wechatTcl(ip, vi.fn())
  const connecting = tv.connect()
  send(packet(answer('1')).subarray(0, 7))
  vi.advanceTimersByTime(5300)
  await expect(connecting).rejects.toMatchObject({ code: 'network' })
  expect(socket.close).toHaveBeenCalledOnce()
})

it('transmits encrypted TCL+ keys through a real loopback TCP socket', async () => {
  const received: string[] = []
  const server = createServer(socket => {
    let pending = Buffer.alloc(0)
    let handshake = true
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk])
      while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32BE()) {
        const end = 4 + pending.readUInt32BE()
        const frame = pending.subarray(4, end)
        pending = pending.subarray(end)
        if (handshake) {
          handshake = false
          socket.write(packet(answer('1')))
        } else received.push(decrypt(frame))
      }
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const bound = server.address()
  if (!bound || typeof bound === 'string') throw new Error('Missing mock TCP port')
  const tv = gatewayTcl('127.0.0.1', bound.port)
  try {
    await tv.connect()
    await expect(tv.sendKey('input')).rejects.toMatchObject({ code: 'unsupported' })
    for (const key of names) await tv.sendKey(key)
    await vi.waitFor(() => expect(received).toEqual(names.map(key => '149>>' + keys[key])))
  } finally {
    tv.disconnect()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
