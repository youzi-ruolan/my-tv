import type { Device } from '../../packages/protocol-core'
import { identifyDirectProtocol, TvError } from '../../packages/protocol-core/http'
import { gatewayAccess, gatewayDiscover, identifyThroughGateway, shouldUseGateway } from './gateway'
import { http } from './platform'

export async function identifyManualTV(
  ip: string, knownDevices: Device[], brand?: 'tcl' | 'hisense', unknownHint?: string,
) {
  const rokuOnly = brand !== undefined
  const match = (devices: Device[]) => {
    const atIP = (protocol: Device['protocol']) => devices.some(device => device.ip === ip && device.protocol === protocol)
    if (brand !== 'hisense' && atIP('tcl')) return 'tcl'
    if (atIP('android')) return 'android'
    if (!brand && atIP('webos')) return 'webos'
    if (!brand && atIP('samsung')) return 'samsung'
    if (!brand && atIP('sony')) return 'sony'
  }
  const known = match(knownDevices)
  if (known) return known

  const viaGateway = shouldUseGateway({ ip, protocol: 'roku', id: '', name: '' })
  try {
    return viaGateway ? await identifyThroughGateway(ip, rokuOnly)
      : await identifyDirectProtocol(ip, http, rokuOnly)
  } catch (cause) {
    if (!(cause instanceof TvError) || cause.code !== 'unsupported') throw cause
    if (gatewayAccess.token) {
      const detected = match((await gatewayDiscover()).devices)
      if (detected) return detected
    }
    if (!unknownHint) throw cause
    throw new TvError(cause.message + ' ' + unknownHint, 'unsupported')
  }
}
