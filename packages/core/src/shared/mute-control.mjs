import { BARE_MUTE_RE, parseExtCommand } from "./commands-ext.mjs";

export const BARE_UNMUTE_RE = /^(?:说话|开口|解除|可以说话了|出来说话吧|出来吧|解禁了?|解除闭嘴)[。！!~～]*$/i;

const DURATION_UNITS = { 分: 1, 分钟: 1, m: 1, min: 1, 小时: 60, 钟头: 60, h: 60, 天: 1440, d: 1440, 周: 10080, 星期: 10080, 礼拜: 10080, w: 10080 };
const CN_NUM = { 半: 0.5, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

export function parseDuration(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  if (/^(?:一小会儿|一会儿|一会)$/.test(s)) return 15;
  const halfHr = s.match(/^([一二两三四五六七八九十\d]+)\s*个?\s*半\s*(?:小时|钟头|h)$/i);
  if (halfHr) {
    const base = CN_NUM[halfHr[1]] ?? Number(halfHr[1]);
    if (Number.isFinite(base) && base >= 0) return Math.round((base + 0.5) * 60);
  }
  const m = s.match(/^([半一二两三四五六七八九十\d]+(?:\.\d+)?)\s*(?:个)?\s*(分钟?|分|小时|钟头|天|周|星期|礼拜|min|h|m|d|w)?$/i);
  if (!m) return null;
  const n = CN_NUM[m[1]] ?? Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[2] ? (DURATION_UNITS[m[2].toLowerCase()] ?? 1) : 1;
  return Math.round(n * unit);
}

export function fmtMuteDuration(minutes) {
  if (minutes < 60) return `${minutes} 分钟`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (minutes >= 24 * 60) {
    const d = Math.floor(minutes / (24 * 60));
    const rh = Math.floor((minutes % (24 * 60)) / 60);
    return rh ? `${d} 天 ${rh} 小时` : `${d} 天`;
  }
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

export function fmtMuteDeadline(until) {
  const d = new Date(until);
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return sameDay ? `${hh}:${mm}` : `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

function listBotIdentities(bot) {
  const fromFloor = (bot.floor?.members?.() ?? []).filter((m) => m.bot).map((m) => ({
    uin: String(m.uin), names: [m.name, ...(m.aliases ?? [])].filter(Boolean),
  }));
  const fromHub = (bot.hubBots ?? []).filter((b) => b.selfId).map((b) => ({
    uin: String(b.selfId), names: [b.displayName, b.id].filter(Boolean),
  }));
  const byUin = new Map();
  for (const item of [...fromFloor, ...fromHub]) {
    const cur = byUin.get(item.uin) ?? new Set();
    for (const n of item.names) cur.add(n);
    byUin.set(item.uin, cur);
  }
  return [...byUin.entries()].map(([uin, set]) => ({ uin, names: [...set].sort((a, b) => b.length - a.length) }));
}

export function extractLeadingBotTargets(rawText, bot) {
  const bots = listBotIdentities(bot);
  let rest = String(rawText ?? "").trim();
  const uins = [];
  let matched = true;
  while (matched && rest) {
    matched = false;
    let best = null;
    for (const b of bots) {
      for (const n of b.names) {
        if (rest.startsWith(n) && (!best || n.length > best.len)) best = { uin: b.uin, len: n.length };
      }
    }
    if (best) {
      uins.push(best.uin);
      rest = rest.slice(best.len).replace(/^(?:[和与跟及、,，\s:：!！~～。.]+|的)/, "").trim();
      matched = true;
    }
  }
  return { textBots: [...new Set(uins)], rest };
}

function parseMuteOrUnmuteCmd(cmdText, prefix = "/") {
  const s = String(cmdText ?? "").trim();
  if (!s) return null;
  if (s.startsWith(prefix)) {
    const body = s.slice(prefix.length).trim();
    const mMute = body.match(/^(?:闭嘴|mute)(?:\s*(.*))?$/i);
    if (mMute) return { action: "mute", arg: String(mMute[1] ?? "").trim() };
    if (/^(?:说话|解除|unmute|开口)(?:\s|$)/i.test(body)) return { action: "unmute", arg: "" };
    return null;
  }
  if (BARE_MUTE_RE.test(s)) return { action: "mute", arg: s.replace(/^闭嘴\s*/, "").trim() };
  if (BARE_UNMUTE_RE.test(s)) return { action: "unmute", arg: "" };
  const ext = parseExtCommand(s, { isOwner: true });
  if (ext?.cmd === "闭嘴") return { action: "mute", arg: String(ext.arg ?? "").trim() };
  if (ext?.cmd === "说话") return { action: "unmute", arg: "" };
  return null;
}

export function resolveOwnerMuteDispatch(bot, ctx, rawText) {
  const prefix = bot.config?.policy?.commandPrefix || "/";
  const selfId = String(bot.selfId || bot.transport?.selfId || "");
  const mentions = (ctx.parsed?.mentions ?? []).map(String);
  const atAll = mentions.includes("all");
  const allBotIds = new Set(listBotIdentities(bot).map((x) => x.uin));
  const atBots = mentions.filter((u) => allBotIds.has(u));
  const atHumans = mentions.filter((u) => u && u !== "all" && !allBotIds.has(u));

  const { textBots, rest } = extractLeadingBotTargets(rawText, bot);
  const cmd = parseMuteOrUnmuteCmd(rest || rawText, prefix);
  if (!cmd) return null;

  const targetBots = [...new Set([...atBots, ...textBots])];
  if (ctx.kind === "group") {
    if (atHumans.length > 0 && targetBots.length === 0 && !atAll) return null;
    if (targetBots.length > 0 && !atAll) {
      if (!selfId || !targetBots.includes(selfId)) return { matched: true, skipOtherTarget: true };
      return { matched: true, targeted: true, action: cmd.action, arg: cmd.arg, staggerMs: 0 };
    }
  }
  const idx = Math.max(0, (bot.hubBots ?? []).findIndex((b) => b === bot || (selfId && b.selfId === selfId)));
  return { matched: true, targeted: false, action: cmd.action, arg: cmd.arg, staggerMs: idx * 350 };
}

function sanitizeMuteEcho(bot, raw, fallback) {
  const s = String(raw ?? "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (!s || /^\[?\s*PASS\s*\]?$/i.test(s) || /^(?:Claude 出错|API Error|Error:|Missing API key)/i.test(s)) return fallback;
  const maxC = bot.config?.behavior?.maxReplyChars || 1800;
  return s.slice(0, maxC);
}

export async function executeMute(bot, ctx, arg, { staggerMs = 0 } = {}) {
  const { target, kind, key, evt } = ctx;
  const maxMinutes = bot.config?.policy?.muteMaxMinutes ?? 30 * 24 * 60;
  const defMinutes = bot.config?.policy?.muteDefaultMinutes ?? 30;
  const minutes = Math.min(Math.max(parseDuration(arg) ?? defMinutes, 1), maxMinutes);
  const until = Date.now() + minutes * 60_000;
  bot.store.set(key, { muteUntil: until, muteWakeFor: 0, mutedFrom: Date.now() });

  try {
    bot.lanes?.queued?.delete?.(key);
    bot.lanes?.abort?.(key);
  } catch {}
  try { bot.mood?.bump?.(key, -6, "被喊闭嘴"); } catch {}
  bot.log?.info?.("muted", key, `${minutes}min`);

  const durLabel = fmtMuteDuration(minutes);
  const deadline = fmtMuteDeadline(until);
  const ownerTitle = bot.config?.persona?.ownerTitle || "主人";
  const fallback = `好，我闭嘴 ${durLabel}（到 ${deadline}）。要提前叫我就发「说话」`;

  if (bot.config?.behavior?.muteEcho === false) {
    if (staggerMs > 0) await new Promise((r) => setTimeout(r, staggerMs));
    await bot.sender.sendText(target, kind, fallback);
    return;
  }

  const prompt = [
    `【叫你闭嘴】${ownerTitle}让你在${kind === "group" ? "群里" : "私聊"}安静 ${durLabel}（到 ${deadline}）。`,
    "按你自己的真实性格和熟人口吻回一两句应下来（顺口交代清楚安静到几点、怎么提前叫回你：直接发「说话」就行）。",
    "不要用固定客服腔、不要长篇大论、句末别打句号；实在不想多说只输出 [PASS]。",
  ].join("\n");

  const runEcho = async () => {
    if (staggerMs > 0) await new Promise((r) => setTimeout(r, staggerMs));
    let out = fallback;
    try {
      const res = await bot.runner.run({
        sessionId: bot.store.getEngineSessionId(key),
        prompt,
        profile: bot.config?.engine?.profile || "headless",
        tier: "chat_only",
        scope: key,
        effortOverride: "low",
        timeoutMs: 25_000,
      });
      out = sanitizeMuteEcho(bot, res?.finalText, fallback);
    } catch {}
    await bot.mediaDelivery.deliver(
      { bot, evt: evt ?? {}, target, kind, key, perm: ctx.perm ?? { isOwner: true }, parsed: { text: "" }, promptOpts: { __bypassMute: true } },
      out,
    );
  };
  void runEcho().catch((e) => bot.log?.warn?.("mute echo failed:", String(e?.message ?? e).slice(0, 100)));
}

export async function executeUnmute(bot, ctx, { staggerMs = 0 } = {}) {
  const { target, kind, key, evt } = ctx;
  const snap = bot.store.snapshotMuteInbox(key);
  bot.store.set(key, { muteUntil: 0, muteWakeFor: 0 });
  bot.log?.info?.("unmuted", key);

  const ownerTitle = bot.config?.persona?.ownerTitle || "主人";
  const fallback = "好啦，终于能开口说话了～";
  if (bot.config?.behavior?.muteEcho === false) {
    if (staggerMs > 0) await new Promise((r) => setTimeout(r, staggerMs));
    await bot.sender.sendText(target, kind, fallback);
    if (snap.consumeMeta) bot.store.consumeMuteInbox(key, snap.consumeMeta);
    return;
  }

  const prompt = [
    snap.text ? "【你刚被提前解禁】下面是你闭嘴安静期间看到的内容，别复述清单，像真人憋了半天终于开口那样自然接一句。\n\n" + snap.text : "",
    `【提前解禁】${ownerTitle}让你继续说话了。按你自己的性格自然应一两句，别套用固定台词。`,
  ].filter(Boolean).join("\n\n");

  const runEcho = async () => {
    if (staggerMs > 0) await new Promise((r) => setTimeout(r, staggerMs));
    let out = fallback;
    try {
      const res = await bot.runner.run({
        sessionId: bot.store.getEngineSessionId(key),
        prompt,
        profile: bot.config?.engine?.profile || "headless",
        tier: "chat_only",
        scope: key,
        effortOverride: "low",
        timeoutMs: 25_000,
      });
      out = sanitizeMuteEcho(bot, res?.finalText, fallback);
    } catch {}
    await bot.mediaDelivery.deliver(
      {
        bot, evt: evt ?? {}, target, kind, key, perm: ctx.perm ?? { isOwner: true }, parsed: { text: "" },
        promptOpts: { __bypassMute: true, ...(snap.consumeMeta ? { __muteConsume: snap.consumeMeta } : {}) },
      },
      out,
    );
  };
  void runEcho().catch((e) => bot.log?.warn?.("unmute echo failed:", String(e?.message ?? e).slice(0, 100)));
}

export async function handleMuteDispatch(bot, ctx, rawText) {
  const disp = resolveOwnerMuteDispatch(bot, ctx, rawText);
  if (!disp) return false;
  if (!disp.skipOtherTarget) {
    if (disp.action === "mute") await executeMute(bot, ctx, disp.arg, { staggerMs: disp.staggerMs });
    else await executeUnmute(bot, ctx, { staggerMs: disp.staggerMs });
  }
  return true;
}

export async function checkAllBotsMuteWakes(bots = [], now = Date.now()) {
  for (let idx = 0; idx < bots.length; idx++) {
    const bot = bots[idx];
    if (!bot?.transport?.connected) continue;
    for (const [key, entry] of bot.store.all()) {
      const until = Number(entry?.muteUntil ?? 0);
      if (!until || until > now) continue;
      if (entry.muteWakeFor === until) continue;
      if (bot.lanes?.running?.has?.(key)) continue;

      bot.store.set(key, { muteWakeFor: until, muteUntil: 0 });
      const snap = bot.store.snapshotMuteInbox(key);
      const isGroup = key.startsWith("g:");
      const target = isGroup ? { group_id: Number(key.slice(2)) } : { user_id: Number(key.slice(2)) };
      const kind = isGroup ? "group" : "private";
      const d = new Date(until);
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      const ownerTitle = bot.config?.persona?.ownerTitle || "主人";
      const ownerLabel = bot.floor?.label?.(bot.config?.policy?.owner, ownerTitle, bot.selfId) || ownerTitle;
      const fallback = isGroup ? `@${ownerLabel} 我闭嘴到点啦，开始说话咯` : "我闭嘴到点啦，开始说话咯";

      const wakeTask = async () => {
        const waitMs = idx * 2_200;
        if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
        if (bot.store.isMuted(key)) return;
        let out = fallback;
        if (bot.config?.behavior?.muteEcho !== false && bot.runner?.run) {
          const prompt = [
            snap.text ? `【闭嘴期间看到的消息】\n${snap.text}\n（别照念清单，顺着有意思的接半句）` : "",
            `【闭嘴时间到】你在${isGroup ? "群里" : "私聊"}安静到 ${hh}:${mm} 到点解禁了。用你自己的性格主动跟${ownerLabel}说一声可以说话了（一两句自然口语，别解释机制）。`,
          ].filter(Boolean).join("\n\n");
          try {
            const res = await bot.runner.run({
              sessionId: bot.store.getEngineSessionId(key),
              prompt,
              profile: bot.config?.engine?.profile || "headless",
              tier: "chat_only",
              scope: key,
              effortOverride: "low",
              timeoutMs: 25_000,
            });
            out = sanitizeMuteEcho(bot, res?.finalText, fallback);
          } catch {}
        }
        if (isGroup && !/@\S/.test(out)) out = `@${ownerLabel} ${out}`;
        const isFallback = out === fallback;
        await bot.mediaDelivery.deliver(
          {
            bot, evt: {}, target, kind, key, perm: { isOwner: false }, parsed: { text: "" },
            promptOpts: { __bypassMute: true, ...(!isFallback && snap.consumeMeta ? { __muteConsume: snap.consumeMeta } : {}) },
          },
          out,
        );
      };
      void wakeTask().catch((e) => bot.log?.warn?.("mute wake failed:", String(e?.message ?? e).slice(0, 120)));
    }
  }
}
