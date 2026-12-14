import { expect, it, vi } from 'vitest'
import { createRenderer, rendererReply } from '../packages/protocol-core/dlna'
import { TvError, type Http } from '../packages/protocol-core/http'
import { migrate } from '../src/stores/preferences'

const ip = '192.168.1.15'
const origin = 'http://' + ip + ':1400'
const reply = (url: string) => rendererReply(ip, 'HTTP/1.1 200 OK\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\nLOCATION: ' + url + '\r\n')
const tv = reply(origin + '/xml/tv.xml')!
function description(path = '/control') {
  return '<device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><serviceList><service>' +
    '<serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>' + path +
    '</controlURL><SCPDURL>spec.xml</SCPDURL></service></serviceList></device>'
}
const spec = ['SetVolume', 'GetVolume', 'SetMute', 'GetMute'].map(name => '<action><name>' + name + '</name></action>').join('') +
  '<stateVariable><name>Volume</name><minimum>0</minimum><maximum>50</maximum><step>2</step></stateVariable>'
const ok = (text: string) => ({ status: 200, text })
const current = (n: string) => ok('<u:GetVolumeResponse><CurrentVolume>' + n + '</CurrentVolume></u:GetVolumeResponse>')

it('recovers a transient read but never duplicates a DLNA volume write', async () => {
  const timeout = new TvError('timeout', 'network')
  const request = vi.fn<Http>().mockResolvedValueOnce(ok(description())).mockResolvedValueOnce(ok(spec))
    .mockResolvedValueOnce(current('18')).mockRejectedValueOnce(timeout).mockResolvedValueOnce(current('20'))
    .mockRejectedValueOnce(timeout)
  const adapter = createRenderer(tv, request)
  await adapter.connect()
  await expect(adapter.sendKey('volumeUp')).rejects.toBe(timeout)
  expect(request.mock.calls[5][1]?.body).toContain('<DesiredVolume>22</DesiredVolume>')
  expect(request).toHaveBeenCalledTimes(6)
})

it('only accepts renderer locations at the sender IP and restores valid records', async () => {
  expect(tv.protocol).toBe('dlna')
  expect(migrate({ devices: [tv] }).devices[0].descriptionUrl).toBe(tv.descriptionUrl)
  for (const url of ['http://192.168.1.16/tv.xml', 'http://8.8.8.8/tv.xml', origin + '/../x', origin + '//outside.test/tv']) {
    expect(reply(url)).toBeUndefined()
    expect(migrate({ devices: [{ ...tv, descriptionUrl: url }] }).devices).toHaveLength(0)
    const request = vi.fn<Http>().mockResolvedValue(ok(description(url)))
    await expect(createRenderer(tv, request).connect()).rejects.toMatchObject({ code: 'unsupported' })
    expect(request).toHaveBeenCalledTimes(1)
  }
})

it('uses current media volume, honors the step and never offers navigation', async () => {
  const request = vi.fn<Http>().mockResolvedValueOnce(ok(description())).mockResolvedValueOnce(ok(spec))
    .mockResolvedValueOnce(current('18')).mockResolvedValueOnce(current('22'))
    .mockResolvedValueOnce(ok('<u:SetVolumeResponse/>')).mockResolvedValueOnce(current('50'))
    .mockResolvedValueOnce(ok('<u:GetMuteResponse><CurrentMute>1</CurrentMute></u:GetMuteResponse>'))
    .mockResolvedValueOnce(ok('<u:SetMuteResponse/>'))
  const adapter = createRenderer(tv, request)
  expect(await adapter.connect()).toEqual({ keys: ['volumeUp', 'volumeDown', 'mute'], volume: 18 })
  expect(request.mock.calls[1][0]).toBe(origin + '/xml/spec.xml')
  await expect(adapter.sendKey('home')).rejects.toMatchObject({ code: 'unsupported' })
  await adapter.sendKey('volumeUp')
  expect(request.mock.calls[4][1]?.body).toContain('<DesiredVolume>24</DesiredVolume>')
  await expect(adapter.sendKey('volumeUp')).rejects.toThrow('边界')
  await adapter.sendKey('mute')
  expect(request.mock.calls[7][1]?.body).toContain('<DesiredMute>0</DesiredMute>')
  adapter.disconnect()
  await expect(adapter.sendKey('volumeDown')).rejects.toThrow()
  expect(request).toHaveBeenCalledTimes(8)
})

it('refuses incomplete capabilities, faults and invalid volume readings', async () => {
  for (const response of [current('NaN'), current(''), current('51'), ok('<s:Fault/>')]) {
    const request = vi.fn<Http>().mockResolvedValueOnce(ok(description())).mockResolvedValueOnce(ok(spec))
      .mockResolvedValueOnce(response)
    await expect(createRenderer(tv, request).connect()).rejects.toMatchObject({ code: 'unsupported' })
  }
  const readOnly = vi.fn<Http>().mockResolvedValueOnce(ok(description())).mockResolvedValueOnce(ok('<scpd/>'))
  await expect(createRenderer(tv, readOnly).connect()).rejects.toMatchObject({ code: 'unsupported' })
})
