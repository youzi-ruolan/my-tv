import type { Device } from '../../packages/protocol-core'
import { identifyDirectProtocol, TvError } from '../../packages/protocol-core/http'
import { gatewayAccess, gatewayDiscover, identifyThroughGateway, shouldUseGateway } from './gateway'
import { http } from './platform'

export async function identifyManualTV(
  ip: string, knownDevices: Device[], mode?: 'roku' | 'roku-and-android', unknownHint?: string,
) {
  const rokuOnly = mode !== undefined
  const matchesAndroid = (device: Device) => device.ip === ip && device.protocol === 'android'
  if (rokuOnly && knownDevices.some(matchesAndroid)) return 'android'

  const viaGateway = shouldUseGateway({ ip, protocol: 'roku', id: '', name: '' })
  try {
    return viaGateway ? await identifyThroughGateway(ip, rokuOnly)
      : await identifyDirectProtocol(ip, http, rokuOnly)
  } catch (cause) {
    if (!(cause instanceof TvError) || cause.code !== 'unsupported') throw cause
    if (mode === 'roku-and-android' && gatewayAccess.token) {
      const { devices } = await gatewayDiscover()
      if (devices.some(matchesAndroid)) return 'android'
    }
    if (!unknownHint) throw cause
    throw new TvError(cause.message + ' ' + unknownHint, 'unsupported')
  }
}
