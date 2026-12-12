import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { createGateway } from '../gateway/server'
import type { Http } from '../packages/protocol-core/http'

const tvHttp = vi.fn<Http>()
let gateway: Awaited<ReturnType<typeof createGateway>>
beforeEach(async () => {
  tvHttp.mockReset().mockImplementation(async url => ({
    status: 200, text: url.includes('device-info') ? '<device-info><is-tv>true</is-tv></device-info>' : '',
  }))
  gateway = await createGateway({ authCode: 'A123ABCD', tvHttp })
})
afterEach(async () => gateway.app.close())
async function enroll(code = 'A123ABCD') {
  const result = await gateway.app.inject({ method: 'POST', url: '/api/auth', payload: { code } })
  expect(result.statusCode).toBe(200)
  return { authorization: 'Bearer ' + result.json().token }
}

it('enforces one-time enrollment, origin checks and revocation', async () => {
  const auth = await enroll()
  expect((await gateway.app.inject({ method: 'POST', url: '/api/auth', payload: { code: 'A123ABCD' } })).statusCode).toBe(401)
  expect((await gateway.app.inject({ method: 'GET', url: '/health', headers: { origin: 'https://other.example' } })).statusCode).toBe(403)
  expect((await gateway.app.inject({ method: 'GET', url: '/api/devices' })).statusCode).toBe(401)
  expect((await gateway.app.inject({ method: 'POST', url: '/api/auth/revoke', headers: auth })).statusCode).toBe(200)
  expect((await gateway.app.inject({ method: 'GET', url: '/api/devices', headers: auth })).statusCode).toBe(401)
})

it('requires explicit ADB opt-in, a preauthorized exact TV and a fixed diagnostic ID', async () => {
  const payload = { ip: '192.168.1.20', port: 42222, protocol: 'adb' }
  const url = '/api/devices/probe'
  const id = encodeURIComponent('adb:192.168.1.20:42222')
  const path = '/api/devices/' + id
  let headers = await enroll()
  expect((await gateway.app.inject({ method: 'POST', url, headers, payload })).statusCode).toBe(422)
  await gateway.app.close()
  const runner = vi.fn<(args: string[]) => Promise<string>>()
    .mockResolvedValueOnce('192.168.1.20:42222 unauthorized\n192.168.1.21:42222 device transport_id:2')
    .mockResolvedValueOnce('192.168.1.20:42222 device product:test transport_id:7')
    .mockResolvedValue('TV-Test\r\n')
  gateway = await createGateway({ authCode: 'A123ABCD', adb: true, adbRunner: runner })
  headers = await enroll()
  const post = (url: string, payload: object) => gateway.app.inject({ method: 'POST', url, headers, payload })
  expect((await post(url, payload)).statusCode).toBe(401)
  expect((await post(url, payload)).json().capabilities.diagnostics).toBe(true)
  for (const action of ['__proto__', 'constructor', 'arbitrary', 'model; extra']) {
    expect((await post(path + '/diagnostic', { action })).statusCode).toBe(422)
  }
  expect((await post(path + '/diagnostic', { action: 'model', extra: true })).statusCode).toBe(422)
  expect(runner).toHaveBeenCalledTimes(2)
  for (const action of ['model', 'version', 'cpu', 'screen', 'storage', 'uptime']) {
    expect((await post(path + '/diagnostic', { action })).json()).toEqual({ output: 'TV-Test' })
  }
  expect(runner.mock.calls[2][0]).toEqual(['-t', '7', 'shell', 'getprop', 'ro.product.model'])
  expect((await post(path + '/keys', { key: 'settings' })).statusCode).toBe(200)
  expect(runner).toHaveBeenLastCalledWith(['-t', '7', 'shell', 'input', 'keyevent', '176'])
  await post(path + '/disconnect', {})
  expect((await post(path + '/diagnostic', { action: 'cpu' })).statusCode).toBe(502)
})

it('rejects public targets and routes keypresses only after device connection', async () => {
  const headers = await enroll()
  const id = encodeURIComponent('roku:192.168.1.20:8060')
  const path = '/api/devices/' + id
  expect((await gateway.app.inject({ method: 'POST', url: '/api/devices/probe', headers, payload: { ip: '8.8.8.8', protocol: 'roku' } })).statusCode).toBe(400)
  expect(tvHttp).not.toHaveBeenCalled()
  expect((await gateway.app.inject({ method: 'POST', url: path + '/keys', headers, payload: { key: 'up' } })).statusCode).toBe(502)
  const connect = await gateway.app.inject({ method: 'POST', url: '/api/devices/probe', headers, payload: { ip: '192.168.1.20', protocol: 'roku' } })
  expect(connect.statusCode).toBe(200)
  expect(connect.json()).toMatchObject({ status: 'connected', capabilities: { keys: expect.arrayContaining(['up']) } })
  const sent = await gateway.app.inject({ method: 'POST', url: path + '/keys', headers, payload: { key: 'up' } })
  expect(sent.json()).toEqual({ status: 'sent' })
  expect(tvHttp).toHaveBeenLastCalledWith('http://192.168.1.20:8060/keypress/Up', { method: 'POST' })
  expect((await gateway.app.inject({ method: 'POST', url: path + '/keys', headers, payload: { key: 'constructor' } })).statusCode).toBe(422)
  expect((await gateway.app.inject({ method: 'POST', url: path + '/disconnect', headers })).statusCode).toBe(200)
})

it('releases the old TV session when the same client enrolls again', async () => {
  const first = await enroll()
  const payload = { ip: '192.168.1.20', protocol: 'roku' }
  const connect = (headers: typeof first) => gateway.app.inject({ method: 'POST', url: '/api/devices/probe', headers, payload })
  expect((await connect(first)).statusCode).toBe(200)
  const replacement = await enroll(gateway.renew())
  expect((await connect(first)).json().code).toBe('session')
  expect((await connect(replacement)).statusCode).toBe(200)
})

it('permits authenticated WebSocket control and refuses unauthorized clients', async () => {
  const headers = await enroll()
  await gateway.app.inject({ method: 'POST', url: '/api/devices/probe', headers, payload: { ip: '192.168.1.20', protocol: 'roku' } })
  const url = (await gateway.app.listen({ host: '127.0.0.1', port: 0 })).replace('http:', 'ws:') + '/ws'
  const unauthenticated = new WebSocket(url)
  const closed = new Promise<number>(resolve => unauthenticated.once('close', resolve))
  expect(await closed).toBe(1008)
  const socket = new WebSocket(url, { headers })
  try {
    const response = new Promise<string>((resolve, reject) => {
      socket.once('open', () => socket.send(JSON.stringify({ id: 'roku:192.168.1.20:8060', key: 'ok' })))
      socket.once('message', raw => resolve(String(raw)))
      socket.once('error', reject)
    })
    expect(JSON.parse(await response)).toEqual({ status: 'sent' })
  } finally { socket.terminate() }
})
