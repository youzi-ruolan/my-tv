import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:https'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import forge from 'node-forge'
import { expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { isLanIP } from '../packages/protocol-core'
import { createSamsungAdapter, forgetSamsung } from '../gateway/samsung'

const ip = Object.values(networkInterfaces()).flat()
  .find(address => address?.family === 'IPv4' && isLanIP(address.address))?.address

async function startTV(host: string) {
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const certificate = forge.pki.createCertificate()
  certificate.publicKey = keys.publicKey
  certificate.serialNumber = '01'
  certificate.validity.notBefore = new Date(Date.now() - 60000)
  certificate.validity.notAfter = new Date(Date.now() + 3600000)
  certificate.setSubject([{ name: 'commonName', value: 'Samsung test television' }])
  certificate.setIssuer(certificate.subject.attributes)
  certificate.sign(keys.privateKey, forge.md.sha256.create())
  const server = createServer({ key: forge.pki.privateKeyToPem(keys.privateKey), cert: forge.pki.certificateToPem(certificate) })
  const channel = new WebSocketServer({ server, path: '/api/v2/channels/samsung.remote.control' })
  const requests: URLSearchParams[] = []
  const commands: unknown[] = []
  let allowed = false
  channel.on('connection', (socket, request) => {
    const query = new URL(request.url!, 'https://test').searchParams
    requests.push(query)
    socket.on('message', data => commands.push(JSON.parse(data.toString())))
    socket.send(JSON.stringify(allowed
      ? { event: 'ms.channel.connect', data: query.has('token') ? {} : { token: 'token-test' } }
      : { event: 'ms.channel.unauthorized' }))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Samsung test server did not bind.')
  return {
    port: address.port,
    allow() { allowed = true },
    requests,
    commands,
    async close() {
      for (const client of channel.clients) client.terminate()
      channel.close()
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}

it('honors TV authorization and pins its certificate before reusing the saved token', async ({ skip }) => {
  if (!ip) { skip(); return }
  const directory = await mkdtemp(join(tmpdir(), 'uniremote-samsung-'))
  const tv = await startTV(ip)
  const otherTV = await startTV(ip)
  const adapter = createSamsungAdapter(ip, directory, tv.port)
  const otherAdapter = createSamsungAdapter(ip, directory, otherTV.port)
  try {
    await expect(adapter.connect()).rejects.toMatchObject({ code: 'auth' })
    await expect(adapter.sendKey('ok')).rejects.toMatchObject({ code: 'network' })
    expect(tv.commands).toEqual([])
    tv.allow()
    expect((await adapter.connect()).keys).toContain('ok')
    for (const key of ['up', 'down', 'left', 'right', 'ok', 'back', 'home', 'volumeUp', 'volumeDown', 'mute', 'play'] as const) {
      await adapter.sendKey(key)
    }
    const codes = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'ENTER', 'RETURN', 'HOME', 'VOLUP', 'VOLDOWN', 'MUTE', 'PLAY']
    await vi.waitFor(() => expect(tv.commands).toEqual(codes.map(code => ({
      method: 'ms.remote.control',
      params: { Cmd: 'Click', DataOfCmd: 'KEY_' + code, Option: 'false', TypeOfRemote: 'SendRemoteKey' },
    }))))
    expect(Buffer.from(tv.requests[1].get('name')!, 'base64').toString()).toBe('UniRemote')
    adapter.disconnect()
    await adapter.connect()
    expect(tv.requests[2].get('token')).toBe('token-test')
    adapter.disconnect()

    otherTV.allow()
    await expect(otherAdapter.connect()).rejects.toMatchObject({ code: 'auth' })
    expect(otherTV.requests).toEqual([])
    await forgetSamsung(directory, ip)
    await otherAdapter.connect()
    expect(otherTV.requests[0].has('token')).toBe(false)
  } finally {
    adapter.disconnect()
    otherAdapter.disconnect()
    await Promise.all([tv.close(), otherTV.close()])
    await rm(directory, { recursive: true, force: true })
  }
}, 15000)
