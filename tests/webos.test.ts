import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:https'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import forge from 'node-forge'
import { expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { isLanIP } from '../packages/protocol-core'
import { ssdpProtocol, ssdpTargets } from '../packages/protocol-core/ssdp'
import { createWebOsAdapter } from '../gateway/webos'

it('recognizes LG, Roku, Samsung and Sony discovery replies and ignores unrelated packets', () => {
  for (const [protocol, target] of Object.entries(ssdpTargets)) {
    expect(ssdpProtocol('HTTP/1.1 200 OK\r\nST: ' + target + '\r\n\r\n')).toBe(protocol)
  }
  expect(ssdpProtocol('NOTIFY * HTTP/1.1\r\nST: roku:ecp\r\n')).toBeUndefined()
  expect(ssdpProtocol('HTTP/1.1 200 OK\r\nST: ssdp:all\r\n')).toBeUndefined()
  expect(ssdpProtocol('HTTP/1.1 200 OK\r\nsT: urn:samsung.com:service:MainTVAgent2:1\r\n')).toBe('samsung')
  expect(ssdpProtocol('HTTP/1.1 200 OK\r\nST: urn:schemas-sony-com:service:scalarwebapi:1\r\n')).toBe('sony')
})

it('pairs through the TV prompt, opens its secure button socket and reuses its own pairing key', async ({ skip }) => {
  const addresses = Object.values(networkInterfaces()).flat()
  const ip = addresses.find(item => item?.family === 'IPv4' && isLanIP(item.address))?.address
  if (!ip) { skip(); return }

  const keys = forge.pki.rsa.generateKeyPair(2048)
  const certificate = forge.pki.createCertificate()
  certificate.publicKey = keys.publicKey
  certificate.serialNumber = '01'
  certificate.validity.notBefore = new Date(Date.now() - 60000)
  certificate.validity.notAfter = new Date(Date.now() + 3600000)
  certificate.setSubject([{ name: 'commonName', value: 'LG webOS test television' }])
  certificate.setIssuer(certificate.subject.attributes)
  certificate.sign(keys.privateKey, forge.md.sha256.create())
  const server = createServer({ key: forge.pki.privateKeyToPem(keys.privateKey), cert: forge.pki.certificateToPem(certificate) })
  const sockets = new WebSocketServer({ server })
  const frames: string[] = []
  const registrations: { manifest: Record<string, unknown>; 'client-key'?: string; pairingType: string }[] = []
  const commands: string[] = []
  let allowed = false
  let wrongSocketAddress = false
  let port = 0
  sockets.on('connection', (socket, req) => {
    if (req.url === '/resources/test-pointer') {
      socket.on('message', message => frames.push(message.toString()))
      return
    }
    socket.on('message', raw => {
      const message = JSON.parse(raw.toString())
      const send = (type: string, payload?: object) => socket.send(JSON.stringify({ type, id: message.id, payload }))
      if (message.type === 'register') {
        registrations.push(message.payload)
        if (!allowed) { send('error'); return }
        if (!message.payload['client-key']) send('response', { pairingType: 'PROMPT', returnValue: true })
        send('registered', { 'client-key': 'tested-client-key' })
      } else if (message.uri === 'ssap://com.webos.service.networkinput/getPointerInputSocket') {
        send('response', { socketPath: 'wss://' + (wrongSocketAddress ? '127.0.0.1' : ip) + ':' + port + '/resources/test-pointer' })
      } else {
        commands.push(message.uri)
        send('response', { returnValue: true })
      }
    })
  })
  const directory = await mkdtemp(join(tmpdir(), 'uniremote-webos-'))
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, ip, resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Testing server did not bind.')
    port = address.port
    const adapter = createWebOsAdapter(ip, directory, port)
    try {
      await expect(adapter.connect()).rejects.toMatchObject({ code: 'auth' })
      await expect(adapter.sendKey('ok')).rejects.toMatchObject({ code: 'network' })
      allowed = true
      wrongSocketAddress = true
      await expect(adapter.connect()).rejects.toMatchObject({ code: 'unsupported' })
      wrongSocketAddress = false
      expect((await adapter.connect()).keys).toEqual(expect.arrayContaining(['ok', 'volumeUp', 'home', 'power']))
      expect(registrations[2]).toMatchObject({ pairingType: 'PROMPT', manifest: { permissions: expect.arrayContaining(['CONTROL_MOUSE_AND_KEYBOARD']) } })
      expect(registrations[2].manifest).not.toHaveProperty('signed')
      for (const key of ['up', 'down', 'left', 'right', 'ok', 'back', 'home', 'menu', 'mute', 'input', '0', '7'] as const) {
        await adapter.sendKey(key)
      }
      await adapter.sendKey('volumeUp')
      await adapter.sendKey('volumeDown')
      await adapter.sendKey('play')
      await adapter.sendKey('power')
      const names = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'ENTER', 'BACK', 'HOME', 'MENU', 'MUTE', 'INPUT_HUB', '0', '7']
      await vi.waitFor(() => expect(frames).toEqual(names.map(name => 'type:button\nname:' + name + '\n\n')))
      expect(commands).toEqual(['ssap://audio/volumeUp', 'ssap://audio/volumeDown', 'ssap://media.controls/play', 'ssap://system/turnOff'])
      adapter.disconnect()
      await adapter.connect()
      expect(registrations[3]['client-key']).toBe('tested-client-key')
    } finally { adapter.disconnect() }
  } finally {
    for (const client of sockets.clients) client.terminate()
    sockets.close()
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  }
}, 15000)
