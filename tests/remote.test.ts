import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deviceId, type Device } from '../packages/protocol-core'
import { useRemote } from '../src/composables/remote'
import { gatewayAccess } from '../src/services/gateway'

const ip = '192.168.2.15'
const android: Device = { id: deviceId(ip, 'android'), name: '电视', protocol: 'android', ip }
const packets: string[] = []
const responses: ((body?: unknown) => void)[] = []
const capabilities = { keys: ['left', 'right', 'ok', 'power'] }
let probe: unknown

beforeEach(() => {
  setActivePinia(createPinia())
  gatewayAccess.address = 'http://192.168.2.11:5373'
  gatewayAccess.token = 'a'.repeat(64)
  packets.length = responses.length = 0
  probe = { status: 'connected', capabilities }
  vi.stubGlobal('uni', {
    getStorageSync: vi.fn(), setStorageSync: vi.fn(),
    request(options: { url: string; data: { key: string }; success: (result: object) => void }) {
      if (options.url.endsWith('/keys')) {
        packets.push(options.data.key)
        responses.push((data = { status: 'sent' }) => options.success({ statusCode: 200, data }))
      } else options.success({ statusCode: 200, data: options.url.endsWith('/probe') ? probe : {} })
    },
  })
  vi.useFakeTimers()
})
afterEach(() => {
  gatewayAccess.address = gatewayAccess.token = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('serializes quick clicks in order and does not queue a power toggle or expired actions', async () => {
  const remote = useRemote()
  await remote.connect(android)
  remote.tap('left')
  remote.tap('right')
  remote.tap('power')
  remote.tap('ok')
  expect(packets).toEqual(['left'])
  responses.shift()!()
  await vi.advanceTimersByTimeAsync(10)
  expect(packets).toEqual(['left', 'right'])
  responses.shift()!()
  await vi.advanceTimersByTimeAsync(10)
  expect(packets).toEqual(['left', 'right', 'ok'])
  remote.tap('right')
  await vi.advanceTimersByTimeAsync(800)
  responses.shift()!()
  await vi.advanceTimersByTimeAsync(1)
  expect(packets).toHaveLength(3)
  expect(remote.message.value).toContain('已取消排队按键')
})

it('drops queued input on hide or switch and ignores stale responses from a previous TV', async () => {
  const remote = useRemote()
  await remote.connect(android)
  remote.tap('left')
  remote.tap('ok')
  remote.cancelInput()
  responses.shift()!()
  await vi.advanceTimersByTimeAsync(1)
  expect(packets).toEqual(['left'])
  remote.tap('right')
  remote.tap('ok')
  remote.disconnect()
  await remote.connect(android)
  remote.tap('left')
  responses.shift()!({ status: 'error' })
  await vi.advanceTimersByTimeAsync(1)
  remote.tap('ok')
  expect(packets).toEqual(['left', 'right', 'left'])
  responses.shift()!()
  await vi.advanceTimersByTimeAsync(1)
  expect(packets).toEqual(['left', 'right', 'left', 'ok'])
  expect(remote.canSend.value).toBe(true)
})

it('does not count HTTP 200 alone as a gateway connection or a successful keypress', async () => {
  const remote = useRemote()
  for (const bad of [{ status: 'error', capabilities }, { status: 'connected', capabilities: { keys: [] } }]) {
    probe = bad
    await remote.connect(android)
    expect(remote.canSend.value).toBe(false)
  }
  probe = { status: 'connected', capabilities }
  await remote.connect(android)
  remote.tap('left')
  remote.tap('right')
  responses.shift()!('<html>login</html>')
  await vi.advanceTimersByTimeAsync(1)
  expect(remote.state.value).toBe('disconnected')
  expect(remote.message.value).toContain('网关未确认')
  expect(packets).toEqual(['left'])
})

it('keeps a wrong PIN retryable but leaves pairing when the gateway session expires', async () => {
  const remote = useRemote()
  probe = { status: 'pairing' }
  await remote.connect(android)
  expect(remote.state.value).toBe('pairing')
  let expired = false
  vi.stubGlobal('uni', {
    request({ success }: { success: (reply: object) => void }) {
      success({ statusCode: 401, data: expired ? { code: 'session' } : { message: '验证码错误' } })
    },
  })
  await remote.pair('BAD000')
  expect(remote.state.value).toBe('pairing')
  expect(remote.message.value).toBe('验证码错误')
  expired = true
  await remote.pair('ABC123')
  expect(remote.state.value).toBe('disconnected')
  expect(remote.current.value).toEqual(android)
  expect(gatewayAccess.token).toBe('')
  expect(remote.message.value).toContain('到期')
})
