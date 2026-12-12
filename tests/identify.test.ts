import { expect, it } from 'vitest'
import { deviceId, type Protocol } from '../packages/protocol-core'
import { nearbyRemotes, otherRemotes } from '../src/services/identify'
import { gatewayURL } from '../src/services/gateway'

const tv = (protocol: Protocol, ip = '192.168.1.19') =>
  ({ protocol, ip, id: deviceId(ip, protocol), name: '客厅电视' })

it('ranks direct remotes first, excludes saved entries and leaves raw discovery order intact', () => {
  const results = [tv('dlna'), tv('adb'), tv('android'), tv('tcl'), tv('mitv'), tv('tcl', '8.8.8.8')]
  expect(nearbyRemotes(results, [tv('mitv')])).toEqual([tv('tcl'), tv('android'), tv('adb'), tv('dlna')])
  expect(results[0].protocol).toBe('dlna')
})
it('recommends only other non-ADB controls at the same IP without duplicate saved entries', () => {
  const results = [tv('dlna'), tv('android'), tv('tcl'), tv('mitv', '192.168.1.190')]
  const saved = [tv('adb'), tv('android')]
  expect(otherRemotes(tv('dlna'), results, saved)).toEqual([tv('tcl'), tv('android')])
  expect(otherRemotes(tv('tcl'), results, saved)).toEqual([tv('android')])
})
it('uses the Windows portable gateway port by default and honors explicit ports', () => {
  expect(gatewayURL('192.168.1.2')).toBe('http://192.168.1.2:5383')
  expect(gatewayURL('192.168.1.2:5373')).toBe('http://192.168.1.2:5373')
})
