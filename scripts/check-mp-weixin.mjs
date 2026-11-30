import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import process from 'node:process'

const build = resolve('dist/build/mp-weixin')
const devtools = [
  process.env.WECHAT_DEVTOOLS_PATH,
  ...[process.env['ProgramFiles(x86)'], process.env.ProgramFiles]
    .filter(Boolean)
    .map(base => join(base, 'Tencent', '微信web开发者工具')),
].filter(Boolean)
const compilerDir = devtools
  .map(base => join(base, 'resources', 'app.asar.unpacked', 'node_modules', 'wcc-exec'))
  .find(path => existsSync(join(path, 'wcsc.exe')) && existsSync(join(path, 'wcc.exe')))

if (!compilerDir) throw new Error('Set WECHAT_DEVTOOLS_PATH to the Windows WeChat DevTools installation folder.')
if (!existsSync(join(build, 'app.json'))) throw new Error('Run pnpm build:mp-weixin first.')

const files = readdirSync(build, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => './' + relative(build, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
  .sort()
const styles = files.filter(file => file.endsWith('.wxss'))
const templates = files.filter(file => file.endsWith('.wxml'))
if (!styles.length || !templates.length) throw new Error('Build output is missing WXSS or WXML files.')

function compile(name, args) {
  const result = spawnSync(join(compilerDir, name), args, {
    cwd: build,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || name + ' failed.')
}

compile('wcsc.exe', ['-lc', '-pc', String(styles.length), ...styles])
compile('wcc.exe', templates)
process.stdout.write(`WeChat DevTools compiled ${styles.length} WXSS and ${templates.length} WXML files.\n`)
