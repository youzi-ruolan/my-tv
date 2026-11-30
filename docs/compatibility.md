# 兼容性、已知限制与真机测试

| 型号或系统 | 预期协议 | 验证状态 |
| --- | --- | --- |
| 小米旧版 6095 固件 | 旧版 HTTP | HTTP 模拟测试，待小米真机 |
| 创维 A7M_EEB | 已授权 ADB，或机型开放 V2 时走 V2 | 需确认具体固件、授权状态，待真机 |
| 创维 Android TV / Google TV | 手动添加 → 创维 → 安卓 / Google TV · V2，使用网关 | TLS 配对和遥控模拟测试，待创维真机 |
| TCL Roku TV | 手动添加 → TCL → 自动识别或 Roku TV · ECP | 模拟测试覆盖识别、确认键和移动控制拒绝提示，待真机 |
| TCL / 雷鸟 Android TV 或 Google TV | 手动添加 → TCL 或雷鸟 → 安卓 / Google TV · V2 | 模拟测试覆盖 TCL 识别、雷鸟配对和发键，待真机 |
| TCL 雷鸟智屏 / 雷鸟厂商固件 | 按机型测试 V2 或电脑已授权的网络 ADB | 厂商原生遥控协议待适配，待确认具体固件 |
| TCL Fire TV | Fire TV 专用遥控协议 | 待适配 |
| Sony BRAVIA | REST + IRCC-IP（PSK）或 V2 | HTTP 模拟测试，待真机 |
| 海信 Roku TV | 手动添加 → 海信 → 自动识别或 Roku TV · ECP | 模拟连接和遥控通过，待海信真机 |
| 海信 Android TV / Google TV | 手动添加 → 海信 → 安卓 / Google TV · V2，使用网关 | TLS 配对和遥控模拟测试，待海信真机 |
| 海信 VIDAA | VIDAA 原生遥控 | 待适配 |
| 海尔、飞利浦、长虹、康佳 | 具体机型支持 V2 或已授权 ADB 时可测试通用适配 | 品牌级支持待验证 |
| 三星 Tizen | 8002 安全 WebSocket，通过网关 | 模拟测试覆盖授权、按键、重连与凭据变化，待真机 |
| LG webOS | 3001 安全 WebSocket，通过网关 | 模拟测试覆盖确认授权、方向键、音量、关机和重连，待真机 |
| 创维私有协议、小米 MiLink | 待开发 | 尚无实现 |

## 真机验收清单

- 记录电视型号、固件、协议、客户端系统、微信版本、小程序基础库版本及测试时间。
- iPhone 与 Android 各测一次体验版。确认同 Wi‑Fi、允许本地网络访问、发现或手动添加后显示真实连接状态。
- iPhone 在「设置 → 隐私与安全性 → 本地网络」为微信开启访问。搜不到时输入电视网络设置里的 IPv4 地址。使用网关期间保持电脑和电视开机、连在同一个家庭网络。
- 逐台验证方向、OK、主页、返回、音量、输入源及媒体键，记录电视实际响应。记录连接耗时与按键反馈，不将模拟结果当作真机数据。
- Android V2 测首次 PIN、错误 PIN、正确 PIN、重启网关后控制、IP 变更后的重新配对。
- 三星 Tizen 测电视端允许、拒绝、重新配对以及重启网关后继续遥控。记录电视型号和固件版本。
- LG webOS 测电视端允许、拒绝、方向键、音量和重新连接。记录实际指令响应及电视固件版本。
- TCL Roku TV 验证启用和关闭移动应用控制后的识别与按键反馈。TCL Google TV 从网关搜索与手动 IP 各测一次。雷鸟智屏记录实际固件提供的 V2 或网络 ADB，再实测其授权与发键。
- 断开 Wi‑Fi、电视休眠、拒绝 PSK 等场景需有可辨认反馈，恢复后无旧按键重放。
- 可选 ADB 测电脑端未经授权和已授权两种状态。网关仅在电脑端预先授权后允许发按键。

## 目前的限制

- 直接识别 IPv4。自动发现取决于电视广播、Wi‑Fi 和平台。小米旧版及索尼 PSK 设备建议手动输入 IP。
- Roku 官方文档对第三方平台发送 ECP 命令有限制。Roku 路径的验证目前限于本地模拟，公开发布前应确认该平台的使用条件。
- 暂未提供输入文字、应用列表与启动、触摸板、Wake-on-LAN 和持续同步音量。电源按键可能只能关机，支持状态因电视而异。
- Sony PSK 和网关登录令牌仅保存在内存中。Android 证书及三星、LG 电视签发的配对凭据保存在网关电脑上。家庭网关的 HTTP 会话需要使用可信局域网。

系统与协议资料见 [TCL 雷鸟智屏](https://www.tcl.com/cn/zh/leiniaoos)、[Roku ECP](https://developer.roku.com/dev/docs/external-control-api)、[Android TV Remote V2 开源实现](https://github.com/tronikos/androidtvremote2)、[Samsung TV WebSocket](https://github.com/xchwarze/samsung-tv-ws-api)、[lgtv2](https://github.com/hobbyquaker/lgtv2)、[aiowebostv](https://github.com/home-assistant-libs/aiowebostv) 和 [Connect SDK](https://github.com/ConnectSDK/Connect-SDK-Android-Core)。
- 自动连接目前覆盖无需输入凭据的直连协议。已保存设备使用协议和地址去重，IP 变化可以在设备管理中修改。
- 阶段目标中的 150 ms 延迟需在实际家庭网络中测量。
