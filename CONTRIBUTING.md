# 贡献指南 (Contributing)

感谢你为 **QQ Agent Hub** 贡献代码或插件！

## 提交规范与红线

1. **核心与插件解耦**：
   - 严禁在 `packages/core/` 内静态 `import` 任何 `@qq-agent-hub/plugin-*`。
   - 新能力优先作为插件实现，通过 `PluginManager` 生命周期钩子与 `EventBus` 事件与核心/其他插件通信。
2. **禁止提交运行时或大体积文件**：
   - 请勿提交 `.db`、`hub.config.json`、`bots/*/config.json`、`node_modules/`、`venv/`、模型权重（`.pth` / `.index` / `.onnx` / `.ckpt`）、二进制可执行文件（`.exe`）。
   - 请勿在文档或测试用例中放入真实 QQ 号、群号、API Key 或 OneBot Token。
3. **仅使用标准协议**：
   - 严禁引入绕过协议端或私密内部 RPC/封包注入模块，统一遵循标准 OneBot v11 规范。

## 本地验证流程

提交 PR 前请务必运行以下命令并确保全部通过：

```bash
npm install
npm test
node bin/qq-hub.mjs audit
node bin/qq-hub.mjs check
```
