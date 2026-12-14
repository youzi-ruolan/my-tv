import { isLanIP, isProtocol, rokuEnabled, usesGateway, type Device } from '../../packages/protocol-core'
import { identifyDirectProtocol, TvError } from '../../packages/protocol-core/http'
import { gatewayAccess, gatewayDiscover, identifyThroughGateway, shouldUseGateway } from './gateway'
import { http } from './platform'
import { miTransport } from './mitv'

// Prefer remote control over media-only entries without sending any extra packets.
function priority(device: Device) {
  if (device.protocol === 'dlna') return 3
  if (device.protocol === 'adb') return 2
  return usesGateway(device.protocol) ? 1 : 0
}
export function nearbyRemotes(results: Device[], saved: Device[]) {
  return results.filter(device => isProtocol(device.protocol) && isLanIP(device.ip)
    && (rokuEnabled || device.protocol !== 'roku') && !saved.some(item => item.id === device.id))
    .sort((a, b) => priority(a) - priority(b))
}

export function otherRemotes(device: Device, results: Device[], saved: Device[]) {
  const candidates = [...saved, ...nearbyRemotes(results, saved)]
  return candidates.filter(item => item.ip === device.ip && item.protocol !== device.protocol
    && item.protocol !== 'adb' && item.protocol !== 'dlna' && (rokuEnabled || item.protocol !== 'roku'))
    .sort((a, b) => priority(a) - priority(b))
}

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
  if (!rokuEnabled && !brand) return identifyDirectProtocol(ip, miTransport(ip, () => true))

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
