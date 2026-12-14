<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { onHide } from '@dcloudio/uni-app'
// #ifdef MP-WEIXIN
import { onShareAppMessage, onShareTimeline } from '@dcloudio/uni-app'
// #endif
import Icon from '../../components/Icon.vue'
import RemoteKey from '../../components/RemoteKey.vue'
import { useRemote, type ConnectOptions } from '../../composables/remote'
import { usePreferences, type Theme } from '../../stores/preferences'
import { diagnostics, type Diagnostic } from '../../../packages/protocol-core/diagnostics'
import { discover, iosLocalNetworkHint, isIOS, networkAPIs, networkInfo } from '../../services/platform'
import { gatewayAccess, gatewayDiagnostic, gatewayDiscover, gatewayForgetPairing, gatewayHealth, gatewayStopDiscovery, gatewayURL } from '../../services/gateway'
import { identifyManualTV, nearbyRemotes, otherRemotes } from '../../services/identify'
import { deviceId, hasTvApprovalPrompt, isLanIP, keyLabels, protocols, rokuEnabled, usesGateway, type Device, type Key, type Protocol } from '../../../packages/protocol-core'

defineOptions({ name: 'RemoteDashboard' })

// #ifdef MP-WEIXIN
// Never use the current screen as the preview: it can contain private LAN or pairing details.
const shareCard = { title: '极简遥控 · 用手机遥控同一 Wi-Fi 下的电视', imageUrl: '/static/share-card.png' }
onShareAppMessage(() => ({ ...shareCard, path: '/pages/index/index' }))
onShareTimeline(() => ({ ...shareCard, query: '' }))
// #endif

type Tab = 'devices' | 'remote' | 'settings'
type Panel = 'manual' | 'gateway' | 'pair' | 'diagnostics' | 'numbers' | 'manage' | 'privacy' | 'compatibility' | 'media' | 'rescue' | 'terminal'

const preferences = usePreferences()
const remote = useRemote()
const { state, demo, current, viaGateway, pendingReplacement, capabilities, duration, message, demoVolume, demoMuted, demoPower } = remote
const tab = ref<Tab>('devices')
const panel = ref<Panel>()
const network = ref<{ network: string; ip?: string }>({ network: 'unknown' })
const systemDark = ref(false)
const searching = ref(false)
const scanNote = ref('')
const results = ref<Device[]>([])
const gatewayFound = ref('')
const gatewayStatus = computed(() => gatewayAccess.token ? '本次会话已授权' : '')
let afterAuthorization: (() => Promise<void>) | undefined
const gatewayTarget = ref<Device>()
let browserClient = false
// #ifdef H5
browserClient = true
// #endif
const error = ref('')
const code = ref('')
const submitting = ref(false)
const notice = ref('')
const selected = ref<Device>()
let manualReplacementId: string | undefined
type ProtocolChoice = Protocol | 'auto'
type Brand = 'tcl' | 'ffalcon' | 'skyworth' | 'hisense' | 'xiaomi' | 'redmi' | 'coocaa' | 'vidda' | 'any'
interface BrandProfile {
  label: string
  preferred: ProtocolChoice
  supported?: readonly ProtocolChoice[]
  identification?: 'tcl' | 'hisense'
  autoMode?: string
  hint?: string
  unknown?: string
}
const rokuAndAndroid: readonly ProtocolChoice[] = ['auto', 'roku', 'android', 'adb']
const androidAndAdb: readonly ProtocolChoice[] = ['android', 'adb']
const miProfile = {
  preferred: 'mitv', supported: ['mitv', ...androidAndAdb],
  hint: '先试旧版 HTTP 直连。新版小米系统不一定提供此接口，仅有 MiLink 时暂不支持。Google TV 可改选 V2。',
} as const
const brandProfiles: Record<Brand, BrandProfile> = {
  xiaomi: { label: '小米', ...miProfile },
  redmi: { label: 'Redmi', ...miProfile },
  tcl: {
    label: 'TCL', preferred: 'tcl', supported: ['tcl', ...rokuAndAndroid], identification: 'tcl',
    autoMode: '匹配已发现的 TCL+ 或 Android TV。搜不到时请手选协议。',
    hint: '国行机型可先试 TCL+。Android / Google TV 请选择 V2 并授权网关。Fire TV 暂待适配。',
    unknown: '如果电视使用 Android / Google TV，请选择 V2 并授权网关。使用雷鸟智屏的机型也可检查是否提供已授权 ADB。',
  },
  ffalcon: {
    label: '雷鸟', preferred: 'tcl', supported: ['tcl', ...androidAndAdb],
    hint: '仅部分固件提供 TCL+。如果电视支持 Android TV 遥控服务，请改选 V2 并授权网关。',
  },
  skyworth: {
    label: '创维', preferred: 'android', supported: androidAndAdb,
    hint: '需电视已提供 Android TV 遥控服务。酷开专有协议暂不支持。',
  },
  coocaa: {
    label: '酷开', preferred: 'android', supported: androidAndAdb,
    hint: '仅可尝试电视已开放的 V2 或电脑已授权的 ADB，暂不支持酷开专有遥控。',
  },
  vidda: {
    label: 'Vidda', preferred: 'android', supported: androidAndAdb,
    hint: 'Vidda 是品牌。请确认系统支持 V2 或已授权 ADB，VIDAA 系统的专有遥控暂不支持。',
  },
  hisense: {
    label: '海信', preferred: rokuEnabled ? 'auto' : 'android', supported: rokuAndAndroid, identification: 'hisense',
    autoMode: '匹配已发现的 Android TV。已授权网关可补充搜索 V2。',
    hint: '电视主页显示 VIDAA 时，需等待该系统的遥控适配。',
    unknown: '若电视主页显示 Android TV 或 Google TV，请手动切换到该系统。',
  },
  any: { label: '其他品牌', preferred: 'auto' },
}
const form = reactive({ name: '', ip: '', protocol: 'auto' as ProtocolChoice, brand: 'any' as Brand, port: '5555', secret: '' })
const brandChoices = Object.entries(brandProfiles) as [Brand, BrandProfile][]
const brandProfile = computed(() => brandProfiles[form.brand])
const ios = isIOS()
const gatewayForm = reactive({ address: '', code: '' })
let cancelDiscovery: (() => void) | undefined
let generation = 0
let gatewaySearching = false
let mediaQuery: MediaQueryList | undefined
const themeListener = (event: { theme?: string; matches?: boolean }) => { systemDark.value = event.theme === 'dark' || Boolean(event.matches) }
const safeTop = ref(0)
let canScanQR = false
// #ifdef MP-WEIXIN
canScanQR = true
// #endif
const dark = computed(() => preferences.theme === 'dark' || (preferences.theme === 'system' && systemDark.value))
const saved = computed(() => preferences.devices.filter(device => rokuEnabled || device.protocol !== 'roku').sort((a, b) =>
  Number(b.id === preferences.defaultId) - Number(a.id === preferences.defaultId)))
const found = computed(() => nearbyRemotes(results.value, saved.value))
const failed = computed(() => ['error', 'unsupported', 'disconnected'].includes(state.value))
const alternatives = computed(() => current.value ? otherRemotes(current.value, results.value, saved.value) : [])
const networkLabel = computed(() => {
  if (network.value.network === 'none') return '未连接网络'
  if (network.value.network === 'wifi') return 'Wi‑Fi 已连接'
  return browserClient || network.value.network === 'unknown' ? '局域网模式' : '请连接 Wi‑Fi'
})
const title = computed(() => demo.value ? '演示电视' : current.value?.name || '遥控器')
const statusLabel = computed(() => ({
  idle: '等待连接', connecting: '正在连接', pairing: '等待电视验证码', connected: '已建立连接',
  reconnecting: '正在重连', disconnected: '已断开', unsupported: '协议不兼容', error: '连接失败',
})[state.value])
const awaitingTvApproval = computed(() => current.value && hasTvApprovalPrompt(current.value.protocol)
  && ['connecting', 'reconnecting'].includes(state.value))
const formTitles: Record<Panel, string> = {
  rescue: '遥控器丢了怎么办', terminal: '电视诊断终端',
  manual: '手动添加电视', gateway: '局域网网关', pair: '输入电视验证码', diagnostics: '网络诊断',
  numbers: '数字键盘', manage: '管理设备', privacy: '隐私说明', compatibility: '协议兼容性', media: '媒体控制',
}
const nav: { id: Tab; icon: string; label: string }[] = [
  { id: 'devices', icon: 'devices', label: '设备' }, { id: 'remote', icon: 'remote', label: '遥控器' },
  { id: 'settings', icon: 'settings', label: '设置' },
]
const themes: { id: Theme; label: string }[] = [{ id: 'system', label: '跟随系统' }, { id: 'light', label: '浅色' }, { id: 'dark', label: '深色' }]
const digits: Key[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']
const extraKeys: Key[] = ['input', 'rewind', 'forward', 'previous', 'next', 'play', 'pause', 'stop', 'settings']
const playKey = computed<Key>(() => supports('playPause') ? 'playPause' : supports('play') ? 'play' : 'pause')
const choice = computed(() => {
  if (form.protocol !== 'auto') return protocols[form.protocol]
  return { mode: brandProfile.value.autoMode || '匹配已发现的电视，或读取小米旧版 HTTP 设备信息。其他电视请手动选择。' }
})
const protocolEntries = Object.entries(protocols).filter(([id]) =>
  (rokuEnabled || id !== 'roku') && (!browserClient || id !== 'dlna')) as [Protocol, typeof protocols[Protocol]][]
const protocolChoices: { id: ProtocolChoice; label: string }[] = [
  { id: 'auto', label: rokuEnabled ? '自动识别 · 小米 / Roku' : '自动识别 · 已发现设备 / 小米' },
  { id: 'tcl', label: 'TCL+ · 局域网遥控' },
  { id: 'mitv', label: '小米 · 旧版 HTTP' },
  ...(rokuEnabled ? [{ id: 'roku' as const, label: 'Roku TV · ECP' }] : []),
  { id: 'sony', label: '索尼 · BRAVIA' },
  { id: 'android', label: '安卓 / Google TV · V2' },
  { id: 'samsung', label: '三星 · Tizen' },
  { id: 'webos', label: 'LG · webOS' },
  { id: 'adb', label: '已授权 ADB' },
]
const choosingProtocol = ref(false)
const visibleProtocols = computed(() => {
  const { label, supported } = brandProfile.value
  if (!supported) return protocolChoices
  return protocolChoices.filter(item => supported.includes(item.id)).map(item =>
    item.id === 'auto' ? { ...item, label: '自动识别 · ' + label } : item)
})
const protocolLabel = computed(() => visibleProtocols.value.find(item => item.id === form.protocol)?.label)
const protocolIndex = computed(() => Math.max(0, visibleProtocols.value.findIndex(item => item.id === form.protocol)))
const diag = ref<{ title: string; detail: string }[]>([])
const diagnosticIds = Object.keys(diagnostics) as Diagnostic[]
const terminalBusy = ref(false)
const terminalText = ref('')
const volumeOnly = computed(() => current.value?.protocol === 'dlna')
const isMi = computed(() => current.value?.protocol === 'mitv')
const mediaOption = computed(() => isMi.value ? [...results.value, ...saved.value].find(item =>
  item.protocol === 'dlna' && item.ip === current.value?.ip) : undefined)
const otherOptions = computed(() => alternatives.value.filter(item => !volumeOnly.value || item.protocol !== 'mitv'))
const canDiagnose = computed(() => state.value === 'connected' && current.value?.protocol === 'adb' && capabilities.value.diagnostics === true)
let terminalGeneration = 0
function resetTerminal() {
  terminalGeneration++
  terminalBusy.value = false
  terminalText.value = ''
}
watch(canDiagnose, enabled => {
  if (!enabled && panel.value === 'terminal') { resetTerminal(); panel.value = undefined }
})
async function runDiagnostic(id: Diagnostic) {
  const device = current.value
  if (!device || terminalBusy.value || !canDiagnose.value) return
  const attempt = ++terminalGeneration
  terminalBusy.value = true
  terminalText.value = '$ ' + diagnostics[id].command + '\n'
  try {
    const result = await gatewayDiagnostic(device, id)
    if (attempt === terminalGeneration) terminalText.value += result
  } catch (cause) {
    if (attempt !== terminalGeneration) return
    terminalText.value += (cause as Error).message
    if (!gatewayAccess.token) remote.lostConnection((cause as Error).message)
  } finally {
    if (attempt === terminalGeneration) terminalBusy.value = false
  }
}
function navigateTV(key: Key) {
  if (!supports(key)) return
  close()
  changeTab('remote')
  remote.tap(key)
}
function rescueSearch() {
  close()
  changeTab('devices')
  if (!searching.value) startScan()
}

function supports(key: Key) { return state.value === 'connected' && capabilities.value.keys.includes(key) }
function changeTab(value: Tab) {
  tab.value = value
  remote.cancelInput()
  if (value !== 'devices' && searching.value) stopScan()
  // #ifdef H5
  window.scrollTo(0, 0)
  // #endif
  // #ifdef MP-WEIXIN
  uni.pageScrollTo({ scrollTop: 0, duration: 0 })
  // #endif
}
function open(value: Panel, target?: Device) {
  gatewayTarget.value = value === 'gateway' ? target : undefined
  panel.value = value
  error.value = ''
  choosingProtocol.value = false
  if (value === 'gateway') {
    gatewayForm.address = gatewayFound.value || preferences.gateway
    // #ifdef H5
    if (!gatewayForm.address && gatewayURL(location.host)) gatewayForm.address = location.host
    // #endif
    gatewayForm.code = ''
  }
  if (value === 'diagnostics') void diagnose()
}
function close() {
  if (submitting.value) return
  if (panel.value === 'terminal') resetTerminal()
  if (panel.value === 'gateway') { afterAuthorization = undefined; gatewayTarget.value = undefined }
  if (panel.value === 'pair' && state.value === 'pairing') remote.disconnect()
  panel.value = undefined
  error.value = ''
  form.secret = ''
  code.value = ''
  gatewayForm.code = ''
}
function manual(device?: Device, replaceId = device?.id) {
  selected.value = device
  manualReplacementId = preferences.devices.find(item => item.id === replaceId)?.id
  Object.assign(form, { name: device?.name || '', ip: device?.ip || '', protocol: device?.protocol || 'auto', brand: 'any', port: String(device?.port || 5555), secret: '' })
  open('manual')
}
function tryAnotherMethod(device: Device) {
  // A different protocol is a separate saved entry. Never replace a working volume connection.
  if (submitting.value) return
  if (panel.value === 'gateway') close()
  manual()
  form.ip = device.ip
  if (device.protocol !== 'dlna' && device.name !== protocols[device.protocol].label) form.name = device.name
}
function selectProtocol(protocol: ProtocolChoice) {
  if (form.protocol !== protocol) form.secret = ''
  form.protocol = protocol
  choosingProtocol.value = false
  error.value = ''
}
function selectPickerProtocol(event: { detail: { value: string | number } }) {
  const protocol = visibleProtocols.value[Number(event.detail.value)]
  if (!submitting.value && protocol) selectProtocol(protocol.id)
}
function selectBrand(brand: Brand) {
  if (submitting.value || form.brand === brand) return
  form.brand = brand
  selectProtocol(brandProfiles[brand].preferred)
}
function stopScan(note = '搜索已停止。') {
  generation++
  cancelDiscovery?.()
  cancelDiscovery = undefined
  if (gatewaySearching) void gatewayStopDiscovery().catch(() => {})
  gatewaySearching = false
  searching.value = false
  scanNote.value = note
}
function addResult(device: Device) {
  if (!rokuEnabled && device.protocol === 'roku') return
  const existing = results.value.findIndex(item => item.id === device.id)
  if (existing < 0) results.value.push(device)
  else if (device.protocol === 'dlna') results.value[existing] = device
}
function startScan() {
  if (searching.value) { stopScan(); return }
  if (browserClient && !gatewayAccess.token) {
    afterAuthorization = async () => { startScan() }
    open('gateway')
    return
  }
  results.value = []
  gatewayFound.value = ''
  scanNote.value = ''
  searching.value = true
  const attempt = ++generation
  gatewaySearching = Boolean(gatewayAccess.token)
  let localDone = false
  let gatewayDone = !gatewaySearching
  let localNotice = ''
  const finish = () => {
    if (attempt !== generation || !localDone || !gatewayDone) return
    searching.value = false
    gatewaySearching = false
    scanNote.value = results.value.length ? '' : localNotice || (gatewayFound.value
      ? '只发现了电脑网关。可授权后再搜索，或按品牌添加电视。'
      : '暂未发现电视。请确认同一 Wi‑Fi，或手动输入电视 IP。')
  }
  cancelDiscovery = discover(addResult, (ip, port) => { gatewayFound.value = ip + ':' + port }, message => {
    localDone = true
    if (message && !gatewayAccess.token) localNotice = message
    finish()
  })
  if (gatewaySearching) {
    void gatewayDiscover().then(response => {
      if (attempt === generation) response.devices.forEach(addResult)
    }).catch(cause => {
      if (attempt === generation) localNotice = cause.message
    }).finally(() => { gatewayDone = true; finish() })
  }
}
function tryMi(device: Device) {
  const ip = device.ip
  const id = deviceId(ip, 'mitv')
  return launch(saved.value.find(item => item.id === id) || { id, ip, protocol: 'mitv', name: '小米 / Redmi 电视' })
}
async function launch(device: Device, options: ConnectOptions = {}) {
  if (device.protocol === 'dlna') {
    device = results.value.find(candidate => candidate.id === device.id && candidate.descriptionUrl) || device
  }
  if ((browserClient || options.viaGateway || usesGateway(device.protocol)) && !gatewayAccess.token) {
    afterAuthorization = () => launch(device, options)
    notice.value = ''
    open('gateway', device)
    return
  }
  if (device.protocol === 'sony' && !options.secret) { manual(device, options.replaceId); return }
  panel.value = undefined
  changeTab('remote')
  await remote.connect(device, options)
  if (state.value === 'pairing') { code.value = ''; open('pair') }
}
async function submitDevice() {
  if (submitting.value) return
  const ip = form.ip.trim()
  const port = form.protocol === 'adb' ? Number(form.port) : undefined
  if (!isLanIP(ip)) { error.value = '请输入电视的局域网 IPv4 地址，例如 192.168.1.20。'; return }
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) { error.value = '请输入有效的 ADB 端口。'; return }
  if (form.protocol === 'sony' && !form.secret.trim()) { error.value = '请输入电视上设置的 PSK。'; return }
  if (form.protocol === 'auto' && browserClient && !gatewayAccess.token) {
    afterAuthorization = async () => { open('manual'); await submitDevice() }
    open('gateway')
    return
  }
  let protocol = form.protocol
  if (protocol === 'auto') {
    submitting.value = true
    error.value = ''
    try {
      protocol = await identifyManualTV(ip, results.value, brandProfile.value.identification, brandProfile.value.unknown)
    } catch (cause) {
      error.value = (cause as Error).message
      return
    } finally { submitting.value = false }
  }
  const id = deviceId(ip, protocol, port)
  const name = form.name.trim().slice(0, 40) || (form.brand === 'any' ? protocols[protocol].label : brandProfile.value.label + '电视')
  const device = { id, ip, protocol, port, name }
  const secret = form.secret.trim()
  form.secret = ''
  await launch(device, { secret, replaceId: manualReplacementId })
}
function enterDemo() {
  panel.value = undefined
  remote.startDemo()
  changeTab('remote')
}
async function submitPair() {
  if (!/^[0-9a-f]{6}$/i.test(code.value.trim())) { error.value = '请输入电视上显示的 6 位十六进制验证码。'; return }
  submitting.value = true
  try {
    await remote.pair(code.value.trim().toUpperCase())
    if (state.value !== 'pairing') { panel.value = undefined; code.value = '' }
    else error.value = message.value
  } finally { submitting.value = false }
}
async function authorize() {
  if (!/^[0-9a-f]{8}$/i.test(gatewayForm.code.trim())) { error.value = '请输入网关终端显示的 8 位授权码。'; return }
  submitting.value = true
  error.value = ''
  try {
    const address = gatewayForm.address.trim()
    await remote.authorizeGateway(address, gatewayForm.code.trim().toUpperCase())
    preferences.gateway = address
    preferences.persist()
    notice.value = '网关已授权，可以搜索或连接电视。'
    gatewayForm.code = ''
    gatewayTarget.value = undefined
    panel.value = undefined
    const resume = afterAuthorization
    afterAuthorization = undefined
    submitting.value = false
    await resume?.()
  } catch (cause) { error.value = (cause as Error).message } finally { submitting.value = false }
}
async function diagnose() {
  network.value = await networkInfo()
  const address = network.value.ip
  const target = current.value?.ip
  diag.value = [
    { title: '当前网络', detail: networkLabel.value },
    { title: '手机网络地址', detail: address ? '本地地址已获取' : '此平台未返回本地地址' },
    { title: '网络接口', detail: networkAPIs().join(' · ') },
    { title: '当前设备', detail: current.value ? protocols[current.value.protocol].label + ' · ' + statusLabel.value : '尚未连接真实电视' },
    { title: '网段线索', detail: !target || !address ? '缺少地址，无法比较' : target.split('.').slice(0, 3).join('.') === address.split('.').slice(0, 3).join('.') ? '前三段一致（按 /24 估算）' : '前三段不同，请检查 Wi‑Fi 及子网掩码' },
    { title: '最近一次连接', detail: duration.value !== undefined ? statusLabel.value + ' · ' + duration.value + ' ms' : '暂无连接测量' },
    { title: '授权 / 配对', detail: state.value === 'pairing' ? '等待电视屏幕验证码' : (current.value && protocols[current.value.protocol].mode) || '尚未选择协议' },
  ]
  if (ios) diag.value.push({ title: 'iPhone 局域网权限', detail: iosLocalNetworkHint })
  if (preferences.gateway) {
    try {
      const result = await gatewayHealth(preferences.gateway)
      diag.value.push({ title: '局域网网关', detail: result.service === 'UniRemote' ? '服务可达' : '服务未识别' })
    } catch { diag.value.push({ title: '局域网网关', detail: '服务不可达，请检查网关和电脑防火墙。' }) }
  }
}
function copyDiagnostics() {
  uni.setClipboardData({ data: diag.value.map(item => item.title + ' · ' + item.detail).join('\n') })
}
function scanGatewayQR() {
  // #ifdef MP-WEIXIN
  uni.scanCode({
    onlyFromCamera: true,
    success: ({ result }) => {
      const match = /^(?:http|uniremote):\/\/([\d.]+:\d{1,5})\/?$/.exec(result)
      if (!match || !gatewayURL(match[1])) {
        error.value = '未识别到 UniRemote 网关地址。'
        return
      }
      gatewayForm.address = match[1]
      error.value = ''
    },
  })
  // #endif
}
function setAutoConnect(event: Event) {
  preferences.autoConnect = Boolean((event as CustomEvent<{ value: boolean }>).detail?.value)
}
function manage(device: Device) { selected.value = device; open('manage') }
function setDefault() {
  if (!selected.value) return
  preferences.defaultId = preferences.defaultId === selected.value.id ? '' : selected.value.id
  close()
}
async function rePair() {
  const device = selected.value
  if (!device || (device.protocol !== 'android' && !hasTvApprovalPrompt(device.protocol))) return
  if (!gatewayAccess.token) { afterAuthorization = rePair; open('gateway'); return }
  try {
    remote.disconnect()
    await gatewayForgetPairing(device)
    await launch(device)
  } catch (cause) { error.value = (cause as Error).message }
}
function remove() {
  if (!selected.value) return
  const id = selected.value.id
  uni.showModal({ title: '删除设备', content: '要从本机设备列表中移除这台电视吗？', success: ({ confirm }) => {
    if (!confirm) return
    if (current.value?.id === id || pendingReplacement.value === id) remote.disconnect()
    preferences.remove(id)
    close()
  } })
}
function updateTheme() {
  // #ifdef MP-WEIXIN
  try { systemDark.value = wx.getAppBaseInfo().theme === 'dark' } catch { /* Older client. */ }
  try { safeTop.value = wx.getMenuButtonBoundingClientRect().bottom || 45 } catch { safeTop.value = 45 }
  wx.onThemeChange?.(themeListener)
  // #endif
  // #ifdef H5
  mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
  systemDark.value = mediaQuery.matches
  mediaQuery.addEventListener('change', themeListener)
  // #endif
}
function onNetwork({ isConnected, networkType }: { isConnected: boolean; networkType: string }) {
  const leftWifi = !browserClient && ['2g', '3g', '4g', '5g'].includes(networkType)
  if (!isConnected || leftWifi) {
    if (searching.value) stopScan()
    results.value = []
    gatewayFound.value = ''
    scanNote.value = '重新连接 Wi‑Fi 后，请再次搜索电视。'
  } else if (networkType === 'wifi') scanNote.value = ''
  if ((!isConnected || leftWifi) && !demo.value && !['idle', 'disconnected'].includes(state.value)) {
    remote.lostConnection('局域网已断开。重新连接 Wi‑Fi 后可再次连接电视。')
    if (panel.value === 'pair') panel.value = undefined
  }
  network.value = { network: networkType }
}
function keyboardActivate(event: KeyboardEvent) {
  if (event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return
  const button = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('uni-button[role="button"]') : null
  if (!button || button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true') return
  event.preventDefault()
  button.click()
}
onMounted(async () => {
  updateTheme()
  // #ifdef MP-WEIXIN
  wx.showShareMenu?.({ menus: ['shareAppMessage', 'shareTimeline'] })
  // #endif
  // #ifdef H5
  window.addEventListener('keydown', keyboardActivate)
  // #endif
  network.value = await networkInfo()
  uni.onNetworkStatusChange(onNetwork)
  if (preferences.autoConnect && network.value.network === 'wifi' && state.value === 'idle'
      && !panel.value && tab.value === 'devices' && !searching.value) {
    const device = saved.value.find(item => item.id === (preferences.defaultId || preferences.lastId))
    if (device && device.protocol !== 'sony' && !usesGateway(device.protocol)) void launch(device, { reconnect: true })
  }
})
onHide(() => { remote.cancelInput(); resetTerminal(); if (searching.value) stopScan() })
onUnmounted(() => {
  remote.disconnect()
  stopScan()
  mediaQuery?.removeEventListener('change', themeListener)
  uni.offNetworkStatusChange?.(onNetwork)
  // #ifdef H5
  window.removeEventListener('keydown', keyboardActivate)
  // #endif
  // #ifdef MP-WEIXIN
  wx.offThemeChange?.(themeListener)
  // #endif
})
watch(() => preferences.$state, () => preferences.persist(), { deep: true })
</script>

<template>
  <view class="app-shell" :class="{ dark }" :style="{ '--safe-top': safeTop + 'px' }">
    <view class="layout">
      <view class="sidebar">
        <view class="brand"><view class="brand-icon"><Icon name="remote" :size="25" /></view><view><text class="brand-name">极简遥控</text><text class="wordmark">UNIREMOTE</text></view></view>
        <view class="nav">
          <button role="button" tabindex="0" v-for="item in nav" :key="item.id" class="nav-item" :class="{ selected: tab === item.id }" @click="changeTab(item.id)">
            <Icon :name="item.icon" :size="21" /><text>{{ item.label }}</text>
          </button>
        </view>
        <view class="sidebar-footer"><Icon name="shield" :size="17" /><text>仅在局域网内通信</text></view>
      </view>

      <view class="main">
        <view class="topline">
          <view class="mobile-brand"><view class="brand-icon"><Icon name="remote" :size="23" /></view><text>极简遥控</text></view>
          <text class="page-label">{{ nav.find(item => item.id === tab)?.label }}</text>
          <button role="button" tabindex="0" class="network-badge" @click="open('diagnostics')"><Icon name="wifi" :size="17" /><text>{{ networkLabel }}</text></button>
        </view>

        <template v-if="tab === 'devices'">
          <view class="hero">
            <view class="hero-copy">
              <text class="hero-tag"><text class="status-dot" /> 同一 Wi‑Fi，局域网遥控</text>
              <text class="hero-title">查找附近的电视</text>
              <text class="hero-detail">请先打开电视并连接同一 Wi‑Fi。部分机型需电脑网关。</text>
              <button role="button" tabindex="0" class="btn hero-button" @click="startScan"><Icon :name="searching ? 'close' : 'scan'" :size="19" />{{ searching ? '停止搜索' : '搜索电视' }}</button>
            </view>
            <image class="hero-art" src="/static/television.svg" mode="aspectFit" aria-hidden="true" />
          </view>

          <view class="dashboard">
            <view class="card device-card">
              <view class="card-heading"><view><text class="card-title">我的设备</text><text class="muted card-caption">{{ saved.length ? saved.length + ' 台已保存' : '连接过的电视会保存在这里' }}</text></view>
                <button role="button" tabindex="0" class="icon-button" aria-label="手动添加电视" @click="manual()"><Icon name="plus" :size="21" /></button>
              </view>
              <view v-if="!saved.length && !found.length && !searching" class="empty">
                <view class="empty-icon"><Icon name="devices" :size="29" /></view>
                <text class="empty-title">还没有电视</text>
                <text class="muted">搜索附近设备，或输入电视 IP 地址。</text>
                <button role="button" tabindex="0" class="text-button" @click="manual()"><Icon name="plus" :size="17" /> 手动添加</button>
              </view>
              <view v-for="device in saved" :key="device.id" class="device-row">
                <button role="button" tabindex="0" class="device-action" @click="launch(device)"><view class="tile-icon"><Icon name="devices" /></view><view class="device-copy"><text class="row-title">{{ device.name }}</text><text class="muted">{{ protocols[device.protocol].label }} · {{ device.ip }}</text></view></button>
                <text v-if="preferences.defaultId === device.id" class="chip">默认</text>
                <button role="button" tabindex="0" class="icon-button bare" :aria-label="'管理 ' + device.name" @click="manage(device)"><Icon name="more" :size="19" /></button>
              </view>
              <text v-if="found.length" class="result-title">附近设备</text>
              <view v-for="device in found" :key="device.id" class="device-row">
                <button role="button" tabindex="0" class="device-action" @click="launch(device)"><view class="tile-icon"><Icon name="devices" /></view><view class="device-copy"><text class="row-title">{{ device.name }}</text><text class="muted">{{ device.protocol === 'dlna' ? '媒体音量' : protocols[device.protocol].label }} · {{ device.ip }}</text></view><Icon name="arrow" :size="17" /></button>
                <button role="button" tabindex="0" v-if="device.protocol === 'dlna'" class="text-button" @click="tryMi(device)">试连小米遥控</button>
              </view>
              <view v-if="searching || scanNote || gatewayFound" class="scan-status">
                <text v-if="searching" class="muted">正在查找同一局域网中的电视…</text>
                <text v-if="scanNote" class="muted">{{ scanNote }}</text>
                <button role="button" tabindex="0" v-if="gatewayFound" class="text-button" @click="open('gateway')">授权发现的网关</button>
              </view>
            </view>

            <view class="card quick-card">
              <view class="card-heading"><view><text class="card-title">连接工具</text><text class="muted card-caption">添加设备或检查连接</text></view></view>
              <button role="button" tabindex="0" class="tool-row" @click="open('rescue')"><view class="tile-icon"><Icon name="remote" /></view><view class="tool-copy"><text class="row-title">遥控器丢了怎么办</text><text class="muted">无遥控器连接、进入设置和授权</text></view><Icon name="arrow" :size="17" /></button>
              <button role="button" tabindex="0" class="tool-row" @click="enterDemo"><view class="tile-icon"><Icon name="play" :size="20" /></view><view class="tool-copy"><text class="row-title">试用遥控器</text><text class="muted">使用演示电视体验按键</text></view><Icon name="arrow" :size="16" /></button>
              <button role="button" tabindex="0" class="tool-row" @click="open('gateway')"><view class="tile-icon"><Icon name="link" :size="20" /></view><view class="tool-copy"><text class="row-title">局域网网关</text><text class="muted">{{ gatewayStatus || '连接 Android TV、三星和 LG' }}</text></view><Icon name="arrow" :size="16" /></button>
              <button role="button" tabindex="0" class="tool-row" @click="open('diagnostics')"><view class="tile-icon"><Icon name="diagnostics" :size="20" /></view><view class="tool-copy"><text class="row-title">网络诊断</text><text class="muted">检查 Wi‑Fi 和局域网权限</text></view><Icon name="arrow" :size="16" /></button>
            </view>
          </view>
          <text v-if="notice" class="inline-notice" role="status">{{ notice }}</text>
        </template>

        <template v-else-if="tab === 'remote'">
          <view v-if="!demo && !current" class="card standalone-empty">
            <view class="empty-icon"><Icon name="remote" :size="31" /></view>
            <text class="section-title">还没有连接电视</text><text class="muted">连接一台电视后就能使用遥控器。</text>
            <view class="actions"><button role="button" tabindex="0" class="btn primary" @click="changeTab('devices')">选择电视</button><button role="button" tabindex="0" class="btn subtle" @click="enterDemo">试用遥控器</button></view>
            <text v-if="message" class="muted">{{ message }}</text>
          </view>
          <view v-else class="remote-layout">
            <view class="card remote-card">
              <view class="remote-heading">
                <view class="remote-title-block"><text class="card-title">{{ title }}</text>
                  <text class="muted connection"><text class="status-dot" :class="{ 'online': state === 'connected' }" />{{ demo ? '演示模式' : statusLabel }}</text></view>
                <view v-if="!volumeOnly && !failed" class="power-slot"><RemoteKey variant="power" code="power" icon="power" :disabled="!supports('power')" @send="remote.tap" /></view>
              </view>
              <view v-if="current && failed" class="guide-step">
                <text class="muted">{{ protocols[current.protocol].label }} · {{ current.ip }}</text>
                <text role="alert" class="row-title">{{ message }}</text>
                <button role="button" tabindex="0" class="btn primary full" @click="launch(current, { reconnect: true, replaceId: pendingReplacement, viaGateway })">{{ volumeOnly ? '重连媒体音量' : '重新连接' }}</button>
              </view>
              <template v-if="!failed">
              <text v-if="volumeOnly" class="muted">当前连接仅支持媒体音量，可能只在投屏时生效。无法操作电视菜单或授权。</text>
              <view v-else class="dpad">
                <view v-for="key in (['up', 'left', 'right', 'down'] as const)" :key="key" class="dpad-slot" :class="'dpad-' + key">
                  <RemoteKey variant="direction" repeatable :code="key" :icon="key" :disabled="!supports(key)" @hold="remote.press" @release="remote.clearHold" @send="remote.tap" />
                </view>
                <view class="dpad-slot dpad-center">
                  <RemoteKey variant="confirm" code="ok" label="OK" :disabled="!supports('ok')" @send="remote.tap" />
                </view>
              </view>
              <view v-if="!volumeOnly" class="keys-three nav-keys">
                <RemoteKey code="back" icon="back" label="返回" :disabled="!supports('back')" @send="remote.tap" />
                <RemoteKey code="home" icon="home" label="主页" :disabled="!supports('home')" @send="remote.tap" />
                <RemoteKey code="menu" icon="menu" label="菜单" :disabled="!supports('menu')" @send="remote.tap" />
              </view>
              <view class="rocker-row" :class="{ 'volume-only': volumeOnly }">
                <view class="rocker">
                  <RemoteKey variant="rocker" repeatable code="volumeUp" icon="plus" :disabled="!supports('volumeUp')" @hold="remote.press" @release="remote.clearHold" @send="remote.tap" />
                  <text class="rocker-label">音量</text>
                  <RemoteKey variant="rocker" repeatable code="volumeDown" icon="minus" :disabled="!supports('volumeDown')" @hold="remote.press" @release="remote.clearHold" @send="remote.tap" />
                </view>
                <view v-if="!volumeOnly || supports('mute')" class="rocker-middle">
                  <RemoteKey variant="round" code="mute" icon="mute" :latched="demo ? (demoMuted ? 'on' : 'off') : undefined" :disabled="!supports('mute')" @send="remote.tap" />
                  <text class="rocker-label">静音</text>
                </view>
                <view v-if="!volumeOnly" class="rocker">
                  <RemoteKey variant="rocker" code="channelUp" icon="up" :disabled="!supports('channelUp')" @send="remote.tap" />
                  <text class="rocker-label">频道</text>
                  <RemoteKey variant="rocker" code="channelDown" icon="down" :disabled="!supports('channelDown')" @send="remote.tap" />
                </view>
              </view>
              <view v-if="!volumeOnly" class="keys-three utility-keys">
                <button role="button" tabindex="0" class="utility-key" :disabled="!digits.some(supports)" @click="open('numbers')"><Icon name="grid" :size="18" /><text>数字</text></button>
                <RemoteKey variant="flat" :code="playKey" :icon="playKey === 'pause' ? 'pause' : 'play'" :label="playKey === 'pause' ? '暂停' : '播放'" :disabled="!supports(playKey)" @send="remote.tap" />
                <button role="button" tabindex="0" class="utility-key" :disabled="!extraKeys.some(supports)" @click="open('media')"><Icon name="more" :size="18" /><text>更多</text></button>
              </view>
              <view class="remote-feedback" v-if="message || demo || awaitingTvApproval">
                <text role="status" class="remote-feedback-text">{{ message || (awaitingTvApproval ? '电视弹出配对请求时，请选择「允许」。' : '等待按键') }}</text>
                <text v-if="demo" class="remote-feedback-value">{{ !demoPower ? '已关机' : demoMuted ? '已静音' : '音量 ' + demoVolume }}</text>
              </view>
              </template>
              <view v-if="current && (failed || (volumeOnly && state === 'connected'))" class="guide-step">
                <text class="row-title">尝试其他遥控方式</text>
                <template v-if="volumeOnly">
                  <text class="muted">如果这是小米或 Redmi 电视，可用当前 IP 检查是否支持方向、确认、返回等按键，无需 ADB。</text>
                  <button role="button" tabindex="0" class="btn primary full" @click="tryMi(current)">试连小米 / Redmi 遥控</button>
                  <button role="button" tabindex="0" v-if="failed" class="btn subtle full" @click="rescueSearch">重新搜索设备地址</button>
                </template>
                <template v-if="isMi && !browserClient">
                  <text class="muted">仅开放投屏或 MiLink 的电视可能不支持 6095 遥控。电脑网关可帮助排查手机直连问题，无法开启电视未提供的服务。</text>
                  <button role="button" tabindex="0" class="btn subtle full" @click="launch(current, { viaGateway: !viaGateway, replaceId: pendingReplacement })">{{ viaGateway ? '改用手机直连' : '通过电脑网关试连小米' }}</button>
                  <button role="button" tabindex="0" v-if="mediaOption" class="btn subtle full" @click="launch(mediaOption)">仅控制媒体音量</button>
                </template>
                <text v-if="otherOptions.length" class="muted">同一地址还有以下免 ADB 方式，请确认是你的电视。</text>
                <button role="button" tabindex="0" v-for="item in otherOptions" :key="item.id" class="btn subtle full" @click="launch(item)">{{ protocols[item.protocol].label }}{{ usesGateway(item.protocol) ? ' · 需网关' : '' }}</button>
                <button role="button" tabindex="0" class="btn subtle full" @click="tryAnotherMethod(current)">按品牌连接</button>
              </view>
            </view>
            <view class="card remote-info">
              <view class="card-heading"><text class="card-title">{{ demo ? '演示电视' : '连接详情' }}</text></view>
              <view v-if="demo" class="simulated-screen" :class="{ 'screen-off': !demoPower }">
                <Icon name="devices" :size="40" /><text>{{ demoPower ? '模拟屏幕' : '模拟关机' }}</text><text>{{ demoMuted ? '静音' : '音量 ' + demoVolume }}</text>
              </view>
              <view v-else-if="current" class="detail-list">
                <text>{{ protocols[current.protocol].label }}</text><text class="muted">{{ current.ip }} · {{ isMi && viaGateway ? '电脑网关' : protocols[current.protocol].mode }}</text>
                <text v-if="capabilities.volume !== undefined" class="muted">连接时音量 {{ capabilities.volume }}</text>
              </view>
              <view class="detail-actions">
                <button role="button" tabindex="0" v-if="canDiagnose" class="btn primary" @click="open('terminal')">电视诊断终端</button>
                <button role="button" tabindex="0" v-if="current && !demo" class="btn subtle" @click="open('rescue')">设置与授权帮助</button>
                <button role="button" tabindex="0" v-if="failed" class="btn subtle" @click="open('diagnostics')">网络诊断</button>
                <button role="button" tabindex="0" v-if="state === 'pairing'" class="btn primary" @click="open('pair')">输入电视验证码</button>
                <button role="button" tabindex="0" class="btn subtle" @click="changeTab('devices')">切换电视</button>
                <button role="button" tabindex="0" v-if="state === 'connected' || state === 'connecting' || state === 'reconnecting' || demo" class="text-button" @click="remote.disconnect()">{{ demo ? '退出演示' : state === 'connected' ? '断开连接' : '取消连接' }}</button>
              </view>
            </view>
          </view>
        </template>

        <template v-else>
          <view class="settings-grid">
            <view class="card settings-card">
              <text class="card-title">使用偏好</text>
              <view class="setting-row"><view><text class="row-title">外观</text><text class="muted">选择界面的显示主题</text></view></view>
              <view class="theme-options"><button role="button" tabindex="0" v-for="theme in themes" :key="theme.id" class="btn subtle" :class="{ chosen: preferences.theme === theme.id }" @click="preferences.theme = theme.id">{{ theme.label }}</button></view>
              <view class="setting-row"><view><text class="row-title">自动连接</text><text class="muted">启动时连接默认或最近的直连电视</text></view><switch :checked="preferences.autoConnect" color="#16865a" @change="setAutoConnect($event)" /></view>
            </view>
            <view class="card settings-card">
              <text class="card-title">关于极简遥控</text>
              <button role="button" tabindex="0" v-for="item in ([['gateway', 'link'], ['diagnostics', 'diagnostics'], ['compatibility', 'devices'], ['privacy', 'shield']] as const)" :key="item[0]" class="tool-row" @click="open(item[0])"><view class="tile-icon"><Icon :name="item[1]" :size="20" /></view><view class="tool-copy"><text class="row-title">{{ formTitles[item[0]] }}</text></view><Icon name="arrow" :size="16" /></button>
              <!-- #ifdef MP-WEIXIN -->
              <button class="tool-row" open-type="share"><view class="tile-icon"><Icon name="share" :size="20" /></view><view class="tool-copy"><text class="row-title">分享给朋友</text><text class="muted">只分享小程序，不包含设备和配对信息</text></view><Icon name="arrow" :size="16" /></button>
              <!-- #endif -->
              <text class="muted version">UniRemote 0.6.3</text>
            </view>
          </view>
        </template>
      </view>

      <view v-if="panel" class="modal-overlay">
        <view class="modal-backdrop" aria-hidden="true" @click="close" />
        <view class="modal card" role="dialog" :aria-label="formTitles[panel]">
          <view class="card-heading modal-head"><text class="card-title">{{ panel === 'manual' && selected ? '编辑电视' : formTitles[panel] }}</text><button role="button" tabindex="0" class="icon-button" aria-label="关闭" @click="close"><Icon name="close" :size="21" /></button></view>

          <template v-if="panel === 'manual'">
            <text class="muted">可在电视的网络设置页或路由器设备列表中查找电视 IP。</text>
            <view v-if="!selected" class="field">
              <text>电视品牌</text>
              <view class="brand-choices">
                <button v-for="[brand, profile] in brandChoices" :key="brand" role="button" tabindex="0" class="protocol-choice brand-choice"
                  :class="{ chosen: brand === form.brand }" :aria-pressed="brand === form.brand"
                  :disabled="submitting" @click="selectBrand(brand)">{{ profile.label }}</button>
              </view>
            </view>
            <view class="field"><text>设备名称</text><input id="device-name" v-model="form.name" placeholder="例如 客厅电视" maxlength="40" /></view>
            <view class="field"><text>电视 IP 地址</text><input id="device-ip" v-model="form.ip" placeholder="192.168.1.20" maxlength="15" /></view>
            <view class="field">
              <text>控制协议</text>
              <!-- #ifdef MP-WEIXIN -->
              <picker mode="selector" :range="visibleProtocols" range-key="label" :value="protocolIndex"
                :disabled="submitting" @change="selectPickerProtocol">
                <view class="picker"><text>{{ protocolLabel }}</text><Icon name="down" :size="17" /></view>
              </picker>
              <!-- #endif -->
              <!-- #ifndef MP-WEIXIN -->
              <button role="button" tabindex="0" class="picker" :aria-expanded="choosingProtocol" :disabled="submitting" @click="choosingProtocol = !choosingProtocol">
                {{ protocolLabel }}<Icon name="down" :size="17" />
              </button>
              <view v-if="choosingProtocol" class="protocol-choices">
                <button v-for="item in visibleProtocols" :key="item.id" role="button" tabindex="0" class="protocol-choice"
                  :class="{ chosen: item.id === form.protocol }" :aria-pressed="item.id === form.protocol" :disabled="submitting"
                  @click="selectProtocol(item.id)">{{ item.label }}</button>
              </view>
              <!-- #endif -->
              <text class="muted">{{ choice.mode }}</text>
              <text v-if="brandProfile.hint" class="muted">{{ brandProfile.hint }}</text>
            </view>
            <view v-if="form.protocol === 'sony'" class="field"><text>电视预共享密钥（PSK）</text><input v-model="form.secret" password placeholder="在 BRAVIA 的 IP 控制设置中配置" maxlength="80" /></view>
            <view v-if="form.protocol === 'adb'" class="field"><text>已授权的 ADB 连接端口</text><input v-model="form.port" type="number" maxlength="5" /><text class="muted">需先在电视上授权电脑。填写电脑显示的连接端口，配对端口不能用于遥控。电脑上运行「启动已授权电视工具.cmd」。</text></view>
            <button role="button" tabindex="0" class="btn primary full" :disabled="submitting" @click="submitDevice">{{ submitting ? '正在识别电视…' : '连接电视' }}</button>
          </template>

          <template v-else-if="panel === 'rescue'">
            <view class="guide-step"><text class="row-title">1 · 先让电视开机联网</text><text class="muted">用机身电源键开机。电视和手机连同一家庭网络。未联网时，可尝试网线或电视支持的 USB 键鼠。iPhone 需允许微信访问本地网络。</text></view>
            <view class="guide-step"><text class="row-title">2 · 先用普通遥控</text><text class="muted">搜索电视或手动输入 IP。电视已开放遥控且允许连接时，可直接使用方向键。仅支持 DLNA 音量的设备不能进入设置。</text></view>
            <view class="guide-step"><text class="row-title">3 · 需要调试时再授权</text><text class="muted">用电视设置键或从主页进入设置，查看开发者选项里的无线调试或厂商提供的 ADB 调试。如果电视要求确认，请使用机身按键、USB 键鼠或备用遥控器。只授权自己的电脑，用完关闭调试。</text></view>
            <button role="button" tabindex="0" v-if="!demo && supports('settings')" class="btn primary full" @click="navigateTV('settings')">打开电视设置</button>
            <button role="button" tabindex="0" v-if="!demo && supports('home')" class="btn subtle full" @click="navigateTV('home')">从电视主页找设置</button>
            <template v-if="demo || !supports('home')">
              <button role="button" tabindex="0" class="btn primary full" @click="rescueSearch">查找可用的电视</button>
              <button role="button" tabindex="0" class="btn subtle full" @click="manual()">输入电视 IP</button>
            </template>
          </template>
          <template v-else-if="panel === 'terminal' && canDiagnose">
            <text class="row-title">{{ title }} · {{ current?.ip }}</text>
            <text class="muted">只读诊断。选择指令查看当前电视的返回值，关闭后清空。完整交互终端请在已授权电脑打开「电视本机终端.cmd」。</text>
            <view class="diagnostic-choices">
              <button role="button" tabindex="0" v-for="id in diagnosticIds" :key="id" class="btn subtle" :disabled="terminalBusy" @click="runDiagnostic(id)">{{ diagnostics[id].title }}</button>
            </view>
            <text class="terminal-output" role="status" selectable>{{ terminalText || '$ 请选择上方指令' }}{{ terminalBusy ? '读取中…' : '' }}</text>
          </template>
          <template v-else-if="panel === 'gateway'">
            <view v-if="gatewayTarget" class="guide-step">
              <text class="row-title">{{ protocols[gatewayTarget.protocol].label }} · {{ gatewayTarget.ip }}</text>
              <text v-if="gatewayTarget.protocol === 'adb'" class="muted">网关授权码不能替代电视的首次授权。没授权过电脑时，请先尝试普通遥控。</text>
              <text v-else-if="gatewayTarget.protocol === 'android'" class="muted">V2 遥控无需开启 ADB。先授权电脑网关，再按提示输入电视上的配对码。</text>
              <button v-if="!browserClient" role="button" tabindex="0" class="text-button" :disabled="submitting" @click="tryAnotherMethod(gatewayTarget)">返回按品牌连接</button>
            </view>
            <text class="muted">在同一家庭网络的 Windows 电脑上解压网关包，双击「启动手机遥控.cmd」。填写窗口显示的地址和一次性授权码。</text>
            <text v-if="ios" class="muted">{{ iosLocalNetworkHint }}</text>
            <view class="field"><text>网关地址（含端口）</text><input id="gateway-address" v-model="gatewayForm.address" placeholder="192.168.1.8:5383" maxlength="35" /></view>
            <view class="field"><text>网关授权码</text><input id="gateway-code" v-model="gatewayForm.code" placeholder="8 位字母或数字" maxlength="8" /></view>
            <button role="button" tabindex="0" v-if="canScanQR" class="text-button" @click="scanGatewayQR"><Icon name="scan" :size="17" /> 扫描网关二维码</button>
            <button role="button" tabindex="0" class="btn primary full" :disabled="submitting" @click="authorize">{{ submitting ? '正在授权…' : '授权网关' }}</button>
          </template>

          <template v-else-if="panel === 'pair'">
            <text class="muted">查看电视屏幕并输入 6 位验证码。电视要求确认时，可尝试用机身按键或 USB 键盘操作。</text>
            <view class="field"><text>电视验证码</text><input v-model="code" placeholder="6 位十六进制字符" maxlength="6" /></view>
            <button role="button" tabindex="0" class="btn primary full" :disabled="submitting" @click="submitPair">{{ submitting ? '正在配对…' : '完成配对' }}</button>
          </template>

          <template v-else-if="panel === 'diagnostics'">
            <view v-for="item in diag" :key="item.title" class="diagnostic-row"><text class="row-title">{{ item.title }}</text><text class="muted">{{ item.detail }}</text></view>
            <view class="actions"><button role="button" tabindex="0" class="btn subtle" @click="diagnose">重新检测</button><button role="button" tabindex="0" class="btn primary" @click="copyDiagnostics">复制脱敏日志</button></view>
          </template>

          <template v-else-if="panel === 'manage' && selected">
            <text class="muted">{{ selected.name }} · {{ selected.ip }} · {{ protocols[selected.protocol].label }}</text>
            <button role="button" tabindex="0" v-if="selected.protocol !== 'dlna'" class="btn subtle full" @click="manual(selected)">编辑名称和 IP</button>
            <text v-else class="muted">地址变化时请移除此记录并重新搜索。</text>
            <button role="button" tabindex="0" class="btn subtle full" @click="setDefault">{{ preferences.defaultId === selected.id ? '取消默认设备' : '设为默认设备' }}</button>
            <button role="button" tabindex="0" v-if="selected.protocol === 'android' || hasTvApprovalPrompt(selected.protocol)" class="btn subtle full" @click="rePair">重新配对</button>
            <button role="button" tabindex="0" class="btn danger full" @click="remove">删除设备</button>
          </template>

          <template v-else-if="panel === 'numbers'">
            <view class="numbers"><RemoteKey v-for="key in digits" :key="key" :code="key" :label="key" :disabled="!supports(key)" @send="remote.tap" /></view>
          </template>

          <template v-else-if="panel === 'media'">
            <view class="numbers"><RemoteKey v-for="key in extraKeys" :key="key" :code="key" :label="keyLabels[key]" :disabled="!supports(key)" @send="remote.tap" /></view>
          </template>

          <template v-else-if="panel === 'compatibility'">
            <text class="muted">同一品牌可能使用多种协议。以下能力已实现，具体电视型号需用真机确认。</text>
            <view v-for="[key, spec] in protocolEntries" :key="key" class="diagnostic-row"><text class="row-title">{{ spec.label }}</text><text class="muted">{{ spec.mode }} · 端口 {{ spec.port }}</text></view>
          </template>

          <template v-else-if="panel === 'privacy'">
            <text class="muted">搜索时识别局域网播放设备。保存 DLNA 设备时会保留其本地服务地址。使用电视诊断终端时，仅按你的选择通过电脑网关读取电视信息，结果不会写入本地记录。</text>
            <text class="muted">无需注册和登录。设备地址、名称和偏好存储在本机。网关配对凭据只保存在运行网关的电脑上。电视控制请求只发往你选定的局域网设备或网关。</text>
            <text class="muted">可在设备管理中删除保存的电视。复制诊断日志时会省略完整地址和授权信息。</text>
          </template>
          <text v-if="error" class="form-error" role="alert">{{ error }}</text>
        </view>
      </view>
    </view>
  </view>
</template>

<style lang="scss" src="./index.scss"></style>
