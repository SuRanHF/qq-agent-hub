import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Proactive messages: time-windowed idle outreach + afterglow follow-up rounds,
 * coordinated across multiple bots via a shared family lock/state file.
 */
export default {
  name: "proactive",
  setup({ config, log, options = {}, run, paceOf, ownerPresenceOf, privateControlOf }) {
    const dir = join(config.paths.dataDir, "proactive");
    mkdirSync(dir, { recursive: true });
    const stateFile = join(dir, "state.json");
    const ownerTitle = String(config.persona?.ownerTitle || "主人");
    const roleLabel = String(config.persona?.botRoleLabel || "同伴");

    const cfg = {
      targets: [],
      maxPerDay: 2,
      windowStart: 10,
      windowEnd: 2,
      idleHours: 0.25,
      stopAfterUnanswered: 5,
      checkEveryMin: 3,
      minGapHours: options?.idleHours === 0 ? 0 : 0.3,
      jitterMin: 5,
      familyGapMin: 8,
      groupIdleHours: 0.25,
      groupMaxIdleHours: 72,
      groupMaxPerDay: 4,
      afterglow: {
        enabled: true,
        baseP: 0.32,
        tau: 10,
        windowMin: 25,
        minGapMin: 1.5,
        nightStart: 1.5,
        nightEnd: 8.5,
        phaseOffsetSec: 0,
        join: { baseJoin: 0.72, tauJoin: 65, stepDecay: 0.82 },
      },
      familyFile: config.paths?.hubDataDir
        ? join(config.paths.hubDataDir, "proactive-shared.json")
        : join(tmpdir(), "qq-agent-hub-proactive.json"),
      moods: {
        "miss-long": "两天没动静了，有点想你，也有点不确定是不是打扰到你了——语气轻一点，别黏。",
        miss: "半天没说话了，有点想念，随口找句话头就行。",
        casual: "刚分开没多久，随便找个由头聊聊今天的小事。",
        bored: "有点无聊，想找人说话，但别用「陪我」这种口气。",
        worry: "对方上次听起来状态不太好，先问一句怎么样了，不要给建议。",
        cheer: "对方上回挺开心的，顺着那个劲问一句后续。",
        polite: "隔了大半天了，随口问一句近况，别黏、别撒娇。",
        "polite-long": "两天没联系了，轻轻打个招呼就好，别说想念。",
      },
      prompt:
        "现在轮到你主动找 TA 说话了（不是你回复，而是你先开口）。用一两句自然的短句，像熟人突然想到 TA 一样；不要解释你在执行任务，不要提主动消息规则。",
      ...options,
    };

    const me = String(config.paths.dataDir);
    const localDate = (ms = Date.now()) => {
      const d = new Date(ms);
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    };
    const capDay = Number(cfg.maxPerDay ?? 0);
    const capGroup = Number(cfg.groupMaxPerDay ?? 0);
    const capUnanswered = Number(cfg.stopAfterUnanswered ?? 0);
    const capLabel = (n) => (n > 0 ? String(n) : "不限");

    const load = () => {
      if (!existsSync(stateFile)) return {};
      try {
        return JSON.parse(readFileSync(stateFile, "utf8"));
      } catch {
        return {};
      }
    };
    const save = (s) => writeFileSync(stateFile, JSON.stringify(s, null, 2) + "\n", "utf8");
    const ownerKey = config.policy?.owner ? `p:${config.policy.owner}` : "";
    const knownOwnerQuietStatus = (key) => {
      if (!ownerKey || key !== ownerKey || typeof ownerPresenceOf !== "function") return null;
      const st = ownerPresenceOf();
      return st && ["sleeping", "dnd", "busy"].includes(st.status) ? st : null;
    };

    const readFamily = () => {
      try {
        return JSON.parse(readFileSync(cfg.familyFile, "utf8"));
      } catch {
        return {};
      }
    };
    const familyUpdate = (fn) => {
      try {
        const f = readFamily();
        fn(f);
        writeFileSync(cfg.familyFile, JSON.stringify(f) + "\n", "utf8");
      } catch (err) {
        log?.warn?.("proactive family file failed", String(err.message ?? err).slice(0, 120));
      }
    };

    const readRound = (key) => {
      const r = readFamily().rounds?.[key];
      if (!r) return null;
      const closed = r.closedAt && Date.now() - r.closedAt < 3 * 60_000;
      const alive = !closed && Date.now() - (r.at ?? 0) < 240_000 && (r.turns ?? 0) < 8;
      return { ...r, alive, closed };
    };
    const writeRound = (key, patch) => {
      familyUpdate((f) => {
        f.rounds = f.rounds ?? {};
        f.rounds[key] = { ...(f.rounds[key] ?? {}), ...patch };
      });
    };
    const closeRound = (key, why) => {
      writeRound(key, { closedAt: Date.now(), closedWhy: why });
      log?.info?.(`round close ${key} reason=${why}`);
    };

    const activeTargets = () => {
      const pc = typeof privateControlOf === "function" ? privateControlOf() : null;
      const extra = pc?.extraProactiveTargets?.(config.botId) ?? [];
      if (!extra.length) return cfg.targets;
      return [...new Set([...cfg.targets, ...extra])];
    };
    const isPaused = (key, now = Date.now()) => {
      if (String(key ?? "").startsWith("p:")) {
        const pc = typeof privateControlOf === "function" ? privateControlOf() : null;
        if (pc?.isProactiveAllowed?.(config.botId, String(key).slice(2)) === false) return true;
      }
      return Number(readFamily().paused?.[key] ?? 0) > now;
    };
    const siblingJustSent = (key, now, gapMin = cfg.familyGapMin) => {
      const f = readFamily()[key];
      return !!f && f.by !== me && now - Number(f.at ?? 0) < gapMin * 60_000;
    };
    const groupSentToday = (key, now = Date.now()) => {
      const g = readFamily().groups?.[key];
      return g?.day === localDate(now) && g.by !== me ? Number(g.count ?? 0) : 0;
    };
    const noteGroupSend = (key, now = Date.now()) => {
      const day = localDate(now);
      familyUpdate((f) => {
        f.groups = f.groups ?? {};
        const g = f.groups[key] && f.groups[key].day === day ? f.groups[key] : { day, count: 0 };
        g.count = Number(g.count ?? 0) + 1;
        g.by = me;
        f.groups[key] = g;
      });
    };

    const state = load();
    let lastCheck = 0;
    let lastAfterglowAt = 0;

    const moodOf = (now, s) => {
      const quiet = now - (s.lastUserAt ?? 0);
      const last = String(s.lastText ?? "");
      if (/(累|烦|难受|难过|崩溃|加班|睡不着|压力)/.test(last)) return "worry";
      if (/(开心|哈哈|太好了|爽|成功了|赢了)/.test(last)) return "cheer";
      if (s.lastUserId && config.policy?.owner && s.lastUserId !== String(config.policy.owner)) {
        if (quiet > 48 * 3600_000) return "polite-long";
        if (quiet > 12 * 3600_000) return "polite";
        return "casual";
      }
      if (quiet > 48 * 3600_000) return "miss-long";
      if (quiet > 12 * 3600_000) return "miss";
      if (quiet > 75 * 60_000) return "bored";
      return "casual";
    };

    const nowLine = (now) => {
      const d = new Date(now);
      const wk = "日一二三四五六"[d.getDay()];
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      return `【现在】${d.getMonth() + 1}月${d.getDate()}日 周${wk} ${hh}:${mm}`;
    };

    const moodPrompt = (mood, now, group) => {
      const line = cfg.moods?.[mood] || "";
      const g = group ? "这次是发到群里（不是私聊）：接着群里最近的话聊，别把它当成一对一。" : "";
      return [nowLine(now), cfg.prompt, g, line ? "【此刻的心情】" + line : ""].filter(Boolean).join("\n\n");
    };

    const ag = {
      enabled: true, baseP: 0.32, tau: 10, windowMin: 25, minGapMin: 1.5,
      nightStart: 1.5, nightEnd: 8.5, join: {}, ...(cfg.afterglow ?? {}),
    };
    const inNight = (now) => {
      const d = new Date(now);
      const h = d.getHours() + d.getMinutes() / 60;
      return ag.nightStart > ag.nightEnd ? (h >= ag.nightStart || h < ag.nightEnd) : (h >= ag.nightStart && h < ag.nightEnd);
    };

    const afterglowTry = async (now, elapsedMin) => {
      if (!ag.enabled || inNight(now)) return;
      const selfId = String(config.policy?.selfId ?? config.selfId ?? config.paths?.dataDir ?? "self");
      for (const key of activeTargets()) {
        if (isPaused(key, now)) continue;
        const s = (state[key] ??= {});
        const isGroup = key.startsWith("g:");
        const last = isGroup ? (s.lastGroupAt ?? s.lastUserAt ?? 0) : (s.lastUserAt ?? 0);
        if (!last) continue;
        const dtMin = (now - last) / 60_000;
        const r = readRound(key);

        if (r?.alive && String(r.openedBy ?? "") !== selfId) {
          const join = { baseJoin: 0.72, tauJoin: 65, stepDecay: 0.82, ...(ag.join ?? {}) };
          const sinceSec = (now - (r.at ?? now)) / 1000;
          const k = Math.max(1, r.turns ?? 1);
          const p = Math.min(0.95, Number(join.baseJoin) * Math.exp(-sinceSec / Math.max(5, Number(join.tauJoin))) * Math.pow(Number(join.stepDecay ?? 0.82), k - 1));
          const pHit = Math.min(0.95, p * Math.max(0.25, elapsedMin));
          if (Math.random() >= pHit) continue;
          try {
            const extra = `（同行${roleLabel}刚起了个话头，你顺着接一句；不想接就只输出 [PASS]）`;
            const res = await run({ key, prompt: moodPrompt("casual", now, true) + "\n\n" + extra, proactive: true });
            if (res !== false) {
              writeRound(key, { turns: (r.turns ?? 1) + 1, lastAt: now, lastSpeaker: selfId });
              if ((r.turns ?? 1) + 1 >= 8) closeRound(key, "maxTurns");
            }
          } catch (err) {
            log?.warn?.("afterglow join failed", String(err?.message ?? err).slice(0, 120));
          }
          continue;
        }

        if (isGroup && String(r?.lastSpeaker ?? "") === selfId) continue;
        if (r?.closed) continue;

        if (dtMin < Number(ag.minGapMin ?? 1.5) || dtMin > Number(ag.windowMin ?? 25)) continue;
        if (s.agFired === last) continue;
        if (s.lastSelfSpokeAt && now - s.lastSelfSpokeAt < 2 * 60_000) continue;
        const quietSt = !isGroup ? knownOwnerQuietStatus(key) : null;
        const ownerSleeping = Boolean(quietSt);
        if (ownerSleeping && dtMin < 15) continue;
        const baseProb = Number(ag.baseP ?? 0.32) * Math.exp(-dtMin / Math.max(1, Number(ag.tau ?? 10)));
        const p = Math.min(0.95, ownerSleeping ? baseProb * 0.15 : baseProb);
        if (Math.random() >= p) continue;
        s.agFired = last;
        s.lastSelfSpokeAt = now;
        save(state);
        try {
          const extra = quietSt
            ? (quietSt.status === "sleeping"
              ? `（你知道${ownerTitle}大概率已经睡了，真要发就轻轻留一句极短的晚安或碎碎念，绝不追问；觉得没必要打扰就直接回 [PASS]）`
              : `（你知道${ownerTitle}在忙或交代过先别打扰，真要发就轻轻留一句极简短的话，绝不追问；觉得没必要打扰就直接回 [PASS]）`)
            : "（这是刚聊完的余温：接着刚才那半句往下，一两句就够，不用重新找话题）";
          const res = await run({ key, prompt: moodPrompt("casual", now, isGroup) + "\n\n" + extra, proactive: true });
          if (res !== false && isGroup) {
            writeRound(key, { openedBy: selfId, at: now, turns: 1, lastAt: now, lastSpeaker: selfId });
            log?.info?.(`round open ${key} by=self`);
          }
        } catch (err) {
          log?.warn?.("afterglow run failed", String(err?.message ?? err).slice(0, 120));
        }
      }
    };

    return {
      async onUserMessage({ key, text }) {
        try { if (readRound(key)?.alive) closeRound(key, "human"); } catch {}
        const s = (state[key] ??= {});
        s.lastUserAt = Date.now();
        s.lastUserId = key.startsWith("p:") ? key.slice(2) : String(config.policy?.owner ?? "");
        s.lastText = String(text ?? "").slice(0, 120);
        s.unanswered = 0;
        save(state);
      },

      async onGroupMessage({ key }) {
        try { if (readRound(key)?.alive) closeRound(key, "human"); } catch {}
        const s = (state[key] ??= {});
        s.lastGroupAt = Date.now();
        s.groupUnanswered = 0;
        save(state);
      },

      async tick({ now }) {
        if (now - lastAfterglowAt >= 60_000) {
          const elapsedMin = Math.max(0.5, (now - lastAfterglowAt) / 60_000);
          lastAfterglowAt = now;
          await afterglowTry(now, elapsedMin);
        }
        if (now - lastCheck < cfg.checkEveryMin * 60_000) return;
        lastCheck = now;
        const hour = new Date(now).getHours();
        const crossMidnight = cfg.windowStart > cfg.windowEnd;
        const inWindow = crossMidnight
          ? (hour >= cfg.windowStart || hour < cfg.windowEnd)
          : (hour >= cfg.windowStart && hour < cfg.windowEnd);
        if (!inWindow) return;

        const day = localDate(now);
        for (const key of activeTargets()) {
          if (isPaused(key, now)) continue;
          const s = (state[key] ??= {});
          if (s.lastSentAt && now - s.lastSentAt > 6 * 3600_000) {
            s.unanswered = 0;
            s.groupUnanswered = 0;
          }
          if (s.date !== day) {
            s.date = day;
            s.sent = 0;
            s.jitter = Math.floor(Math.random() * (cfg.jitterMin + 1));
            save(state);
          }
          const pace = typeof paceOf === "function" ? paceOf(key) : "default";
          if (pace === "quiet") continue;
          const active = pace === "active";
          const effIdle = active ? Math.min(cfg.idleHours, 10 / 60) : cfg.idleHours;
          const effMinGap = active ? Math.min(cfg.minGapHours, 10 / 60) : cfg.minGapHours;
          const effGroupIdle = active ? Math.min(cfg.groupIdleHours, 10 / 60) : cfg.groupIdleHours;
          const baseGroupGap = Number(cfg.groupMinGapHours ?? cfg.minGapHours ?? 0.25);
          const effGroupGap = active ? Math.min(baseGroupGap, 10 / 60) : baseGroupGap;
          const effFamilyGap = active ? Math.min(cfg.familyGapMin, 5) : cfg.familyGapMin;
          const open = new Date(now);
          if (crossMidnight && hour < cfg.windowEnd) open.setDate(open.getDate() - 1);
          open.setHours(cfg.windowStart, 0, 0, 0);
          if (!active && now < open.getTime() + (s.jitter ?? 0) * 60_000) continue;

          const isGroup = key.startsWith("g:");
          if (capDay > 0 && (s.sent ?? 0) >= capDay) continue;
          if (isGroup) {
            if (!s.lastGroupAt) { s.lastGroupAt = s.lastUserAt ?? now; save(state); }
            const quietMs = now - s.lastGroupAt;
            if (quietMs < effGroupIdle * 3600_000) continue;
            if (cfg.groupMaxIdleHours > 0 && quietMs > cfg.groupMaxIdleHours * 3600_000) continue;
            if (capUnanswered > 0 && (s.groupUnanswered ?? 0) >= capUnanswered) continue;
            if (s.lastSentAt && now - s.lastSentAt < effGroupGap * 3600_000) continue;
            if (siblingJustSent(key, now, effFamilyGap)) continue;
            if (capGroup > 0 && groupSentToday(key, now) >= capGroup) continue;
            s.lastSentAt = now;
            save(state);
            try {
              const gMood = cfg.moods?.group ? "group" : (s.lastMood ?? "casual");
              const res = await run({ key, prompt: moodPrompt(gMood, now, true), proactive: true, proactiveGroup: true });
              if (res !== false) {
                s.sent = (s.sent ?? 0) + 1;
                s.groupUnanswered = (s.groupUnanswered ?? 0) + 1;
                save(state);
                noteGroupSend(key, now);
                familyUpdate((f) => { f[key] = { by: me, at: now }; });
                const selfId = String(config.policy?.selfId ?? config.selfId ?? me);
                writeRound(key, { openedBy: selfId, at: now, turns: 1, lastAt: now, lastSpeaker: selfId });
              }
            } catch (err) {
              log?.warn?.("proactive group run failed", String(err.message ?? err).slice(0, 200));
            }
            continue;
          }

          if (capUnanswered > 0 && (s.unanswered ?? 0) >= capUnanswered) continue;
          const quietMs = now - (s.lastUserAt ?? 0);
          const quietSt = knownOwnerQuietStatus(key);
          const ownerQuiet = Boolean(quietSt);
          const effPrivateIdle = ownerQuiet ? Math.max(effIdle, 2.5) : effIdle;
          const effPrivateGap = ownerQuiet ? Math.max(effMinGap, 3) : effMinGap;
          if (quietMs < effPrivateIdle * 3600_000) continue;
          if (s.lastSentAt && now - s.lastSentAt < effPrivateGap * 3600_000) continue;
          if (siblingJustSent(key, now, effFamilyGap)) continue;
          if (ownerQuiet && Math.random() >= 0.35) continue;

          const mood = moodOf(now, s);
          s.lastSentAt = now;
          s.lastMood = mood;
          save(state);
          try {
            const sleepHint = quietSt
              ? (quietSt.status === "sleeping"
                ? `\n\n【轻声提醒】你知道${ownerTitle}大概率已经睡了，尽量少打扰；只轻轻发一两句简短碎碎念或晚安，别连环追问，觉得没必要打扰就只回复 [PASS]。`
                : `\n\n【轻声提醒】你知道${ownerTitle}在忙或特意交代过最近先别打扰，尽量少发；真要发只轻轻留一句简短关心，绝不连环追问，觉得没必要打扰就直接回 [PASS]。`)
              : "";
            const res = await run({ key, prompt: moodPrompt(mood, now, false) + sleepHint, proactive: true });
            if (res !== false) {
              s.sent = (s.sent ?? 0) + 1;
              s.unanswered = (s.unanswered ?? 0) + 1;
              save(state);
              familyUpdate((f) => { f[key] = { by: me, at: now }; });
            }
          } catch (err) {
            log?.warn?.("proactive run failed", String(err.message ?? err).slice(0, 200));
          }
        }
      },

      resetCooldown(key) {
        const s = (state[key] ??= {});
        s.lastSentAt = 0;
        s.passStreak = 0;
        s.unanswered = 0;
        s.agFired = 0;
        save(state);
      },

      commands: {
        async proactive(arg, { key, reply }) {
          const s = state[key] ?? {};
          const label = {
            maxPerDay: capLabel(capDay),
            groupMaxPerDay: capLabel(capGroup),
            window: `${cfg.windowStart}:00-${cfg.windowEnd}:00`,
            idle: cfg.idleHours + "h",
            minGap: cfg.minGapHours + "h",
            sentToday: s.sent ?? 0,
            unanswered: s.unanswered ?? 0,
            lastUserAt: s.lastUserAt ? new Date(s.lastUserAt).toISOString() : "never",
          };
          return reply("主动消息状态：\n" + Object.entries(label).map(([k, v]) => `· ${k}: ${v}`).join("\n"));
        },
      },
    };
  },
};
