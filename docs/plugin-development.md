# 插件开发指南 (Plugin Development Guide)

任何目录、npm 包或本地 `.mjs` 文件只要默认导出符合插件契约的对象，即可注册进 `hub.config.json` 的 `plugins` 数组。

## 插件导出形态

```js
export default {
  id: "my-plugin",
  name: "My Plugin",
  version: "0.1.0",
  description: "示例插件",

  async setupHub({ hub, hubBots, hubConfig, hubDataDir, bus, log, options }) {
    // Hub 级别初始化（共享数据库、定时任务、Web 面板路由）
    return {
      dashboardNavs: [
        { id: "my-tab", icon: "✨", label: "自定义面板", title: "自定义面板", subtitle: "说明" },
      ],
      async handleDashboardRoute(req, res, url, { json, readJsonBody }) {
        if (req.method === "GET" && url.pathname === "/api/my-plugin") {
          return json(200, { ok: true }), true;
        }
        return false;
      },
      async tick({ now }) {},
      async start() {},
      async stop() {},
    };
  },

  async setupBot({ bot, hub, hubBots, hubPlugin, config, log, options }) {
    // 单个 Bot 实例级别初始化
    return {
      middlewareOrder: 25,
      async onPreDispatch(ctx, next) { return next(); },
      async onIncomingMessage(ctx) {},
      checkShieldBypass(ctx) { return null; },
      checkGroupFloor(ctx) { return null; },
      canProactiveSpeak({ key }) { return true; },
      resolveTurnMode(ctx) { return null; },
      async collectPromptContributions(composeCtx) { return null; },
      async beforePrompt({ key, scene, text, prompt }) { return prompt; },
      async afterReply({ key, text, reply, ctx }) { return reply; },
      async onBotReplyDelivered(ctx, cleanReply) {},
      provideTts() { return null; },
      provideAsr() { return null; },
      provideStickerPicker() { return null; },
      getMcpServers() { return {}; },
      commands: {
        async hello(arg, { reply }) {
          return reply(`Hello ${arg || "world"}!`);
        },
      },
      helpLines(isOwner) { return ["/hello — 示例指令"]; },
      async onBotStart() {},
      async onBotStop() {},
    };
  },
};
```

## 启用方式

在 `hub.config.json` 添加：

```json
{
  "plugins": [
    { "id": "my-plugin", "package": "./path/to/index.mjs", "enabled": true, "options": {} }
  ]
}
```
