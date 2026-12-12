import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cp, mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import process from 'node:process'
import { dirname, join, resolve } from 'node:path'
import { build } from 'vite'

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Please build on Windows x64.')
const root = process.cwd()
const staging = await mkdtemp(join(tmpdir(), 'uniremote-release-'))
const output = resolve('dist/UniRemote-Windows-x64.zip')
const temporaryZip = output + '.' + randomUUID() + '.tmp'
const runtime = ['fastify', '@fastify/websocket', 'bonjour-service', 'qrcode', 'protobufjs', 'node-forge', 'ws', '@noble/ciphers']
try {
  const dependencies = {}
  for (const name of runtime) {
    const pkg = JSON.parse(await readFile(join(root, 'node_modules', name, 'package.json'), 'utf8'))
    dependencies[name] = pkg.version
  }
  await writeFile(join(staging, 'package.json'), JSON.stringify({ name: 'uniremote-gateway', private: true, dependencies }))
  const npm = join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
  execFileSync(process.execPath, [npm, 'install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: staging, stdio: 'inherit' })
  await build({ configFile: false, publicDir: false, ssr: { external: runtime }, build: {
    ssr: 'gateway/server.ts', outDir: staging, emptyOutDir: false, copyPublicDir: false,
    rollupOptions: { output: { entryFileNames: 'gateway.mjs' } },
  } })
  await cp(process.execPath, join(staging, 'node.exe'))
  await cp(join(dirname(process.execPath), 'LICENSE'), join(staging, 'NODE-LICENSE.txt'))
  await cp(join(root, 'dist/build/h5'), join(staging, 'dist/build/h5'), { recursive: true })
  await cp(join(root, 'scripts/portable-start.cmd'), join(staging, '启动手机遥控.cmd'))
  await cp(join(root, 'scripts/portable-adb.cmd'), join(staging, '启动已授权电视工具.cmd'))
  await cp(join(root, 'scripts/tv-terminal.cmd'), join(staging, '电视本机终端.cmd'))
  await cp(join(root, 'scripts/tv-terminal.mjs'), join(staging, 'tv-terminal.mjs'))
  await writeFile(join(staging, '使用说明.txt'), '\uFEFF' + [
    '极简遥控 Windows x64 家庭网关', '',
    '解压整个文件夹，双击“启动手机遥控.cmd”，保留打开的终端。',
    '手机与电脑连接同一家庭 Wi-Fi。用手机相机扫描终端二维码打开遥控网页，微信小程序也可以扫描同一个码填写网关地址。',
    '进入“局域网网关”，填写终端显示的地址和一次性授权码。Android TV 首次连接需输入验证码，三星 Tizen 和 LG webOS 首次连接需在电视上选择允许。',
    '终端输入 code 获取新授权码，输入 revoke 撤销会话。按 Ctrl+C 停止服务。',
    '配对证书按 Windows 用户保存在本机 LocalAppData 下的 UniRemote 文件夹。',
    '可选 ADB 需另装最新版 Android SDK Platform-Tools，将 adb 加入 PATH，在电视上授权电脑并连接电视 IP 与端口。',
    '关闭普通网关后，双击“启动已授权电视工具.cmd”并确认，授权该网关的用户可使用遥控按键和六项只读诊断。仅在可信家庭网络开启。',
    '“电视本机终端.cmd”只在当前电脑操作已授权设备，输入 exit 退出。请核对电视地址，不要执行来源不明的脚本。',
  ].join('\r\n'))
  await mkdir(dirname(output), { recursive: true })
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:UNIREMOTE_STAGE, $env:UNIREMOTE_ARCHIVE, [IO.Compression.CompressionLevel]::Optimal, $false, [Text.Encoding]::UTF8)"],
    { env: { ...process.env, UNIREMOTE_STAGE: staging, UNIREMOTE_ARCHIVE: temporaryZip }, stdio: 'inherit' })
  const { rename } = await import('node:fs/promises')
  await rename(temporaryZip, output)
  process.stdout.write(output + '\n')
} finally {
  await rm(staging, { recursive: true, force: true })
  await rm(temporaryZip, { force: true })
}
