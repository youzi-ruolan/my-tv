import { Socket } from 'node:net'
import { protocols } from '../packages/protocol-core'
import { createTclAdapter } from '../packages/protocol-core/tcl'

export function gatewayTcl(ip: string, port: number = protocols.tcl.port) {
  const socket = new Socket()
  return createTclAdapter({
    open(connected, receive, failed) {
      socket.on('error', () => failed())
      socket.once('close', () => failed())
      socket.on('data', receive)
      socket.setNoDelay()
      socket.connect(port, ip, connected)
    },
    write(packet) {
      return new Promise((resolve, reject) => {
        if (!socket.writable || socket.destroyed) { reject(); return }
        socket.write(new Uint8Array(packet), error => error ? reject(error) : resolve())
      })
    },
    close() { socket.destroy() },
  })
}
