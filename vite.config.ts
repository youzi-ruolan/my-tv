import { defineConfig } from 'vite'
import uni from '@dcloudio/vite-plugin-uni'

const plugin = typeof uni === 'function' ? uni : (uni as { default: typeof uni }).default
export default defineConfig({
  plugins: [plugin()],
  define: { __ROKU_ENABLED__: JSON.stringify(process.env.UNI_PLATFORM !== 'mp-weixin') },
})
