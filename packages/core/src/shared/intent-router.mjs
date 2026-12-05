/**
 * Lightweight natural-language command intent router.
 * Translates ambiguous owner phrases into safe allowlisted slash commands.
 */
const CUE_RE = /(?:闭嘴|安静|消停|别吵|禁言|说话|解禁|开口|撤回|撤了|撤[掉下]|删掉|拉黑|收藏|存[了的]?图?|偷[了的]|偷图|表情包|梗|热搜|新鲜事|有啥瓜|记忆|记得|忘掉|答应|欠我|插嘴|随便聊|自由模式|艾特|只打字|发文字|发语音|说语音|上海话|沪语|普通话|多说|少说|热闹|高档|中档|低档|模型|散会|停下|打住|开团|都在吗|报到|心情|哄哄|冒泡|别找我|清空上下文|重开|新会话|快捷语|有哪些命令|有哪些口令|看看状态)/;

const ALLOW_CMD_RES = [
  /^\/(?:help|帮助|命令|快捷语|口令|shortcuts|status|new|stop|rollcall|dismiss)$/i,
  /^\/sticker\s+(?:status|recent|drop|show(?:\s+[1-5])?|pick(?:\s+\S{1,10})?|steal\s+(?:on|off))$/i,
  /^\/slang(?:\s+hot|\s+add\s+\S{1,20}\s*=\s*.{1,60}|\s+(?:block|drop)\s+\S{1,20})?$/i,
  /^\/memory(?:\s+搜\s+.{1,40}|\s+promises)?$/i,
  /^\/remember\s+.{1,120}$/i,
  /^\/forget\s+(?:latest|#\d+|\d+|(?!all$|全部$|清空$)\S{1,40})$/i,
  /^\/闭嘴(?:\s+.{1,16})?$/i,
  /^\/说话$/,
  /^\/撤回(?:\s+[1-9])?$/,
  /^\/voice\s+(?:on|text|both|auto|default)$/i,
  /^\/dialect\s+(?:sh|zh|default)$/i,
  /^(?:多说点|少说点|恢复正常节奏)$/,
  /^\/group\s+(?:free|at|status|chime\s+(?:on|off))$/i,
  /^\/round\s+.{1,60}$/i,
  /^\/mood(?:\s+(?:status|reset|\+15))?$/i,
  /^\/proactive\s+(?:on|off(?:\s+.{1,16})?|status)$/i,
  /^\/model\s+(?:list|status|reset|[^\n]{1,40})$/i,
];

const DENY_CMD_RE = /^\/?(?:forget(?:\s+(?:all|全部|清空))?$|slang\s+clear\b|join\b|leave\b)/i;

export function shouldProbeIntent(text) {
  const s = String(text ?? "").trim();
  if (s.length < 3 || s.length > 42) return false;
  if (/[\r\n]/.test(s) || s.includes("```") || /https?:\/\//i.test(s)) return false;
  return CUE_RE.test(s);
}

export function validateIntentRewrite(obj, botNames = []) {
  if (!obj || typeof obj !== "object") return null;
  const conf = Number(obj.conf ?? 0);
  if (!Number.isFinite(conf) || conf < 0.85) return null;
  const cmd = String(obj.cmd ?? "").trim();
  if (!cmd || DENY_CMD_RE.test(cmd)) return null;
  if (!ALLOW_CMD_RES.some((re) => re.test(cmd))) return null;
  const rawTarget = String(obj.target ?? "").trim();
  if (rawTarget) {
    const names = Array.isArray(botNames) ? botNames.map(String) : [];
    if (!names.includes(rawTarget)) return null;
  }
  return { cmd, target: rawTarget, conf };
}

function parseJsonObject(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const stripped = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const m = stripped.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

export function createIntentRouter({ vision = {}, intentCfg = {}, sharedCache = null, botNames = [], log, fetchImpl = fetch } = {}) {
  const enabled = intentCfg.enabled !== false && Boolean(vision?.baseUrl && vision?.apiKey);
  const baseUrl = String(vision?.baseUrl ?? "").replace(/\/$/, "");
  const apiKey = String(vision?.apiKey ?? "");
  const model = String(intentCfg.model ?? vision?.visionModel ?? vision?.model ?? "gpt-4o-mini");
  const timeoutMs = Math.max(500, Number(intentCfg.timeoutMs ?? 1800));
  const localCache = new Map();
  const logx = log ?? { info() {}, warn() {} };

  async function probeModel(text, names) {
    const rosterDesc = names.length ? `在线机器人：${names.join("、")}。如果整句话明显只针对其中某一个，填入 target；否则 target 留空串 ""。` : `如果没有点名特定机器人，target 留空串 ""。`;
    const sys = [
      "你是 QQ 机器人的命令意图识别器。判断主人这句话是在「明确下达控制/查询指令」，还是「普通聊天/提问/吐槽」。",
      rosterDesc,
      "【允许翻译成且仅限以下标准指令】",
      "- /help | /命令 | /status | /new | /stop",
      "- /sticker status | /sticker show [1-5] | /sticker drop | /sticker pick [情绪标签] | /sticker steal on|off",
      "- /slang | /slang hot | /slang add 词=义 | /slang block 词 | /slang drop 词",
      "- /memory | /memory 搜 <词> | /memory promises | /remember <内容> | /forget latest | /forget <编号或词>",
      "- /闭嘴 [时长] | /说话 | /撤回 [1-9]",
      "- /voice on|text|both|auto|default | /dialect sh|zh|default | 多说点 | 少说点 | 恢复正常节奏",
      "- /group free|at|status|chime on|chime off | /rollcall | /dismiss | /round <话题>",
      "- /mood status|+15|reset | /proactive on|off [时长]|status | /model list|status|reset|<名+档位>",
      "【严格规则】",
      "1. 只有主人确实在发指令/查状态时才输出 cmd；日常闲聊或拿不准时输出 {\"cmd\":null,\"target\":\"\",\"conf\":0}。",
      "2. 严禁输出 /forget（无参）、/forget all、/slang clear、/join、/leave。",
      "3. 只输出单行纯 JSON：{\"cmd\":\"...\" 或 null,\"target\":\"\",\"conf\":0~1}",
    ].join("\n");

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        signal: ctrl.signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: sys },
            { role: "user", content: String(text ?? "").trim() },
          ],
          temperature: 0,
          max_tokens: 90,
        }),
      });
      if (!res.ok) throw new Error("intent http " + res.status);
      const j = await res.json();
      const raw = String(j?.choices?.[0]?.message?.content ?? "").trim();
      return validateIntentRewrite(parseJsonObject(raw), names);
    } catch (err) {
      logx.warn?.("intent probe skipped", String(err?.message ?? err).slice(0, 80));
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function resolve({ text, cacheKey = "", botNames: overrideNames = null } = {}) {
    if (!enabled || !shouldProbeIntent(text)) return null;
    const names = Array.isArray(overrideNames) && overrideNames.length ? overrideNames : botNames;

    if (sharedCache && cacheKey && typeof sharedCache.getMeta === "function") {
      const resKey = `intent:res:${cacheKey}`;
      const lockKey = `intent:lock:${cacheKey}`;
      const readShared = () => {
        const raw = sharedCache.getMeta(resKey);
        if (!raw) return undefined;
        try {
          const parsed = JSON.parse(raw);
          if (Date.now() - Number(parsed?.at ?? 0) < 300_000) return parsed?.hit ?? null;
        } catch {}
        return undefined;
      };
      const cached = readShared();
      if (cached !== undefined) return cached;
      if (sharedCache.claimOnce?.(lockKey, 4000)) {
        const hit = await probeModel(text, names);
        sharedCache.setMeta?.(resKey, JSON.stringify({ at: Date.now(), hit }));
        return hit;
      }
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const shared = readShared();
        if (shared !== undefined) return shared;
      }
      return null;
    }

    if (cacheKey && localCache.has(cacheKey)) return localCache.get(cacheKey);
    const hit = await probeModel(text, names);
    if (cacheKey) {
      localCache.set(cacheKey, hit);
      if (localCache.size > 100) localCache.delete(localCache.keys().next().value);
    }
    return hit;
  }

  return { enabled, resolve };
}
