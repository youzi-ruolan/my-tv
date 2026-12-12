import { createHash, X509Certificate } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type TLSSocket, type Server } from 'node:tls'
import forge from 'node-forge'
import { expect, it } from 'vitest'
import { AndroidTV, FrameReader, pairingMessage, remoteMessage } from '../gateway/android'

it('reassembles varint frames across fragmentation and a coalesced read', () => {
  const frame = Buffer.from(remoteMessage.encodeDelimited(remoteMessage.create({ ping: { id: 42 } })).finish())
  const big = Buffer.from(remoteMessage.encodeDelimited(remoteMessage.create({ configure: { device: { model: 'x'.repeat(300) } } })).finish())
  const seen: Buffer[] = []
  const reader = new FrameReader()
  reader.push(big.subarray(0, 1), value => seen.push(value))
  reader.push(big.subarray(1, 30), value => seen.push(value))
  reader.push(Buffer.concat([big.subarray(30), frame]), value => seen.push(value))
  expect(seen).toHaveLength(2)
  expect(remoteMessage.toObject(remoteMessage.decode(seen[1]))).toEqual({ ping: { id: 42 } })
  expect(() => reader.push(Buffer.from([255, 255, 255, 255]), () => {})).toThrow('Invalid frame')
})

function credentials() {
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '02'
  cert.validity.notBefore = new Date(Date.now() - 60000)
  cert.validity.notAfter = new Date(Date.now() + 3600000)
  cert.setSubject([{ name: 'commonName', value: 'Mock TV' }])
  cert.setIssuer(cert.subject.attributes)
  cert.sign(keys.privateKey, forge.md.sha256.create())
  return { key: forge.pki.privateKeyToPem(keys.privateKey), cert: forge.pki.certificateToPem(cert), requestCert: true, rejectUnauthorized: false }
}
async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test port')
  return address.port
}
function parse(socket: TLSSocket, onFrame: (frame: Buffer) => void) {
  const reader = new FrameReader()
  socket.on('error', () => {})
  socket.on('data', chunk => reader.push(chunk, onFrame))
}
it('pairs by an independently derived TV code and reconnects using stored credentials', async () => {
  const certs = credentials()
  let code = ''
  let verified = false
  let keyReceived: (value: unknown) => void = () => {}
  const pairing = createServer(certs, socket => {
    const fields = (cert: X509Certificate) => {
      const { n, e } = cert.publicKey.export({ format: 'jwk' })
      return [Buffer.from(n!, 'base64url'), Buffer.from(e!, 'base64url')]
    }
    const nonce = Buffer.from('14e6', 'hex')
    const secret = createHash('sha256').update(Buffer.concat([
      ...fields(new X509Certificate(socket.getPeerCertificate().raw)), ...fields(new X509Certificate(certs.cert)), nonce,
    ])).digest()
    code = Buffer.concat([secret.subarray(0, 1), nonce]).toString('hex')
    parse(socket, frame => {
      const data = pairingMessage.toObject(pairingMessage.decode(frame))
      let response: object
      if (data.request) response = { requestAck: {} }
      else if (data.options) response = { options: {} }
      else if (data.configuration) response = { configurationAck: {} }
      else {
        verified = Buffer.from(data.secret.value).equals(secret)
        response = { secretAck: { value: secret } }
      }
      socket.write(pairingMessage.encodeDelimited(pairingMessage.create({ version: 2, status: verified || !data.secret ? 200 : 402, ...response })).finish())
    })
  })
  const control = createServer(certs, socket => {
    const send = (data: object) => socket.write(remoteMessage.encodeDelimited(remoteMessage.create(data)).finish())
    send({ configure: { features: 99, device: { model: 'Mock TV' } } })
    parse(socket, frame => {
      const data = remoteMessage.toObject(remoteMessage.decode(frame))
      if (data.configure) send({ active: { features: 99 } })
      else if (data.active) send({ start: { powered: true } })
      else if (data.input) keyReceived(data.input)
    })
  })
  const directory = await mkdtemp(join(tmpdir(), 'uniremote-test-'))
  const ports = { pairing: await listen(pairing), control: await listen(control) }
  const tv = new AndroidTV('127.0.0.1', 'mock', directory, ports)
  const restarted = new AndroidTV('127.0.0.1', 'mock', directory, ports)
  try {
    expect(await tv.start()).toEqual({ status: 'pairing' })
    const wrong = (code.startsWith('00') ? '01' : '00') + code.slice(2)
    await expect(tv.pair(wrong)).rejects.toThrow('验证码不匹配')
    expect(await tv.pair(code)).toMatchObject({ status: 'connected', model: 'Mock TV' })
    expect(verified).toBe(true)
    tv.close()
    expect(await restarted.start()).toMatchObject({ status: 'connected' })
    const expected = { up: 19, down: 20, left: 21, right: 22, ok: 23, back: 4, home: 3,
      volumeUp: 24, volumeDown: 25, mute: 164, playPause: 85 }
    for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
      const received = new Promise(resolve => { keyReceived = resolve })
      await restarted.sendKey(key)
      expect(await received).toEqual({ code: expected[key], direction: 3 })
    }
    restarted.close()
    await expect(restarted.sendKey('ok')).rejects.toMatchObject({ code: 'network' })
  } finally {
    tv.close()
    restarted.close()
    pairing.close()
    control.close()
    await rm(directory, { recursive: true, force: true })
  }
})
