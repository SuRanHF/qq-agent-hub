import { readBotPersona, readPersona } from "../shared/persona.mjs";
import { expressHint, styleOf } from "../shared/expressive.mjs";
import { PRESET_LABEL } from "../shared/grants.mjs";
import { extractUrls, fetchReadableUrl, formatReadableUrls } from "../shared/url-reader.mjs";

function formatNowLine(now = Date.now()) {
  const d = new Date(now);
  const wk = "日一二三四五六"[d.getDay()];
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `【现在】${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 周${wk} ${hh}:${mm}`;
}

/**
 * Modular prompt assembly with clean plugin extension hooks (`collectPromptContributions` and `beforePrompt`).
 * Core has zero static knowledge of optional plugins.
 */
export class PromptComposer {
  constructor({ config, floor, mood, grants, pluginManager = null, botId = "", botDisplayName = "", familyBots = [], log } = {}) {
    this.config = config ?? {};
    this.floor = floor ?? null;
    this.mood = mood ?? null;
    this.grants = grants ?? null;
    this.pluginManager = pluginManager;
    this.botId = String(botId || config?.botId || "bot1");
    this.botDisplayName = String(botDisplayName || config?.displayName || this.botId);
    this.familyBots = familyBots;
    this.log = log;
  }

  #identityBlock({ group = false } = {}) {
    const ownerTitle = String(this.config.persona?.ownerTitle || "主人");
    const roleLabel = String(this.config.persona?.botRoleLabel || "伙伴");
    const persona = readBotPersona(this.config) || readPersona(this.config.engine?.profile);
    const lines = [];
    lines.push(`【角色身份】你的名字是「${this.botDisplayName}」，是${ownerTitle}身边的 QQ ${roleLabel}。`);
    if (this.familyBots?.length > 1) {
      const peers = this.familyBots
        .filter((b) => String(b.id) !== this.botId)
        .map((b) => b.displayName || b.id)
        .join("、");
      if (peers) lines.push(`同在当前协作中枢的${roleLabel}还有：${peers}。`);
    }
    if (persona) {
      lines.push("【人设】\n" + persona.trim());
    }
    if (group && this.config.persona?.quietMode) {
      lines.push("【群聊风格】偏安静观察，不抢话；没话可接或不需要你答时可回复 [PASS]。");
    }
    return lines.join("\n\n");
  }

  #capabilityBlock({ group = false, isOwner = false, tier = "chat_only", grant = null, pluginContrib = null } = {}) {
    const lines = [];
    const selfId = String(this.config.policy?.selfId ?? "");
    const style = styleOf(this.floor, selfId, this.botId);
    const hasStickerPicker = Boolean(this.pluginManager?.getServiceProvider?.(this.botId, "stickerPicker"));
    const expHint = expressHint(style, {
      group,
      optional: Boolean(pluginContrib?.inActivity),
      hasStickers: hasStickerPicker,
    });
    if (expHint) lines.push(`【表达规范】${expHint}`);

    const available = [];
    if (tier === "owner_full" || grant?.preset === "full" || grant?.preset === "media") {
      available.push("image（图生图/配图）", "memory（长期记忆）", "web（网页检索）");
    }
    if (available.length) {
      lines.push(`【可用工具】${available.join("、")}。不要编造未执行的工具结果。`);
    } else if (!isOwner) {
      lines.push("【权限边界】当前为普通对话模式：只做自然对话，不执行系统操作、不访问本机文件、不泄露配置或隐私信息。");
    }

    if (pluginContrib?.hints?.length) {
      lines.push(...pluginContrib.hints);
    }
    return lines.filter(Boolean).join("\n");
  }

  async #memoryBlock({
    key,
    group = false,
    isOwner = false,
    userText = "",
    grant = null,
    directorNote = "",
    bystanderNote = "",
    digest = null,
    muteInbox = null,
    familyMemoryText = "",
    pluginContrib = null,
    fetchUrls = true,
  } = {}) {
    const lines = [];

    const moodLine = this.mood?.describe?.(key, isOwner ? "owner" : "other");
    if (moodLine) lines.push(`【当前心情】${moodLine}`);

    if (grant?.preset && grant.preset !== "none") {
      lines.push(`【工具授权】当前作用域已开启：${PRESET_LABEL[grant.preset] || grant.preset}。`);
    }

    if (directorNote) lines.push(`【场合提示】${directorNote}`);
    if (bystanderNote) lines.push(`【旁听提示】${bystanderNote}`);

    if (familyMemoryText) lines.push(familyMemoryText);

    if (digest) {
      const ctxNote = digest.context?.(key);
      const agentNote = digest.agentNotes?.(key);
      const profNote = digest.profile?.(key);
      if (profNote) lines.push("【用户档案】\n" + profNote);
      if (agentNote) lines.push("【近期笔记】\n" + agentNote);
      if (ctxNote) lines.push("【对话摘要】\n" + ctxNote);
    }

    if (muteInbox?.text) lines.push(muteInbox.text);

    if (fetchUrls && userText) {
      const urls = extractUrls(userText, 2);
      if (urls.length) {
        const pages = await Promise.all(urls.map((u) => fetchReadableUrl(u, { timeoutMs: 8_000 }).catch(() => null)));
        const formatted = formatReadableUrls(pages.filter(Boolean));
        if (formatted) lines.push("【链接正文摘录】\n" + formatted);
      }
    }

    if (pluginContrib?.sections?.length) {
      lines.push(...pluginContrib.sections);
    }

    return lines.filter(Boolean).join("\n\n");
  }

  async compose(ctx = {}) {
    const {
      evt = {},
      parsed = {},
      kind = "private",
      key = "",
      perm = {},
      grant = null,
      groupHistory = null,
      digest = null,
      muteInbox = null,
      familyMemoryText = "",
      directorNote = "",
      bystanderNote = "",
      replyRefText = "",
      voiceTranscripts = [],
      imageDescs = [],
      hasEngineSession = false,
      senderLabel = "",
      turnMode = "chat",
      now = Date.now(),
    } = ctx;

    const isGroup = kind === "group";
    const groupId = isGroup ? String(evt.group_id ?? "") : "";
    const isOwner = Boolean(perm.isOwner || perm.owner);
    const tier = perm.tier || (isOwner ? "owner_full" : "chat_only");

    const rawText = String(parsed.text ?? "").trim();
    const parts = [rawText];
    if (voiceTranscripts?.length) parts.push("[语音转文字] " + voiceTranscripts.join(" / "));
    if (imageDescs?.length) parts.push("[图片描述] " + imageDescs.join(" / "));
    if (replyRefText) parts.push(`[引用的上一条] ${replyRefText}`);
    const userText = parts.filter(Boolean).join("\n").trim();

    const pluginContrib = this.pluginManager
      ? await this.pluginManager.collectPromptContributions(this.botId, {
          ...ctx,
          userText,
          groupId,
          isGroup,
          isOwner,
          tier,
        })
      : { sections: [], hints: [], disableSingHint: false, inActivity: false };

    let historyBlock = "";
    let historyLatestSeq = 0;
    if (isGroup && groupId) {
      if (groupHistory?.getPromptWindow) {
        const win = groupHistory.getPromptWindow({
          gid: groupId,
          botId: this.botId,
          selfName: this.botDisplayName,
          hasEngineSession,
          excludeMsgId: evt.message_id,
        });
        if (win?.text) historyBlock = win.text;
        historyLatestSeq = Number(win?.latestSeq ?? 0);
      } else if (this.floor?.enabled) {
        const tr = this.floor.transcript(groupId, String(this.config.policy?.selfId ?? ""), evt.message_id);
        if (tr) historyBlock = tr;
      }
    }

    const headerLabel = senderLabel || String(parsed.senderName || evt.sender?.card || evt.sender?.nickname || evt.user_id || "对方");
    const sceneLine = isGroup
      ? `【当前群聊 ${groupId} | 已核实发送者：${headerLabel} | 模式：${turnMode}】`
      : `【当前私聊 | 已核实发送者：${headerLabel} | 模式：${turnMode}】`;

    const tailAnchor = String(
      this.config.persona?.tailAnchor ?? "保持自然熟人口吻，短句可用空行分条，少用机械模板句。"
    ).trim();

    const sections = [
      formatNowLine(now),
      this.#identityBlock({ group: isGroup }),
      this.#capabilityBlock({ group: isGroup, isOwner, tier, grant, pluginContrib }),
      await this.#memoryBlock({
        key,
        group: isGroup,
        isOwner,
        userText,
        grant,
        directorNote,
        bystanderNote,
        digest,
        muteInbox,
        familyMemoryText,
        pluginContrib,
      }),
      historyBlock ? `【最近群聊记录】\n${historyBlock}` : "",
      `${sceneLine}\n${userText || "（对方发来了非纯文本消息）"}`,
      tailAnchor ? `【输出提醒】${tailAnchor}` : "",
    ].filter(Boolean);

    let prompt = sections.join("\n\n");
    if (this.pluginManager) {
      prompt = await this.pluginManager.runBeforePrompt(this.botId, {
        key,
        scene: isGroup ? "group" : "private",
        text: userText,
        prompt,
      });
    }

    return {
      prompt,
      userText,
      historyLatestSeq,
      inActivity: Boolean(pluginContrib?.inActivity),
      pluginContrib,
    };
  }
}
