import { expect, test } from '@playwright/test'
import { createGateway } from '../gateway/server'
import { deviceId } from '../packages/protocol-core'

let gateway: Awaited<ReturnType<typeof createGateway>>
let url: string
let commands: string[]
let requests: string[]
let offlineRokuIPs: Set<string>
let adbCalls: string[][]
const ip = '192.168.1.20'
const googleTVIP = '192.168.1.22'
test.beforeEach(async () => {
  commands = []
  requests = []
  offlineRokuIPs = new Set([googleTVIP])
  adbCalls = []
  gateway = await createGateway({
    adb: true,
    adbRunner: async args => {
      adbCalls.push(args)
      if (args[0] === 'devices') return ip + ':5555 device transport_id:5'
      return 'Test TV'
    },
    authCode: 'A123ABCD',
    tvHttp: async target => {
      requests.push(target)
      if (target.endsWith('/query/device-info') && offlineRokuIPs.has(new URL(target).hostname)) return { status: 404, text: '' }
      if (target.endsWith('getVolum')) return { status: 200, text: JSON.stringify({ data: JSON.stringify({ volum: 21 }) }) }
      if (target.endsWith('/query/device-info')) return { status: 200, text: '<device-info><is-tv>true</is-tv></device-info>' }
      commands.push(target)
      return { status: 200, text: '{"status":0}' }
    },
  })
  url = await gateway.app.listen({ host: '127.0.0.1', port: 0 })
})
test.afterEach(async () => {
  // Each test owns its server. Close Chromium preconnects as well as idle HTTP sockets.
  const closing = gateway.app.close()
  gateway.app.server.closeAllConnections()
  await closing
})

test('guides a user without a remote through eight brand choices and Xiaomi home', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(url)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.getByRole('button', { name: /遥控器丢了怎么办/ }).click()
  await expect(page.getByText(/机身电源键/)).toBeVisible()
  await expect(button('打开电视设置')).toHaveCount(0)
  await button('输入电视 IP').click()
  const form = page.getByRole('dialog')
  await form.locator('#device-ip input').fill(ip)
  for (const brand of ['创维', '酷开', '海信', 'Vidda', 'TCL', '雷鸟', '小米', 'Redmi']) {
    await button(brand).click()
    await expect(button(brand)).toHaveAttribute('aria-pressed', 'true')
    await expect(form.locator('#device-ip input')).toHaveValue(ip)
    if (['小米', 'Redmi'].includes(brand)) await expect(form.locator('.picker')).toHaveText('小米 · 旧版 HTTP')
    if (['TCL', '雷鸟'].includes(brand)) await expect(form.locator('.picker')).toHaveText('TCL+ · 局域网遥控')
  }
  expect(await form.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await button('连接电视').click()
  await page.locator('#gateway-code input').fill(gateway.code)
  await button('授权网关').click()
  await expect(page.getByText('Redmi电视', { exact: true })).toBeVisible()
  await button('设置与授权帮助').click()
  await expect(button('打开电视设置')).toHaveCount(0)
  await button('从电视主页找设置').click()
  await expect.poll(() => commands[0]).toContain('keycode=home')
  await expect(button('电视诊断终端')).toHaveCount(0)
})

test('opens TV settings and shows only preset ADB diagnostics, cleared on close', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(url)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('手动添加').click()
  await button('酷开').click()
  await page.locator('.picker').click()
  await button('已授权 ADB').click()
  await page.locator('#device-ip input').fill(ip)
  await button('连接电视').click()
  await page.locator('#gateway-code input').fill(gateway.code)
  await button('授权网关').click()
  await button('设置与授权帮助').click()
  await button('打开电视设置').click()
  await expect.poll(() => adbCalls[1]).toEqual(['-t', '5', 'shell', 'input', 'keyevent', '176'])
  await button('电视诊断终端').click()
  await expect(page.getByRole('dialog').locator('input')).toHaveCount(0)
  await button('电视型号').click()
  await expect(page.locator('.terminal-output')).toContainText('Test TV')
  await button('关闭').click()
  await button('电视诊断终端').click()
  await expect(page.locator('.terminal-output')).not.toContainText('Test TV')
  await button('关闭').click()
  await button('断开连接').click()
  await expect(button('电视诊断终端')).toHaveCount(0)
})

test('recovers from expired pairing at the same IP without retrying ADB or mixing in another TV', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.route('**/api/discovery/start', route => route.fulfill({
    json: { devices: [
      { id: deviceId(ip, 'android'), protocol: 'android', ip, name: '安卓电视' },
      { id: deviceId(ip, 'mitv'), protocol: 'mitv', ip, name: '小米直连' },
      { id: deviceId(googleTVIP, 'tcl'), protocol: 'tcl', ip: googleTVIP, name: '卧室电视' },
    ] },
  }))
  await page.route('**/api/devices/probe', route => route.request().postDataJSON().protocol === 'android'
    ? route.fulfill({ json: { status: 'pairing' } }) : route.continue())
  await page.route('**/api/devices/*/pair', route => route.fulfill({ status: 401, json: { code: 'session' } }))
  await page.goto(url)
  await button('搜索电视').click()
  await page.locator('#gateway-code input').fill(gateway.code)
  await button('授权网关').click()
  await page.getByText('安卓电视', { exact: true }).click()
  await page.getByRole('dialog').locator('input[maxlength="6"]').fill('ABC123')
  await button('完成配对').click()
  await expect(page.getByRole('alert')).toContainText('网关授权已到期')
  await expect(page.locator('.dpad')).toHaveCount(0)
  await expect(button('TCL+ 局域网')).toHaveCount(0)
  await button('按品牌连接').click()
  await expect(page.locator('#device-ip input')).toHaveValue(ip)
  await button('关闭').click()
  await button('小米 HTTP').click()
  await page.locator('#gateway-code input').fill(gateway.renew())
  await button('授权网关').click()
  await expect(page.getByText('已建立连接', { exact: true }).first()).toBeVisible()
  expect(commands).toHaveLength(0)
  await button('主页').click()
  await expect.poll(() => commands).toEqual(['http://' + ip + ':6095/controller?action=keyevent&keycode=home'])
  expect(adbCalls).toHaveLength(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

test('uses the demo remote, holds volume and persists theme', async ({ page }) => {
  await page.goto(url)
  await expect(page.getByText('查找附近的电视', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: /试用遥控器/ }).click()
  await expect(page.getByText('演示模式', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '确认', exact: true }).click()
  await expect(page.getByText('演示按键 · 确认', { exact: true })).toBeVisible()
  const volume = page.getByRole('button', { name: '增大音量', exact: true })
  const volumeLabel = page.locator('.simulated-screen').getByText(/^音量 \d+$/)
  await volume.hover()
  await page.mouse.down()
  await expect.poll(async () => (await volumeLabel.innerText()).match(/\d+/)?.[0]).not.toBe('28')
  await page.mouse.up()
  const stopped = await volumeLabel.innerText()
  await page.waitForTimeout(400)
  await expect(volumeLabel).toHaveText(stopped)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '深色', exact: true }).click()
  await expect(page.locator('.app-shell')).toHaveClass(/dark/)
  await page.reload()
  await expect(page.locator('.app-shell')).toHaveClass(/dark/)
})

test('validates manual input and sends a real gateway command to a mock TV', async ({ page }) => {
  await page.goto(url)
  await page.getByRole('button', { name: /局域网网关/ }).click()
  await page.locator('#gateway-address input').fill(url.replace('http://', ''))
  await page.locator('#gateway-code input').fill(gateway.code)
  await page.getByRole('button', { name: '授权网关', exact: true }).click()
  await expect(page.getByText('网关已授权，可以搜索或连接电视。')).toBeVisible()

  await page.getByRole('button', { name: '手动添加', exact: true }).click()
  await page.locator('#device-name input').fill('测试电视')
  await page.locator('#device-ip input').fill('8.8.8.8')
  await page.getByRole('button', { name: '连接电视', exact: true }).click()
  await expect(page.getByText(/请输入电视的局域网 IPv4/)).toBeVisible()
  await page.locator('#device-ip input').fill(ip)
  await page.getByRole('button', { name: '连接电视', exact: true }).click()
  await expect(page.getByText('已建立连接', { exact: true }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: '静音', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '确认', exact: true }).click()
  await expect(page.getByText('指令已发送 · 确认', { exact: true })).toBeVisible()
  expect(commands).toEqual(['http://' + ip + ':6095/controller?action=keyevent&keycode=enter'])
  await page.getByRole('button', { name: '断开连接', exact: true }).click()
  await expect(page.getByText('还没有连接电视', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '选择电视', exact: true }).click()
  await page.getByText('测试电视', { exact: true }).click()
  await expect(page.getByText('已建立连接', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: '切换电视', exact: true }).click()
  await expect(page.getByText('测试电视', { exact: true })).toBeVisible()
})

test('renders phone layout without horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(url)
  await expect(page.getByRole('button', { name: '搜索电视', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.getByRole('button', { name: '遥控器', exact: true }).click()
  await expect(page.getByText('还没有连接电视', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '试用遥控器', exact: true }).click()
  const confirm = page.getByRole('button', { name: '确认', exact: true })
  await expect(confirm).toBeVisible()
  await expect(confirm).toHaveCSS('border-radius', '50%')
  const box = await confirm.boundingBox()
  expect(box?.width).toBe(box?.height)
  expect(box?.width).toBeGreaterThanOrEqual(64)
  await confirm.click()
  await expect(page.getByText('演示按键 · 确认', { exact: true })).toBeVisible()
  for (const name of ['上', '左', '右', '下', '减小音量', '上一频道', '播放 / 暂停']) {
    const key = page.getByRole('button', { name, exact: true })
    await key.click()
    await expect(page.getByText('演示按键 · ' + name, { exact: true })).toBeVisible()
  }
  await page.getByRole('button', { name: '静音', exact: true }).click()
  await expect(page.locator('.remote-feedback-value')).toHaveText('已静音')
  await page.getByRole('button', { name: '电源', exact: true }).click()
  await expect(page.locator('.remote-feedback-value')).toHaveText('已关机')
  await page.getByRole('button', { name: '数字', exact: true }).click()
  await page.getByRole('button', { name: '7', exact: true }).click()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.getByText('演示按键 · 7', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '更多', exact: true }).click()
  await page.getByRole('button', { name: '信号源', exact: true }).click()
  await expect(page.getByText('演示按键 · 信号源', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '电视设置', exact: true }).click()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.getByText('演示按键 · 电视设置', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('returns to the same TV after first-time gateway enrollment', async ({ page }) => {
  await page.goto(url)
  await page.getByRole('button', { name: '手动添加', exact: true }).click()
  await page.locator('#device-name input').fill('客厅小米')
  await page.locator('#device-ip input').fill(ip)
  await page.getByRole('button', { name: '连接电视', exact: true }).click()
  await expect(page.locator('#gateway-address input')).toHaveValue(new URL(url).host)
  await page.locator('#gateway-code input').fill(gateway.code)
  await page.getByRole('button', { name: '授权网关', exact: true }).click()
  await expect(page.getByText('客厅小米', { exact: true })).toBeVisible()
  await expect(page.getByText('连接时音量 21', { exact: true })).toBeVisible()
  expect(commands).toEqual([])
  await page.getByRole('button', { name: '返回', exact: true }).click()
  await expect(page.getByText('指令已发送 · 返回', { exact: true })).toBeVisible()
  expect(commands).toEqual(['http://' + ip + ':6095/controller?action=keyevent&keycode=back'])
})

test('keeps manual TV inputs when opening and changing protocols on a small screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(url)
  await page.getByRole('button', { name: '手动添加', exact: true }).click()
  const form = page.getByRole('dialog', { name: '手动添加电视' })
  const name = form.locator('#device-name input')
  const address = form.locator('#device-ip input')
  await name.fill('客厅电视')
  await address.fill(ip)
  const picker = form.locator('.picker')
  await picker.locator('.icon').click()
  await expect(picker).toHaveAttribute('aria-expanded', 'true')
  await form.getByRole('button', { name: '索尼 · BRAVIA', exact: true }).click()
  await expect(form.getByText('电视预共享密钥（PSK）')).toBeVisible()
  await expect(picker).toHaveAttribute('aria-expanded', 'false')
  await form.getByRole('button', { name: 'TCL', exact: true }).click()
  await expect(picker).toHaveText('TCL+ · 局域网遥控')
  await picker.locator('.icon').click()
  await expect(form.getByRole('button', { name: '索尼 · BRAVIA', exact: true })).toHaveCount(0)
  await form.getByRole('button', { name: 'Roku TV · ECP', exact: true }).click()
  await expect(picker).toHaveText('Roku TV · ECP')
  await expect(name).toHaveValue('客厅电视')
  await expect(address).toHaveValue(ip)
  await form.getByRole('button', { name: '连接电视', exact: true }).click()
  await page.locator('#gateway-code input').fill(gateway.code)
  await page.getByRole('button', { name: '授权网关', exact: true }).click()
  await expect(page.getByText('客厅电视', { exact: true })).toBeVisible()
  expect(requests).toEqual(['http://' + ip + ':8060/query/device-info'])

  await page.getByRole('button', { name: '设备', exact: true }).click()
  await page.getByRole('button', { name: '手动添加电视', exact: true }).click()
  await page.locator('.modal-backdrop').click({ position: { x: 5, y: 5 } })
  await expect(form).toHaveCount(0)
})

for (const protocol of ['roku', 'android'] as const) {
  test('replaces the saved ' + protocol + ' address only after a successful connection', async ({ page }) => {
    const previous = { id: deviceId(ip, protocol), name: '客厅电视', ip, protocol }
    const newIP = googleTVIP
    await page.addInitScript(device => {
      localStorage.setItem('uniremote.preferences', JSON.stringify({ type: 'object', data: {
        version: 1, devices: [device], defaultId: device.id, lastId: device.id,
      } }))
    }, previous)
    if (protocol === 'android') {
      await page.route('**/api/devices/probe', async route => {
        expect(route.request().postDataJSON()).toMatchObject({ ip: newIP, protocol: 'android' })
        await route.fulfill({ json: { status: 'pairing' } })
      })
      await page.route('**/api/devices/*/pair', async route => {
        if (route.request().postDataJSON().code !== 'ABC123') {
          await route.fulfill({ status: 401, json: { message: '验证码不正确' } })
          return
        }
        await route.fulfill({ json: { status: 'connected', capabilities: { keys: ['ok'] } } })
      })
    }

    await page.goto(url)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const edit = async () => {
      await button('管理 客厅电视').click()
      await button('编辑名称和 IP').click()
      await page.locator('#device-name input').fill('新的客厅电视')
      await page.locator('#device-ip input').fill(newIP)
      await button('连接电视').click()
    }
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('uniremote.preferences')!).data)
    await edit()
    await page.locator('#gateway-code input').fill(gateway.code)
    await button('授权网关').click()

    const pairingDialog = page.getByRole('dialog', { name: '输入电视验证码' })
    if (protocol === 'android') {
      await expect(pairingDialog).toBeVisible()
      await pairingDialog.locator('input[maxlength="6"]').fill('000000')
      await button('完成配对').click()
      await expect(pairingDialog.getByRole('alert')).toContainText('验证码不正确')
    } else {
      await expect(page.getByText('连接失败', { exact: true }).first()).toBeVisible()
    }
    expect(await saved()).toMatchObject({ devices: [previous], defaultId: previous.id, lastId: previous.id })

    if (protocol === 'android') {
      await pairingDialog.getByRole('button', { name: '关闭', exact: true }).click()
      await button('设备').click()
      await expect(page.locator('.device-action')).toContainText(ip)
      await edit()
      await pairingDialog.locator('input[maxlength="6"]').fill('ABC123')
      await button('完成配对').click()
    } else {
      offlineRokuIPs.delete(newIP)
      await button('重新连接').click()
    }
    await expect(page.getByText('已建立连接', { exact: true }).first()).toBeVisible()
    const newId = deviceId(newIP, protocol)
    expect(await saved()).toMatchObject({
      devices: [{ id: newId, ip: newIP, name: '新的客厅电视', protocol }], defaultId: newId, lastId: newId,
    })
  })
}

for (const [brand, hint] of [['海信', /电视主页显示 VIDAA/], ['TCL', /Fire TV 暂待适配/]] as const) {
  test('onboards ' + brand + ' Roku and sends Select', async ({ page }) => {
    await page.goto(url)
    await page.getByRole('button', { name: '手动添加', exact: true }).click()
    await page.getByRole('button', { name: brand, exact: true }).click()
    await expect(page.getByText(hint)).toBeVisible()
    if (brand === 'TCL') {
      await page.locator('.picker').click()
      await page.getByRole('button', { name: '自动识别 · TCL', exact: true }).click()
    }
    await page.locator('#device-ip input').fill(ip)
    await page.getByRole('button', { name: '连接电视', exact: true }).click()
    await page.locator('#gateway-code input').fill(gateway.code)
    await page.getByRole('button', { name: '授权网关', exact: true }).click()
    await expect(page.getByText(brand + '电视', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '确认', exact: true }).click()
    await expect(page.getByText('指令已发送 · 确认', { exact: true })).toBeVisible()
    expect(commands).toEqual(['http://' + ip + ':8060/keypress/Select'])
    expect(requests).toEqual([
      'http://' + ip + ':8060/query/device-info',
      'http://' + ip + ':8060/query/device-info',
      'http://' + ip + ':8060/keypress/Select',
    ])
  })
}

for (const brand of ['TCL', '海信']) {
  test('identifies ' + brand + ' Google TV only when Android discovery returns its exact IP', async ({ page }) => {
    let advertisedIP = '192.168.1.21'
    await page.route('**/api/discovery/start', route => route.fulfill({
      json: { devices: [{ id: 'android:' + advertisedIP, protocol: 'android', ip: advertisedIP, name: 'Google TV' }] },
    }))
    let probed = false
    await page.route('**/api/devices/probe', async route => {
      expect(route.request().postDataJSON()).toMatchObject({ ip: googleTVIP, protocol: 'android' })
      probed = true
      await route.fulfill({ json: { status: 'pairing' } })
    })
    await page.goto(url)
    await page.getByRole('button', { name: '手动添加', exact: true }).click()
    await page.getByRole('button', { name: brand, exact: true }).click()
    if (brand === 'TCL') {
      await page.locator('.picker').click()
      await page.getByRole('button', { name: '自动识别 · TCL', exact: true }).click()
    }
    await page.locator('#device-ip input').fill(googleTVIP)
    await page.getByRole('button', { name: '连接电视', exact: true }).click()
    await page.locator('#gateway-code input').fill(gateway.code)
    await page.getByRole('button', { name: '授权网关', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Google TV')
    expect(probed).toBe(false)
    advertisedIP = googleTVIP
    await page.getByRole('button', { name: '连接电视', exact: true }).click()
    await expect(page.getByRole('dialog', { name: '输入电视验证码' })).toBeVisible()
    expect(probed).toBe(true)
    expect(requests).toEqual(Array(2).fill('http://' + googleTVIP + ':8060/query/device-info'))
  })
}

for (const brand of ['创维', '雷鸟']) {
  test('pairs ' + brand + ' through Android V2 and sends OK', async ({ page }) => {
    await page.route('**/api/devices/probe', async route => {
      expect(route.request().postDataJSON()).toMatchObject({ ip, protocol: 'android' })
      await route.fulfill({ json: { status: 'pairing' } })
    })
    await page.route('**/api/devices/*/pair', async route => {
      expect(route.request().postDataJSON()).toMatchObject({ code: 'ABC123' })
      await route.fulfill({ json: { status: 'connected', capabilities: { keys: ['ok'] } } })
    })
    await page.route('**/api/devices/*/keys', async route => {
      expect(route.request().postDataJSON()).toEqual({ key: 'ok' })
      await route.fulfill({ json: { status: 'sent' } })
    })
    await page.goto(url)
    await page.getByRole('button', { name: '手动添加', exact: true }).click()
    await page.getByRole('button', { name: brand, exact: true }).click()
    await page.locator('.picker').click()
    await expect(page.getByRole('button', { name: '已授权 ADB', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '安卓 / Google TV · V2', exact: true }).last().click()
    await page.locator('#device-ip input').fill(ip)
    await page.getByRole('button', { name: '连接电视', exact: true }).click()
    await page.locator('#gateway-code input').fill(gateway.code)
    await page.getByRole('button', { name: '授权网关', exact: true }).click()
    await page.locator('input[maxlength="6"]').fill('abc123')
    await page.getByRole('button', { name: '完成配对', exact: true }).click()
    await expect(page.getByText(brand + '电视', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '确认', exact: true }).click()
    await expect(page.getByText('指令已发送 · 确认', { exact: true })).toBeVisible()
  })
}
