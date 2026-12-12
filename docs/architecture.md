# 架构与控制协议

- `src/pages/index` 处理设备、遥控器、设置及面板导航。Pinia 保存版本化设备与偏好。名称、地址、协议和端口用来重建稳定的本地记录键。
- `src/services` 封装微信 HTTP、TCP、mDNS、SSDP、UDP、网络状态及网关请求。搜索有截止时间并支持取消。发现的电视需要经过控制协议握手或能力检查才能启用遥控。
- `src/composables/remote.ts` 管理连接、配对、断开、模拟电视和长按。只允许一条按键在途，最多暂存四次点按，超过 650 毫秒取消排队。长按重复和电源键不排队，断网、切换页面、退后台或重连会清空待发按键。按键提交和写入成功均不能证明电视已执行。
- TCL+ 参考 [jarvis2f/tcl-remote](https://github.com/jarvis2f/tcl-remote)，在微信和网关复用同一握手和按键编码。只连接用户选定的局域网 IP。算法字段缺失或不识别时停止连接。兼容协议使用固定编码参数，不能用来验证电视身份。请只在可信网络使用。授权声明见 [第三方许可](../src/static/THIRD-PARTY-NOTICES.txt)。
- 搜索额外识别三星和索尼服务，参考 Home Assistant 的 [三星配置](https://github.com/home-assistant/core/blob/dev/homeassistant/components/samsungtv/manifest.json)和[索尼配置](https://github.com/home-assistant/core/blob/dev/homeassistant/components/braviatv/manifest.json)。LG 按键名参考 [aiowebostv](https://github.com/home-assistant-libs/aiowebostv/blob/main/aiowebostv/buttons.py)。
- `packages/protocol-core` 提供协议、键值、能力类型与 HTTP 控制适配器。小米先读取音量，Roku 先读取设备信息，索尼先校验 PSK 和读取 IRCC 按键表。按键仅从相应协议映射发送。
- `gateway` 用 Fastify 提供 HTTP 和 WebSocket，使用 TLS 与 Android TV 的配对与遥控端口通信。配对按电视显示的代码绑定双方 RSA 公钥，成功后保存客户端证书、私钥及电视证书指纹。控制阶段校验保存的指纹。
- ADB 模式依赖本机 Platform Tools，网关只对本机已授权、与用户指定 IP 和端口一致的设备发送预定义键码。

## API

`GET /health` 可检查服务。使用 `POST /api/auth` 提交终端的一次性授权码。其余 API 需 `Authorization: Bearer <token>`。令牌限当前客户端地址，有效期 8 小时，网关重启失效。

| 操作 | 路径 |
| --- | --- |
| 已连接的设备 | GET /api/devices |
| 搜索及结束搜索 | POST /api/discovery/start、POST /api/discovery/stop |
| 协议探测并建立控制会话 | POST /api/devices/probe，输入 ip、protocol、可选 port 或 secret |
| 提交电视验证码 | POST /api/devices/:id/pair，输入 code |
| 发送按键 | POST /api/devices/:id/keys，输入 key |
| 读取一项电视信息 | POST /api/devices/:id/diagnostic，输入预定义 action，仅限本会话已连接且预授权的 ADB 设备 |
| 遥控能力 | GET /api/devices/:id/capabilities |
| 断开、清除 V2 网关凭据 | POST /api/devices/:id/disconnect、POST /api/devices/:id/forget |
| 撤销当前网关会话 | POST /api/auth/revoke |
| WebSocket 按键 | GET /ws，发送 JSON {id, key}，返回发送状态 |

诊断请求只接受固定枚举。程序内置六组只读参数，不接收客户端提供的可执行文件、命令行或可变参数。Windows 交互终端是独立脚本，不提供网络端点。

微信端通过 SSDP 搜索 DLNA MediaRenderer。取得设备与服务描述后，按 [RenderingControl 规范](https://openconnectivity.org/wp-content/uploads/2015/11/UPnP-av-RenderingControl-v3-Service-20101231.pdf) 读取当前媒体音量，按步长做相对调整。该协议不提供系统遥控或 ADB 授权。

协议依据见 [Roku ECP](https://developer.roku.com/dev/docs/external-control-api)、[Sony IRCC-IP](https://pro-bravia.sony.net/remote-display-control/ircc-ip/)、[小米 6095 实机记录](https://github.com/spocky/mireco)、[Android TV Remote V2 开源参考实现](https://github.com/tronikos/androidtvremote2) 及 [Android ADB 文档](https://developer.android.com/tools/adb)。
