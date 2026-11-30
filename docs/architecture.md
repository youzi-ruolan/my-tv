# 架构与控制协议

- `src/pages/index` 处理设备、遥控器、设置及面板导航。Pinia 保存版本化设备与偏好。名称、地址、协议和端口用来重建稳定的本地记录键。
- `src/services` 封装微信 HTTP、mDNS、SSDP、网络状态及网关请求。发现由用户主动发起，有截止时间并支持取消。
- `src/composables/remote.ts` 管理连接、配对、断开、模拟电视和长按。只允许一条按键在途，断网及重新连接时停止长按。按键返回表示请求已发送，不代表电视已执行。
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
| 遥控能力 | GET /api/devices/:id/capabilities |
| 断开、清除 V2 网关凭据 | POST /api/devices/:id/disconnect、POST /api/devices/:id/forget |
| 撤销当前网关会话 | POST /api/auth/revoke |
| WebSocket 按键 | GET /ws，发送 JSON {id, key}，返回发送状态 |

协议依据见 [Roku ECP](https://developer.roku.com/dev/docs/external-control-api)、[Sony IRCC-IP](https://pro-bravia.sony.net/remote-display-control/ircc-ip/)、[小米 6095 实机记录](https://github.com/spocky/mireco)、[Android TV Remote V2 开源参考实现](https://github.com/tronikos/androidtvremote2) 及 [Android ADB 文档](https://developer.android.com/tools/adb)。
