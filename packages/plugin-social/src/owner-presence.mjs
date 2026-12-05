import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** 允许对外按需代答的主人中性近况白名单与默认保质期。 */
export const STATUS_CATALOG = {
  sleeping: { label: "去睡觉了", ttlMs: 8 * 3600_000 },
  dnd: { label: "有事先别打扰", ttlMs: 12 * 3600_000 },
  busy: { label: "在忙", ttlMs: 3 * 3600_000 },
  eating: { label: "去吃饭了", ttlMs: 1.5 * 3600_000 },
  shower: { label: "去洗澡了", ttlMs: 1 * 3600_000 },
  out: { label: "出门了", ttlMs: 3 * 3600_000 },
  gaming: { label: "打游戏去了", ttlMs: 2.5 * 3600_000 },
  away: { label: "暂时离开一下", ttlMs: 2 * 3600_000 },
};

const CONFIDENTIAL_RE = /(?:别跟(?:群里|她们|他们|别人|大家)说|别告诉(?:别人|大家|群里)|先保密|保密|别往群里说|悄悄告诉你)/;
const CLEAR_RE = /(?:还没睡|睡不着|没去睡|不想睡|醒了|睡醒了|刚醒|起床了|回来了|忙完了|吃完了|洗完了|不忙了)/;

const PEER_UNCERTAIN_RE = /(?:[?？]|不知道|不清楚|没说|可能|大概|猜|应该吧|吗[。！!~～]*$)/;
const PEER_SPEECH_PATTERNS = [
  ["dnd", /(?:先别找|别找他|别打扰|勿扰|有事.*别找|最近.*有事)/],
  ["sleeping", /(?:睡(?:觉|着|了|去)|刚睡|先睡|休息了)/],
  ["busy", /(?:在忙|忙着|开会|干活)/],
  ["eating", /(?:吃饭|干饭)/],
  ["shower", /(?:洗澡|冲凉)/],
  ["out", /(?:出门|出去了)/],
  ["gaming", /(?:打游戏|开黑)/],
  ["away", /(?:离开了|走开了|不在)/],
];

/** 判断主人是否明确叮嘱保密（命中即一票否决，不记对外状态）。 */
export function isConfidentialMention(text) {
  return CONFIDENTIAL_RE.test(String(text ?? ""));
}

/** 从主人本人发的消息中识别明确中性去向、保密拒记、主动解除或普通冒泡活跃。 */
export function detectOwnerStatusFromSelf(text) {
  const t = String(text ?? "").trim();
  if (!t) return null;
  if (isConfidentialMention(t)) return { confidential: true };
  if (CLEAR_RE.test(t)) return { clear: true };

  const askingOthers = /[?？]\s*$/.test(t)
    || /吗[?？。！!~～]*$/.test(t)
    || (/呢[?？。！!~～]*$/.test(t) && !/^(?:我|先)/.test(t))
    || /你(?:也|先|快|早点|去)?(?:去?睡|忙)|晚安.*(?:快睡|早点睡)/.test(t);
  if (askingOthers) return { active: true };

  if (/(?:我|最近|这几天|今天|先).*(?:先别找我|别找我|别打扰我|勿扰|有事.*别找)/.test(t)) return { status: "dnd", ...STATUS_CATALOG.dnd };
  if (!/(?:昨天|刚才|昨晚|早上|今天下午|本来|差点|差点就|想多|多)睡/.test(t) && !/你[^，。！？]*睡/.test(t)) {
    const sleepSelf = /(?:(?:我|先|准备|打算|要|去)(?:去?睡觉|睡[了啦咯去]|先睡|去睡)|^(?:去?睡觉|睡[了啦咯去]|先睡|去睡))(?:[啦了咯啊呀呢吧~～!！。\s]|$)/.test(t)
      || /^(?:那|行|好|嗯|唔)?\s*晚安[啦了咯呀啊~～!！。]*$/.test(t);
    if (sleepSelf) return { status: "sleeping", ...STATUS_CATALOG.sleeping };
  }
  if (/(?:我|先|去)(?:去?洗澡|冲个凉|冲凉|洗个澡)/.test(t)) return { status: "shower", ...STATUS_CATALOG.shower };
  if (/(?:我|先|去|出去)(?:去?吃饭|干饭|吃午饭|吃晚饭|吃早饭|吃夜宵|觅食)/.test(t)) return { status: "eating", ...STATUS_CATALOG.eating };
  if (/(?:我|先)(?:去?忙|开会|上班|干活|忙一会儿|忙去了|处理点事)/.test(t)) return { status: "busy", ...STATUS_CATALOG.busy };
  if (/(?:我|先)(?:出门|出去一趟|出去了|出去办点事)/.test(t)) return { status: "out", ...STATUS_CATALOG.out };
  if (/(?:我|先|去)(?:打游戏|开黑|打把游戏|玩游戏去了)/.test(t)) return { status: "gaming", ...STATUS_CATALOG.gaming };
  if (/(?:我|先)(?:离开一下|走开一下|有事离开|先撤了|先下了)/.test(t)) return { status: "away", ...STATUS_CATALOG.away };

  return { active: true };
}

/** 判断群内发言是否在询问主人的去向。 */
export function isAskingOwnerWhereabouts(text, { mentionsOwner = false, namedOwner = false } = {}) {
  const t = String(text ?? "").trim();
  if (!t) return false;
  if (/(?:主人|老板|老大)(?:去哪|干嘛|干啥|人呢|呢|睡了|睡着|在吗|在不在|怎么不回|哪去了)/.test(t)) return true;
  if (!mentionsOwner && !namedOwner) return false;
  if (/(?:去哪|干嘛|干啥|人呢|在吗|在不在|怎么不回|哪去了|睡了|忙啥|找你|回消息|冒泡|去干嘛)/.test(t)) return true;
  if (/(?:呢[?？\s]*$|[?？])/.test(t)) return true;
  const bare = t.replace(/@\S+/g, "").replace(/^(?:主人|老板|老大)+/, "").replace(/[\s,，。.!！~～呀啊呢吗喂]+/g, "");
  return bare.length <= 1;
}

/** 从同伴机器人在群里的回复中识别是否透露了主人的近况（仅用于同群伙伴顺带听见并记住）。 */
export function detectOwnerStatusFromPeerGroupSpeech(text, { contextAskingOwner = false } = {}) {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!t || PEER_UNCERTAIN_RE.test(t)) return null;
  const refersOwner = /(?:主人|他|她|让我|帮他|替他)/.test(t);
  if (!refersOwner) {
    if (!contextAskingOwner || [...t].length > 24 || /我/.test(t)) return null;
  }
  for (const [status, re] of PEER_SPEECH_PATTERNS) {
    if (re.test(t)) return { status, ...STATUS_CATALOG[status] };
  }
  return null;
}

export { detectOwnerStatusFromPeerGroupSpeech as detectOwnerStatusFromSisterGroupSpeech };

function formatAgo(msDiff) {
  const mins = Math.max(1, Math.round(Math.max(0, msDiff) / 60_000));
  if (mins >= 60) {
    const hrs = Math.round((mins / 60) * 10) / 10;
    return `约 ${hrs} 小时前`;
  }
  return `约 ${mins} 分钟前`;
}

/**
 * 按机器人隔离的主人实时近况板：
 *   - 每个机器人只记住自己从主人私聊听来的、群里主人自己说的、或同群伙伴提到的近况；
 *   - 带保质期且主人一冒泡即清零。
 */
export class OwnerPresence {
  constructor(filePath, log = null, ownerTitle = "主人") {
    this.file = String(filePath);
    this.log = log;
    this.ownerTitle = ownerTitle || "主人";
    this.data = { byBot: {} };
    this.lastRaw = null;
    this.recentOwnerAskByGroup = new Map();
    this.#reloadIfChanged();
  }

  #reloadIfChanged() {
    try {
      if (!existsSync(this.file)) {
        if (this.lastRaw !== "") { this.data = { byBot: {} }; this.lastRaw = ""; }
        return;
      }
      const raw = readFileSync(this.file, "utf8");
      if (raw === this.lastRaw) return;
      const parsed = JSON.parse(raw || "{}");
      this.data = { byBot: (parsed && typeof parsed.byBot === "object" && parsed.byBot) ? parsed.byBot : {} };
      this.lastRaw = raw;
    } catch (err) {
      this.log?.warn?.("ownerPresence reload failed", String(err?.message ?? err).slice(0, 120));
    }
  }

  #save() {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const raw = JSON.stringify(this.data, null, 2) + "\n";
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, raw, "utf8");
      try { renameSync(tmp, this.file); } catch {
        writeFileSync(this.file, raw, "utf8");
        try { rmSync(tmp, { force: true }); } catch {}
      }
      this.lastRaw = raw;
    } catch (err) {
      this.log?.warn?.("ownerPresence save failed", String(err?.message ?? err).slice(0, 120));
    }
  }

  getForBot(botId, now = Date.now()) {
    const bid = String(botId ?? "").trim();
    if (!bid) return null;
    this.#reloadIfChanged();
    const entry = this.data.byBot?.[bid];
    if (!entry || !STATUS_CATALOG[entry.status]) return null;
    if (now >= Number(entry.expiresAt ?? 0)) return null;
    return entry;
  }

  setForBot(botId, { status, source = "private", heardFrom = "", heardGroupId = "", expiresAt = null, now = Date.now() } = {}) {
    const bid = String(botId ?? "").trim();
    const spec = STATUS_CATALOG[status];
    if (!bid || !spec) return null;
    this.#reloadIfChanged();
    const exp = Number.isFinite(Number(expiresAt)) && Number(expiresAt) > now ? Number(expiresAt) : now + spec.ttlMs;
    const entry = {
      status,
      label: spec.label,
      source: String(source || "private"),
      heardFrom: String(heardFrom || ""),
      heardGroupId: String(heardGroupId || ""),
      updatedAt: now,
      expiresAt: exp,
    };
    this.data.byBot[bid] = entry;
    this.#save();
    return entry;
  }

  clearForBot(botId) {
    const bid = String(botId ?? "").trim();
    if (!bid) return false;
    this.#reloadIfChanged();
    if (!this.data.byBot?.[bid]) return false;
    delete this.data.byBot[bid];
    this.#save();
    return true;
  }

  setByTool({ botId, status, now = Date.now() } = {}) {
    if (status === "clear") {
      this.clearForBot(botId);
      return { ok: true, cleared: true, label: "已恢复在线" };
    }
    const entry = this.setForBot(botId, { status, source: "private_tool", now });
    if (!entry) return { ok: false, error: "不支持的状态标签" };
    return { ok: true, entry };
  }

  observeIncoming({
    botId, kind, groupId = "", isOwner = false, isSibling = false,
    speakerBotId = "", speakerName = "", text = "", mentionsOwner = false, namedOwner = false, now = Date.now(),
  } = {}) {
    const bid = String(botId ?? "").trim();
    const gid = String(groupId ?? "");
    if (!bid) return null;

    if (isOwner) {
      const det = detectOwnerStatusFromSelf(text);
      if (!det || det.confidential) return null;
      if (det.status) {
        return this.setForBot(bid, {
          status: det.status,
          source: kind === "group" ? "group_owner" : "private",
          heardGroupId: kind === "group" ? gid : "",
          now,
        });
      }
      if (det.clear || det.active) this.clearForBot(bid);
      return null;
    }

    if (kind === "group") {
      if (gid && isAskingOwnerWhereabouts(text, { mentionsOwner, namedOwner })) {
        this.recentOwnerAskByGroup.set(gid, now);
      }
      if (isSibling) {
        const recentAsk = gid ? now - (this.recentOwnerAskByGroup.get(gid) ?? 0) <= 3 * 60_000 : false;
        const hit = detectOwnerStatusFromPeerGroupSpeech(text, { contextAskingOwner: recentAsk });
        if (hit) {
          const spkEntry = speakerBotId ? this.getForBot(speakerBotId, now) : null;
          const inheritExp = spkEntry?.status === hit.status ? spkEntry.expiresAt : null;
          return this.setForBot(bid, {
            status: hit.status,
            source: "heard_in_group",
            heardFrom: speakerName || speakerBotId,
            heardGroupId: gid,
            expiresAt: inheritExp,
            now,
          });
        }
      }
    }
    return null;
  }

  formatPromptBlock(botId, { kind = "group", isOwner = false, askingOwner = false, now = Date.now() } = {}) {
    const e = this.getForBot(botId, now);
    if (!e) return "";
    const owner = this.ownerTitle;
    const ago = formatAgo(now - Number(e.updatedAt ?? now));
    if (kind === "group") {
      const srcDesc = e.source === "heard_in_group"
        ? `你刚才在群里听${e.heardFrom || "同伴"}提到过`
        : e.source === "group_owner"
          ? `${owner}${ago}在群里自己说过`
          : `${owner}${ago}在私聊里只跟你提过（没听你说过的同伴并不知道）`;
      const lines = [
        `【你知情的${owner}近况】${srcDesc}：${owner}目前「${e.label}」。`,
        `· 尺度铁律：群里没人问${owner}时绝不主动广播；只有当别人问起去向时，才顺嘴自然帮回一句粗去向，绝不泄露私聊原文或细节。`,
      ];
      if (askingOwner) lines.push(`· 眼下群里正好有人在找${owner}或问去向，你可以顺嘴自然帮回一句。`);
      return lines.join("\n");
    }
    if (kind === "private" && isOwner) {
      return `【你记得的${owner}近况】你印象中${owner}${ago}提到过「${e.label}」（如果已经回来了就照常聊；若是主动发起消息，尽量轻声简短别打扰）。`;
    }
    return "";
  }
}
