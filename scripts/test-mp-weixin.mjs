// Execute the actual compiled Mini Program modules against local wx test doubles.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createDecipheriv } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { clearTimeout, setTimeout } from 'node:timers'
import { setImmediate } from 'node:timers/promises'
import { createContext, runInContext } from 'node:vm'
import process from 'node:process'

const root = resolve('dist/build/mp-weixin')
const ip = '192.168.1.20'
const requests = []
const urls = []
let tcp
let ssdp
let miFailure = ''
const miPackets = []
const relay = 'http://192.168.1.30:5383'
const relayCalls = []
const wx = {
  createUDPSocket() {
    return {
      onMessage(callback) { this.received = callback },
      bind() {}, close() {}, onError() {},
      send({ message }) { if (message.includes('MediaRenderer')) ssdp = this.received },
    }
  },
  getSystemInfoSync: () => ({ platform: 'ios', language: 'zh_CN' }),
  getDeviceInfo: () => ({ platform: 'ios' }),
  getStorageSync() {}, setStorageSync() {},
  createTCPSocket() {
    tcp = {
      onConnect(callback) { this.connected = callback },
      onMessage(callback) { this.received = callback },
      onClose(callback) { this.closed = callback },
      onError(callback) { this.error = callback },
      connect({ address, port }) {
        assert.equal(address, ip)
        this.mi = port === 6095
        if (!this.mi) assert.equal(port, 6553)
        this.connected()
      },
      write(packet) {
        if (this.mi) {
          miPackets.push(packet.split('\r\n')[0])
          const body = packet.includes('getVolum') ? '{"status":0,"data":{"volum":19}}' : '{"status":0}'
          for (const part of ['HTTP/1.0 200 OK\r\nContent-Length: ' + body.length + '\r\n\r\n', body]) {
            this.received({ message: Uint8Array.from(Buffer.from(part)).buffer })
          }
          return
        }
        const bytes = Buffer.from(packet)
        assert.equal(bytes.readUInt32BE(), bytes.length - 4)
        if (!this.ready) {
          assert.match(bytes.subarray(4).toString(), /^159>>UniRemote>>1>>[0-9a-f]{16}>>1$/)
          const data = Buffer.from('159>>test>>14>>a>>b>>c>>1')
          const reply = Buffer.alloc(data.length + 4)
          reply.writeUInt32BE(data.length)
          data.copy(reply, 4)
          this.ready = true
          this.received({ message: reply.buffer })
        } else {
          const decipher = createDecipheriv('aes-128-cbc', 'tnscreentnscreen', Buffer.from('1234567890abcdef'.repeat(2), 'hex'))
          requests.push(Buffer.concat([decipher.update(bytes.subarray(4)), decipher.final()]).toString())
        }
      },
      close() { this.closed() },
    }
    return tcp
  },
  request({ url, data, method, header, success, fail }) {
    urls.push(url)
    if (miFailure && url.includes(':6095')) return fail({ errMsg: miFailure })
    if (url.startsWith(relay + '/api/devices/')) {
      assert.equal(header.Authorization, 'Bearer ' + 'c'.repeat(64))
      relayCalls.push([url.slice(relay.length), data])
      const result = url.endsWith('/probe') ? { status: 'connected', capabilities: { keys: ['ok'] } } : { status: 'sent' }
      return success({ statusCode: 200, data: result, errMsg: 'request:ok' })
    }
    assert.ok(url.startsWith('http://' + ip), 'Unexpected gateway or external request')
    let body = ''
    if (url.endsWith('/tv.xml')) {
      body = '<device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><service>' +
        '<serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/ctl</controlURL>' +
        '<SCPDURL>/spec.xml</SCPDURL></service></device>'
    } else if (url.endsWith('/spec.xml')) {
      body = ['GetVolume', 'SetVolume', 'GetMute', 'SetMute'].map(name => '<action><name>' + name + '</name></action>').join('')
    } else if (url.endsWith('/ctl')) {
      const action = header.SOAPACTION.split('#')[1].replace('"', '')
      if (action === 'GetVolume') body = '<u:GetVolumeResponse><CurrentVolume>19</CurrentVolume></u:GetVolumeResponse>'
      else if (action === 'GetMute') body = '<u:GetMuteResponse><CurrentMute>0</CurrentMute></u:GetMuteResponse>'
      else {
        requests.push(data.match(/<Desired\w+>\d+/)[0])
        body = '<u:' + action + 'Response/>'
      }
    } else if (url.endsWith('/general?action=getVolum')) body = '{"status":0,"data":{"volume":22}}'
    else if (url.endsWith('/query/device-info')) body = '<device-info><is-tv>true</is-tv></device-info>'
    else if (url.endsWith('/sony/system')) {
      assert.equal(header['X-Auth-PSK'], 'sample')
      body = JSON.stringify({ result: [{}, [{ name: 'Confirm', value: 'AQIDBA==' }]] })
    } else if (url.endsWith('/sony/ircc')) {
      assert.equal(header['X-Auth-PSK'], 'sample')
      assert.match(data, /<IRCCCode>AQIDBA==<\/IRCCCode>/)
      requests.push(method + ' /sony/ircc')
    } else {
      requests.push(method + ' ' + url.slice(('http://' + ip).length))
      if (url.includes(':6095')) body = '{"status":0}'
    }
    success({ statusCode: 200, data: body, errMsg: 'request:ok' })
  },
}
const noop = () => {}
let nativePage
const context = createContext({ wx, console: globalThis.console, setTimeout, clearTimeout,
  App: noop, Page: noop, Component: options => { nativePage = options }, getApp: noop, getCurrentPages: () => [] })
context.global = context
const modules = new Map()
function load(path) {
  if (!modules.has(path)) {
    const exports = {}
    modules.set(path, exports)
    const source = readFileSync(path, 'utf8')
    runInContext('(function(exports, require){' + source + '\n})', context, { filename: path })(
      exports, file => load(resolve(dirname(path), file)))
  }
  return modules.get(path)
}
const vendor = load(resolve(root, 'common/vendor.js'))
vendor.createSSRApp({}).use(vendor.createPinia())
const remote = load(resolve(root, 'composables/remote.js')).useRemote()
async function check(protocol, expected) {
  requests.length = 0
  await remote.connect({ protocol, ip, name: 'Test', id: vendor.deviceId(ip, protocol) }, { secret: 'sample' })
  assert.equal(remote.state.value, 'connected', remote.message.value)
  for (const key of Object.keys(expected)) {
    remote.tap(key)
    await setImmediate()
    assert.equal(remote.state.value, 'connected', remote.message.value)
  }
  assert.deepEqual(requests, Object.values(expected))
  process.stdout.write(protocol + ': ' + requests.length + ' compiled Mini Program key requests OK (simulated wx)\n')
}
await check('tcl', {
  up: '149>>11', down: '149>>12', left: '149>>13', right: '149>>14', ok: '149>>15', back: '149>>16',
  menu: '149>>18', home: '149>>19', power: '149>>20', volumeUp: '149>>21', volumeDown: '149>>22',
  mute: '149>>23', channelUp: '149>>27', channelDown: '149>>28',
})
tcp.error({ errMsg: 'permission denied' })
assert.equal(remote.state.value, 'disconnected')
assert.match(remote.message.value, /本地网络/)
const mi = 'GET :6095/controller?action=keyevent&keycode='
await check('mitv', { up: mi + 'up', down: mi + 'down', left: mi + 'left', right: mi + 'right',
  ok: mi + 'enter', back: mi + 'back', home: mi + 'home', menu: mi + 'menu',
  volumeUp: mi + 'volumeup', volumeDown: mi + 'volumedown', power: mi + 'power' })
assert.equal(vendor.ssdpQueries.includes('roku:ecp'), false)
assert.equal(vendor.ssdpProtocol('HTTP/1.1 200 OK\r\nST: roku:ecp\r\n'), undefined)
const before = requests.length
await remote.connect({ protocol: 'roku', ip, name: 'Disabled', id: vendor.deviceId(ip, 'roku') })
assert.equal(remote.canSend.value, false)
remote.tap('ok')
assert.equal(requests.length, before)
assert.equal(urls.some(url => url.includes(':8060/')), false)
assert.doesNotMatch(readFileSync(resolve(root, 'common/vendor.js'), 'utf8'), /\/keypress\//)
process.stdout.write('WeChat build: Roku ECP unavailable and no keypress endpoint in the bundle\n')
await check('sony', { ok: 'POST /sony/ircc' })
requests.length = 0
const platform = load(resolve(root, 'services/platform.js'))
let renderer
const stop = platform.discover(device => { renderer = device }, noop, noop)
ssdp({ remoteInfo: { address: ip }, message: 'HTTP/1.1 200 OK\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\nLOCATION: http://' + ip + ':1400/tv.xml\r\n' })
stop()
assert.equal(renderer.protocol, 'dlna')
await remote.connect(renderer)
assert.equal(remote.state.value, 'connected', remote.message.value)
for (const key of ['home', 'volumeUp', 'volumeDown', 'mute']) {
  remote.tap(key)
  await setImmediate()
}
assert.deepEqual(requests, ['<DesiredVolume>20', '<DesiredVolume>18', '<DesiredMute>1'])
process.stdout.write('DLNA: simulated wx discovery, 3 media keys OK, Home blocked\n')
remote.disconnect()
const xiaomi = { protocol: 'mitv', ip: renderer.ip, name: '小米', id: vendor.deviceId(renderer.ip, 'mitv') }
miFailure = 'request:fail url not in domain list'
await remote.connect(xiaomi)
assert.equal(remote.canSend.value, false)
assert.equal(miPackets.length, 0)
miFailure = 'request:fail Error Domain=NSURLErrorDomain Code=-1001'
await remote.connect(xiaomi)
assert.equal(remote.canSend.value, true, remote.message.value)
for (const key of ['up', 'ok', 'back', 'home']) {
  remote.tap(key)
  await setImmediate()
}
assert.deepEqual(miPackets, ['GET /general?action=getVolum HTTP/1.0',
  ...['up', 'enter', 'back', 'home'].map(key => 'GET /controller?action=keyevent&keycode=' + key + ' HTTP/1.0')])
assert.match(readFileSync(resolve(root, 'pages/index/index.wxml'), 'utf8'), /试连小米 \/ Redmi 遥控/)
process.stdout.write('Xiaomi: blocked address stops; simulated iOS timeout, same-IP TCP recovery and four keys OK\n')
remote.disconnect()
miFailure = ''
const { gatewayAccess } = load(resolve(root, 'services/gateway.js'))
gatewayAccess.address = relay
gatewayAccess.token = 'c'.repeat(64)
await remote.connect(xiaomi, { viaGateway: true })
assert.equal(remote.canSend.value, true, remote.message.value)
remote.tap('ok')
await setImmediate()
assert.equal(relayCalls.length, 2)
assert.equal(relayCalls[0][1].ip, ip)
assert.equal(relayCalls[0][1].protocol, 'mitv')
assert.equal(relayCalls[1][0], '/api/devices/' + encodeURIComponent(xiaomi.id) + '/keys')
assert.equal(relayCalls[1][1].key, 'ok')
remote.disconnect()
await setImmediate()
gatewayAccess.token = gatewayAccess.address = ''
process.stdout.write('Xiaomi: explicit authorized gateway connection and OK key confirmed\n')

// Verify uni-app actually registered both callbacks on the native page, not only in Vue.
let vuePage
const defineComponent = vendor.defineComponent
vendor.defineComponent = options => {
  vuePage = options
  return defineComponent(options)
}
load(resolve(root, 'pages/index/index.js'))
const hooks = {}
for (const name of ['onShareAppMessage', 'onShareTimeline']) {
  assert.equal(typeof nativePage.methods[name], 'function', name + ' missing from native page')
  vendor[name] = hook => { hooks[name] = hook }
}
vendor.onHide = vendor.onMounted = vendor.onUnmounted = noop
vuePage.setup({})
const card = { title: '极简遥控 · 用手机遥控同一 Wi-Fi 下的电视', imageUrl: '/static/share-card.png' }
for (const from of ['button', 'menu']) {
  assert.deepEqual({ ...hooks.onShareAppMessage({ from, target: { dataset: { ip } } }) },
    { ...card, path: '/pages/index/index' })
}
assert.deepEqual({ ...hooks.onShareTimeline() }, { ...card, query: '' })
assert.equal(readFileSync(resolve(root, card.imageUrl.slice(1))).toString('hex', 0, 8), '89504e470d0a1a0a')
assert.match(readFileSync(resolve(root, 'pages/index/index.wxml'), 'utf8'), /open-type="share"/)
process.stdout.write('WeChat share: native chat, button and timeline hooks use a fixed cover without device data\n')
