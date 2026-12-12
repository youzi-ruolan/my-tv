# 微信局域网技术可行性

| 能力 | 工程实现 | 验证范围 |
| --- | --- | --- |
| 局域网 HTTP | uni.request 使用同网段私有 IPv4 和固定控制端点，开发工具保留 URL 校验 | 协议模拟端点覆盖，请在体验版微信验证局域网权限及真机网络 |
| mDNS | 按类型顺序发现 Android TV Remote 及 UniRemote 网关，通过设备地址和协议去重 | 微信真机验证待完成 |
| UDP / SSDP | 搜索 LG、三星和索尼的候选服务。TCL+ 单独使用局域网发现消息 | 需在手机和家庭网络验证广播与组播可达性，支持手动 IP |
| TCP / WebSocket | 微信版通过 TCP 连接兼容的 TCL+ 电视。网关处理 Android、三星和 LG 的控制连接 | TCL+ 经过模拟微信接口和本机 TCP 验证。Android V2 的 TLS 与证书由网关持有 |
| 公网或其他网段 | 工程只接收私有 IPv4，不发起全端口扫描 | 局域网隔离、访客网络、多网段和电视休眠会影响连接 |

原生 Socket API 的存在不等于可为 Android TV 配置客户端证书。本版将 V2 移到 Node 网关，在经验证的客户端环境前优先使用可直接完成的 HTTP 协议。平台网络依据见 [微信小程序网络文档](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html) 和 [腾讯云小程序网络说明](https://main.qcloudimg.com/raw/document/intl/product/pdf/tencent-cloud_1219_57657_zh.pdf)。
