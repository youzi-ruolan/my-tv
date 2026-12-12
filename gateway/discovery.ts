import { createSocket } from 'node:dgram'
import { Bonjour } from 'bonjour-service'
import { deviceId, isLanIP, protocols, type Device } from '../packages/protocol-core'
import { ssdpProtocol, ssdpQuery, ssdpQueries } from '../packages/protocol-core/ssdp'
import { isTclAdvertisement, tclDiscoveryPort, tclDiscoveryQuery } from '../packages/protocol-core/tcl'

export interface Discovery { stop: () => void; result: Promise<Device[]> }
export function startDiscovery(): Discovery {
  let stop = () => {}
  const result = new Promise<Device[]>(resolve => {
    const devices = new Map<string, Device>()
    let stopped = false
    const finish = () => {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      browser?.destroy()
      try { udp.close() } catch { /* Socket already closed. */ }
      try { tcl.close() } catch { /* Socket already closed. */ }
      resolve([...devices.values()])
    }
    stop = finish
    const add = (ip: string, protocol: Device['protocol'], name: string) => {
      if (stopped || !isLanIP(ip) || devices.size >= 48) return
      const id = deviceId(ip, protocol)
      devices.set(id, { id, ip, protocol, name: name.slice(0, 40) })
    }
    const udp = createSocket('udp4')
    udp.on('error', () => { try { udp.close() } catch { /* Socket already closed. */ } })
    udp.on('message', (data, peer) => {
      const protocol = ssdpProtocol(data.toString('utf8', 0, 4096))
      if (protocol) add(peer.address, protocol, protocols[protocol].label)
    })
    udp.bind(0, () => {
      if (stopped) return
      for (const target of ssdpQueries) udp.send(ssdpQuery(target), 1900, '239.255.255.250', () => {})
    })
    const tcl = createSocket({ type: 'udp4', reuseAddr: true })
    tcl.on('error', () => { try { tcl.close() } catch { /* Manual IP remains available. */ } })
    tcl.on('message', (data, peer) => {
      if (isTclAdvertisement(data.toString('utf8', 0, 320))) add(peer.address, 'tcl', protocols.tcl.label)
    })
    tcl.bind(tclDiscoveryPort, () => {
      if (stopped) return
      try {
        tcl.setBroadcast(true)
        tcl.send(tclDiscoveryQuery(), tclDiscoveryPort, '255.255.255.255', () => {})
      } catch { /* Some networks block broadcast. */ }
    })
    let browser: Bonjour | undefined
    try {
      browser = new Bonjour({}, () => {})
      browser.find({ type: 'androidtvremote2', protocol: 'tcp' }, service => {
        if (service.port !== 6466) return
        for (const address of service.addresses ?? []) add(address, 'android', service.name || 'Android TV')
      })
    } catch { /* SSDP remains available. */ }
    const timer = setTimeout(finish, 2500)
  })
  return { result, stop }
}
