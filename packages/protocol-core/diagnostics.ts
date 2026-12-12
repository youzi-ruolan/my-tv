// These identifiers, never user-supplied shell text, cross the LAN.
export const diagnostics = {
  model: { title: '电视型号', command: 'getprop ro.product.model' },
  version: { title: '安卓版本', command: 'getprop ro.build.version.release' },
  cpu: { title: '处理器架构', command: 'getprop ro.product.cpu.abi' },
  screen: { title: '屏幕尺寸', command: 'wm size' },
  storage: { title: '存储空间', command: 'df -h /data' },
  uptime: { title: '运行时间', command: 'uptime' },
} as const
export type Diagnostic = keyof typeof diagnostics
export const isDiagnostic = (key: unknown): key is Diagnostic =>
  typeof key === 'string' && Object.prototype.hasOwnProperty.call(diagnostics, key)
