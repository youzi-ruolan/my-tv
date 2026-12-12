import { describe, expect, it, vi } from 'vitest'
import { deviceId, isKey, isLanIP } from '../packages/protocol-core'
import { createHttpAdapter, identifyDirectProtocol, type Http } from '../packages/protocol-core/http'
import { migrate } from '../src/stores/preferences'

const ip = '192.168.1.20'
function device(protocol: 'mitv' | 'roku' | 'sony') {
  return { id: deviceId(ip, protocol), name: '电视', ip, protocol }
}
describe('Protocol adapters', () => {
  it('falls back to Roku identification using only read operations', async () => {
    const request = vi.fn<Http>()
      .mockResolvedValueOnce({ status: 404, text: '' })
      .mockResolvedValueOnce({ status: 200, text: '<device-info><is-tv>true</is-tv></device-info>' })
    expect(await identifyDirectProtocol(ip, request)).toBe('roku')
    expect(request.mock.calls).toEqual([
      ['http://' + ip + ':6095/general?action=getVolum'],
      ['http://' + ip + ':8060/query/device-info'],
    ])
  })
  it('does not identify ordinary HTTP pages as TVs', async () => {
    const request = vi.fn<Http>().mockResolvedValue({ status: 200, text: '<html>router</html>' })
    await expect(identifyDirectProtocol(ip, request)).rejects.toMatchObject({ code: 'unsupported' })
    await expect(identifyDirectProtocol('8.8.8.8', request)).rejects.toThrow('局域网')
    expect(request).toHaveBeenCalledTimes(2)
  })
  it('checks only Roku device info for brand-specific Roku identification', async () => {
    const request = vi.fn<Http>().mockResolvedValue({ status: 200, text: '<device-info><is-tv>true</is-tv></device-info>' })
    await expect(identifyDirectProtocol(ip, request, true)).resolves.toBe('roku')
    expect(request.mock.calls).toEqual([['http://' + ip + ':8060/query/device-info']])
  })
  it('validates private IPv4 and only accepts supported key names', () => {
    for (const address of ['192.168.1.3', '10.22.0.9', '172.31.0.9']) expect(isLanIP(address)).toBe(true)
    for (const address of ['127.0.0.1', '172.32.0.1', '192.168.1.255', '192.168.001.8', '8.8.8.8', '192.168.1.2/a', '192.168.1.256']) {
      expect(isLanIP(address)).toBe(false)
    }
    expect(isKey('volumeUp')).toBe(true)
    expect(isKey('constructor')).toBe(false)
  })
  it('migrates existing settings and deduplicates validated devices', () => {
    const tv = device('mitv')
    expect(migrate({ devices: [tv, { ...tv, id: 'stale' }, { ...tv, ip: '8.8.8.8' }], theme: 'dark' }))
      .toMatchObject({ version: 1, devices: [tv], theme: 'dark', autoConnect: false })
  })
  it('connects to a MiTV volume endpoint then sends mapped key only', async () => {
    const request = vi.fn<Http>()
      .mockResolvedValueOnce({ status: 200, text: '{"status":0,"data":"{\\"volume\\":31}"}' })
      .mockResolvedValueOnce({ status: 200, text: '{"status":0}' })
    const adapter = createHttpAdapter(device('mitv'), request)
    await expect(adapter.connect()).resolves.toMatchObject({ volume: 31, keys: expect.arrayContaining(['ok']) })
    await adapter.sendKey('ok')
    expect(request).toHaveBeenLastCalledWith('http://' + ip + ':6095/controller?action=keyevent&keycode=enter')
    await expect(adapter.sendKey('mute')).rejects.toThrow('未提供')
    expect(request).toHaveBeenCalledTimes(2)
  })
  it('rejects a non-device HTTP response', async () => {
    const adapter = createHttpAdapter(device('mitv'), async () => ({ status: 200, text: '{"app":"router"}' }))
    await expect(adapter.connect()).rejects.toThrow('未识别')
  })
  it('rejects MiTV error statuses even when the HTTP status is 200 and a volume is present', async () => {
    const request = vi.fn<Http>()
      .mockResolvedValueOnce({ status: 200, text: '{"status":"403","volume":12}' })
      .mockResolvedValueOnce({ status: 200, text: '{"status":"0","volume":12}' })
      .mockResolvedValueOnce({ status: 200, text: '{"status":"500"}' })
      .mockResolvedValueOnce({ status: 200, text: '<html>login</html>' })
    const adapter = createHttpAdapter(device('mitv'), request)
    await expect(adapter.connect()).rejects.toMatchObject({ code: 'auth' })
    await adapter.connect()
    await expect(adapter.sendKey('up')).rejects.toMatchObject({ code: 'response' })
    await expect(adapter.sendKey('ok')).rejects.toMatchObject({ code: 'network' })
  })
  it('checks Roku capability and posts ECP keypresses', async () => {
    const request = vi.fn<Http>().mockResolvedValueOnce({ status: 200, text: '<device-info><is-tv>true</is-tv></device-info>' })
      .mockResolvedValue({ status: 200, text: '' })
    const adapter = createHttpAdapter(device('roku'), request)
    await expect(adapter.connect()).resolves.toMatchObject({ keys: expect.arrayContaining(['power', 'volumeUp']) })
    await adapter.sendKey('volumeUp')
    expect(request).toHaveBeenLastCalledWith('http://' + ip + ':8060/keypress/VolumeUp', { method: 'POST' })
  })
  it('guides users to enable Roku mobile control when keypresses are denied', async () => {
    const request = vi.fn<Http>().mockResolvedValueOnce({ status: 200, text: '<device-info><is-tv>true</is-tv></device-info>' })
      .mockResolvedValue({ status: 403, text: '' })
    const adapter = createHttpAdapter(device('roku'), request)
    await adapter.connect()
    await expect(adapter.sendKey('ok')).rejects.toMatchObject({
      code: 'auth', message: expect.stringContaining('由移动应用控制'),
    })
  })
  it('uses BRAVIA PSK and the device-specific IRCC key', async () => {
    const request = vi.fn<Http>().mockResolvedValueOnce({ status: 200, text: '{"result":[{},[{"name":"Confirm","value":"AQIDBA=="}]]}' })
      .mockResolvedValueOnce({ status: 200, text: '<ok/>' })
    const adapter = createHttpAdapter(device('sony'), request, 'abc123')
    await expect(adapter.connect()).resolves.toEqual({ keys: ['ok'] })
    await adapter.sendKey('ok')
    expect(request).toHaveBeenLastCalledWith('http://' + ip + '/sony/ircc', expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ 'X-Auth-PSK': 'abc123' }), body: expect.stringContaining('AQIDBA=='),
    }))
  })
  it('distinguishes a failed authentication', async () => {
    const adapter = createHttpAdapter(device('sony'), async () => ({ status: 403, text: '' }), 'wrong')
    await expect(adapter.connect()).rejects.toMatchObject({ code: 'auth' })
  })
})
