export const ssdpTargets = {
  roku: 'roku:ecp',
  webos: 'urn:lge-com:service:webos-second-screen:1',
} as const

type SsdpProtocol = keyof typeof ssdpTargets

export function ssdpQuery(target: string) {
  return 'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ' + target + '\r\n\r\n'
}

export function ssdpProtocol(message: string): SsdpProtocol | undefined {
  if (!/^HTTP\/1\.[01] 200(?:\s|$)/.test(message)) return
  const target = /(?:^|\r?\n)st:[ \t]*([^\r\n]+)/i.exec(message)?.[1].trim().toLowerCase()
  if (target === ssdpTargets.roku) return 'roku'
  if (target === ssdpTargets.webos) return 'webos'
}
