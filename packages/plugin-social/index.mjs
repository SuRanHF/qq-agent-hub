import { join } from "node:path";
import { AiRadar } from "./src/ai-radar.mjs";
import { BotSalon } from "./src/bot-salon.mjs";
import { isAskingOwnerWhereabouts, OwnerPresence } from "./src/owner-presence.mjs";
import { SocialManager } from "./src/qq-social.mjs";

const DARK_AI_FLAG_RE = /\[疑似AI\]/g;

/**
 * Optional Multi-Bot Social, Request Approval, Owner Presence & AI Radar plugin.
 * Subscribes to `gomoku:match_end` and `sing:cover_done` on the Hub EventBus.
 */
export default {
  id: "social",
  name: "Multi-Bot Social & Radar",
  version: "0.1.0",
  description: "多机器人 QQ 互动、好友/加群审批、主人近况感知与外部 AI 识别雷达（纯标准 OneBot v11）",

  async setupHub({ hub = null, hubBots = [], hubConfig = {}, hubDataDir = ".", bus = null, options = {}, log } = {}) {
    const ownerTitle = hubConfig?.hub?.ownerTitle || "主人";
    const ownerUin = hubConfig?.bots?.find((b) => b.enabled !== false && b.config?.policy?.owner)?.config?.policy?.owner || "";

    const aiRadar = new AiRadar({
      dbFile: options.radarDbFile ?? join(hubDataDir, "ai-radar.db"),
      ownerUin,
      botUins: () => hubBots.map((b) => b.selfId).filter(Boolean),
      isFriendlyGroup: (gid) => hub?.groupControl?.isAiFriendlyGroup?.(gid) ?? false,
      log,
    });

    const ownerPresence = new OwnerPresence(
      options.presenceFile ?? join(hubDataDir, "owner-presence.json"),
      log,
      ownerTitle
    );

    const salon = new BotSalon({
      dbFile: options.salonDbFile ?? join(hubDataDir, "salon.db"),
      bots: hubBots,
      director: hub?.groupDirector ?? null,
      groupHistory: hub?.groupHistory ?? null,
      pluginManager: hub?.pluginManager ?? null,
      ownerTitle,
      stepDelayMs: options.stepDelayMs ?? 2_400,
      dmTurns: options.dmTurns ?? 4,
      log,
    });

    const social = new SocialManager({
      dbFile: options.socialDbFile ?? join(hubDataDir, "social.db"),
      bots: hubBots,
      familyFile: hubConfig?.hub?.familyFile || "",
      ownerUin,
      ownerTitle,
      salon,
      log,
    });

    // Expose cleanly to optional HubGroupControl if running inside Hub
    if (hub?.groupControl) {
      hub.groupControl.sisterSalon = salon;
      hub.groupControl.ownerPresence = ownerPresence;
      hub.groupControl.aiRadar = aiRadar;
    }

    const unsubs = [];
    if (bus?.on) {
      unsubs.push(bus.on("gomoku:match_end", (ev) => {
        salon.noteEvent({ type: "gomoku_end", ...ev });
      }));
      unsubs.push(bus.on("sing:cover_done", (ev) => {
        salon.noteEvent({ type: "sing_cover", ...ev });
      }));
    }

    return {
      aiRadar,
      ownerPresence,
      salon,
      social,
      dashboardNavs: [
        { id: "salon", icon: "💬", label: "Bot 互动", title: "机器人 QQ 互动", subtitle: "查看与触发在线机器人之间的私聊及群互动" },
        { id: "social", icon: "👋", label: "好友/加群", title: "好友与加群审批", subtitle: "审批标准 OneBot 好友与加群请求" },
        { id: "radar", icon: "🤖", label: "AI 雷达", title: "外部 AI 识别雷达", subtitle: "识别并管理群内其他 AI 机器人账号" },
      ],
      async handleDashboardRoute(req, res, url, { json, readJsonBody }) {
        if (url.pathname === "/api/sister-salon" || url.pathname === "/api/bot-salon") {
          if (req.method === "GET") {
            const limit = Number(url.searchParams.get("limit") || 15);
            const topology = await salon.refreshTopology({ force: false }).catch(() => ({ groups: [], friendPairs: [], unpairedBots: [] }));
            return json(200, { status: salon.status(), topology, sessions: salon.listSessions(limit) }), true;
          }
          if (req.method === "POST") {
            const body = await readJsonBody();
            if (body.action === "refresh") {
              const topology = await salon.refreshTopology({ force: true });
              return json(200, { ok: true, topology }), true;
            }
            if (body.action === "toggle_group") {
              const ok = salon.setGroupEnabled(body.groupId, Boolean(body.enabled));
              return json(200, { ok }), true;
            }
            return json(200, salon.triggerNow(body)), true;
          }
        }
        if (url.pathname === "/api/social") {
          if (req.method === "GET") {
            return json(200, { policy: social.getPolicy(), items: social.listRequests(50) }), true;
          }
          if (req.method === "POST") {
            const body = await readJsonBody();
            if (body.action === "policy") return json(200, { ok: true, policy: social.setPolicy(body.friendPolicy) }), true;
            if (body.action === "decide") return json(200, await social.decideRequest(body.id, Boolean(body.approve), "dashboard")), true;
            if (body.action === "poll_doubt") return json(200, { ok: true, count: await social.pollDoubtFriendsNow() }), true;
            if (body.action === "send_sister_cards" || body.action === "send_cards") return json(200, await social.sendBotContactCards({ groupId: body.groupId || "" })), true;
          }
        }
        if (url.pathname === "/api/ai-radar") {
          if (req.method === "GET") {
            return json(200, { items: aiRadar.listProfiles(50) }), true;
          }
          if (req.method === "POST") {
            const body = await readJsonBody();
            const ok = aiRadar.setManualState(body.uin, body.action);
            return json(200, { ok }), true;
          }
        }
        return false;
      },
      async tick({ now }) {
        await social.pollDoubtFriends(now).catch(() => {});
        await salon.tick(now).catch(() => {});
      },
      async stop() {
        for (const fn of unsubs) { try { fn(); } catch {} }
        await salon.awaitRun().catch(() => {});
        salon.close();
        social.close();
        aiRadar.close();
      },
    };
  },

  async setupBot({ bot, hubPlugin = null, config = {} } = {}) {
    if (!hubPlugin) return {};
    const { aiRadar, ownerPresence, salon, social } = hubPlugin;

    return {
      async onRequestEvent(evt) {
        return social.handleRequestEvent(bot, evt);
      },

      async onPrivateSiblingMessage(evt, parsed) {
        return salon.handleIncomingBotDm(bot, evt, parsed);
      },

      async onIncomingMessage(ctx) {
        const { evt, parsed, kind, perm, receivedAt } = ctx;
        const aiProfile = aiRadar.observeIncoming({ evt, parsed, kind, receivedAt });
        if (aiProfile?.isSuspect) ctx.aiProfile = aiProfile;
        if (aiProfile?.isConfirmedAi) {
          salon.noteEvent({ type: "external_ai", gid: evt?.group_id, dedupeKey: `extai:${aiProfile.uin}` });
        }

        const gid = kind === "group" ? String(evt?.group_id ?? "") : "";
        const ownerUin = String(config.policy?.owner || "");
        const mentionsOwner = ownerUin && Array.isArray(parsed?.mentions) && parsed.mentions.map(String).includes(ownerUin);
        const speakerUin = String(evt?.user_id ?? "");
        const peer = bot.hubBots?.find((b) => String(b.selfId || "") === speakerUin);

        ownerPresence.observeIncoming({
          botId: bot.id,
          kind,
          groupId: gid,
          isOwner: Boolean(perm?.isOwner),
          isSibling: Boolean(peer),
          speakerBotId: peer?.id || "",
          speakerName: peer?.displayName || "",
          text: parsed?.text || "",
          mentionsOwner,
          namedOwner: false,
        });
        salon.noteActivity({ kind, isOwner: Boolean(perm?.isOwner), aiSuspect: aiProfile?.isSuspect, gid });
      },

      checkShieldBypass(ctx) {
        const p = ctx.aiProfile;
        if (!p) return null;
        if (p.isFriendlyAi && !p.loopTripped) {
          return { bypassSoftCool: true, aiProfile: p };
        }
        return { aiProfile: p };
      },

      checkGroupFloor(ctx) {
        const p = ctx.aiProfile;
        const notes = [];
        if (p?.loopTripped) {
          return { handled: true };
        }
        if (p?.isFriendlyAi) {
          notes.push(`对方「${p.nick || p.uin}」是已标定的友好外部 AI，可自然顺畅接话。`);
        } else if (p?.isSuspect) {
          notes.push("对方特征疑似外部 AI，回 1~2 句即可，不要陷入机械互夸或无休止问答。");
        }
        const askingOwner = isAskingOwnerWhereabouts(ctx.parsed?.text, {
          mentionsOwner: Boolean(config.policy?.owner && ctx.parsed?.mentions?.map(String).includes(String(config.policy.owner))),
        });
        const presence = ownerPresence.getForBot(bot.id);
        return {
          ...(notes.length ? { directorNote: notes.join("；") } : {}),
          askingOwner,
          canCoverOwner: Boolean(askingOwner && presence),
        };
      },

      async collectPromptContributions(composeCtx) {
        const presenceText = ownerPresence.formatPromptBlock(bot.id, {
          kind: composeCtx.isGroup ? "group" : "private",
          isOwner: composeCtx.isOwner,
          askingOwner: isAskingOwnerWhereabouts(composeCtx.userText),
        });
        if (!presenceText) return null;
        return { sections: [presenceText] };
      },

      async afterReply({ reply, ctx }) {
        let out = String(reply ?? "");
        if (DARK_AI_FLAG_RE.test(out)) {
          DARK_AI_FLAG_RE.lastIndex = 0;
          if (ctx?.evt?.user_id) aiRadar.flagFromSibling(ctx.evt.user_id, ctx.evt.group_id);
          out = out.replace(DARK_AI_FLAG_RE, "").trim();
        }
        if (ctx?.kind === "group" && ctx.aiProfile?.isSuspect && ctx.evt?.user_id) {
          aiRadar.noteBotRepliedToAi(ctx.evt.group_id, ctx.evt.user_id);
        }
        return out;
      },

      async handleNaturalCommand(raw, ctx) {
        return social.handleOwnerApprovalText(bot, raw, ctx);
      },

      commands: {
        async salon(arg, { reply, isOwner }) {
          if (!isOwner) return false;
          const r = salon.triggerNow({ topic: String(arg ?? "").trim() });
          return reply(r.started ? "已触发在线机器人社交小剧场。" : "当前互动正在进行或暂不可用。");
        },
        async social(arg, { reply, isOwner }) {
          if (!isOwner) return false;
          const items = social.listRequests(10).filter((x) => x.status === "pending");
          if (!items.length) return reply("当前没有待审批的好友或加群请求。");
          return reply(items.map((r) => `#${r.id} [${r.bot_name}] ${r.req_kind} ${r.user_nick}(${r.user_id})`).join("\n"));
        },
      },

      helpLines(isOwner) {
        if (!isOwner) return [];
        const p = config.policy?.commandPrefix || "/";
        return [
          `${p}social — 查看待审批好友与加群请求`,
          `${p}salon [话题] — 触发在线机器人社交小剧场`,
        ];
      },
    };
  },
};
