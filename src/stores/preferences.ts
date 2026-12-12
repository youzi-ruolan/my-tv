import { defineStore } from 'pinia'
import { descriptionOrigin } from '../../packages/protocol-core/dlna'
import { deviceId, isLanIP, isProtocol, type Device } from '../../packages/protocol-core'

export type Theme = 'system' | 'light' | 'dark'
type Preferences = {
  version: 1
  devices: Device[]
  lastId: string
  defaultId: string
  theme: Theme
  autoConnect: boolean
  gateway: string
}
const storageKey = 'uniremote.preferences'
const defaults = (): Preferences => ({
  version: 1, devices: [], lastId: '', defaultId: '', theme: 'system', autoConnect: false, gateway: '',
})

export function migrate(raw: unknown): Preferences {
  const data = defaults()
  if (!raw || typeof raw !== 'object') return data
  const old = raw as Partial<Preferences>
  if (old.version && old.version !== 1) return data
  if (Array.isArray(old.devices)) {
    const seen = new Set<string>()
    for (const record of old.devices) {
      if (!record || typeof record.ip !== 'string' || typeof record.name !== 'string' ||
          !isLanIP(record.ip) || !isProtocol(record.protocol)) continue
      const port = record.protocol === 'adb' && Number.isInteger(record.port) && record.port! > 0 && record.port! <= 65535 ? record.port : undefined
      const id = deviceId(record.ip, record.protocol, port)
      if (record.protocol === 'dlna' && (typeof record.descriptionUrl !== 'string' ||
        !descriptionOrigin(record.ip, record.descriptionUrl))) continue
      if (seen.has(id)) continue
      seen.add(id)
      data.devices.push({ ip: record.ip, protocol: record.protocol, name: record.name.slice(0, 40), id, port,
        ...(record.protocol === 'dlna' ? { descriptionUrl: record.descriptionUrl } : {}),
        model: typeof record.model === 'string' ? record.model.slice(0, 80) : undefined })
    }
  }
  if (data.devices.some(device => device.id === old.lastId)) data.lastId = old.lastId!
  if (data.devices.some(device => device.id === old.defaultId)) data.defaultId = old.defaultId!
  if (old.theme === 'dark' || old.theme === 'light') data.theme = old.theme
  if (typeof old.autoConnect === 'boolean') data.autoConnect = old.autoConnect
  if (typeof old.gateway === 'string') data.gateway = old.gateway
  return data
}

export const usePreferences = defineStore('preferences', {
  state: () => {
    try { return migrate(uni.getStorageSync(storageKey)) } catch { return defaults() }
  },
  actions: {
    persist() {
      uni.setStorageSync(storageKey, this.$state)
    },
    save(device: Device, oldId?: string) {
      this.devices = [device, ...this.devices.filter(saved => saved.id !== device.id && saved.id !== oldId)]
      if (oldId && this.defaultId === oldId) this.defaultId = device.id
      if (oldId && this.lastId === oldId) this.lastId = device.id
      this.persist()
    },
    remove(id: string) {
      this.devices = this.devices.filter(device => device.id !== id)
      if (this.lastId === id) this.lastId = ''
      if (this.defaultId === id) this.defaultId = ''
      this.persist()
    },
  },
})
