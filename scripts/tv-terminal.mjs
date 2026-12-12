import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { createInterface } from 'node:readline/promises'

// Interactive PC console only. This entry point is never imported by the gateway.
const adb = process.env.UNIREMOTE_ADB_PATH || 'adb'
const list = spawnSync(adb, ['devices', '-l'], { encoding: 'utf8', timeout: 5000 })
if (list.status !== 0) {
  process.stderr.write('请先安装 Android SDK Platform-Tools，并将 adb 加入 PATH。\n')
  process.exit(1)
}
const choices = []
for (const line of list.stdout.split(/\r?\n/)) {
  const [serial, status, ...fields] = line.trim().split(/\s+/)
  const id = fields.find(field => /^transport_id:[1-9]\d*$/.test(field))?.split(':')[1]
  if (status !== 'device' || !id || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)[\d.]+:\d+$/.test(serial)) continue
  choices.push({ id, serial })
  process.stdout.write(choices.length + '. ' + serial + '\n')
}
if (!choices.length) {
  process.stderr.write('未找到已授权的局域网电视。请先用最新版 Platform-Tools 连接自己的电视，在电视上确认授权。\n')
  process.exit(1)
}
const input = createInterface({ input: process.stdin, output: process.stdout })
const selected = choices[Number(await input.question('选择已授权的电视编号，回车取消：')) - 1]
const confirm = selected && await input.question('核对 ' + selected.serial + ' 是自己的电视。系统命令可能改变设备，输入 YES 进入本机 ADB 终端：')
input.close()
if (selected && confirm === 'YES') {
  process.stdout.write('使用 exit 退出电视终端。\n')
  process.exitCode = spawnSync(adb, ['-t', selected.id, 'shell'], { stdio: 'inherit' }).status ?? 1
}
