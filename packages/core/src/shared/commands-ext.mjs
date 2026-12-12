import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SELF_TEST_SHORTCUTS } from "./self-test.mjs";

export const BARE_MUTE_RE = /^闭嘴(?:\s*(?:[\d一二两三四五六七八九十半]+\s*(?:个)?\s*(?:分钟?|分|小时|钟头|天|周|星期|礼拜|h|m|min|d|w)?|[\d一二两三四五六七八九十半]+))?[。！!~～]*$/i;

const LABEL = { voice: "只语音", both: "语音 + 文字", text: "只文字", auto: "自适应" };

function fmtDeadline(until) {
  const d = new Date(until);
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return sameDay ? `${hh}:${mm}` : `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

function fmtDuration(minutes) {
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

export function proactiveFamilyFile(router) {
  const plug = (router?.cfg?.plugins ?? []).find((p) => p?.name === "proactive" || p?.id === "proactive");
  return plug?.options?.familyFile || join(tmpdir(), "qq-agent-hub-proactive.json");
}

function readJsonSafe(file) {
  try {
    if (!existsSync(file)) return {};
    return JSON.parse(readFileSync(file, "utf8")) || {};
  } catch { return {}; }
}

function updateFamilyFile(file, fn) {
  try {
    const data = readJsonSafe(file);
    fn(data);
    writeFileSync(file, JSON.stringify(data) + "\n", "utf8");
  } catch {}
}

export function isProactivePaused(router, key) {
  if (String(key ?? "").startsWith("p:") && router?.hub?.privateControl?.isProactiveAllowed?.(router.id, String(key).slice(2)) === false) return true;
  const now = Date.now();
  const localUntil = Number(router?.store?.get?.(key)?.proactivePauseUntil ?? 0);
  if (localUntil > now) return true;
  const f = readJsonSafe(proactiveFamilyFile(router));
  const sharedUntil = Number(f?.paused?.[key] ?? 0);
  return sharedUntil > now;
}

export function proactivePauseUntil(router, key) {
  const now = Date.now();
  const a = Number(router?.store?.get?.(key)?.proactivePauseUntil ?? 0);
  const b = Number(readJsonSafe(proactiveFamilyFile(router))?.paused?.[key] ?? 0);
  const best = Math.max(a, b);
  return best > now ? best : 0;
}

/** Parse natural-language owner control shortcuts (group mode, rollcall, mood, memory, mute, etc.). */
export function parseExtCommand(raw, { isOwner = false } = {}) {
  if (!isOwner) return null;
  const s = String(raw ?? "").trim();
  if (!s || s.length > 70) return null;

  if (/^(?:有哪些快捷语|看看快捷语|有哪些口令|有哪些命令|快捷语菜单|快捷命令|快捷语)[。！!~～？?]*$/.test(s)) {
    return { cmd: "shortcuts", arg: "", groupWide: true };
  }
  if (/^(?:把)?这(?:个)?群(?:改成|切成|设为|调成)?(?:随便聊|自由模式|自由聊|放开聊)[。！!~～]*$/.test(s)) {
    return { cmd: "group", arg: "free", groupWide: true };
  }
  if (/^(?:把)?这(?:个)?群(?:改成|切成|设为|调成)?(?:只回艾特|只回@|艾特模式|仅艾特)[。！!~～]*$/.test(s)) {
    return { cmd: "group", arg: "at", groupWide: true };
  }
  if (/^(?:群状态|看看群状态|这群什么模式|群设置)[。！!~～？?]*$/.test(s)) {
    return { cmd: "group", arg: "status", groupWide: true };
  }
  if (/^(?:这群)?(?:允许插嘴|开启插嘴|放开插嘴|可以插嘴)[。！!~～]*$/.test(s)) {
    return { cmd: "group", arg: "chime on", groupWide: true };
  }
  if (/^(?:这群)?(?:禁止插嘴|关闭插嘴|别插嘴|不许插嘴)[。！!~～]*$/.test(s)) {
    return { cmd: "group", arg: "chime off", groupWide: true };
  }

  if (/^(?:你们都在吗|全员状态|都在吗|大家在吗|报个到)[。！!~～？?]*$/.test(s)) {
    return { cmd: "rollcall", arg: "", allBotsRespond: true };
  }
  const roundMatch = s.match(/^(?:(?:大家|全员)(?:出来)?聊聊|来开团(?:聊聊)?)(?:[:：,，\s]+(.+))?$/);
  if (roundMatch) {
    return { cmd: "round", arg: String(roundMatch[1] ?? "").trim(), allBotsRespond: true };
  }
  if (/^(?:散会|停一下|都停一下|先散了吧|打住别聊了)[。！!~～]*$/.test(s)) {
    return { cmd: "dismiss", arg: "", groupWide: true };
  }

  if (/^(?:看看心情|心情怎么样|你现在心情怎么样|心情状态)[。！!~～？?]*$/.test(s)) {
    return { cmd: "mood", arg: "status" };
  }
  const coaxMatch = s.match(/^(?:哄哄你|摸摸头|抱抱你|夸夸你|给你糖吃)(?:\s*([+-]?\d+))?[。！!~～]*$/);
  if (coaxMatch) {
    const n = coaxMatch[1];
    return { cmd: "mood", arg: n ? (/^[+-]/.test(n) ? n : `+${n}`) : "+15" };
  }
  if (/^(?:重置心情|心情重置|恢复默认心情)[。！!~～]*$/.test(s)) {
    return { cmd: "mood", arg: "reset" };
  }

  if (/^(?:看看记忆|(?:你|你们)记得我啥|(?:你|你们)记了些什么|(?:你|你们)都记得什么)[。！!~～？?]*$/.test(s)) {
    return { cmd: "memory", arg: "" };
  }
  if (/^(?:(?:你|你们)答应过我(?:什么|啥)|还欠我(?:啥|什么)(?:没做)?|看看(?:未兑现的)?承诺)[。！!~～？?]*$/.test(s)) {
    return { cmd: "memory", arg: "promises" };
  }
  const remMatch = s.match(/^记住[:：\s]+(.+)$/);
  if (remMatch && remMatch[1].trim()) return { cmd: "remember", arg: remMatch[1].trim(), groupWide: true };
  const memSearch = s.match(/^(?:搜记忆|查记忆|找记忆)[:：\s]+(.+)$/);
  if (memSearch && memSearch[1].trim()) return { cmd: "memory", arg: "search " + memSearch[1].trim() };
  if (/^(?:忘掉|删掉|删除)(?:刚才|刚刚)?那条(?:记忆)?[。！!~～]*$/.test(s)) return { cmd: "forget", arg: "latest" };
  const forgetOne = s.match(/^忘掉[:：\s]+(.+)$/);
  if (forgetOne && forgetOne[1].trim()) return { cmd: "forget", arg: forgetOne[1].trim() };

  const pausePro = s.match(/^(?:今晚|今天|现在|先)?(?:别主动找我|别主动冒泡|暂停主动冒泡|先别主动找我)(?:了)?(?:\s*(.+))?[。！!~～]*$/);
  if (pausePro) return { cmd: "proactive", arg: "off " + (pausePro[1]?.trim() || "12小时"), groupWide: true };
  if (/^(?:恢复主动冒泡|可以主动找我了|开启主动冒泡|允许主动冒泡)[。！!~～]*$/.test(s)) return { cmd: "proactive", arg: "on", groupWide: true };
  if (/^(?:主动冒泡状态|看看主动冒泡)[。！!~～？?]*$/.test(s)) return { cmd: "proactive", arg: "status", groupWide: true };

  if (/^(?:可以说话了|出来说话吧|出来吧|解禁了?|解除闭嘴)[。！!~～]*$/.test(s)) return { cmd: "说话", arg: "" };
  const quietMatch = s.match(/^(?:先安静会儿|安静一会儿|先别吵了|别吵了|都安静会儿)(?:\s*(.+))?[。！!~～]*$/);
  if (quietMatch) return { cmd: "闭嘴", arg: quietMatch[1]?.trim() || "" };
  if (/^(?:把刚才那(?:句|条)(?:话|消息)?撤了|撤回刚才那(?:句|条)(?:话|消息)?|把上一条撤了)[。！!~～]*$/.test(s)) return { cmd: "撤回", arg: "1" };
  const recallCnt = s.match(/^撤回(?:上|刚才|最近)?\s*([一二两三四五六七八九十\d]+)\s*[条句][。！!~～]*$/);
  if (recallCnt) return { cmd: "撤回", arg: recallCnt[1] };
  if (/^(?:重开一局|清空上下文|开启新会话|换个新会话|重启会话)[。！!~～]*$/.test(s)) return { cmd: "new", arg: "" };
  if (/^(?:看看状态|现在什么状态|运行状态|看状态)[。！!~～？?]*$/.test(s)) return { cmd: "status", arg: "" };
  if (/^(?:说上海话|讲上海话|用上海话跟?我说|切上海话)[。！!~～]*$/.test(s)) return { cmd: "dialect", arg: "sh" };
  if (/^(?:说回普通话|讲普通话|恢复普通话|切回普通话)[。！!~～]*$/.test(s)) return { cmd: "dialect", arg: "zh" };

  return null;
}

function sendOrSilent(router, target, kind, text, silent) {
  if (silent) return Promise.resolve();
  return router.sendText(target, kind, text);
}

export async function handleGroupCommand(router, arg, { target, kind, evt, silent = false } = {}) {
  const reply = (text) => sendOrSilent(router, target, kind, text, silent);
  if (!router.isOwner(evt)) return true;
  const tokens = String(arg ?? "").trim().split(/\s+/).filter(Boolean);
  const subFirst = String(tokens[0] ?? "").toLowerCase();

  if (subFirst === "status" || subFirst === "状态" || (!tokens.length && kind === "private")) {
    const groupsCfg = router.cfg.policy?.groups ?? {};
    const allIds = [...new Set([...(router.cfg.policy?.allowGroups ?? []).map(String), ...Object.keys(groupsCfg)])];
    if (!allIds.length) {
      await reply("还没配过任何群规则。");
      return true;
    }
    const now = Date.now();
    const lines = allIds.map((id) => {
      const c = groupsCfg[id] ?? {};
      const gMode = c.mode === "free" ? "自由" : (router.groupMode(`g:${id}`) === "free" ? "自由" : "仅@");
      const maxH = c.maxPerHour ?? 12;
      const cd = c.cooldownSec ?? 45;
      const cap = gMode === "自由" ? (maxH === 0 ? "不限" : `${maxH}/h·${cd}s`) : "";
      const chime = router.allowChimeFor(`g:${id}`) ? "可插嘴" : "不插嘴";
      const ent = router.store.get(`g:${id}`) ?? {};
      const muted = Number(ent.muteUntil ?? 0) > now ? ` · 闭嘴到${fmtDeadline(ent.muteUntil)}` : "";
      const gs = router.groupState.get(`g:${id}`);
      const cnt = gs && now - gs.hourStart <= 3600_000 ? (gs.hourCount ?? 0) : 0;
      return `· 群 ${id}：${gMode}${cap ? `(${cap})` : ""} · ${chime}${muted} · 本小时 ${cnt} 条`;
    });
    await reply("群规则现状：\n" + lines.join("\n"));
    return true;
  }

  let gid = "";
  if (/^\d{5,12}$/.test(tokens[0] ?? "")) gid = tokens.shift();
  else if (kind === "group" && target?.group_id) gid = String(target.group_id);
  if (!/^\d+$/.test(gid)) {
    await reply("用法：/group [群号] free [小时上限] [冷却秒s] | at | chime on|off | status");
    return true;
  }

  const action = String(tokens[0] ?? "").toLowerCase();
  router.cfg.policy.groups = router.cfg.policy.groups ?? {};
  const prev = router.cfg.policy.groups[gid] ?? {};

  if (action === "chime" || action === "插嘴") {
    const v = String(tokens[1] ?? "on").toLowerCase();
    const on = !["off", "0", "false", "关", "禁"].includes(v);
    router.cfg.policy.groups[gid] = { ...prev, allowChime: on };
    router.persistConfig();
    await reply(on ? `群 ${gid}：允许顺手插嘴了。` : `群 ${gid}：点谁谁回，别人不插嘴。`);
    return true;
  }
  if (action === "at") {
    router.cfg.policy.groups[gid] = { ...prev, mode: "at" };
    if (!router.cfg.policy.allowGroups?.includes(gid)) router.cfg.policy.allowGroups = [...(router.cfg.policy.allowGroups ?? []), gid];
    router.persistConfig();
    await reply(`群 ${gid}：只在 @ 时说话。`);
    return true;
  }
  if (action === "free") {
    let maxPerHour = 0, cooldownSec = 0;
    if (tokens[1] !== undefined) { const n = parseInt(String(tokens[1]).replace(/[^\d]/g, ""), 10); if (Number.isFinite(n) && n >= 0) maxPerHour = n; }
    if (tokens[2] !== undefined) { const s = parseInt(String(tokens[2]).replace(/[^\d]/g, ""), 10); if (Number.isFinite(s) && s >= 0) cooldownSec = s; }
    router.cfg.policy.groups[gid] = { ...prev, mode: "free", maxPerHour, cooldownSec };
    if (!router.cfg.policy.allowGroups?.includes(gid)) router.cfg.policy.allowGroups = [...(router.cfg.policy.allowGroups ?? []), gid];
    router.persistConfig();
    const limText = maxPerHour === 0 ? "不限条数、无冷却" : `每小时 ${maxPerHour} 条、冷却 ${cooldownSec} 秒`;
    await reply(`群 ${gid}：自由模式（${limText}）。`);
    return true;
  }
  await reply("用法：/group [群号] free [上限] [冷却s] | at | chime on|off | status");
  return true;
}

export async function handleRollcallCommand(router, { target, kind, key, evt }) {
  if (!router.isOwner(evt)) return true;
  if (kind === "group" && router.floor?.enabled && router.selfId) {
    const idx = router.floor.botUins().indexOf(String(router.selfId));
    if (idx > 0) await new Promise((r) => setTimeout(r, idx * 200));
  }
  const entry = router.syncModes(key);
  const name = router.style()?.name || "我";
  const ov = router.currentOverride(key);
  const eng = router.cfg.engine ?? router.cfg.dsh ?? {};
  const modelText = ov ? ov.label : (eng.model || eng.kind || "默认");
  const moodRec = router.mood?.read?.(key) ?? { value: 50 };
  const moodLabel = router.mood?.label?.(moodRec.value) ?? "平常";
  const stateLabel = router.isMuted(key) ? "闭嘴中" : router.talkPace(key) === "quiet" ? "少话" : router.talkPace(key) === "active" ? "活跃" : "在线";
  const voiceLabel = LABEL[router.voiceMode(entry)] ?? "文字";
  await router.sendText(target, kind, `${name}在呢 · 模型 ${modelText} · 心情${moodLabel}(${Math.round(moodRec.value)}) · ${stateLabel} · ${voiceLabel}`);
  return true;
}

export async function handleDismissCommand(router, { target, kind, key, evt, silent = false }) {
  if (!router.isOwner(evt)) return true;
  const gid = kind === "group" ? String(target.group_id) : "";
  if (gid && router.floor?.enabled) await router.floor.forceCloseRound(gid).catch(() => {});
  updateFamilyFile(proactiveFamilyFile(router), (f) => { f.rounds = f.rounds ?? {}; if (f.rounds[key]) f.rounds[key].closedAt = Date.now(); });
  router.queued.delete(key);
  const ctrl = router.running.get(key);
  if (ctrl) { try { ctrl.abort(); } catch {} }
  await sendOrSilent(router, target, kind, "好，散会，这一轮打住了。", silent);
  return true;
}

export async function handleMoodCommand(router, arg, { target, kind, key, evt, silent = false }) {
  const reply = (text) => sendOrSilent(router, target, kind, text, silent);
  if (!router.isOwner(evt)) return true;
  const a = String(arg ?? "").trim();
  const botName = router.style()?.name || "我";
  if (!a || /^(status|状态)$/i.test(a)) {
    if (kind === "group" && router.floor?.enabled && router.selfId) {
      const idx = router.floor.botUins().indexOf(String(router.selfId));
      if (idx > 0) await new Promise((r) => setTimeout(r, idx * 180));
    }
    const rec = router.mood.read(key);
    const lab = router.mood.label(rec.value);
    await reply(`${botName}心情：${lab}（${Math.round(rec.value)}/100）${rec.reason ? "，因为" + rec.reason : ""}。`);
    return true;
  }
  if (/^(reset|重置|恢复)$/i.test(a)) {
    const val = router.mood.reset(key, "手动重置");
    await reply(`${botName}心情回到平静了（${val}/100）。`);
    return true;
  }
  const deltaMatch = a.match(/^([+-]?\d+)$/);
  if (deltaMatch) {
    const d = Number(deltaMatch[1]);
    const cur = router.mood.read(key);
    const val = router.mood.set(key, cur.value + d, d >= 0 ? "主人哄了哄" : "手动微调");
    await reply(`${botName}心情${d >= 0 ? "好多啦" : "降了点"}：${router.mood.label(val)}（${val}/100）。`);
    return true;
  }
  await reply("用法：/mood [status|reset|+15|-10]");
  return true;
}

export function formatShortcutsHelp({ privateSelfTest = false, pluginLines = [] } = {}) {
  return [
    "🗣️ 口语快捷语大全（不用打斜杠 · 仅主人可用）",
    "━━━━━━━━━━━━━━",
    ...(privateSelfTest ? [
      "▸ 自测（主人私聊）",
      ...SELF_TEST_SHORTCUTS.map(({ phrases, description }) => `  · ${phrases[0]}  ${description}`),
      "",
    ] : []),
    ...(pluginLines.length ? [...pluginLines, ""] : []),
    "▸ 记忆与承诺",
    "  · 看看记忆 · 你记得我啥    查看本会话记忆",
    "  · 搜记忆 <关键词>          按关键词翻历史记忆",
    "  · 记住：<内容>             记下一条长期记忆",
    "  · 忘掉刚才那条 · 忘掉：<词> 删除指定记忆",
    "",
    "▸ 闭嘴 · 撤回 · 说话方式",
    "  · 闭嘴 [时长] · 先安静会儿 安静旁观不回话但继续记群聊",
    "  · 可以说话了 · 出来吧      提前解禁并接上刚才的话题",
    "  · 把刚才那句撤了 · 撤回2条 撤回最近发出的消息",
    "  · 多说点 · 少说点          调节发言积极度",
    "",
    "▸ 群控 · 模型 · 全员互动",
    "  · 你们都在吗 · 散会        全员报到 · 立刻打住这一轮",
    "  · 大家出来聊聊 <话题>      全员开团围聊",
    "  · 这群随便聊 · 这群只回艾特 切换群自由 · 仅艾特模式",
    "  · 允许插嘴 · 禁止插嘴 · 群状态 管插嘴开关与查全群配置",
    "  · 看看心情 · 哄哄你        查心情 · 直接 +15 哄一哄",
    "  · 看看状态 · 重开一局      查运行状态 · 清空当前上下文",
    "  · 切成高档 · 你能切哪些模型 临时切模型",
    "  · 今晚别主动找我 · 恢复冒泡 暂停 · 恢复主动冒泡",
    "",
    "💡 开头加指定机器人的名字可单独点它；斜杠指令请发 /help。",
  ].join("\n");
}

export async function handleMemorySearch(router, kw, { target, kind, key }) {
  const hits = router.memDb.search(key, kw, 8);
  if (!hits.length) {
    await router.sendText(target, kind, `没搜到跟「${kw}」有关的记忆。`);
    return true;
  }
  const lines = hits.map((r, i) => `${i + 1}. [#${r.id} ${r.visibility}] ${String(r.text).slice(0, 48)}`);
  await router.sendText(target, kind, `找到 ${hits.length} 条：\n` + lines.join("\n") + "\n\n删某条：/forget <编号>");
  return true;
}

function removeFromMemoryMd(router, key, { latest = false, keyword = "" } = {}) {
  try {
    const f = join(router.cfg.paths.dataDir, "memory", String(key).replace(/[^\w:-]/g, "_") + ".md");
    if (!existsSync(f)) return 0;
    const raw = readFileSync(f, "utf8");
    const lines = raw.split(/\r?\n/);
    if (latest) {
      for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].startsWith("- ")) {
          lines.splice(i, 1);
          writeFileSync(f, lines.filter(Boolean).join("\n") + "\n", "utf8");
          return 1;
        }
      }
      return 0;
    }
    if (keyword) {
      const kept = lines.filter((l) => !(l.startsWith("- ") && l.includes(keyword)));
      const diff = lines.length - kept.length;
      if (diff > 0) writeFileSync(f, kept.filter(Boolean).join("\n") + "\n", "utf8");
      return diff;
    }
  } catch {}
  return 0;
}

export async function handleForgetCommand(router, arg, { target, kind, key, evt }) {
  if (!router.isOwner(evt)) return true;
  const a = String(arg ?? "").trim();
  if (!a || /^(all|全部|清空)$/i.test(a)) {
    let cleared = 0;
    if (router.memDb) cleared = router.memDb.clearScope(key);
    await router.sendText(target, kind, `已清空本会话记忆（${cleared} 条）。`);
    return true;
  }
  if (/^(latest|last|刚才|刚刚)$/i.test(a)) {
    const removed = router.memDb?.removeLatest?.(key);
    const mdRemoved = removeFromMemoryMd(router, key, { latest: true });
    if (!removed && !mdRemoved) { await router.sendText(target, kind, "本会话最近没有可删的记忆。"); return true; }
    const label = removed ? `「${String(removed.text).slice(0, 32)}」` : "刚记的那条";
    await router.sendText(target, kind, `好，已忘掉${label}。`);
    return true;
  }
  if (/^#?\d+$/.test(a)) {
    const id = Number(a.replace(/^#/, ""));
    const removed = router.memDb?.removeById?.(id, key);
    if (!removed) { await router.sendText(target, kind, `没找到编号 #${id} 的记忆。`); return true; }
    await router.sendText(target, kind, `好，已删掉 #${removed.id}：「${String(removed.text).slice(0, 32)}」。`);
    return true;
  }
  const rows = router.memDb?.removeByKeyword?.(key, a, 5) ?? [];
  const mdCount = removeFromMemoryMd(router, key, { keyword: a });
  const total = rows.length + mdCount;
  if (!total) { await router.sendText(target, kind, `没找到包含「${a}」的记忆。`); return true; }
  await router.sendText(target, kind, `已删掉与「${a}」相关的记忆（${rows.length || mdCount} 条）。`);
  return true;
}

export async function handleProactiveCommand(router, arg, { target, kind, key, evt, parseDuration, silent = false }) {
  const reply = (text) => sendOrSilent(router, target, kind, text, silent);
  if (!router.isOwner(evt)) return true;
  const a = String(arg ?? "").trim();
  const [subRaw, ...rest] = a.split(/\s+/);
  const sub = String(subRaw || "status").toLowerCase();
  const famFile = proactiveFamilyFile(router);

  if (sub === "off" || sub === "pause" || sub === "停" || sub === "关") {
    const durStr = rest.join(" ");
    const mins = Math.min(Math.max(parseDuration(durStr) ?? 12 * 60, 10), 7 * 24 * 60);
    const until = Date.now() + mins * 60_000;
    router.store.set(key, { proactivePauseUntil: until });
    updateFamilyFile(famFile, (f) => { f.paused = f.paused ?? {}; f.paused[key] = until; });
    await reply(`好，接下来 ${fmtDuration(mins)}（到 ${fmtDeadline(until)}）不主动冒泡了，你找我照常回。`);
    return true;
  }
  if (sub === "on" || sub === "resume" || sub === "开" || sub === "恢复") {
    router.store.set(key, { proactivePauseUntil: 0 });
    updateFamilyFile(famFile, (f) => { if (f.paused) delete f.paused[key]; });
    await reply("好，恢复正常主动冒泡了。");
    return true;
  }
  const until = proactivePauseUntil(router, key);
  const pauseLine = until ? `当前：已暂停（到 ${fmtDeadline(until)} 自动恢复）。` : "当前：正常开启中。";
  await reply(pauseLine);
  return true;
}
