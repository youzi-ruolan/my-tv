import { rokuEnabled } from './index'

export const ssdpTargets = {
  roku: 'roku:ecp',
  webos: 'urn:lge-com:service:webos-second-screen:1',
  sony: 'urn:schemas-sony-com:service:ScalarWebAPI:1',
  samsung: 'urn:samsung.com:device:RemoteControlReceiver:1',
} as const
const samsungAgent = 'urn:samsung.com:service:MainTVAgent2:1'
export const ssdpQueries = [...Object.values(ssdpTargets), samsungAgent].filter(target => rokuEnabled || target !== ssdpTargets.roku)

type SsdpProtocol = keyof typeof ssdpTargets

export function ssdpQuery(target: string) {
  return 'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ' + target + '\r\n\r\n'
}

export function ssdpProtocol(message: string): SsdpProtocol | undefined {
  if (!/^HTTP\/1\.[01] 200(?:\s|$)/.test(message)) return
  const target = /(?:^|\r?\n)st:[ \t]*([^\r\n]+)/i.exec(message)?.[1].trim().toLowerCase()
  if (target === samsungAgent.toLowerCase()) return 'samsung'
  if (!rokuEnabled && target === ssdpTargets.roku) return
  return (Object.keys(ssdpTargets) as SsdpProtocol[]).find(protocol => target === ssdpTargets[protocol].toLowerCase())
}
