# 极简遥控 · UniRemote

同一 Wi‑Fi 下，用微信小程序或浏览器控制电视。不需要账号、广告服务或云服务器。电视需已开机联网，并且开放所选控制协议。

## 打开小程序

已构建的微信项目在 `dist/UniRemote-微信小程序.zip`。解压后在微信开发者工具导入包含 `project.config.json` 的目录。体验版使用自己的微信小程序 AppID。

## 手机马上试用

Windows x64 电脑解压 `dist/UniRemote-Windows-x64.zip`，双击「启动手机遥控.cmd」。这个包自带运行环境。手机与电脑连接同一家庭 Wi-Fi，用手机相机扫描窗口二维码打开网页，也可在小程序的「局域网网关」中扫码授权。便携包默认端口为 5383，网关窗口需保持打开。

微信小程序里，TCL 和雷鸟默认尝试 TCL+ 直连，适用于开启了兼容局域网遥控服务的固件。使用 Android TV 或 Google TV 时请手动选 V2。使用网页或网关协议时，先输入电脑窗口的 8 位授权码。小程序、电视、电脑网关应接入同一可信局域网。

「自动识别」优先匹配相同 IP 的发现记录，也可以读取小米旧版设备信息。选择海信或 TCL 后，仅尝试与品牌匹配的协议。已授权的网关可补充查找同 IP 的电视。手动选择协议可以跳过自动识别。微信构建已停用 Roku ECP。

## 从源码构建

使用 Node.js 22.13 或更新版本，以及 pnpm 10。

```powershell
pnpm install --frozen-lockfile
pnpm build:mp-weixin
pnpm check:mp-weixin
pnpm test:mp-weixin
```

在微信开发者工具导入 `dist/build/mp-weixin`。本地预览使用测试项目，手机预览和发布时在 `src/manifest.json` 的 `mp-weixin.appid` 配置自己的 AppID，然后重新构建。保留开发工具的 URL 校验。可先点击「试用遥控器」，检查按键界面和设置。

真实连接时，手机和电视接入同一个家庭网络。在「设备」搜索附近电视，也可以从电视网络设置或路由器设备表找到 IP，再手动添加。按电视实际系统及开放的协议选择。

| 电视或系统 | 入口 | 前置条件 |
| --- | --- | --- |
| TCL、雷鸟固件（试验性） | 搜索或手动添加 → TCL / 雷鸟 → TCL+ · 局域网遥控 | 电视提供兼容的 TCL+ 服务，小程序可直连。网页需 0.5.0 或更高版本网关 |
| 小米旧版固件 | 手动添加 → 小米 · 旧版 HTTP | 电视开放 6095 HTTP 服务 |
| Roku 设备 | 仅保留协议测试 | [Roku ECP 文档](https://developer.roku.com/dev/docs/external-control-api)明确限制第三方平台发送命令，不能作为公开发布卖点 |
| TCL / 雷鸟 Android TV 或 Google TV | 手动添加 → TCL 或雷鸟 → 安卓 / Google TV · V2 | 网关在线，电视开放 V2 遥控服务，首次输入电视验证码 |
| 索尼 BRAVIA | 手动添加 → 索尼 · BRAVIA | 在电视 IP 控制设置中配置 PSK，且机型支持 REST / IRCC |
| Android TV、Google TV | 搜索或手动添加 → 安卓 / Google TV · V2 | 网关在线，电视具备 Android TV Remote Service V2，首次输入电视验证码 |
| 三星 Tizen | 手动添加 → 三星 · Tizen | 0.3.0 网关在线，电视开放 8002 遥控服务，首次在电视上允许连接 |
| LG webOS | 搜索或手动添加 → LG · webOS | 0.4.0 网关在线，电视开放 3001 遥控服务，首次在电视上允许配对 |
| 创维 Android TV、Google TV | 手动添加 → 创维 → 安卓 / Google TV · V2 | 网关在线，电视开放 Remote Service V2，首次输入电视验证码 |
| 创维 A7M_EEB 等已授权 ADB 机型 | 手动添加 → 创维 → 已授权 ADB | 电脑端 ADB 已显示为 `device`，网关显式启用 ADB |
| 海信 Android TV / Google TV | 手动添加 → 海信 → 安卓 / Google TV · V2 | 需网关及 V2 服务。海信 VIDAA 原生协议尚未实现 |

上表列出代码实现覆盖范围。具体机型和微信客户端的验证状态见 [兼容性与真机清单](docs/compatibility.md) 和 [0.5.0 测试报告](docs/verification-0.5.0.md)。

## 局域网网关

Windows PowerShell 启动方式如下。在终端保留进程运行，手机与电脑使用同一 Wi‑Fi。

```powershell
$env:UNIREMOTE_HOST = '0.0.0.0'
pnpm dev:gateway
```

终端会列出网关地址和一次性授权码。在小程序打开「局域网网关」，填写地址和授权码。也可扫描终端二维码填入地址，授权码单独输入。终端输入 `code` 可生成新码，输入 `revoke` 撤销已有会话。不指定监听地址时只接受本机连接。请在自己控制的家庭局域网使用，并保持路由器端口转发关闭。

使用 V2 时，连接电视后会出现验证码输入框。已配对设备重连会复用电脑端证书。设备 IP 或证书变化时，确认电视身份后可从设备菜单重新配对。使用 ADB 时需另装 Android Platform Tools，先在电脑完成电视授权，再设置 `$env:UNIREMOTE_ADB = '1'` 启动网关。IP 和连接端口以本机 `adb devices` 为准。

## 电脑网页

```powershell
pnpm build:h5
pnpm dev:gateway
```

打开网关终端显示的网页地址，默认 [http://127.0.0.1:5373](http://127.0.0.1:5373)。网页支持演示，也可先授权同源网关后发送真实电视指令。移动端优先使用小程序，浏览器直连受电视跨域响应限制。

Windows 也可双击 `打开遥控器.cmd`。脚本在本机启动网关并打开网页，支持到「局域网网关」授权后连接真实电视。首次使用先安装依赖并构建 H5。

## 开发与部署

```powershell
pnpm dev:mp-weixin
pnpm dev:h5
pnpm typecheck
pnpm lint
pnpm test
pnpm build:mp-weixin
```

浏览器端到端测试需先运行 `pnpm build:h5`，再运行 `pnpm exec playwright install chromium` 和 `pnpm test:browser`。

Docker 网关可在 Linux 主机用 `docker build -t uniremote .` 构建，再用 `docker run --rm -it --network host -v uniremote-data:/data uniremote` 启动。使用桥接网络时需要映射 TCP 5373，组播发现取决于容器网络，可用手动地址连接。镜像默认关闭 ADB。

- [架构与控制协议](docs/architecture.md)
- [微信局域网技术可行性](docs/feasibility.md)
- [兼容性、已知限制与真机测试](docs/compatibility.md)
- [隐私说明与微信发布](docs/release.md)
