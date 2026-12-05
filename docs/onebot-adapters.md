# OneBot v11 协议端对接指南

QQ Agent Hub 核心与所有官方插件均仅通过标准 **OneBot v11** 协议通信，不依赖或捆绑任何专有 QQ 客户端。

## 支持的协议端示例

- **NapCatQQ**：推荐开启正向 WebSocket（OneBot v11 WS Server）及 Access Token。
- **LLOneBot**：支持正向 WebSocket 与 HTTP API。
- **Lagrange.OneBot**：支持标准 OneBot v11 WS/HTTP 服务端。
- **SnowLuma（可选适配器）**：若你本机单独部署了 SnowLuma，可在机器人配置 `onebot` 中设置 `"tokenFrom": "snowluma"` 以按端口自动读取其本地 `accessToken`；本仓库**不包含**任何 SnowLuma 程序或代码。

## 示例机器人 `onebot` 配置

```json
{
  "onebot": {
    "mode": "ws",
    "wsUrl": "ws://127.0.0.1:3001",
    "httpUrl": "http://127.0.0.1:5700",
    "accessToken": "",
    "accessTokenEnv": "BOT1_ONEBOT_TOKEN",
    "tokenFrom": "config",
    "reconnectMs": 3000
  }
}
```

如果使用 HTTP 模式，请将 `"mode": "http"` 并填好 `"apiBase"`，确保协议端开启 HTTP API 与事件上报即可。
