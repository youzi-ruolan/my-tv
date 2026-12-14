import { computed, ref } from 'vue'
import { allKeys, keyLabels, type Capabilities, type Device, type Key } from '../../packages/protocol-core'
import { createHttpAdapter, TvError } from '../../packages/protocol-core/http'
import { authorizeGateway, gatewayConnect, gatewayDisconnect, gatewayKey, gatewayPair, shouldUseGateway } from '../services/gateway'
import { http } from '../services/platform'
import { miTransport } from '../services/mitv'
import { wechatTcl } from '../services/tcl'
import { createRenderer } from '../../packages/protocol-core/dlna'
import { usePreferences } from '../stores/preferences'

type State = 'idle' | 'connecting' | 'pairing' | 'connected' | 'reconnecting' | 'disconnected' | 'unsupported' | 'error'
export interface ConnectOptions {
  viaGateway?: boolean
  secret?: string
  reconnect?: boolean
  replaceId?: string
}

export function useRemote() {
  const preferences = usePreferences()
  const state = ref<State>('idle')
  const current = ref<Device>()
  const pendingReplacement = ref<string>()
  const demo = ref(false)
  const viaGateway = ref(false)
  const capabilities = ref<Capabilities>({ keys: [] })
  const message = ref('')
  const duration = ref<number>()
  const demoVolume = ref(28)
  const demoMuted = ref(false)
  const demoPower = ref(true)
  const canSend = computed(() => state.value === 'connected')
  let generation = 0
  let active: { send: (key: Key) => Promise<void>; close: () => void } | undefined
  let repeat: ReturnType<typeof setTimeout> | undefined
  let busy = false
  const waiting: { key: Key; expires: number }[] = []
  let gatewayIdle = Promise.resolve()
  function sequenceGateway<T>(operation: () => Promise<T>): Promise<T> {
    const result = gatewayIdle.then(operation)
    gatewayIdle = result.then(() => {}, () => {})
    return result
  }
  let holdGeneration = 0
  let suppressedTap: { key: Key; until: number } | undefined

  function clearHold() {
    clearTimeout(repeat)
    holdGeneration++
    if (suppressedTap) suppressedTap.until = Date.now() + 450
  }
  function cancelInput() {
    clearHold()
    waiting.length = 0
    suppressedTap = undefined
  }
  function disconnect() {
    cancelInput()
    generation++
    busy = false
    active?.close()
    active = undefined
    current.value = undefined
    pendingReplacement.value = undefined
    demo.value = false
    viaGateway.value = false
    state.value = 'disconnected'
    capabilities.value = { keys: [] }
    message.value = ''
  }
  function lostConnection(reason: string) {
    const device = current.value
    const wasGateway = viaGateway.value
    const replacement = pendingReplacement.value
    disconnect()
    current.value = device
    viaGateway.value = wasGateway
    pendingReplacement.value = replacement
    message.value = reason
  }
  function connected(device: Device, result: Capabilities, model?: string) {
    state.value = 'connected'
    capabilities.value = result
    current.value = { ...device, model: model || device.model }
    preferences.lastId = device.id
    preferences.save(current.value, pendingReplacement.value)
    pendingReplacement.value = undefined
  }
  async function connect(device: Device, { secret = '', reconnect = false, replaceId, viaGateway: relay = false }: ConnectOptions = {}) {
    disconnect()
    const attempt = generation
    current.value = device
    pendingReplacement.value = replaceId
    state.value = reconnect ? 'reconnecting' : 'connecting'
    duration.value = undefined
    const started = Date.now()
    try {
      viaGateway.value = shouldUseGateway(device) || (relay && device.protocol === 'mitv')
      if (viaGateway.value) {
        const result = await sequenceGateway(async () => {
          if (attempt !== generation) return
          const connection = await gatewayConnect(device, secret)
          if (attempt === generation) return connection
          await gatewayDisconnect(device).catch(() => {})
        })
        if (!result || attempt !== generation) return
        active = {
          send: key => gatewayKey(device, key),
          close: () => { void sequenceGateway(() => gatewayDisconnect(device)).catch(() => {}) },
        }
        if (result.status === 'pairing') state.value = 'pairing'
        else if (result.capabilities) connected(device, result.capabilities, result.model)
        else throw new TvError('网关未返回设备能力。')
      } else {
        const adapter = device.protocol === 'dlna' ? createRenderer(device, http) : device.protocol === 'tcl'
          ? wechatTcl(device.ip, reason => { if (attempt === generation) lostConnection(reason.message) })
          : createHttpAdapter(device, device.protocol === 'mitv' ? miTransport(device.ip, () => attempt === generation) : http, secret)
        active = { send: key => adapter.sendKey(key), close: () => adapter.disconnect() }
        const result = await adapter.connect()
        if (attempt !== generation) { adapter.disconnect(); return }
        connected(device, result)
      }
    } catch (error) {
      if (attempt !== generation) return
      message.value = error instanceof Error ? error.message : '连接失败。'
      state.value = error instanceof TvError && error.code === 'unsupported' ? 'unsupported' : 'error'
    } finally {
      if (attempt === generation) duration.value = Date.now() - started
    }
  }
  async function pair(code: string) {
    const device = current.value
    if (!device || state.value !== 'pairing') return
    const attempt = generation
    state.value = 'connecting'
    message.value = ''
    try {
      const result = await gatewayPair(device, code)
      if (attempt !== generation) return
      if (!result.capabilities) throw new TvError('配对后未建立控制连接。请重新连接。')
      connected(device, result.capabilities, result.model)
    } catch (error) {
      if (attempt !== generation) return
      if (error instanceof TvError && ['session', 'network'].includes(error.code)) {
        lostConnection(error.message)
        return
      }
      state.value = 'pairing'
      message.value = error instanceof Error ? error.message : '配对失败，请核对验证码。'
    }
  }
  function startDemo() {
    disconnect()
    demo.value = true
    demoVolume.value = 28
    demoPower.value = true
    demoMuted.value = false
    state.value = 'connected'
    capabilities.value = { keys: allKeys }
    active = {
      async send(key) {
        if (key === 'volumeUp') demoVolume.value = Math.min(100, demoVolume.value + 1)
        if (key === 'volumeDown') demoVolume.value = Math.max(0, demoVolume.value - 1)
        if (key === 'power') demoPower.value = !demoPower.value
        if (key === 'mute') demoMuted.value = !demoMuted.value
      },
      close() {},
    }
  }
  async function send(key: Key, fromHold = false) {
    if (!active || !canSend.value || !capabilities.value.keys.includes(key)) return
    if (busy) {
      // Long presses already repeat on a timer. Never defer a power toggle.
      if (fromHold) return
      if (waiting.length >= 4 || key === 'power') {
        message.value = '操作较快，本次按键未发送。'
        return
      }
      waiting.push({ key, expires: Date.now() + 650 })
      return
    }
    const attempt = generation
    busy = true
    try {
      await active.send(key)
      if (attempt !== generation) return
      message.value = (demo.value ? '演示按键 · ' : current.value?.protocol === 'tcl' ? '指令已提交 · ' : '指令已发送 · ') + keyLabels[key]
    } catch (error) {
      if (attempt !== generation) return
      cancelInput()
      message.value = error instanceof Error ? error.message : '发送失败，请重新连接。'
      if (error instanceof TvError && ['network', 'auth', 'session'].includes(error.code)) {
        lostConnection(message.value)
      }
    } finally {
      if (attempt === generation) {
        busy = false
        const next = waiting.shift()
        if (next && next.expires < Date.now()) {
          waiting.length = 0
          message.value = '响应较慢，已取消排队按键，请重新操作。'
        } else if (next) void send(next.key)
      }
    }
  }
  function press(key: Key) {
    if (!['up', 'down', 'left', 'right', 'volumeUp', 'volumeDown'].includes(key) ||
        !canSend.value || !capabilities.value.keys.includes(key)) return
    clearHold()
    const attempt = holdGeneration
    suppressedTap = undefined
    const tick = async () => {
      if (attempt !== holdGeneration) return
      suppressedTap = { key, until: Infinity }
      await send(key, true)
      if (attempt === holdGeneration) repeat = setTimeout(tick, 180)
    }
    repeat = setTimeout(tick, 330)
  }
  function tap(key: Key) {
    const suppressed = suppressedTap?.key === key && Date.now() <= suppressedTap.until
    suppressedTap = undefined
    if (suppressed) return
    void send(key)
  }
  return { state, current, pendingReplacement, viaGateway, demo, capabilities, message, duration, demoVolume, demoMuted, demoPower,
    canSend, connect, disconnect, lostConnection, pair, startDemo, press, clearHold, cancelInput, tap, authorizeGateway }
}
